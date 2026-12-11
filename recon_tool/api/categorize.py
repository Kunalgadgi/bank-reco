"""Zoho-style categorization, bank rules, undo and period reconciliation.

This module sits on top of ``recon_tool.api.bank_recon`` and adds:

* ``Bank Recon Rule`` matching — narration keywords that auto-suggest or
  auto-create Payment Entries, Journal Entries and Internal Transfers.
* ``suggest_category`` — rule match first, then learned history from past
  reconciliations, then a direction-based default.
* ``categorize_transaction`` — one-click create-and-match for the
  Categorize panel.
* ``apply_bank_rules`` — batch rule proposals / auto-apply over a range.
* ``unreconcile_transaction`` — undo a wrongly matched voucher.
* ``execute_split`` — allocate one bank line across several vouchers.
* ``Bank Recon Period`` endpoints — mark statement periods reconciled.
"""

import json

import frappe
from frappe import _
from frappe.utils import cint, flt, getdate, now_datetime

from recon_tool.api.bank_recon import (
	AUTO_MATCH_LIMIT,
	_bank_account_context,
	_check_perm,
	_create_journal_entry,
	_create_payment_entry,
	_get_transaction_doc,
	_gl_balance,
	_tokens,
	_transaction_amount,
	_transaction_direction,
	create_voucher,
	reconcile_transaction,
)

RULE_DOCTYPE = "Bank Recon Rule"
PERIOD_DOCTYPE = "Bank Recon Period"
PAYMENT_DOCTYPES = (
	"Payment Entry",
	"Journal Entry",
	"Sales Invoice",
	"Purchase Invoice",
	"Expense Claim",
	"Loan",
)


def _as_json(value, default=None):
	if value in (None, ""):
		return default
	if isinstance(value, str):
		return json.loads(value)
	return value


def _rules_table_exists():
	return frappe.db.exists("DocType", RULE_DOCTYPE)


def _rules_for_company(company):
	if not _rules_table_exists():
		return []
	try:
		_check_perm(RULE_DOCTYPE, "read")
	except frappe.PermissionError:
		return []
	return frappe.db.get_all(
		RULE_DOCTYPE,
		filters={"company": company, "is_active": 1},
		fields=[
			"name",
			"rule_name",
			"priority",
			"match_type",
			"match_text",
			"direction",
			"action_type",
			"party_type",
			"party",
			"account",
			"mode_of_payment",
			"narration",
		],
		order_by="priority asc, modified asc",
	)


def _transaction_text(transaction):
	return " ".join(
		filter(
			None,
			[
				transaction.get("description"),
				transaction.get("reference_number"),
				transaction.get("transaction_id"),
				transaction.get("bank_party_name"),
				transaction.get("transaction_type"),
			],
		)
	).upper()


def _rule_matches(rule, text_upper, direction):
	if rule.direction == "Money In" and direction != "Receive":
		return False
	if rule.direction == "Money Out" and direction != "Pay":
		return False
	needle = (rule.match_text or "").strip().upper()
	if not needle:
		return False
	if rule.match_type == "Exact":
		return text_upper.strip() == needle
	if rule.match_type == "Starts With":
		return text_upper.startswith(needle)
	return needle in text_upper


def _match_rule(transaction, rules):
	text = _transaction_text(transaction)
	direction = _transaction_direction(transaction)
	for rule in rules:
		if _rule_matches(rule, text, direction):
			return rule
	return None


def _kind_for_action(action_type, direction):
	if action_type == "Payment Entry":
		return "receipt" if direction == "Receive" else "payment"
	if action_type == "Journal Entry":
		return "journal"
	if action_type == "Internal Transfer":
		return "transfer"
	return ""


def _rule_payload(rule, transaction):
	"""Convert a Bank Recon Rule into a categorize payload."""
	direction = _transaction_direction(transaction)
	kind = _kind_for_action(rule.action_type, direction)
	unallocated = flt(transaction.get("unallocated_amount"))
	payload = {
		"kind": kind,
		"amount": unallocated if unallocated > 0 else _transaction_amount(transaction),
		"date": transaction.get("date"),
		"mode": rule.mode_of_payment,
		"narration": rule.narration or transaction.get("description"),
		"reference_number": transaction.get("reference_number") or transaction.get("transaction_id"),
		"rule": rule.name,
		"rule_name": rule.rule_name,
	}
	if kind in ("payment", "receipt"):
		payload.update({"party_type": rule.party_type, "party": rule.party})
	else:
		payload.update({"account": rule.account})
	return payload


def _default_suggestion(transaction):
	direction = _transaction_direction(transaction)
	return {
		"kind": "receipt" if direction == "Receive" else "payment",
		"party_type": "Customer" if direction == "Receive" else "Supplier",
		"party": "",
		"account": "",
		"source": "default",
		"label": _("Based on money direction"),
	}


def _history_suggestion(transaction):
	"""Learn from previously reconciled transactions on the same bank account."""
	_check_perm("Bank Transaction", "read")
	bank_account = transaction.get("bank_account")
	if not bank_account:
		return None
	ctx = _bank_account_context(bank_account)
	rows = frappe.db.sql(
		"""
		SELECT name, date, description, bank_party_name, reference_number, transaction_id
		FROM `tabBank Transaction`
		WHERE docstatus = 1
			AND bank_account = %(bank_account)s
			AND name != %(name)s
			AND unallocated_amount <= 0
			AND date <= %(date)s
		ORDER BY date DESC
		LIMIT 150
		""",
		{
			"bank_account": bank_account,
			"name": transaction.get("name") or "",
			"date": transaction.get("date") or getdate(),
		},
		as_dict=True,
	)
	if not rows:
		return None

	txn_tokens = _tokens(
		" ".join(
			filter(
				None,
				[
					transaction.get("description"),
					transaction.get("bank_party_name"),
				],
			)
		)
	)
	if not txn_tokens:
		return None

	best = None
	best_score = 0
	for idx, row in enumerate(rows[:40]):
		row_tokens = _tokens(" ".join(filter(None, [row.description, row.bank_party_name])))
		overlap = len(txn_tokens.intersection(row_tokens))
		if overlap < 2 and not (overlap == 1 and max(len(t) for t in txn_tokens) <= 6):
			continue
		score = overlap * 10 - idx // 10
		if score > best_score:
			best_score = score
			best = row
	if not best:
		return None

	voucher = _voucher_for_bank_transaction(best.name)
	if not voucher:
		return None
	suggestion = _suggestion_from_voucher(voucher[0] if isinstance(voucher, list) else voucher, ctx, best)
	if not suggestion:
		return None
	suggestion["source"] = "history"
	suggestion["matched_transaction"] = best.name
	suggestion["score"] = best_score
	return suggestion


def _voucher_for_bank_transaction(bank_transaction):
	return frappe.db.sql(
		"""
		SELECT payment_document, payment_entry, allocated_amount
		FROM `tabBank Transaction Payments`
		WHERE parent = %(name)s
		ORDER BY idx
		LIMIT 1
		""",
		{"name": bank_transaction},
		as_dict=True,
	)


def _suggestion_from_voucher(voucher_row, ctx, bank_transaction_row):
	doctype = voucher_row.payment_document
	name = voucher_row.payment_entry
	if doctype == "Payment Entry":
		row = frappe.db.get_value(
			"Payment Entry",
			name,
			["payment_type", "party_type", "party", "mode_of_payment", "remarks"],
			as_dict=True,
		)
		if not row:
			return None
		kind = "receipt" if row.payment_type == "Receive" else "payment"
		if row.payment_type == "Internal Transfer":
			kind = "transfer"
		return {
			"kind": kind,
			"party_type": row.party_type,
			"party": row.party,
			"account": "",
			"mode": row.mode_of_payment,
			"narration": row.remarks,
			"voucher_type": doctype,
			"voucher_name": name,
			"label": _("Last used for similar narration"),
		}
	if doctype == "Journal Entry":
		account = frappe.db.sql(
			"""
			SELECT account FROM `tabJournal Entry Account`
			WHERE parent = %(name)s AND account != %(bank_gl)s
			ORDER BY idx
			LIMIT 1
			""",
			{"name": name, "bank_gl": ctx.account},
		)
		if not account:
			return None
		return {
			"kind": "journal",
			"party_type": "",
			"party": "",
			"account": account[0][0],
			"voucher_type": doctype,
			"voucher_name": name,
			"label": _("Last used for similar narration"),
		}
	if doctype in ("Sales Invoice", "Purchase Invoice"):
		party_field = "customer" if doctype == "Sales Invoice" else "supplier"
		party_type = "Customer" if doctype == "Sales Invoice" else "Supplier"
		party = frappe.db.get_value(doctype, name, party_field)
		return {
			"kind": "receipt" if party_type == "Customer" else "payment",
			"party_type": party_type,
			"party": party,
			"account": "",
			"voucher_type": doctype,
			"voucher_name": name,
			"label": _("Last invoice used for similar narration"),
		}
	if doctype == "Expense Claim":
		employee = frappe.db.get_value("Expense Claim", name, "employee")
		return {
			"kind": "payment",
			"party_type": "Employee",
			"party": employee,
			"account": "",
			"voucher_type": doctype,
			"voucher_name": name,
			"label": _("Last expense claim used for similar narration"),
		}
	return None


@frappe.whitelist()
def suggest_category(bank_transaction):
	"""Return the best categorization suggestion for a Bank Transaction.

	Priority: active Bank Recon Rule > learned history > direction default.
	"""
	_check_perm("Bank Transaction", "read")
	doc = _get_transaction_doc(bank_transaction)
	transaction = doc.as_dict()
	ctx = _bank_account_context(transaction.get("bank_account"))
	rules = _rules_for_company(ctx.company)
	rule = _match_rule(transaction, rules)
	if rule:
		payload = _rule_payload(rule, transaction)
		return {
			"source": "rule",
			"rule": rule,
			"payload": payload,
			"suggestion": {
				"kind": payload["kind"],
				"party_type": rule.party_type,
				"party": rule.party,
				"account": rule.account,
				"mode": rule.mode_of_payment,
				"narration": rule.narration,
				"label": _("Bank rule: {0}").format(rule.rule_name),
			},
		}
	history = _history_suggestion(transaction)
	if history:
		return {"source": "history", "suggestion": history}
	return {"source": "default", "suggestion": _default_suggestion(transaction)}


def _payload_from_args(payload):
	payload = _as_json(payload, {}) or {}
	if not payload:
		frappe.throw(_("Categorization payload is required"))
	return payload


def _categorize_args(bank_transaction, payload):
	transaction = _get_transaction_doc(bank_transaction)
	amount = flt(payload.get("amount")) or flt(transaction.unallocated_amount)
	if amount <= 0:
		frappe.throw(_("Amount must be greater than zero"))
	if amount - flt(transaction.unallocated_amount) > 0.005:
		frappe.throw(_("Amount cannot exceed the unallocated amount"))
	kind = payload.get("kind") or payload.get("action")
	date = payload.get("date") or transaction.date
	narration = payload.get("narration") or transaction.description
	reference_number = (
		payload.get("reference_number") or transaction.reference_number or transaction.transaction_id
	)
	mode = payload.get("mode")
	args = {
		"voucher_type": None,
		"entry_type": None,
		"bank_account": transaction.bank_account,
		"amount": amount,
		"date": date,
		"party_type": payload.get("party_type"),
		"party": payload.get("party"),
		"mode": mode,
		"narration": narration,
		"reference_number": reference_number,
		"counterparty_account": payload.get("account"),
		"bank_transaction": bank_transaction,
	}
	if kind in ("payment", "receipt", "expense", "income"):
		args["voucher_type"] = "Payment Entry"
		if kind in ("receipt", "income"):
			args["entry_type"] = "Receive"
		else:
			args["entry_type"] = "Pay"
		if not args["party_type"]:
			args["party_type"] = "Customer" if args["entry_type"] == "Receive" else "Supplier"
	elif kind == "transfer":
		args["voucher_type"] = "Payment Entry"
		args["entry_type"] = "Internal Transfer"
	elif kind == "journal":
		args["voucher_type"] = "Journal Entry"
		args["entry_type"] = "Journal Entry"
	else:
		frappe.throw(_("Unsupported category kind {0}").format(kind))
	return args


@frappe.whitelist()
def categorize_transaction(bank_transaction, payload):
	"""Create a voucher from a categorization payload and reconcile it."""
	_check_perm("Bank Transaction", "write")
	payload = _payload_from_args(payload)
	if payload.get("rule"):
		_check_perm(RULE_DOCTYPE, "read")
	args = _categorize_args(bank_transaction, payload)
	result = create_voucher(**args)
	transaction = frappe.db.get_value(
		"Bank Transaction",
		bank_transaction,
		["allocated_amount", "unallocated_amount"],
		as_dict=True,
	)
	return {
		"status": "ok",
		"result": result,
		"allocated_amount": flt(transaction.allocated_amount),
		"unallocated_amount": flt(transaction.unallocated_amount),
		"is_reconciled": flt(transaction.unallocated_amount) <= 0,
	}


@frappe.whitelist()
def apply_bank_rules(bank_account, from_date, to_date, auto_apply=False, transaction_names=None):
	"""Match Bank Recon Rules against unmatched transactions in a range.

	With ``auto_apply=False`` returns proposals only. With ``auto_apply=True``
	creates and reconciles vouchers for every matched transaction (optionally
	limited to ``transaction_names``).
	"""
	_check_perm("Bank Transaction", "write")
	ctx = _bank_account_context(bank_account)
	rules = _rules_for_company(ctx.company)
	auto_apply = cint(auto_apply)
	transaction_names = _as_json(transaction_names, None)
	values = {
		"bank_account": bank_account,
		"from_date": from_date,
		"to_date": to_date,
		"limit": AUTO_MATCH_LIMIT,
	}
	where = [
		"docstatus = 1",
		"bank_account = %(bank_account)s",
		"date BETWEEN %(from_date)s AND %(to_date)s",
		"unallocated_amount > 0",
	]
	if transaction_names:
		names = [frappe.db.escape(name) for name in transaction_names]
		where.append(f"name IN ({', '.join(names)})")
	transactions = frappe.db.sql(
		f"""
		SELECT name, date, description, reference_number, transaction_id, transaction_type,
			bank_party_name, bank_account, deposit, withdrawal, unallocated_amount
		FROM `tabBank Transaction`
		WHERE {" AND ".join(where)}
		ORDER BY date ASC
		LIMIT %(limit)s
		""",
		values,
		as_dict=True,
	)

	proposals = []
	for transaction in transactions:
		rule = _match_rule(transaction, rules)
		proposals.append(
			{
				"bank_transaction": transaction.name,
				"date": str(transaction.date),
				"amount": _transaction_amount(transaction),
				"direction": _transaction_direction(transaction),
				"description": transaction.description,
				"reference_number": transaction.reference_number,
				"rule": rule.name if rule else None,
				"rule_name": rule.rule_name if rule else None,
				"action_type": rule.action_type if rule else None,
				"payload": _rule_payload(rule, transaction) if rule else None,
			}
		)

	if not auto_apply:
		return {
			"proposals": proposals,
			"matched_count": sum(1 for p in proposals if p["rule"]),
			"unmatched_count": sum(1 for p in proposals if not p["rule"]),
		}

	applied = []
	errors = []
	for proposal in proposals:
		if not proposal["rule"]:
			continue
		try:
			result = categorize_transaction(proposal["bank_transaction"], json.dumps(proposal["payload"]))
			applied.append(
				{
					"bank_transaction": proposal["bank_transaction"],
					"rule": proposal["rule"],
					"voucher": result.get("result", {}).get("name"),
				}
			)
		except Exception as exc:
			frappe.log_error(frappe.get_traceback(), "Recon Tool Apply Bank Rules")
			errors.append({"bank_transaction": proposal["bank_transaction"], "error": str(exc)})
	return {
		"applied_count": len(applied),
		"applied": applied,
		"errors": errors,
		"proposals": proposals,
	}


@frappe.whitelist()
def save_bank_rule(doc):
	"""Create or update a Bank Recon Rule from a plain dict."""
	if not _rules_table_exists():
		frappe.throw(_("Bank Recon Rule is not installed yet. Run bench migrate."))
	_check_perm(RULE_DOCTYPE, "write")
	doc = _as_json(doc, {}) or {}
	fields = {
		"rule_name",
		"company",
		"priority",
		"is_active",
		"match_type",
		"match_text",
		"direction",
		"action_type",
		"party_type",
		"party",
		"account",
		"mode_of_payment",
		"narration",
		"description",
	}
	values = {key: doc.get(key) for key in fields if key in doc}
	name = doc.get("name")
	if name:
		record = frappe.get_doc(RULE_DOCTYPE, name)
		record.update(values)
		record.save()
	else:
		record = frappe.new_doc(RULE_DOCTYPE)
		record.update(values)
		record.insert()
	return {"status": "ok", "name": record.name}


@frappe.whitelist()
def get_transaction_links(bank_transaction):
	"""List vouchers linked to a Bank Transaction (for undo UI)."""
	_check_perm("Bank Transaction", "read")
	_get_transaction_doc(bank_transaction)
	rows = frappe.db.sql(
		"""
		SELECT name, payment_document, payment_entry, allocated_amount
		FROM `tabBank Transaction Payments`
		WHERE parent = %(name)s
		ORDER BY idx
		""",
		{"name": bank_transaction},
		as_dict=True,
	)
	for row in rows:
		row.docstatus = frappe.db.get_value(row.payment_document, row.payment_entry, "docstatus")
	return {"links": rows}


@frappe.whitelist()
def unreconcile_transaction(bank_transaction, payment_doctype, payment_name, cancel_voucher=0):
	"""Remove a voucher link from a Bank Transaction.

	With ``cancel_voucher`` the voucher itself is cancelled afterwards, but
	only when no other Bank Transaction still references it.
	"""
	_check_perm("Bank Transaction", "write")
	if payment_doctype not in PAYMENT_DOCTYPES:
		frappe.throw(_("Unsupported voucher type {0}").format(payment_doctype))
	doc = _get_transaction_doc(bank_transaction)
	removed = False
	for row in list(doc.payment_entries):
		if row.payment_document == payment_doctype and row.payment_entry == payment_name:
			doc.payment_entries.remove(row)
			removed = True
	if not removed:
		frappe.throw(
			_("{0} {1} is not linked to this Bank Transaction").format(payment_doctype, payment_name)
		)

	if hasattr(doc, "update_allocated_amount"):
		doc.update_allocated_amount()
	else:
		doc.allocated_amount = sum(flt(r.allocated_amount) for r in doc.payment_entries)
		doc.unallocated_amount = flt(doc.deposit) - flt(doc.withdrawal) - doc.allocated_amount
	if hasattr(doc, "set_status"):
		doc.set_status()
	doc.save()
	frappe.db.commit()

	cancelled = False
	if cint(cancel_voucher):
		cancelled = _cancel_unlinked_voucher(payment_doctype, payment_name)

	return {
		"status": "ok",
		"bank_transaction": doc.name,
		"allocated_amount": flt(doc.allocated_amount),
		"unallocated_amount": flt(doc.unallocated_amount),
		"is_reconciled": flt(doc.unallocated_amount) <= 0,
		"voucher_cancelled": cancelled,
	}


def _cancel_unlinked_voucher(doctype, name):
	if not frappe.db.exists(doctype, name):
		return False
	still_linked = frappe.db.exists(
		"Bank Transaction Payments",
		{"payment_document": doctype, "payment_entry": name},
	)
	if still_linked:
		return False
	doc = frappe.get_doc(doctype, name)
	if doc.docstatus == 1:
		doc.cancel()
		frappe.db.commit()
		return True
	if doc.docstatus == 0:
		doc.delete()
		frappe.db.commit()
		return True
	return False


@frappe.whitelist()
def execute_split(bank_transaction, splits):
	"""Allocate one Bank Transaction across multiple new vouchers.

	Each split row accepts either an existing voucher reference
	(``payment_doctype``/``payment_name``) or inline creation params
	(``kind``, ``party_type``, ``party``, ``account``, ``mode``, ``narration``).
	"""
	_check_perm("Bank Transaction", "write")
	splits = _as_json(splits, []) or []
	if not splits:
		frappe.throw(_("Add at least one split row"))
	doc = _get_transaction_doc(bank_transaction)
	total = sum(flt(row.get("amount")) for row in splits)
	if flt(total, 2) != flt(doc.unallocated_amount, 2):
		frappe.throw(_("Split total must equal the transaction unallocated amount"))

	ctx = _bank_account_context(doc.bank_account)
	direction = _transaction_direction(doc.as_dict())
	vouchers = []
	for row in splits:
		amount = flt(row.get("amount"))
		if amount <= 0:
			frappe.throw(_("Every split row needs an amount greater than zero"))
		if row.get("payment_name"):
			doctype = row.get("payment_doctype") or "Payment Entry"
			if doctype not in PAYMENT_DOCTYPES or not frappe.db.exists(doctype, row["payment_name"]):
				frappe.throw(_("Invalid voucher reference in split rows"))
			_check_perm(doctype, "read")
			vouchers.append({"doctype": doctype, "name": row["payment_name"]})
			continue

		kind = row.get("kind") or row.get("action")
		if kind in ("payment", "receipt", "expense", "income"):
			entry_type = "Receive" if kind in ("receipt", "income") else "Pay"
			party_type = row.get("party_type") or ("Customer" if entry_type == "Receive" else "Supplier")
			name = _create_payment_entry(
				ctx,
				amount,
				row.get("date") or doc.date,
				party_type,
				row.get("party"),
				row.get("mode"),
				row.get("narration") or doc.description,
				row.get("reference_number") or doc.reference_number,
				entry_type,
			)
			vouchers.append({"doctype": "Payment Entry", "name": name})
		elif kind == "journal":
			if not row.get("account"):
				frappe.throw(_("Account is required for Journal split rows"))
			name = _create_journal_entry(
				ctx,
				amount,
				row.get("date") or doc.date,
				row["account"],
				row.get("narration") or doc.description,
				row.get("reference_number") or doc.reference_number,
				direction,
				entry_type="Journal Entry",
			)
			vouchers.append({"doctype": "Journal Entry", "name": name})
		else:
			frappe.throw(_("Unsupported split kind {0}").format(kind))

	result = reconcile_transaction(bank_transaction, vouchers)
	return {
		"status": "ok",
		"bank_transaction": bank_transaction,
		"vouchers": vouchers,
		"reconciliation": result,
	}


# ---------------------------------------------------------------------------
# Reconciliation periods
# ---------------------------------------------------------------------------


def _period_doctype_exists():
	return frappe.db.exists("DocType", PERIOD_DOCTYPE)


@frappe.whitelist()
def get_recon_periods(bank_account):
	_check_perm("Bank Transaction", "read")
	_bank_account_context(bank_account)
	if not _period_doctype_exists():
		return {"periods": []}
	_check_perm(PERIOD_DOCTYPE, "read")
	periods = frappe.get_all(
		PERIOD_DOCTYPE,
		filters={"bank_account": bank_account},
		fields=[
			"name",
			"period_start",
			"period_end",
			"statement_closing_balance",
			"erp_closing_balance",
			"difference",
			"unmatched_count",
			"status",
			"reconciled_by",
			"reconciled_on",
			"remarks",
		],
		order_by="period_start desc",
		limit=50,
	)
	return {"periods": periods}


@frappe.whitelist()
def mark_recon_period(
	bank_account, from_date, to_date, statement_closing_balance=None, remarks=None, force=0
):
	"""Create or update a Bank Recon Period for a statement range.

	Refuses to mark Reconciled while unmatched transactions remain in the
	period unless ``force`` is set.
	"""
	_check_perm("Bank Transaction", "write")
	ctx = _bank_account_context(bank_account)
	if not _period_doctype_exists():
		frappe.throw(_("Bank Recon Period is not installed yet. Run bench migrate."))
	_check_perm(PERIOD_DOCTYPE, "write")

	# count unmatched transactions within the date range
	unmatched = frappe.db.sql(
		"""
		SELECT COUNT(*) FROM `tabBank Transaction`
		WHERE docstatus = 1
			AND bank_account = %(bank_account)s
			AND date BETWEEN %(from_date)s AND %(to_date)s
			AND unallocated_amount > 0
		""",
		{"bank_account": bank_account, "from_date": from_date, "to_date": to_date},
	)[0][0]

	if unmatched and not cint(force):
		frappe.throw(
			_("{0} unmatched transactions remain in this period. Reconcile them first or force.").format(
				unmatched
			)
		)

	erp_closing = _gl_balance(ctx.account, to_date=to_date)
	statement_balance = (
		flt(statement_closing_balance) if statement_closing_balance not in (None, "") else None
	)
	difference = statement_balance - erp_closing if statement_balance is not None else None

	existing = frappe.db.get_value(
		PERIOD_DOCTYPE,
		{"bank_account": bank_account, "period_start": from_date, "period_end": to_date},
		"name",
	)
	if existing:
		doc = frappe.get_doc(PERIOD_DOCTYPE, existing)
	else:
		doc = frappe.new_doc(PERIOD_DOCTYPE)
		doc.bank_account = bank_account
		doc.period_start = from_date
		doc.period_end = to_date

	doc.statement_closing_balance = statement_balance
	doc.erp_closing_balance = erp_closing
	doc.difference = difference
	doc.unmatched_count = cint(unmatched)
	doc.status = "Reconciled"
	doc.reconciled_by = frappe.session.user
	doc.reconciled_on = now_datetime()
	doc.remarks = remarks
	doc.save()
	frappe.db.commit()
	return {
		"status": "ok",
		"period": doc.name,
		"unmatched_count": cint(unmatched),
		"erp_closing_balance": erp_closing,
		"difference": difference,
		"is_reconciled": not unmatched,
	}
