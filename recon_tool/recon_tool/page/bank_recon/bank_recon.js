frappe.provide("recon_tool");

frappe.pages["bank-recon"].on_page_load = function(wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: __("Bank Reconciliation"),
		single_column: true
	});

	wrapper.recon_tool = new recon_tool.BankReconWorkspace({ wrapper, page });
	wrapper.recon_tool.init();
};

recon_tool.BankReconWorkspace = class BankReconWorkspace {
	constructor({ wrapper, page }) {
		this.wrapper = $(wrapper);
		this.page = page;
		this.party_control = null;
		this.account_control = null;
		this.template_control = null;
		this.contra_debit_control = null;
		this.contra_credit_control = null;
		this.cat_party_control = null;
		this.cat_account_control = null;
		this.split_link_controls = {};
		this.journal_account_controls = {};
		this.journal_party_controls = {};
		this.loading = {};
		this.state = {
			transactions: [],
			selected: null,
			selected_rows: new Set(),
			suggestions: [],
			selected_suggestions: new Set(),
			journal_rows: [],
			journal_row_index: 0,
			split_rows: [],
			split_row_index: 0,
			cat_suggestion: null,
			active_panel: "suggestions",
			voucher_type: "Payment Entry",
			party_type: "Customer",
			filters: {
				company: frappe.defaults.get_user_default("Company") || "",
				bank_account: "",
				from_date: frappe.datetime.add_months(frappe.datetime.get_today(), -1),
				to_date: frappe.datetime.get_today(),
				status: "unmatched",
				date_sort: "desc",
				search: "",
				statement_closing_balance: ""
			},
			balances: {
				account_opening_balance: 0,
				erp_closing_balance: 0,
				statement_closing_balance: null,
				difference: null
			},
			pagination: {
				start: 0,
				page_length: 50,
				total: 0
			}
		};
	}

	init() {
		this.page.set_primary_action(__("Auto Reconcile"), () => this.auto_reconcile(), "octicon octicon-check");
		this.page.add_menu_item(__("Refresh"), () => this.refresh(), "octicon octicon-sync");
		this.render_shell();
		this.cache_elements();
		this.bind_events();
		this.set_defaults();
		this.load_companies();
		this.render_empty_context();
		this.update_entry_type_options();
		this.render_dynamic_controls();
		this.on_cat_kind_change();
	}

	render_shell() {
		this.page.main.empty().append(`
			<div class="rt-workspace">
				<section class="rt-left">
					<div class="rt-filterbar">
						<div class="rt-control rt-control-wide">
							<label>${__("Company")}</label>
							<select id="rt-company" class="input-sm"></select>
						</div>
						<div class="rt-control rt-control-wide">
							<label>${__("Bank Account")}</label>
							<select id="rt-bank-account" class="input-sm"></select>
						</div>
						<div class="rt-control">
							<label>${__("From")}</label>
							<input id="rt-from-date" type="date" class="input-sm">
						</div>
						<div class="rt-control">
							<label>${__("To")}</label>
							<input id="rt-to-date" type="date" class="input-sm">
						</div>
						<div class="rt-control">
							<label>${__("Status")}</label>
							<select id="rt-status" class="input-sm">
								<option value="unmatched">${__("Unmatched")}</option>
								<option value="matched">${__("Matched")}</option>
								<option value="all">${__("All")}</option>
							</select>
						</div>
						<div class="rt-control">
							<label>${__("Date Sort")}</label>
							<select id="rt-date-sort" class="input-sm">
								<option value="desc">${__("Descending")}</option>
								<option value="asc">${__("Ascending")}</option>
							</select>
						</div>
						<div class="rt-control rt-search-control">
							<label>${__("Search")}</label>
							<input id="rt-search" type="search" class="input-sm" placeholder="${__("Narration, reference, amount")}">
						</div>
						<div class="rt-control">
							<label>${__("Statement Closing")}</label>
							<input id="rt-statement-closing" type="number" step="0.01" class="input-sm" placeholder="${__("Bank balance")}">
						</div>
						<div class="rt-fetch-actions">
							<button class="btn btn-primary btn-sm" id="rt-fetch">${__("Fetch")}</button>
						</div>
					</div>

					<div class="rt-balance-card">
						<div>
							<span>${__("Account Opening Balance")}</span>
							<strong id="rt-opening-balance">0.00</strong>
						</div>
						<div>
							<span>${__("Closing Balance as per Bank Statement")}</span>
							<strong id="rt-statement-balance">0.00</strong>
						</div>
						<div>
							<span>${__("Closing Balance as per ERP")}</span>
							<strong id="rt-erp-balance">0.00</strong>
						</div>
						<div>
							<span>${__("Difference")}</span>
							<strong id="rt-balance-difference" class="rt-difference-ok">0.00</strong>
						</div>
					</div>

					<div class="rt-summary">
						<div>
							<span>${__("Bank Total")}</span>
							<strong id="rt-bank-total">0.00</strong>
						</div>
						<div>
							<span>${__("Allocated")}</span>
							<strong id="rt-allocated-total">0.00</strong>
						</div>
						<div>
							<span>${__("Unallocated")}</span>
							<strong id="rt-unallocated-total">0.00</strong>
						</div>
						<div>
							<span>${__("Open Lines")}</span>
							<strong id="rt-open-count">0</strong>
						</div>
					</div>

					<div class="rt-table-card">
						<div class="rt-table-toolbar">
							<div>
								<div class="rt-title">${__("Bank Transactions")}</div>
								<div class="rt-subtitle" id="rt-count">${__("No transactions loaded")}</div>
							</div>
							<div class="rt-toolbar-actions">
								<button class="btn btn-default btn-sm" id="rt-rules">${__("Rules")}</button>
								<button class="btn btn-default btn-sm" id="rt-auto-cat">${__("Auto Categorize")}</button>
								<button class="btn btn-default btn-sm" id="rt-period">${__("Period")}</button>
								<button class="btn btn-default btn-sm" id="rt-prev">${__("Prev")}</button>
								<button class="btn btn-default btn-sm" id="rt-next">${__("Next")}</button>
								<button class="btn btn-default btn-sm" id="rt-auto-selected">${__("Auto Selected")}</button>
							</div>
						</div>
						<div id="rt-transactions" class="rt-transactions"></div>
					</div>
				</section>

				<aside class="rt-right">
					<div class="rt-context" id="rt-context"></div>
					<div class="rt-tabs">
						<button class="rt-tab active" data-panel="suggestions">${__("Suggested Matches")}</button>
						<button class="rt-tab" data-panel="categorize">${__("Categorize")}</button>
						<button class="rt-tab" data-panel="voucher">${__("Create Voucher")}</button>
						<button class="rt-tab" data-panel="invoice">${__("Match Invoice")}</button>
						<button class="rt-tab" data-panel="split">${__("Split")}</button>
					</div>
					<div class="rt-panel" data-panel-body="suggestions">
						<div class="rt-panel-head">
							<div>
								<div class="rt-title">${__("Suggested Matches")}</div>
								<div class="rt-subtitle">${__("Ranked by amount, date, references and narration")}</div>
							</div>
							<input id="rt-suggestion-search" type="search" class="input-sm" placeholder="${__("Search ERP entries")}">
						</div>
						<div id="rt-suggestions" class="rt-suggestions"></div>
						<div class="rt-panel-footer">
							<div>${__("Remaining")}: <strong id="rt-diff">0.00</strong></div>
							<button class="btn btn-primary btn-sm" id="rt-reconcile">${__("Reconcile Selected")}</button>
						</div>
					</div>

					<div class="rt-panel hidden" data-panel-body="voucher">
						<div class="rt-panel-head">
							<div>
								<div class="rt-title">${__("Create Voucher")}</div>
								<div class="rt-subtitle">${__("Create and reconcile without leaving this workspace")}</div>
							</div>
						</div>
						<div class="rt-voucher-types">
							<button class="rt-voucher-type active" data-voucher="Payment Entry">${__("Payment")}</button>
							<button class="rt-voucher-type" data-voucher="Journal Entry">${__("Journal")}</button>
							<button class="rt-voucher-type" data-voucher="Loan">${__("Loan")}</button>
						</div>
						<div class="rt-form">
							<div class="rt-form-row rt-entry-type-row">
								<div class="rt-control">
									<label>${__("Entry Type")}</label>
									<select id="v-entry-type" class="input-sm"></select>
								</div>
								<div class="rt-control rt-template-row hidden">
									<label>${__("From Template")}</label>
									<div id="rt-journal-template"></div>
								</div>
							</div>
							<div class="rt-form-row">
								<div class="rt-control">
									<label>${__("Date")}</label>
									<input id="rt-voucher-date" type="date" class="input-sm">
								</div>
								<div class="rt-control">
									<label>${__("Amount")}</label>
									<input id="rt-voucher-amount" type="number" step="0.01" class="input-sm">
								</div>
							</div>
							<div class="rt-form-row rt-loan-row hidden">
								<div class="rt-control">
									<label>${__("Principal")}</label>
									<input id="rt-loan-principal" type="number" step="0.01" class="input-sm">
								</div>
								<div class="rt-control">
									<label>${__("Interest")}</label>
									<input id="rt-loan-interest" type="number" step="0.01" class="input-sm">
								</div>
							</div>
							<div class="rt-form-row">
								<div class="rt-control">
									<label>${__("Reference")}</label>
									<input id="rt-voucher-reference" type="text" class="input-sm" placeholder="${__("UTR / cheque / ref")}">
								</div>
								<div class="rt-control rt-mode-field">
									<label>${__("Mode")}</label>
									<select id="rt-voucher-mode" class="input-sm">
										<option value="NEFT">NEFT</option>
										<option value="IMPS">IMPS</option>
										<option value="RTGS">RTGS</option>
										<option value="UPI">UPI</option>
										<option value="Cheque">Cheque</option>
										<option value="Cash">Cash</option>
									</select>
								</div>
							</div>
							<div class="rt-form-row rt-transfer-row hidden">
								<div class="rt-control">
									<label>${__("From Bank Account")}</label>
									<select id="rt-transfer-from-bank" class="input-sm"></select>
								</div>
								<div class="rt-control">
									<label>${__("To Bank Account")}</label>
									<select id="rt-transfer-to-bank" class="input-sm"></select>
								</div>
							</div>
							<div class="rt-form-row rt-party-row">
								<div class="rt-control">
									<label>${__("Party Type")}</label>
									<select id="rt-party-type" class="input-sm">
										<option value="Customer">${__("Customer")}</option>
										<option value="Supplier">${__("Supplier")}</option>
										<option value="Employee">${__("Employee")}</option>
									</select>
								</div>
								<div class="rt-control">
									<label>${__("Party")}</label>
									<div id="rt-party"></div>
								</div>
							</div>
							<div class="rt-form-row rt-account-row hidden">
								<div class="rt-control rt-control-full">
									<label>${__("Counterparty Account")}</label>
									<div id="rt-counterparty-account"></div>
								</div>
							</div>
							<div class="rt-form-row rt-contra-row hidden">
								<div class="rt-control">
									<label>${__("Debit Account")}</label>
									<div id="rt-contra-debit-account"></div>
								</div>
								<div class="rt-control">
									<label>${__("Credit Account")}</label>
									<div id="rt-contra-credit-account"></div>
								</div>
							</div>
							<div class="rt-journal-section hidden">
								<div class="rt-journal-head">
									<div>
										<div class="rt-title">${__("Accounting Entries")}</div>
										<div class="rt-subtitle">${__("Add account, party, debit and credit rows for this Journal Entry")}</div>
									</div>
									<div class="rt-journal-actions">
										<button class="btn btn-default btn-sm" id="rt-add-journal-row" type="button">${__("Add Row")}</button>
										<button class="btn btn-default btn-sm" id="rt-add-journal-multiple" type="button">${__("Add Multiple")}</button>
									</div>
								</div>
								<div class="rt-journal-scroll">
									<table class="rt-journal-table">
										<colgroup>
											<col class="rt-journal-col-no">
											<col class="rt-journal-col-account">
											<col class="rt-journal-col-party-type">
											<col class="rt-journal-col-party">
											<col class="rt-journal-col-amount">
											<col class="rt-journal-col-amount">
											<col class="rt-journal-col-action">
										</colgroup>
										<thead>
											<tr>
												<th>${__("No.")}</th>
												<th>${__("Account")} <span class="reqd">*</span></th>
												<th>${__("Party Type")}</th>
												<th>${__("Party")}</th>
												<th class="rt-align-right">${__("Debit")}</th>
												<th class="rt-align-right">${__("Credit")}</th>
												<th></th>
											</tr>
										</thead>
										<tbody id="rt-journal-accounts"></tbody>
										<tfoot>
											<tr>
												<td colspan="4">${__("Total")}</td>
												<td id="rt-journal-debit-total" class="rt-align-right">0.00</td>
												<td id="rt-journal-credit-total" class="rt-align-right">0.00</td>
												<td></td>
											</tr>
										</tfoot>
									</table>
								</div>
							</div>
							<div class="rt-control">
								<label>${__("Narration")}</label>
								<textarea id="rt-voucher-narration" class="input-sm" rows="3"></textarea>
							</div>
							<div class="rt-panel-footer rt-panel-footer-flat">
								<button class="btn btn-primary btn-sm" id="rt-create-voucher">${__("Create & Reconcile")}</button>
							</div>
						</div>
					</div>

					<div class="rt-panel hidden" data-panel-body="categorize">
						<div class="rt-panel-head">
							<div>
								<div class="rt-title">${__("Categorize")}</div>
								<div class="rt-subtitle">${__("Quick add — create the voucher and match in one step")}</div>
							</div>
						</div>
						<div id="rt-cat-suggestion"></div>
						<div class="rt-form">
							<div class="rt-form-row">
								<div class="rt-control">
									<label>${__("Category")}</label>
									<select id="rt-cat-kind" class="input-sm">
										<option value="payment">${__("Expense / Supplier Payment")}</option>
										<option value="receipt">${__("Income / Customer Receipt")}</option>
										<option value="journal">${__("Journal Entry")}</option>
										<option value="transfer">${__("Internal Transfer")}</option>
									</select>
								</div>
								<div class="rt-control">
									<label>${__("Amount")}</label>
									<input id="rt-cat-amount" type="number" step="0.01" class="input-sm">
								</div>
							</div>
							<div class="rt-form-row rt-cat-party-row">
								<div class="rt-control">
									<label>${__("Party Type")}</label>
									<select id="rt-cat-party-type" class="input-sm">
										<option value="Customer">${__("Customer")}</option>
										<option value="Supplier">${__("Supplier")}</option>
										<option value="Employee">${__("Employee")}</option>
									</select>
								</div>
								<div class="rt-control">
									<label>${__("Party")}</label>
									<div id="rt-cat-party"></div>
								</div>
							</div>
							<div class="rt-form-row rt-cat-account-row hidden">
								<div class="rt-control rt-control-full">
									<label>${__("Account")}</label>
									<div id="rt-cat-account"></div>
								</div>
							</div>
							<div class="rt-form-row">
								<div class="rt-control">
									<label>${__("Date")}</label>
									<input id="rt-cat-date" type="date" class="input-sm">
								</div>
								<div class="rt-control rt-cat-mode-field">
									<label>${__("Mode")}</label>
									<select id="rt-cat-mode" class="input-sm">
										<option value="">${__("-- None --")}</option>
										<option value="NEFT">NEFT</option>
										<option value="IMPS">IMPS</option>
										<option value="RTGS">RTGS</option>
										<option value="UPI">UPI</option>
										<option value="Cheque">Cheque</option>
										<option value="Cash">Cash</option>
									</select>
								</div>
							</div>
							<div class="rt-control">
								<label>${__("Reference")}</label>
								<input id="rt-cat-reference" type="text" class="input-sm">
							</div>
							<div class="rt-control">
								<label>${__("Narration")}</label>
								<textarea id="rt-cat-narration" class="input-sm" rows="2"></textarea>
							</div>
							<div class="rt-panel-footer rt-panel-footer-flat">
								<button class="btn btn-primary btn-sm" id="rt-cat-apply" type="button">${__("Add & Match")}</button>
							</div>
						</div>
					</div>

					<div class="rt-panel hidden" data-panel-body="split">
						<div class="rt-panel-head">
							<div>
								<div class="rt-title">${__("Split Transaction")}</div>
								<div class="rt-subtitle">${__("Allocate this bank line across multiple categories")}</div>
							</div>
							<button class="btn btn-default btn-sm" id="rt-add-split" type="button">${__("Add Row")}</button>
						</div>
						<div class="rt-splits">
							<div class="rt-split-line rt-split-line-head">
								<div>${__("Amount")}</div>
								<div>${__("Category")}</div>
								<div>${__("Party Type")}</div>
								<div>${__("Party / Account")}</div>
								<div></div>
							</div>
							<div id="rt-split-rows"></div>
							<div class="rt-split-summary">
								<span>${__("Allocated")}: <strong id="rt-split-allocated">0.00</strong></span>
								<span>${__("Remaining")}: <strong id="rt-split-remaining">0.00</strong></span>
							</div>
							<div class="rt-panel-footer rt-panel-footer-flat">
								<button class="btn btn-primary btn-sm" id="rt-apply-split" type="button">${__("Apply Split")}</button>
							</div>
						</div>
					</div>

					<div class="rt-panel hidden" data-panel-body="invoice">
						<div class="rt-panel-head">
							<div>
								<div class="rt-title">${__("Open Invoices")}</div>
								<div class="rt-subtitle">${__("Search unpaid sales and purchase invoices")}</div>
							</div>
							<input id="rt-invoice-search" type="search" class="input-sm" placeholder="${__("Invoice, party, remarks")}">
						</div>
						<div id="rt-invoices" class="rt-suggestions"></div>
					</div>
				</aside>
			</div>
		`);
	}

	cache_elements() {
		this.$company = this.wrapper.find("#rt-company");
		this.$bank_account = this.wrapper.find("#rt-bank-account");
		this.$from_date = this.wrapper.find("#rt-from-date");
		this.$to_date = this.wrapper.find("#rt-to-date");
		this.$status = this.wrapper.find("#rt-status");
		this.$date_sort = this.wrapper.find("#rt-date-sort");
		this.$search = this.wrapper.find("#rt-search");
		this.$statement_closing = this.wrapper.find("#rt-statement-closing");
		this.$transactions = this.wrapper.find("#rt-transactions");
		this.$context = this.wrapper.find("#rt-context");
		this.$suggestions = this.wrapper.find("#rt-suggestions");
		this.$suggestion_search = this.wrapper.find("#rt-suggestion-search");
		this.$invoice_search = this.wrapper.find("#rt-invoice-search");
		this.$invoices = this.wrapper.find("#rt-invoices");
		this.$diff = this.wrapper.find("#rt-diff");
		this.$party_type = this.wrapper.find("#rt-party-type");
		this.$party = this.wrapper.find("#rt-party");
		this.$account = this.wrapper.find("#rt-counterparty-account");
		this.$template = this.wrapper.find("#rt-journal-template");
		this.$entry_type = this.wrapper.find("#v-entry-type");
		this.$voucher_date = this.wrapper.find("#rt-voucher-date");
		this.$voucher_amount = this.wrapper.find("#rt-voucher-amount");
		this.$loan_principal = this.wrapper.find("#rt-loan-principal");
		this.$loan_interest = this.wrapper.find("#rt-loan-interest");
		this.$voucher_reference = this.wrapper.find("#rt-voucher-reference");
		this.$voucher_mode = this.wrapper.find("#rt-voucher-mode");
		this.$voucher_narration = this.wrapper.find("#rt-voucher-narration");
		this.$transfer_from_bank = this.wrapper.find("#rt-transfer-from-bank");
		this.$transfer_to_bank = this.wrapper.find("#rt-transfer-to-bank");
		this.$contra_debit = this.wrapper.find("#rt-contra-debit-account");
		this.$contra_credit = this.wrapper.find("#rt-contra-credit-account");
		this.$journal_accounts = this.wrapper.find("#rt-journal-accounts");
		this.$journal_debit_total = this.wrapper.find("#rt-journal-debit-total");
		this.$journal_credit_total = this.wrapper.find("#rt-journal-credit-total");
		this.$cat_suggestion = this.wrapper.find("#rt-cat-suggestion");
		this.$cat_kind = this.wrapper.find("#rt-cat-kind");
		this.$cat_amount = this.wrapper.find("#rt-cat-amount");
		this.$cat_party_type = this.wrapper.find("#rt-cat-party-type");
		this.$cat_party = this.wrapper.find("#rt-cat-party");
		this.$cat_account = this.wrapper.find("#rt-cat-account");
		this.$cat_date = this.wrapper.find("#rt-cat-date");
		this.$cat_mode = this.wrapper.find("#rt-cat-mode");
		this.$cat_reference = this.wrapper.find("#rt-cat-reference");
		this.$cat_narration = this.wrapper.find("#rt-cat-narration");
		this.$split_rows = this.wrapper.find("#rt-split-rows");
		this.$split_allocated = this.wrapper.find("#rt-split-allocated");
		this.$split_remaining = this.wrapper.find("#rt-split-remaining");
	}

	bind_events() {
		this.wrapper.off();
		this.wrapper.on("change", "#rt-company", () => this.on_company_change());
		this.wrapper.on("change", "#rt-bank-account", () => this.on_bank_account_change());
		this.wrapper.on("change", "#rt-from-date, #rt-to-date, #rt-status, #rt-date-sort", () => this.reset_and_fetch());
		this.wrapper.on("input", "#rt-search", this.debounce(() => this.reset_and_fetch(), 300));
		this.wrapper.on("input", "#rt-statement-closing", this.debounce(() => this.fetch_balance_summary(), 250));
		this.wrapper.on("click", "#rt-fetch", () => this.reset_and_fetch());
		this.wrapper.on("click", "#rt-prev", () => this.change_page(-1));
		this.wrapper.on("click", "#rt-next", () => this.change_page(1));
		this.wrapper.on("click", "#rt-auto-selected", () => this.auto_reconcile(true));
		this.wrapper.on("click", ".rt-transaction-row", (event) => this.on_transaction_click(event));
		this.wrapper.on("change", ".rt-row-check", (event) => this.on_row_check(event));
		this.wrapper.on("click", ".rt-tab", (event) => this.switch_panel($(event.currentTarget).data("panel")));
		this.wrapper.on("click", ".rt-action-suggestion", (event) => this.apply_action_suggestion($(event.currentTarget).data("action")));
		this.wrapper.on("input", "#rt-suggestion-search", this.debounce(() => this.fetch_suggestions(), 300));
		this.wrapper.on("change", ".rt-suggestion-check", (event) => this.on_suggestion_check(event));
		this.wrapper.on("click", "#rt-reconcile", () => this.reconcile_selected());
		this.wrapper.on("click", ".rt-voucher-type", (event) => this.set_voucher_type($(event.currentTarget).data("voucher")));
		this.wrapper.on("change", "#v-entry-type", () => this.on_entry_type_change());
		this.wrapper.on("change", "#rt-party-type", () => this.on_party_type_change());
		this.wrapper.on("click", "#rt-add-journal-row", () => this.add_journal_row());
		this.wrapper.on("click", "#rt-add-journal-multiple", () => this.add_multiple_journal_rows());
		this.wrapper.on("click", ".rt-remove-journal-row", (event) => this.remove_journal_row($(event.currentTarget).data("rowId")));
		this.wrapper.on("change", ".rt-journal-party-type", (event) => this.on_journal_party_type_change($(event.currentTarget).data("rowId")));
		this.wrapper.on("input", ".rt-journal-debit, .rt-journal-credit", () => this.update_journal_totals());
		this.wrapper.on("click", "#rt-create-voucher", () => this.create_voucher());
		this.wrapper.on("input", "#rt-invoice-search", this.debounce(() => this.fetch_invoices(), 300));
		this.wrapper.on("click", "#rt-rules", () => this.open_rules_dialog());
		this.wrapper.on("click", "#rt-auto-cat", () => this.open_auto_categorize_dialog());
		this.wrapper.on("click", "#rt-period", () => this.open_period_dialog());
		this.wrapper.on("click", "#rt-cat-apply", () => this.apply_category());
		this.wrapper.on("change", "#rt-cat-kind", () => this.on_cat_kind_change());
		this.wrapper.on("click", "#rt-cat-suggestion-apply", () => this.apply_cat_suggestion());
		this.wrapper.on("click", "#rt-add-split", () => this.add_split_row());
		this.wrapper.on("click", ".rt-remove-split", (event) => this.remove_split_row($(event.currentTarget).data("rowId")));
		this.wrapper.on("input", ".rt-split-amount", () => this.update_split_totals());
		this.wrapper.on("change", ".rt-split-kind", (event) => this.on_split_kind_change($(event.currentTarget).data("rowId")));
		this.wrapper.on("click", "#rt-apply-split", () => this.apply_split());
		this.wrapper.on("click", ".rt-unreconcile", (event) => {
			event.stopPropagation();
			this.unreconcile(
				$(event.currentTarget).data("doctype"),
				$(event.currentTarget).data("name"),
				$(event.currentTarget).data("cancel")
			);
		});
		$(document).off("keydown.bank_recon").on("keydown.bank_recon", (event) => this.on_keydown(event));
	}

	set_defaults() {
		this.$from_date.val(this.state.filters.from_date);
		this.$to_date.val(this.state.filters.to_date);
		this.$status.val(this.state.filters.status);
		this.$date_sort.val(this.state.filters.date_sort);
		this.$statement_closing.val(this.state.filters.statement_closing_balance);
		this.$voucher_date.val(this.state.filters.to_date);
	}

	load_companies() {
		frappe.call({
			method: "frappe.client.get_list",
			args: {
				doctype: "Company",
				fields: ["name"],
				order_by: "name asc",
				limit_page_length: 200
			},
			callback: (r) => {
				const companies = r.message || [];
				this.$company.empty();
				companies.forEach((company) => this.$company.append(`<option value="${this.esc(company.name)}">${this.esc(company.name)}</option>`));
				const company = this.state.filters.company || companies[0]?.name || "";
				this.$company.val(company);
				this.state.filters.company = company;
				this.load_bank_accounts();
			}
		});
	}

	load_bank_accounts() {
		const company = this.$company.val();
		this.$bank_account.html(`<option value="">${__("Select bank account")}</option>`);
		if (!company) return;
		frappe.call({
			method: "frappe.client.get_list",
			args: {
				doctype: "Bank Account",
				filters: { company, is_company_account: 1 },
				fields: ["name", "account"],
				order_by: "name asc",
				limit_page_length: 300
			},
			callback: (r) => {
				(r.message || []).forEach((account) => this.$bank_account.append(`<option value="${this.esc(account.name)}">${this.esc(account.name)}</option>`));
				this.populate_transfer_bank_accounts(r.message || []);
				if (this.state.filters.bank_account) {
					this.$bank_account.val(this.state.filters.bank_account);
				}
			}
		});
	}

	populate_transfer_bank_accounts(accounts) {
		const options = [`<option value="">${__("Select bank account")}</option>`]
			.concat((accounts || []).map((account) => `<option value="${this.esc(account.name)}">${this.esc(account.name)}</option>`))
			.join("");
		this.$transfer_from_bank.html(options);
		this.$transfer_to_bank.html(options);
		this.set_transfer_defaults();
	}

	on_company_change() {
		this.state.filters.company = this.$company.val();
		this.state.filters.bank_account = "";
		this.load_bank_accounts();
	}

	on_bank_account_change() {
		this.state.filters.bank_account = this.$bank_account.val();
		this.reset_and_fetch();
	}

	reset_and_fetch() {
		this.sync_filters();
		this.state.pagination.start = 0;
		this.fetch_transactions();
	}

	sync_filters() {
		this.state.filters = {
			company: this.$company.val(),
			bank_account: this.$bank_account.val(),
			from_date: this.$from_date.val(),
			to_date: this.$to_date.val(),
			status: this.$status.val(),
			date_sort: this.$date_sort.val(),
			search: this.$search.val(),
			statement_closing_balance: this.$statement_closing.val()
		};
	}

	refresh() {
		this.fetch_transactions();
		this.fetch_balance_summary();
		if (this.state.selected) {
			this.fetch_suggestions();
		}
	}

	fetch_transactions() {
		this.sync_filters();
		if (!this.state.filters.bank_account) {
			this.render_transactions_empty(__("Select a bank account to begin."));
			this.render_balance_summary({});
			return;
		}
		this.$transactions.html(this.skeleton_rows(8));
		frappe.call({
			method: "recon_tool.api.bank_recon.get_bank_transactions",
			args: {
				bank_account: this.state.filters.bank_account,
				from_date: this.state.filters.from_date,
				to_date: this.state.filters.to_date,
				status: this.state.filters.status,
				date_sort: this.state.filters.date_sort,
				search: this.state.filters.search,
				start: this.state.pagination.start,
				page_length: this.state.pagination.page_length
			},
			callback: (r) => {
				const data = r.message || {};
				this.state.transactions = data.transactions || [];
				this.sort_transactions_by_date();
				this.state.pagination.total = data.total || 0;
				this.render_table();
				this.render_summary(data);
				this.fetch_balance_summary();
			}

		});
	}

			sort_transactions_by_date() {
				const order = this.state.filters.date_sort;
				this.state.transactions.sort((a, b) => {
				const date_a = new Date(a.date);
				const date_b = new Date(b.date);
				return order === "asc" ? date_a - date_b : date_b - date_a;
				});
			}	
		

	fetch_balance_summary() {
		this.sync_filters();
		if (!this.state.filters.bank_account) {
			this.render_balance_summary({});
			return;
		}
		frappe.call({
			method: "recon_tool.api.bank_recon.get_balance_summary",
			args: {
				bank_account: this.state.filters.bank_account,
				from_date: this.state.filters.from_date,
				to_date: this.state.filters.to_date,
				statement_closing_balance: this.state.filters.statement_closing_balance
			},
			callback: (r) => this.render_balance_summary(r.message || {})
		});
	}

	render_balance_summary(data) {
		this.state.balances = Object.assign(this.state.balances, data || {});
		const statement = data.statement_closing_balance == null ? flt(this.$statement_closing.val()) : data.statement_closing_balance;
		const difference = data.difference == null && this.$statement_closing.val() !== ""
			? statement - flt(data.erp_closing_balance)
			: data.difference;
		this.wrapper.find("#rt-opening-balance").text(this.money(data.account_opening_balance || 0));
		this.wrapper.find("#rt-statement-balance").text(this.$statement_closing.val() === "" ? __("Enter balance") : this.money(statement));
		this.wrapper.find("#rt-erp-balance").text(this.money(data.erp_closing_balance || 0));
		const $difference = this.wrapper.find("#rt-balance-difference");
		$difference.text(difference == null ? __("Enter balance") : this.money(difference));
		$difference.toggleClass("rt-difference-ok", Math.abs(flt(difference)) < 0.005);
		$difference.toggleClass("rt-difference-alert", Math.abs(flt(difference)) >= 0.005);
	}

	render_summary(data) {
		this.wrapper.find("#rt-bank-total").text(this.money(data.bank_balance));
		this.wrapper.find("#rt-allocated-total").text(this.money(data.allocated_total));
		this.wrapper.find("#rt-unallocated-total").text(this.money(data.unallocated_total));
		this.wrapper.find("#rt-open-count").text(data.unmatched_count || 0);
	}

	render_table() {
		const total = this.state.pagination.total;
		const start = this.state.pagination.start;
		this.wrapper.find("#rt-count").text(__("{0} transactions, showing {1}-{2}", [
			total,
			total ? start + 1 : 0,
			Math.min(start + this.state.pagination.page_length, total)
		]));
		if (!this.state.transactions.length) {
			this.render_transactions_empty(__("No bank transactions match these filters."));
			return;
		}
		const rows = this.state.transactions.map((row) => this.transaction_row(row)).join("");
		this.$transactions.html(`
			<div class="rt-table-scroll">
				<table class="rt-transaction-table">
					<colgroup>
						<col class="rt-col-check">
						<col class="rt-col-date">
						<col class="rt-col-details">
						<col class="rt-col-reference">
						<col class="rt-col-amount">
						<col class="rt-col-status">
						<col class="rt-col-action">
					</colgroup>
					<thead>
						<tr>
							<th class="rt-check-cell"></th>
							<th>${__("Date")}</th>
							<th>${__("Details")}</th>
							<th>${__("Reference")}</th>
							<th class="rt-align-right">${__("Amount")}</th>
							<th>${__("Status")}</th>
							<th>${__("Action")}</th>
						</tr>
					</thead>
					<tbody>${rows}</tbody>
				</table>
			</div>
		`);
	}

	render_transactions() {
		this.render_table();
	}

	render_transactions_empty(message) {
		this.$transactions.html(`<div class="rt-empty">${this.esc(message)}</div>`);
		this.wrapper.find("#rt-count").text(__("No transactions loaded"));
	}

	transaction_row(row) {
		const active = this.state.selected?.name === row.name ? "active" : "";
		const checked = this.state.selected_rows.has(row.name) ? "checked" : "";
		const direction = row.direction === "Receive" ? "credit" : "debit";
		const status = row.is_matched ? __("Reconciled") : __("Open");
		const action = row.is_matched ? __("View") : __("Match");
		return `
			<tr class="rt-transaction-row ${active}" data-name="${this.esc(row.name)}" tabindex="0">
				<td class="rt-check-cell">
					<input type="checkbox" class="rt-row-check" data-name="${this.esc(row.name)}" ${checked}>
				</td>
				<td class="rt-date-cell">${this.esc(row.date || "")}</td>
				<td class="rt-details-cell">
					<div class="rt-main">
						<strong title="${this.esc(row.description || row.name)}">${this.esc(row.description || row.name)}</strong>
						<span title="${this.esc(row.bank_party_name || row.transaction_type || row.name)}">${this.esc(row.bank_party_name || row.transaction_type || row.name)}</span>
					</div>
				</td>
				<td class="rt-reference-cell" title="${this.esc(row.reference_number || row.transaction_id || "-")}">${this.esc(row.reference_number || row.transaction_id || "-")}</td>
				<td class="rt-amount-cell"><span class="rt-amount ${direction}">${this.money(row.amount)}</span></td>
				<td class="rt-status-cell"><span class="rt-chip ${row.is_matched ? "rt-chip-green" : "rt-chip-amber"}">${status}</span></td>
				<td class="rt-action-cell"><button class="btn btn-xs btn-default rt-row-action" type="button">${action}</button></td>
			</tr>
		`;
	}

	on_transaction_click(event) {
		if ($(event.target).is("input")) return;
		const name = $(event.currentTarget).data("name");
		const row = this.state.transactions.find((item) => item.name === name);
		if (!row) return;
		this.state.selected = row;
		this.state.selected_suggestions.clear();
		this.highlight_selected_row();
		this.render_context();
		this.render_voucher_defaults();
		this.fetch_suggestions();
		this.fetch_invoices();
		this.fetch_category_suggestion();
		this.fetch_transaction_links();
		this.reset_split_rows();
	}

	on_row_check(event) {
		event.stopPropagation();
		const name = $(event.currentTarget).data("name");
		if ($(event.currentTarget).is(":checked")) {
			this.state.selected_rows.add(name);
		} else {
			this.state.selected_rows.delete(name);
		}
	}

	render_empty_context() {
		this.$context.html(`
			<div class="rt-context-empty">
				<div class="rt-title">${__("Select a transaction")}</div>
				<p>${__("Choose a bank line to see suggested ERP matches, create vouchers, match invoices, and reconcile from one panel.")}</p>
			</div>
		`);
		this.$suggestions.html(`<div class="rt-empty">${__("Suggestions appear after selecting a transaction.")}</div>`);
		this.$invoices.html(`<div class="rt-empty">${__("Open invoices appear after selecting a transaction.")}</div>`);
		this.state.cat_suggestion = null;
		if (this.$cat_suggestion) this.$cat_suggestion.empty();
	}

	render_context() {
		const row = this.state.selected;
		const actions = row.detected_actions || [];
		const action_badges = actions.map((action) => `
			<button class="rt-action-suggestion ${this.action_class(action.action)}" data-action="${this.esc(action.action)}" type="button">
				${this.esc(action.label || action.action)}
				<span>${cint(action.score)}%</span>
			</button>
		`).join("");
		this.$context.html(`
			<div class="rt-context-top">
				<div>
					<div class="rt-kicker">${row.direction === "Receive" ? __("Money In") : __("Money Out")}</div>
					<div class="rt-context-amount">${this.money(row.amount)}</div>
				</div>
				<span class="rt-chip ${row.is_matched ? "rt-chip-green" : "rt-chip-amber"}">${row.is_matched ? __("Reconciled") : __("Open")}</span>
			</div>
			<div class="rt-context-detail">
				<div><span>${__("Date")}</span><strong>${this.esc(row.date || "")}</strong></div>
				<div><span>${__("Reference")}</span><strong>${this.esc(row.reference_number || row.transaction_id || "-")}</strong></div>
			</div>
			${action_badges ? `<div class="rt-action-suggestions">${action_badges}</div>` : ""}
			<p title="${this.esc(row.description || "")}">${this.esc(row.description || __("No narration"))}</p>
			${row.is_matched ? `<div class="rt-matched-links" id="rt-links"><div class="rt-empty">${__("Loading matched vouchers...")}</div></div>` : ""}
		`);
	}

	fetch_suggestions() {
		if (!this.state.selected) return;
		this.$suggestions.html(this.skeleton_rows(5));
		frappe.call({
			method: "recon_tool.api.bank_recon.get_reconciliation_suggestions",
			args: {
				bank_transaction: this.state.selected.name,
				search: this.$suggestion_search.val(),
				page_length: 60
			},
			callback: (r) => {
				this.state.suggestions = r.message?.suggestions || [];
				this.render_suggestions(this.state.suggestions, this.$suggestions);
			}
		});
	}

	render_suggestions(rows, $target) {
		if (!rows.length) {
			$target.html(`<div class="rt-empty">${__("No matches found. Try search or create a voucher.")}</div>`);
			this.update_difference();
			return;
		}
		const groups = ["Payment Entry", "Sales Invoice", "Purchase Invoice", "Journal Entry", "Expense Claim"];
		const html = groups.map((doctype) => {
			const group_rows = rows.filter((row) => row.doctype === doctype);
			if (!group_rows.length) return "";
			return `
				<div class="rt-suggestion-group">
					<div class="rt-group-head"><strong>${__(doctype)}</strong><span>${group_rows.length}</span></div>
					${group_rows.map((row) => this.suggestion_row(row)).join("")}
				</div>
			`;
		}).join("");
		$target.html(html);
		this.update_difference();
	}

	suggestion_row(row) {
		const key = `${row.doctype}|${row.name}`;
		const checked = this.state.selected_suggestions.has(key) ? "checked" : "";
		const confidence = cint(row.score) >= 86 ? "high" : cint(row.score) >= 65 ? "medium" : "low";
		return `
			<label class="rt-suggestion">
				<input type="checkbox" class="rt-suggestion-check" data-key="${this.esc(key)}" ${checked}>
				<div class="rt-suggestion-main">
					<strong>${this.esc(row.name)}</strong>
					<span>${this.esc(row.party_name || row.party || row.reference || row.remarks || "")}</span>
					<small>${this.esc(row.comment || "")}</small>
				</div>
				<div class="rt-suggestion-side">
					<strong>${this.money(row.amount)}</strong>
					<span class="rt-score ${confidence}">${cint(row.score)}%</span>
				</div>
				<div class="rt-suggestion-action">
					<span class="rt-type-badge">${this.esc(row.doctype || "")}</span>
				</div>
			</label>
		`;
	}

	on_suggestion_check(event) {
		const key = $(event.currentTarget).data("key");
		if ($(event.currentTarget).is(":checked")) {
			this.state.selected_suggestions.add(key);
		} else {
			this.state.selected_suggestions.delete(key);
		}
		this.update_difference();
	}

	apply_action_suggestion(action) {
		const map = {
			"Internal Transfer": "Payment Entry",
			"Contra Entry": "Journal Entry",
			"Customer Receipt": "Payment Entry",
			"Supplier Payment": "Payment Entry"
		};
		const voucher = map[action] || "Payment Entry";
		this.switch_panel("voucher");
		this.set_voucher_type(voucher);
		if (action === "Internal Transfer") {
			this.$entry_type.val("Internal Transfer");
			this.render_dynamic_controls();
		}
		if (action === "Contra Entry") {
			this.$entry_type.val("Contra Entry");
			this.render_dynamic_controls();
		}
		if (action === "Supplier Payment") {
			this.$party_type.val("Supplier");
			this.render_party_control();
		}
	}

	action_class(action) {
		if (action === "Internal Transfer") return "internal";
		if (action === "Contra Entry") return "contra";
		if (action === "Customer Receipt") return "receipt";
		return "payment";
	}

	update_difference() {
		const txn_amount = flt(this.state.selected?.amount || 0);
		let selected_total = 0;
		this.state.selected_suggestions.forEach((key) => {
			const [doctype, name] = key.split("|");
			const row = this.state.suggestions.find((item) => item.doctype === doctype && item.name === name);
			if (row) selected_total += Math.abs(flt(row.amount));
		});
		this.$diff.text(this.money(Math.abs(txn_amount - selected_total)));
	}

	reconcile_selected() {
		if (!this.state.selected) {
			frappe.show_alert({ message: __("Select a transaction first."), indicator: "orange" });
			return;
		}
		const vouchers = Array.from(this.state.selected_suggestions).map((key) => {
			const [doctype, name] = key.split("|");
			return { doctype, name };
		});
		if (!vouchers.length) {
			frappe.show_alert({ message: __("Select one or more ERP entries."), indicator: "orange" });
			return;
		}
		frappe.call({
			method: "recon_tool.api.bank_recon.reconcile_transaction",
			args: {
				bank_transaction: this.state.selected.name,
				vouchers: JSON.stringify(vouchers)
			},
			freeze: true,
			freeze_message: __("Reconciling..."),
			callback: () => {
				frappe.show_alert({ message: __("Transaction reconciled."), indicator: "green" });
				this.state.selected_suggestions.clear();
				this.fetch_transactions();
			}
		});
	}

	set_voucher_type(type) {
		this.state.voucher_type = type;
		this.wrapper.find(".rt-voucher-type").removeClass("active");
		this.wrapper.find(`.rt-voucher-type[data-voucher="${type}"]`).addClass("active");
		this.update_entry_type_options();
		this.render_dynamic_controls();
	}

	render_dynamic_controls() {
		const voucher_type = this.state.voucher_type;
		const entry_type = this.$entry_type.val();
		const uses_internal_transfer = voucher_type === "Payment Entry" && entry_type === "Internal Transfer";
		const uses_journal_grid = voucher_type === "Journal Entry";
		const uses_party = ["Payment Entry", "Sales Invoice", "Purchase Invoice"].includes(voucher_type) && !uses_internal_transfer;
		const uses_account = uses_internal_transfer;
		const uses_template = voucher_type === "Journal Entry" || voucher_type === "Loan";
		this.wrapper.find(".rt-party-row").toggleClass("hidden", !uses_party);
		this.wrapper.find(".rt-account-row").toggleClass("hidden", !uses_account);
		this.wrapper.find(".rt-template-row").toggleClass("hidden", !uses_template);
		this.wrapper.find(".rt-journal-section").toggleClass("hidden", !uses_journal_grid);
		this.wrapper.find(".rt-loan-row").toggleClass("hidden", voucher_type !== "Loan");
		this.wrapper.find(".rt-transfer-row").addClass("hidden");
		this.wrapper.find(".rt-contra-row").addClass("hidden");
		this.wrapper.find(".rt-mode-field").toggleClass("hidden", voucher_type !== "Payment Entry");
		const default_party = voucher_type === "Purchase Invoice" ? "Supplier" : "Customer";
		if (uses_party && this.$party_type.val() !== default_party && voucher_type !== "Payment Entry") {
			this.$party_type.val(default_party);
			this.state.party_type = default_party;
		}
		if (uses_party) {
			this.render_party_control();
		}
		if (uses_account) {
			this.render_account_control();
		}
		if (uses_template) {
			this.render_template_control();
		}
		if (uses_journal_grid) {
			this.ensure_journal_rows();
			this.render_journal_grid();
		}
		this.update_voucher_button_label();
	}

	update_voucher_button_label() {
		let label = __("Create & Reconcile");
		if (this.state.voucher_type === "Payment Entry" && this.$entry_type.val() === "Internal Transfer") {
			label = __("Create Transfer & Reconcile");
		} else if (this.state.voucher_type === "Journal Entry" && this.$entry_type.val() === "Contra Entry") {
			label = __("Create Contra & Reconcile");
		} else if (this.state.voucher_type === "Journal Entry") {
			label = __("Create Journal & Reconcile");
		} else if (this.state.voucher_type === "Loan") {
			label = __("Create Loan & Reconcile");
		}
		this.wrapper.find("#rt-create-voucher").text(label);
	}

	update_entry_type_options() {
		const voucher_type = this.state.voucher_type;
		let options = [];
		if (voucher_type === "Payment Entry") {
			options = ["Receive", "Pay", "Internal Transfer"];
		} else if (voucher_type === "Journal Entry") {
			options = [
				"Journal Entry",
				"Bank Entry",
				"Cash Entry",
				"Credit Card Entry",
				"Debit Note",
				"Credit Note",
				"Contra Entry",
				"Write Off Entry",
				"Opening Entry",
				"Depreciation Entry",
				"Exchange Rate Revaluation",
				"Deferred Revenue",
				"Deferred Expense"
			];
		} else if (voucher_type === "Loan") {
			options = ["Journal Entry"];
		}
		this.$entry_type.empty();
		options.forEach((option) => {
			this.$entry_type.append(`<option value="${this.esc(option)}">${this.esc(__(option))}</option>`);
		});
		if (voucher_type === "Payment Entry" && this.state.selected?.direction === "Pay") {
			this.$entry_type.val("Pay");
		}
		if (!options.length) {
			this.wrapper.find(".rt-entry-type-row").addClass("hidden");
		} else {
			this.wrapper.find(".rt-entry-type-row").removeClass("hidden");
		}
	}

	on_entry_type_change() {
		this.render_dynamic_controls();
	}

	on_party_type_change() {
		this.state.party_type = this.$party_type.val();
		this.render_party_control();
	}

	render_party_control() {
		if (this.party_control) {
			this.party_control.$wrapper.remove();
			this.party_control = null;
		}
		const party_type = this.$party_type.val();
		this.$party.empty();
		if (!party_type) return;
		this.party_control = new frappe.ui.form.ControlLink({
			parent: this.$party.get(0),
			df: {
				fieldtype: "Link",
				fieldname: "rt_party",
				label: __("Party"),
				options: party_type,
				placeholder: __("Select {0}", [__(party_type)]),
				get_query: () => ({
					query: "recon_tool.api.bank_recon.fetch_parties",
					filters: { party_type }
				})
			},
			render_input: true
		});
	}

	render_account_control() {
		if (this.account_control) {
			this.account_control.$wrapper.remove();
			this.account_control = null;
		}
		this.$account.empty();
		this.account_control = new frappe.ui.form.ControlLink({
			parent: this.$account.get(0),
			df: {
				fieldtype: "Link",
				fieldname: "rt_counterparty_account",
				label: __("Counterparty Account"),
				options: "Account",
				placeholder: __("Select counterparty account"),
				get_query: () => ({
					filters: {
						company: this.$company.val(),
						is_group: 0
					}
				})
			},
			render_input: true
		});
	}

	render_template_control() {
		if (this.template_control) {
			this.template_control.$wrapper.remove();
			this.template_control = null;
		}
		this.$template.empty();
		this.template_control = new frappe.ui.form.ControlLink({
			parent: this.$template.get(0),
			df: {
				fieldtype: "Link",
				fieldname: "rt_journal_template",
				label: __("From Template"),
				options: "Journal Entry Template",
				placeholder: __("Select template"),
				get_query: () => ({
					filters: {
						company: this.$company.val()
					}
				}),
				change: () => this.apply_journal_template()
			},
			render_input: true
		});
	}

	ensure_journal_rows() {
		if (this.state.journal_rows.length) return;
		const row = this.state.selected;
		const amount = flt(this.$voucher_amount.val() || row?.amount || 0);
		const bank_gl = row?.bank_gl_account || "";
		const bank_is_debit = row?.direction === "Receive";
		this.state.journal_rows = [];
		this.add_journal_row({
			account: bank_gl,
			debit: bank_is_debit ? amount : 0,
			credit: bank_is_debit ? 0 : amount
		}, false);
		this.add_journal_row({
			debit: bank_is_debit ? 0 : amount,
			credit: bank_is_debit ? amount : 0
		}, false);
	}

	add_journal_row(values = {}, render = true) {
		if (render) {
			this.state.journal_rows = this.collect_journal_rows();
		}
		this.state.journal_row_index += 1;
		this.state.journal_rows.push(Object.assign({
			id: `jr-${this.state.journal_row_index}`,
			account: "",
			party_type: "",
			party: "",
			debit: 0,
			credit: 0
		}, values));
		if (render) {
			this.render_journal_grid();
		}
	}

	add_multiple_journal_rows() {
		this.state.journal_rows = this.collect_journal_rows();
		for (let i = 0; i < 3; i += 1) {
			this.add_journal_row({}, false);
		}
		this.render_journal_grid();
	}

	remove_journal_row(row_id) {
		this.state.journal_rows = this.collect_journal_rows().filter((row) => row.id !== row_id);
		this.render_journal_grid();
	}

	render_journal_grid() {
		this.destroy_journal_controls();
		const rows = this.state.journal_rows.length ? this.state.journal_rows : [];
		this.$journal_accounts.html(rows.map((row, index) => this.journal_row_html(row, index)).join(""));
		rows.forEach((row) => {
			this.render_journal_account_control(row);
			this.render_journal_party_control(row);
		});
		this.update_journal_totals();
	}

	journal_row_html(row, index) {
		return `
			<tr class="rt-journal-row" data-row-id="${this.esc(row.id)}">
				<td class="rt-journal-no">${index + 1}</td>
				<td><div id="rt-journal-account-${this.esc(row.id)}"></div></td>
				<td>
					<select class="input-sm rt-journal-party-type" data-row-id="${this.esc(row.id)}">
						<option value=""></option>
						<option value="Customer" ${row.party_type === "Customer" ? "selected" : ""}>${__("Customer")}</option>
						<option value="Supplier" ${row.party_type === "Supplier" ? "selected" : ""}>${__("Supplier")}</option>
						<option value="Employee" ${row.party_type === "Employee" ? "selected" : ""}>${__("Employee")}</option>
						<option value="Shareholder" ${row.party_type === "Shareholder" ? "selected" : ""}>${__("Shareholder")}</option>
					</select>
				</td>
				<td><div id="rt-journal-party-${this.esc(row.id)}"></div></td>
				<td><input class="input-sm rt-journal-debit text-right" data-row-id="${this.esc(row.id)}" type="number" step="0.01" value="${flt(row.debit) || ""}"></td>
				<td><input class="input-sm rt-journal-credit text-right" data-row-id="${this.esc(row.id)}" type="number" step="0.01" value="${flt(row.credit) || ""}"></td>
				<td><button class="btn btn-xs btn-default rt-remove-journal-row" data-row-id="${this.esc(row.id)}" type="button" title="${__("Remove")}">&times;</button></td>
			</tr>
		`;
	}

	render_journal_account_control(row) {
    const parent = this.wrapper.find(`#rt-journal-account-${row.id}`).get(0);
    if (!parent) return;
    const control = new frappe.ui.form.ControlLink({
        parent,
        df: {
            fieldtype: "Link",
            fieldname: `rt_journal_account_${row.id}`,
            label: __("Account"),
            options: "Account",
            placeholder: __("Select account"),
            onchange: () => this.on_journal_account_change(row.id),   // ← NEW
            get_query: () => ({
                filters: {
                    company: this.$company.val(),
                    is_group: 0
                }
            })
        },
        render_input: true
    });
    control.set_value(row.account || "");
    this.journal_account_controls[row.id] = control;
}

// entirely new function, absent in Document 5:
render_journal_account_control(row) {
		const parent = this.wrapper.find(`#rt-journal-account-${row.id}`).get(0);
		if (!parent) return;
		const control = new frappe.ui.form.ControlLink({
			parent,
			df: {
				fieldtype: "Link",
				fieldname: `rt_journal_account_${row.id}`,
				label: __("Account"),
				options: "Account",
				placeholder: __("Select account"),
				get_query: () => ({
					filters: {
						company: this.$company.val(),
						is_group: 0
					}
				})
			},
			render_input: true
		});
		control.set_value(row.account || "");
		this.journal_account_controls[row.id] = control;
	}
	render_journal_party_control(row) {
		const parent = this.wrapper.find(`#rt-journal-party-${row.id}`).get(0);
		if (!parent) return;
		const party_type = this.wrapper.find(`.rt-journal-party-type[data-row-id="${row.id}"]`).val();
		const control = new frappe.ui.form.ControlLink({
			parent,
			df: {
				fieldtype: "Link",
				fieldname: `rt_journal_party_${row.id}`,
				label: __("Party"),
				options: party_type || "Customer",
				placeholder: party_type ? __("Select {0}", [__(party_type)]) : __("Select party"),
				read_only: !party_type,
				get_query: () => ({
					query: "recon_tool.api.bank_recon.fetch_parties",
					filters: { party_type }
				})
			},
			render_input: true
		});
		control.set_value(party_type ? row.party || "" : "");
		this.journal_party_controls[row.id] = control;
	}

	destroy_journal_controls() {
		Object.values(this.journal_account_controls).forEach((control) => control?.$wrapper?.remove());
		Object.values(this.journal_party_controls).forEach((control) => control?.$wrapper?.remove());
		this.journal_account_controls = {};
		this.journal_party_controls = {};
	}

	on_journal_party_type_change(row_id) {
		this.state.journal_rows = this.collect_journal_rows();
		const row = this.state.journal_rows.find((item) => item.id === row_id);
		if (row) {
			row.party = "";
		}
		this.render_journal_grid();
	}

	collect_journal_rows() {
		return this.state.journal_rows.map((row) => {
			const $row = this.wrapper.find(`.rt-journal-row[data-row-id="${row.id}"]`);
			return {
				id: row.id,
				account: this.journal_account_controls[row.id]?.get_value() || row.account || "",
				party_type: $row.find(".rt-journal-party-type").val() || "",
				party: this.journal_party_controls[row.id]?.get_value() || "",
				debit: flt($row.find(".rt-journal-debit").val()),
				credit: flt($row.find(".rt-journal-credit").val())
			};
		});
	}

	update_journal_totals() {
		const rows = this.collect_journal_rows();
		const debit = rows.reduce((total, row) => total + flt(row.debit), 0);
		const credit = rows.reduce((total, row) => total + flt(row.credit), 0);
		this.$journal_debit_total.text(this.money(debit));
		this.$journal_credit_total.text(this.money(credit));
		this.$journal_debit_total.toggleClass("rt-total-mismatch", flt(debit, 2) !== flt(credit, 2));
		this.$journal_credit_total.toggleClass("rt-total-mismatch", flt(debit, 2) !== flt(credit, 2));
	}

	apply_journal_template() {
		if (this.state.voucher_type !== "Journal Entry" || !this.template_control) return;
		const template = this.template_control.get_value();
		if (!template) return;
		frappe.call({
			method: "frappe.client.get",
			args: {
				doctype: "Journal Entry Template",
				name: template
			},
			callback: (r) => {
				const template_doc = r.message || {};
				const rows = (template_doc.accounts || []).filter((account) => account.account);
				if (!rows.length) return;
				const amount = flt(this.$voucher_amount.val() || this.state.selected?.amount || 0);
				const bank_gl = this.state.selected?.bank_gl_account || "";
				const bank_is_debit = this.state.selected?.direction === "Receive";
				const counterparty_account = rows.find((account) => account.account !== bank_gl)?.account;
				this.state.journal_rows = [];
				rows.forEach((account) => {
					const is_bank = account.account === bank_gl;
					const is_counterparty = account.account === counterparty_account;
					this.add_journal_row({
						account: account.account,
						party_type: account.party_type || "",
						party: account.party || "",
						debit: is_bank && bank_is_debit ? amount : (is_counterparty && !bank_is_debit ? amount : 0),
						credit: is_bank && !bank_is_debit ? amount : (is_counterparty && bank_is_debit ? amount : 0)
					}, false);
				});
				this.render_journal_grid();
			}
		});
	}

	render_contra_controls() {
		if (this.contra_debit_control) {
			this.contra_debit_control.$wrapper.remove();
			this.contra_debit_control = null;
		}
		if (this.contra_credit_control) {
			this.contra_credit_control.$wrapper.remove();
			this.contra_credit_control = null;
		}
		this.$contra_debit.empty();
		this.$contra_credit.empty();
		const query = () => ({
			filters: {
				company: this.$company.val(),
				is_group: 0
			}
		});
		this.contra_debit_control = new frappe.ui.form.ControlLink({
			parent: this.$contra_debit.get(0),
			df: {
				fieldtype: "Link",
				fieldname: "rt_contra_debit_account",
				label: __("Debit Account"),
				options: "Account",
				placeholder: __("Select debit account"),
				get_query: query
			},
			render_input: true
		});
		this.contra_credit_control = new frappe.ui.form.ControlLink({
			parent: this.$contra_credit.get(0),
			df: {
				fieldtype: "Link",
				fieldname: "rt_contra_credit_account",
				label: __("Credit Account"),
				options: "Account",
				placeholder: __("Select credit account"),
				get_query: query
			},
			render_input: true
		});
	}

	set_transfer_defaults() {
		const row = this.state.selected;
		const bank_account = this.$bank_account.val();
		if (!row || !bank_account || !this.$transfer_from_bank.length) return;
		if (row.direction === "Pay") {
			this.$transfer_from_bank.val(bank_account);
			if (this.$transfer_to_bank.val() === bank_account) {
				this.$transfer_to_bank.val("");
			}
		} else {
			this.$transfer_to_bank.val(bank_account);
			if (this.$transfer_from_bank.val() === bank_account) {
				this.$transfer_from_bank.val("");
			}
		}
	}

	set_contra_defaults() {
		const row = this.state.selected;
		if (!row || !this.contra_debit_control || !this.contra_credit_control) return;
		const bank_gl = row.bank_gl_account || "";
		if (!bank_gl) return;
		if (row.direction === "Receive") {
			this.contra_debit_control.set_value(bank_gl);
		} else {
			this.contra_credit_control.set_value(bank_gl);
		}
	}

	render_voucher_defaults() {
		const row = this.state.selected;
		if (!row) return;
		this.$voucher_date.val(row.date);
		this.$voucher_amount.val(row.amount);
		this.$loan_principal.val("");
		this.$loan_interest.val("");
		this.$voucher_reference.val(row.reference_number || row.transaction_id || "");
		this.$voucher_narration.val(row.description || "");
		if (row.direction === "Pay") {
			this.$party_type.val("Supplier");
		} else {
			this.$party_type.val("Customer");
		}
		this.state.journal_rows = [];
		this.update_entry_type_options();
		this.render_dynamic_controls();
	}

	create_voucher() {
		if (!this.state.selected) {
			frappe.show_alert({ message: __("Select a transaction first."), indicator: "orange" });
			return;
		}
		const voucher_type = this.state.voucher_type;
		const entry_type = this.$entry_type.val();
		const party = this.party_control ? this.party_control.get_value() : "";
		const account = this.account_control ? this.account_control.get_value() : "";
		const journal_template = this.template_control ? this.template_control.get_value() : "";
		const journal_accounts = voucher_type === "Journal Entry" ? this.collect_journal_rows() : [];
		const needs_party = ["Payment Entry", "Sales Invoice", "Purchase Invoice"].includes(voucher_type) && entry_type !== "Internal Transfer";
		if (needs_party && !party) {
			frappe.show_alert({ message: __("Select a party."), indicator: "orange" });
			return;
		}
		if (voucher_type === "Loan" && !journal_template) {
			frappe.show_alert({ message: __("Select a template."), indicator: "orange" });
			return;
		}
		if (entry_type === "Internal Transfer" && !account) {
			frappe.show_alert({ message: __("Select a counterparty account."), indicator: "orange" });
			return;
		}
		if (voucher_type === "Journal Entry" && !this.validate_journal_accounts(journal_accounts)) {
			return;
		}
		frappe.call({
			method: "recon_tool.api.bank_recon.create_voucher",
			args: {
				voucher_type,
				entry_type,
				bank_account: this.$bank_account.val(),
				amount: this.$voucher_amount.val(),
				date: this.$voucher_date.val(),
				party_type: this.$party_type.val(),
				party,
				mode: this.$voucher_mode.val(),
				narration: this.$voucher_narration.val(),
				reference_number: this.$voucher_reference.val(),
				counterparty_account: account,
				journal_template,
				journal_accounts: JSON.stringify(journal_accounts),
				principal_amount: this.$loan_principal.val(),
				interest_amount: this.$loan_interest.val(),
				bank_transaction: this.state.selected.name
			},
			freeze: true,
			freeze_message: __("Creating voucher..."),
			callback: (r) => {
				frappe.show_alert({ message: __("{0} created and reconciled.", [r.message?.name || __("Voucher")]), indicator: "green" });
				this.fetch_transactions();
			}
		});
	}

	validate_journal_accounts(rows) {
		const usable = rows.filter((row) => row.account || flt(row.debit) || flt(row.credit));
		if (usable.length < 2) {
			frappe.show_alert({ message: __("Add at least two accounting rows."), indicator: "orange" });
			return false;
		}
		if (usable.some((row) => !row.account)) {
			frappe.show_alert({ message: __("Select an account in every accounting row."), indicator: "orange" });
			return false;
		}
		if (usable.some((row) => flt(row.debit) && flt(row.credit))) {
			frappe.show_alert({ message: __("A row cannot have both Debit and Credit."), indicator: "orange" });
			return false;
		}
		const debit = usable.reduce((total, row) => total + flt(row.debit), 0);
		const credit = usable.reduce((total, row) => total + flt(row.credit), 0);
		if (flt(debit, 2) !== flt(credit, 2) || debit <= 0) {
			frappe.show_alert({ message: __("Debit and Credit totals must match."), indicator: "orange" });
			return false;
		}
		return true;
	}

	create_internal_transfer() {
		const from_bank = this.$transfer_from_bank.val();
		const to_bank = this.$transfer_to_bank.val();
		if (!from_bank || !to_bank) {
			frappe.show_alert({ message: __("Select both From and To Bank Account."), indicator: "orange" });
			return;
		}
		if (from_bank === to_bank) {
			frappe.show_alert({ message: __("From and To Bank Account cannot be the same."), indicator: "orange" });
			return;
		}
		frappe.call({
			method: "recon_tool.api.bank_recon.create_internal_transfer",
			args: {
				bank_transaction: this.state.selected.name,
				from_bank_account: from_bank,
				to_bank_account: to_bank,
				amount: this.$voucher_amount.val(),
				date: this.$voucher_date.val(),
				reference_number: this.$voucher_reference.val(),
				mode: this.$voucher_mode.val(),
				remarks: this.$voucher_narration.val()
			},
			freeze: true,
			freeze_message: __("Creating internal transfer..."),
			callback: (r) => {
				frappe.show_alert({ message: __("Internal Transfer {0} created and reconciled.", [r.message?.name]), indicator: "green" });
				this.fetch_transactions();
				this.switch_panel("suggestions");
			}
		});
	}

	create_contra_entry() {
		const debit_account = this.contra_debit_control ? this.contra_debit_control.get_value() : "";
		const credit_account = this.contra_credit_control ? this.contra_credit_control.get_value() : "";
		if (!debit_account || !credit_account) {
			frappe.show_alert({ message: __("Select both Debit and Credit Account."), indicator: "orange" });
			return;
		}
		if (debit_account === credit_account) {
			frappe.show_alert({ message: __("Debit and Credit Account cannot be the same."), indicator: "orange" });
			return;
		}
		frappe.call({
			method: "recon_tool.api.bank_recon.create_contra_entry",
			args: {
				bank_transaction: this.state.selected.name,
				debit_account,
				credit_account,
				amount: this.$voucher_amount.val(),
				date: this.$voucher_date.val(),
				reference_number: this.$voucher_reference.val(),
				remark: this.$voucher_narration.val()
			},
			freeze: true,
			freeze_message: __("Creating contra entry..."),
			callback: (r) => {
				frappe.show_alert({ message: __("Contra Entry {0} created and reconciled.", [r.message?.name]), indicator: "green" });
				this.fetch_transactions();
				this.switch_panel("suggestions");
			}
		});
	}

	fetch_invoices() {
		if (!this.state.selected) return;
		this.$invoices.html(this.skeleton_rows(4));
		frappe.call({
			method: "recon_tool.api.bank_recon.fetch_open_invoices",
			args: {
				company: this.$company.val(),
				search: this.$invoice_search.val(),
				page_length: 40
			},
			callback: (r) => {
				const invoices = r.message?.invoices || [];
				const invoice_rows = invoices.map((row) => Object.assign({ score: 0, comment: __("open invoice") }, row));
				const existing = new Set(this.state.suggestions.map((row) => `${row.doctype}|${row.name}`));
				invoice_rows.forEach((row) => {
					if (!existing.has(`${row.doctype}|${row.name}`)) {
						this.state.suggestions.push(row);
					}
				});
				this.render_suggestions(invoice_rows, this.$invoices);
			}
		});
	}

	auto_reconcile(only_selected) {
		const names = only_selected ? Array.from(this.state.selected_rows) : null;
		if (only_selected && !names.length) {
			frappe.show_alert({ message: __("Select rows first."), indicator: "orange" });
			return;
		}
		this.sync_filters();
		if (!this.state.filters.bank_account) {
			frappe.show_alert({ message: __("Select a bank account first."), indicator: "orange" });
			return;
		}
		frappe.call({
			method: "recon_tool.api.bank_recon.auto_reconcile",
			args: {
				bank_account: this.state.filters.bank_account,
				from_date: this.state.filters.from_date,
				to_date: this.state.filters.to_date,
				threshold: 86,
				transaction_names: names ? JSON.stringify(names) : null
			},
			freeze: true,
			freeze_message: __("Running auto reconciliation..."),
			callback: (r) => {
				const data = r.message || {};
				frappe.show_alert({
					message: __("{0} matched. {1} queued for review.", [data.matched_count || 0, (data.review_queue || []).length]),
					indicator: data.matched_count ? "green" : "blue"
				});
				this.fetch_transactions();
			}
		});
	}



	auto_internal_transfers() {
		this.sync_filters();
		if (!this.state.filters.bank_account) {
			frappe.show_alert({ message: __("Select a bank account first."), indicator: "orange" });
			return;
		}
		frappe.call({
			method: "recon_tool.api.bank_recon.auto_reconcile_internal_transfer",
			args: {
				bank_account: this.state.filters.bank_account,
				from_date: this.state.filters.from_date,
				to_date: this.state.filters.to_date,
				threshold: 88
			},
			freeze: true,
			freeze_message: __("Matching internal transfers..."),
			callback: (r) => {
				const data = r.message || {};
				frappe.show_alert({
					message: __("{0} internal transfers matched. {1} need review.", [
						data.matched_count || 0,
						(data.review_queue || []).length
					]),
					indicator: data.matched_count ? "green" : "blue"
				});
				this.fetch_transactions();
			}
		});
	}

	// ------------------------------------------------------------------
	// Categorize (Zoho-style quick add)
	// ------------------------------------------------------------------

	fetch_category_suggestion() {
		if (!this.state.selected) {
			this.$cat_suggestion.empty();
			this.state.cat_suggestion = null;
			return;
		}
		this.$cat_suggestion.html(`<div class="rt-cat-suggestion rt-cat-loading"><span>${__("Checking rules and history...")}</span></div>`);
		frappe.call({
			method: "recon_tool.api.categorize.suggest_category",
			args: { bank_transaction: this.state.selected.name },
			callback: (r) => {
				this.state.cat_suggestion = r.message || null;
				this.render_cat_suggestion();
				this.prefill_category();
			}
		});
	}

	suggestion_text(suggestion) {
		const parts = [];
		if (suggestion.party) parts.push(`${suggestion.party_type || ""} ${suggestion.party}`.trim());
		if (suggestion.account) parts.push(suggestion.account);
		if (suggestion.mode) parts.push(suggestion.mode);
		return parts.join(" · ");
	}

	render_cat_suggestion() {
		const data = this.state.cat_suggestion;
		const suggestion = data?.suggestion;
		if (!suggestion) {
			this.$cat_suggestion.empty();
			return;
		}
		const source = data.source === "rule" ? __("Bank Rule") : data.source === "history" ? __("From History") : __("Default");
		this.$cat_suggestion.html(`
			<div class="rt-cat-suggestion">
				<div class="rt-cat-suggestion-info">
					<span class="rt-chip rt-chip-soft">${this.esc(source)}</span>
					<strong>${this.esc(suggestion.label || __("Suggested"))}</strong>
					<span>${this.esc(this.suggestion_text(suggestion))}</span>
				</div>
				<button class="btn btn-xs btn-primary" id="rt-cat-suggestion-apply" type="button">${__("Apply")}</button>
			</div>
		`);
	}

	prefill_category() {
		const row = this.state.selected;
		if (!row) return;
		this.$cat_amount.val(row.amount);
		this.$cat_date.val(row.date);
		this.$cat_reference.val(row.reference_number || row.transaction_id || "");
		this.$cat_narration.val(row.description || "");
		const suggestion = this.state.cat_suggestion?.suggestion;
		let kind = row.direction === "Receive" ? "receipt" : "payment";
		if (suggestion?.kind) kind = suggestion.kind;
		this.$cat_kind.val(kind);
		this.on_cat_kind_change();
		if (suggestion?.party_type) this.$cat_party_type.val(suggestion.party_type);
		this.render_cat_controls();
		if (suggestion?.party && this.cat_party_control) this.cat_party_control.set_value(suggestion.party);
		if (suggestion?.account && this.cat_account_control) this.cat_account_control.set_value(suggestion.account);
		if (suggestion?.mode) this.$cat_mode.val(suggestion.mode);
		if (suggestion?.narration) this.$cat_narration.val(suggestion.narration);
	}

	on_cat_kind_change() {
		const kind = this.$cat_kind.val();
		const uses_party = ["payment", "receipt"].includes(kind);
		this.wrapper.find(".rt-cat-party-row").toggleClass("hidden", !uses_party);
		this.wrapper.find(".rt-cat-account-row").toggleClass("hidden", uses_party);
		this.wrapper.find(".rt-cat-mode-field").toggleClass("hidden", kind === "transfer");
		if (!uses_party) {
			this.$cat_party_type.val(kind === "transfer" ? "Supplier" : this.$cat_party_type.val());
		}
		this.render_cat_controls();
	}

	render_cat_controls() {
		const kind = this.$cat_kind.val();
		const uses_party = ["payment", "receipt"].includes(kind);
		if (this.cat_party_control) {
			this.cat_party_control.$wrapper.remove();
			this.cat_party_control = null;
		}
		if (this.cat_account_control) {
			this.cat_account_control.$wrapper.remove();
			this.cat_account_control = null;
		}
		this.$cat_party.empty();
		this.$cat_account.empty();
		if (uses_party) {
			const party_type = this.$cat_party_type.val();
			this.cat_party_control = new frappe.ui.form.ControlLink({
				parent: this.$cat_party.get(0),
				df: {
					fieldtype: "Link",
					fieldname: "rt_cat_party",
					label: __("Party"),
					options: party_type,
					placeholder: __("Select {0}", [__(party_type)]),
					get_query: () => ({
						query: "recon_tool.api.bank_recon.fetch_parties",
						filters: { party_type }
					})
				},
				render_input: true
			});
		} else {
			this.cat_account_control = new frappe.ui.form.ControlLink({
				parent: this.$cat_account.get(0),
				df: {
					fieldtype: "Link",
					fieldname: "rt_cat_account",
					label: __("Account"),
					options: "Account",
					placeholder: __("Select account"),
					get_query: () => ({
						filters: {
							company: this.$company.val(),
							is_group: 0
						}
					})
				},
				render_input: true
			});
		}
	}

	cat_payload_from_form() {
		const kind = this.$cat_kind.val();
		const uses_party = ["payment", "receipt"].includes(kind);
		return {
			kind,
			amount: this.$cat_amount.val(),
			date: this.$cat_date.val(),
			mode: this.$cat_mode.val() || null,
			narration: this.$cat_narration.val(),
			reference_number: this.$cat_reference.val(),
			party_type: uses_party ? this.$cat_party_type.val() : null,
			party: uses_party && this.cat_party_control ? this.cat_party_control.get_value() : null,
			account: !uses_party && this.cat_account_control ? this.cat_account_control.get_value() : null
		};
	}

	apply_cat_suggestion() {
		const data = this.state.cat_suggestion;
		if (!data?.suggestion || !this.state.selected) return;
		let payload;
		if (data.payload) {
			payload = Object.assign({}, data.payload, {
				amount: this.$cat_amount.val() || data.payload.amount,
				date: this.$cat_date.val() || data.payload.date
			});
		} else {
			payload = this.cat_payload_from_form();
			const sug = data.suggestion;
			payload.party_type = sug.party_type || payload.party_type;
			payload.party = sug.party || null;
			payload.account = sug.account || null;
			payload.mode = sug.mode || payload.mode;
			payload.narration = sug.narration || payload.narration;
			if (sug.kind) payload.kind = sug.kind;
		}
		this.submit_category(payload);
	}

	apply_category() {
		if (!this.state.selected) {
			frappe.show_alert({ message: __("Select a transaction first."), indicator: "orange" });
			return;
		}
		const payload = this.cat_payload_from_form();
		const uses_party = ["payment", "receipt"].includes(payload.kind);
		if (uses_party && !payload.party) {
			frappe.show_alert({ message: __("Select a party."), indicator: "orange" });
			return;
		}
		if (!uses_party && !payload.account) {
			frappe.show_alert({ message: __("Select an account."), indicator: "orange" });
			return;
		}
		this.submit_category(payload);
	}

	submit_category(payload) {
		if (!this.state.selected) return;
		frappe.call({
			method: "recon_tool.api.categorize.categorize_transaction",
			args: {
				bank_transaction: this.state.selected.name,
				payload: JSON.stringify(payload)
			},
			freeze: true,
			freeze_message: __("Categorizing..."),
			callback: (r) => {
				const voucher = r.message?.result?.name;
				frappe.show_alert({
					message: voucher ? __("{0} created and matched.", [voucher]) : __("Transaction categorized."),
					indicator: "green"
				});
				this.fetch_transactions();
				this.fetch_balance_summary();
			}
		});
	}

	// ------------------------------------------------------------------
	// Matched vouchers / unreconcile
	// ------------------------------------------------------------------

	fetch_transaction_links() {
		const row = this.state.selected;
		if (!row?.is_matched || !this.wrapper.find("#rt-links").length) return;
		frappe.call({
			method: "recon_tool.api.categorize.get_transaction_links",
			args: { bank_transaction: row.name },
			callback: (r) => {
				const links = r.message?.links || [];
				const $target = this.wrapper.find("#rt-links");
				if (!$target.length) return;
				if (!links.length) {
					$target.html(`<div class="rt-empty">${__("No linked vouchers found.")}</div>`);
					return;
				}
				$target.html(`
					<div class="rt-links-title">${__("Matched Vouchers")}</div>
					${links.map((link) => `
						<div class="rt-link-row">
							<span class="rt-type-badge">${this.esc(link.payment_document)}</span>
							<a class="rt-link-name" href="/app/${this.esc(frappe.router.slug(link.payment_document))}/${this.esc(link.payment_entry)}">${this.esc(link.payment_entry)}</a>
							<span class="rt-link-amount">${this.money(link.allocated_amount)}</span>
							<button class="btn btn-xs btn-default rt-unreconcile" type="button"
								data-doctype="${this.esc(link.payment_document)}"
								data-name="${this.esc(link.payment_entry)}"
								data-cancel="0">${__("Unmatch")}</button>
						</div>
					`).join("")}
				`);
			}
		});
	}

	unreconcile(doctype, name, cancel_voucher) {
		if (!this.state.selected) return;
		frappe.confirm(
			__("Unmatch {0} from this bank transaction? The voucher itself stays in ERPNext.", [name]),
			() => {
				frappe.call({
					method: "recon_tool.api.categorize.unreconcile_transaction",
					args: {
						bank_transaction: this.state.selected.name,
						payment_doctype: doctype,
						payment_name: name,
						cancel_voucher: cint(cancel_voucher) ? 1 : 0
					},
					freeze: true,
					freeze_message: __("Unmatching..."),
					callback: () => {
						frappe.show_alert({ message: __("Voucher unlinked."), indicator: "green" });
						this.state.selected = null;
						this.state.selected_suggestions.clear();
						this.render_empty_context();
						this.fetch_transactions();
						this.fetch_balance_summary();
					}
				});
			}
		);
	}

	// ------------------------------------------------------------------
	// Split transaction
	// ------------------------------------------------------------------

	reset_split_rows() {
		this.state.split_rows = [];
		this.state.split_row_index = 0;
		this.split_link_controls = {};
		const row = this.state.selected;
		if (row) {
			this.add_split_row({
				amount: flt(row.unallocated_amount ?? row.amount),
				kind: row.direction === "Receive" ? "receipt" : "payment"
			}, false);
		}
		this.render_split_rows();
	}

	add_split_row(values = {}, render = true) {
		if (render) {
			this.state.split_rows = this.collect_split_rows();
		}
		this.state.split_row_index += 1;
		this.state.split_rows.push(Object.assign({
			id: `sp-${this.state.split_row_index}`,
			amount: "",
			kind: "payment",
			party_type: "Supplier",
			link_value: ""
		}, values));
		if (render) {
			this.render_split_rows();
		}
	}

	remove_split_row(row_id) {
		this.state.split_rows = this.collect_split_rows().filter((row) => row.id !== row_id);
		this.render_split_rows();
	}

	render_split_rows() {
		this.destroy_split_controls();
		const rows = this.state.split_rows;
		this.$split_rows.html(rows.map((row) => this.split_row_html(row)).join(""));
		rows.forEach((row) => this.render_split_link_control(row));
		this.update_split_totals();
	}

	split_row_html(row) {
		const is_journal = row.kind === "journal";
		return `
			<div class="rt-split-line" data-row-id="${this.esc(row.id)}">
				<input class="input-sm rt-split-amount text-right" data-row-id="${this.esc(row.id)}" type="number" step="0.01" value="${flt(row.amount) || row.amount || ""}">
				<select class="input-sm rt-split-kind" data-row-id="${this.esc(row.id)}">
					<option value="payment" ${row.kind === "payment" ? "selected" : ""}>${__("Expense")}</option>
					<option value="receipt" ${row.kind === "receipt" ? "selected" : ""}>${__("Income")}</option>
					<option value="journal" ${is_journal ? "selected" : ""}>${__("Journal")}</option>
				</select>
				<select class="input-sm rt-split-party-type" data-row-id="${this.esc(row.id)}" ${is_journal ? "disabled" : ""}>
					<option value="Customer" ${row.party_type === "Customer" ? "selected" : ""}>${__("Customer")}</option>
					<option value="Supplier" ${row.party_type === "Supplier" ? "selected" : ""}>${__("Supplier")}</option>
					<option value="Employee" ${row.party_type === "Employee" ? "selected" : ""}>${__("Employee")}</option>
				</select>
				<div id="rt-split-link-${this.esc(row.id)}"></div>
				<button class="btn btn-xs btn-default rt-remove-split" data-row-id="${this.esc(row.id)}" type="button" title="${__("Remove")}">&times;</button>
			</div>
		`;
	}

	render_split_link_control(row) {
		const parent = this.wrapper.find(`#rt-split-link-${row.id}`).get(0);
		if (!parent) return;
		const is_journal = row.kind === "journal";
		const control = new frappe.ui.form.ControlLink({
			parent,
			df: {
				fieldtype: "Link",
				fieldname: `rt_split_link_${row.id}`,
				label: is_journal ? __("Account") : __("Party"),
				options: is_journal ? "Account" : (row.party_type || "Supplier"),
				placeholder: is_journal ? __("Select account") : __("Select party"),
				read_only: false,
				get_query: is_journal
					? () => ({ filters: { company: this.$company.val(), is_group: 0 } })
					: () => ({
						query: "recon_tool.api.bank_recon.fetch_parties",
						filters: { party_type: row.party_type || "Supplier" }
					})
			},
			render_input: true
		});
		control.set_value(row.link_value || "");
		this.split_link_controls[row.id] = control;
	}

	destroy_split_controls() {
		Object.values(this.split_link_controls).forEach((control) => control?.$wrapper?.remove());
		this.split_link_controls = {};
	}

	on_split_kind_change(row_id) {
		this.state.split_rows = this.collect_split_rows();
		const row = this.state.split_rows.find((item) => item.id === row_id);
		if (row) {
			row.link_value = "";
			if (row.kind === "journal") row.party_type = "Supplier";
		}
		this.render_split_rows();
	}

	collect_split_rows() {
		return this.state.split_rows.map((row) => {
			const $row = this.wrapper.find(`.rt-split-line[data-row-id="${row.id}"]`);
			return {
				id: row.id,
				amount: flt($row.find(".rt-split-amount").val()),
				kind: $row.find(".rt-split-kind").val() || row.kind,
				party_type: $row.find(".rt-split-party-type").val() || row.party_type,
				link_value: this.split_link_controls[row.id]?.get_value() || ""
			};
		});
	}

	update_split_totals() {
		const rows = this.collect_split_rows();
		const allocated = rows.reduce((total, row) => total + flt(row.amount), 0);
		const target = flt(this.state.selected?.unallocated_amount ?? this.state.selected?.amount ?? 0);
		const remaining = target - allocated;
		this.$split_allocated.text(this.money(allocated));
		this.$split_remaining.text(this.money(remaining));
		this.$split_remaining.toggleClass("rt-total-mismatch", Math.abs(remaining) > 0.005);
	}

	apply_split() {
		const row = this.state.selected;
		if (!row) {
			frappe.show_alert({ message: __("Select a transaction first."), indicator: "orange" });
			return;
		}
		const rows = this.collect_split_rows().filter((item) => flt(item.amount) || item.link_value);
		if (!rows.length) {
			frappe.show_alert({ message: __("Add at least one split row."), indicator: "orange" });
			return;
		}
		const splits = rows.map((item) => {
			const split = {
				amount: item.amount,
				kind: item.kind,
				date: row.date,
				reference_number: row.reference_number || row.transaction_id
			};
			if (item.kind === "journal") {
				split.account = item.link_value;
			} else {
				split.party_type = item.party_type;
				split.party = item.link_value;
			}
			return split;
		});
		const total = splits.reduce((sum, item) => sum + flt(item.amount), 0);
		const target = flt(row.unallocated_amount ?? row.amount);
		if (Math.abs(total - target) > 0.005) {
			frappe.show_alert({ message: __("Split total must equal the unallocated amount."), indicator: "orange" });
			return;
		}
		frappe.call({
			method: "recon_tool.api.categorize.execute_split",
			args: {
				bank_transaction: row.name,
				splits: JSON.stringify(splits)
			},
			freeze: true,
			freeze_message: __("Applying split..."),
			callback: (r) => {
				frappe.show_alert({ message: __("Transaction split and reconciled."), indicator: "green" });
				this.reset_split_rows();
				this.fetch_transactions();
			}
		});
	}

	// ------------------------------------------------------------------
	// Bank Rules manager
	// ------------------------------------------------------------------

	open_rules_dialog() {
		if (!this.$company.val()) {
			frappe.show_alert({ message: __("Select a company first."), indicator: "orange" });
			return;
		}
		const dialog = new frappe.ui.Dialog({
			title: __("Bank Rules"),
			size: "extra-large",
			fields: [{ fieldtype: "HTML", fieldname: "rules_list" }],
			primary_action_label: __("New Rule"),
			primary_action: () => this.open_rule_form(null, dialog)
		});
		dialog.show();
		this.render_rules_list(dialog);
	}

	render_rules_list(dialog) {
		const $wrapper = dialog.fields_dict.rules_list.$wrapper;
		$wrapper.html(`<div class="rt-empty">${__("Loading rules...")}</div>`);
		frappe.call({
			method: "frappe.client.get_list",
			args: {
				doctype: "Bank Recon Rule",
				filters: { company: this.$company.val() },
				fields: ["name", "rule_name", "priority", "is_active", "match_type", "match_text", "direction", "action_type", "party", "account"],
				order_by: "priority asc, modified asc",
				limit_page_length: 200
			},
			callback: (r) => {
				const rules = r.message || [];
				if (!rules.length) {
					$wrapper.html(`<div class="rt-empty">${__("No rules yet. Create one to auto-categorize bank narrations.")}</div>`);
					return;
				}
				$wrapper.html(`
					<table class="rt-rules-table">
						<thead>
							<tr>
								<th>${__("Priority")}</th>
								<th>${__("Rule")}</th>
								<th>${__("Match")}</th>
								<th>${__("Direction")}</th>
								<th>${__("Action")}</th>
								<th>${__("Party / Account")}</th>
								<th>${__("Active")}</th>
								<th></th>
							</tr>
						</thead>
						<tbody>
							${rules.map((rule) => `
								<tr>
									<td>${cint(rule.priority)}</td>
									<td><strong>${this.esc(rule.rule_name)}</strong><br><small>${this.esc(rule.name)}</small></td>
									<td>${this.esc(rule.match_type)}: "${this.esc(rule.match_text)}"</td>
									<td>${this.esc(rule.direction)}</td>
									<td>${this.esc(rule.action_type)}</td>
									<td>${this.esc(rule.party || rule.account || "-")}</td>
									<td>${cint(rule.is_active) ? __("Yes") : __("No")}</td>
									<td class="rt-rules-actions">
										<button class="btn btn-xs btn-default rt-rule-edit" data-name="${this.esc(rule.name)}" type="button">${__("Edit")}</button>
										<button class="btn btn-xs btn-default rt-rule-delete" data-name="${this.esc(rule.name)}" type="button">${__("Delete")}</button>
									</td>
								</tr>
							`).join("")}
						</tbody>
					</table>
				`);
				$wrapper.find(".rt-rule-edit").on("click", (event) => {
					const name = $(event.currentTarget).data("name");
					this.open_rule_form(name, dialog);
				});
				$wrapper.find(".rt-rule-delete").on("click", (event) => {
					const name = $(event.currentTarget).data("name");
					frappe.confirm(__("Delete rule {0}?", [name]), () => {
						frappe.call({
							method: "frappe.client.delete",
							args: { doctype: "Bank Recon Rule", name },
							callback: () => {
								frappe.show_alert({ message: __("Rule deleted."), indicator: "green" });
								this.render_rules_list(dialog);
							}
						});
					});
				});
			}
		});
	}

	open_rule_form(name, parent_dialog) {
		const is_new = !name;
		const dialog = new frappe.ui.Dialog({
			title: is_new ? __("New Bank Rule") : __("Edit Bank Rule"),
			size: "large",
			fields: [
				{ fieldname: "rule_name", fieldtype: "Data", label: __("Rule Name"), reqd: 1 },
				{ fieldname: "company", fieldtype: "Link", label: __("Company"), options: "Company", default: this.$company.val(), reqd: 1, read_only: 1 },
				{ fieldname: "col_break_1", fieldtype: "Column Break" },
				{ fieldname: "priority", fieldtype: "Int", label: __("Priority"), default: 100, description: __("Lower number runs first") },
				{ fieldname: "is_active", fieldtype: "Check", label: __("Is Active"), default: 1 },
				{ fieldname: "section_match", fieldtype: "Section Break", label: __("Match") },
				{
					fieldname: "match_type", fieldtype: "Select", label: __("Match Type"), reqd: 1,
					options: "Contains\nStarts With\nExact",
					default: "Contains"
				},
				{ fieldname: "match_text", fieldtype: "Data", label: __("Match Text"), reqd: 1, description: __("Narration text to match (case-insensitive)") },
				{
					fieldname: "direction", fieldtype: "Select", label: __("Direction"), reqd: 1,
					options: "Any\nMoney In\nMoney Out",
					default: "Any"
				},
				{ fieldname: "section_action", fieldtype: "Section Break", label: __("Action") },
				{
					fieldname: "action_type", fieldtype: "Select", label: __("Action Type"), reqd: 1,
					options: "Payment Entry\nJournal Entry\nInternal Transfer",
					default: "Payment Entry"
				},
				{
					fieldname: "party_type", fieldtype: "Select", label: __("Party Type"),
					options: "\nCustomer\nSupplier\nEmployee",
					depends_on: "eval:doc.action_type=='Payment Entry'"
				},
				{
					fieldname: "party", fieldtype: "Dynamic Link", label: __("Party"), options: "party_type",
					depends_on: "eval:doc.action_type=='Payment Entry'"
				},
				{
					fieldname: "account", fieldtype: "Link", label: __("Account"), options: "Account",
					get_query: () => ({ filters: { company: this.$company.val(), is_group: 0 } }),
					depends_on: "eval:['Journal Entry','Internal Transfer'].includes(doc.action_type)"
				},
				{ fieldname: "mode_of_payment", fieldtype: "Link", label: __("Mode of Payment"), options: "Mode of Payment", depends_on: "eval:doc.action_type=='Payment Entry'" },
				{ fieldname: "narration", fieldtype: "Small Text", label: __("Voucher Narration") },
				{ fieldname: "description", fieldtype: "Small Text", label: __("Description") }
			],
			primary_action_label: is_new ? __("Create") : __("Save"),
			primary_action: (values) => {
				const payload = {
					rule_name: values.rule_name,
					company: values.company,
					priority: values.priority,
					is_active: values.is_active ? 1 : 0,
					match_type: values.match_type,
					match_text: values.match_text,
					direction: values.direction,
					action_type: values.action_type,
					party_type: values.party_type || null,
					party: values.party || null,
					account: values.account || null,
					mode_of_payment: values.mode_of_payment || null,
					narration: values.narration || null,
					description: values.description || null
				};
				if (!is_new) payload.name = name;
				frappe.call({
					method: "recon_tool.api.categorize.save_bank_rule",
					args: { doc: JSON.stringify(payload) },
					callback: () => {
						frappe.show_alert({ message: is_new ? __("Rule created.") : __("Rule saved."), indicator: "green" });
						dialog.hide();
						this.render_rules_list(parent_dialog);
					}
				});
			}
		});
		if (is_new) {
			dialog.show();
		} else {
			frappe.call({
				method: "frappe.client.get",
				args: { doctype: "Bank Recon Rule", name },
				callback: (r) => {
					const doc = r.message || {};
					dialog.set_values(doc);
					dialog.show();
				}
			});
		}
	}

	// ------------------------------------------------------------------
	// Auto categorize (batch rules)
	// ------------------------------------------------------------------

	open_auto_categorize_dialog() {
		this.sync_filters();
		if (!this.state.filters.bank_account) {
			frappe.show_alert({ message: __("Select a bank account first."), indicator: "orange" });
			return;
		}
		const dialog = new frappe.ui.Dialog({
			title: __("Auto Categorize"),
			size: "large",
			fields: [{ fieldtype: "HTML", fieldname: "proposals" }],
			primary_action_label: __("Apply Selected"),
			primary_action: () => this.apply_auto_categorize(dialog)
		});
		dialog.show();
		dialog.fields_dict.proposals.$wrapper.html(`<div class="rt-empty">${__("Scanning bank rules...")}</div>`);
		frappe.call({
			method: "recon_tool.api.categorize.apply_bank_rules",
			args: {
				bank_account: this.state.filters.bank_account,
				from_date: this.state.filters.from_date,
				to_date: this.state.filters.to_date,
				auto_apply: 0
			},
			callback: (r) => {
				const data = r.message || {};
				const proposals = (data.proposals || []).filter((p) => p.rule);
				dialog.proposals_data = proposals;
				const $wrapper = dialog.fields_dict.proposals.$wrapper;
				if (!proposals.length) {
					$wrapper.html(`<div class="rt-empty">${__("No bank rules matched the unmatched transactions in this range.")}</div>`);
					return;
				}
				$wrapper.html(`
					<div class="rt-auto-summary">
						<span>${__("{0} rule matches found", [proposals.length])}</span>
					</div>
					<div class="rt-proposals">
						${proposals.map((p, idx) => `
							<label class="rt-proposal">
								<input type="checkbox" class="rt-proposal-check" data-idx="${idx}" checked>
								<div class="rt-proposal-main">
									<strong>${this.esc(p.bank_transaction)}</strong>
									<span>${this.esc(p.date)} · ${this.money(p.amount)} · ${this.esc(p.description || "")}</span>
									<small>${this.esc(p.rule_name)} → ${this.esc(p.action_type)}</small>
								</div>
							</label>
						`).join("")}
					</div>
				`);
			}
		});
	}

	apply_auto_categorize(dialog) {
		const proposals = dialog.proposals_data || [];
		const $wrapper = dialog.fields_dict.proposals.$wrapper;
		const names = [];
		$wrapper.find(".rt-proposal-check:checked").each((_, el) => {
			names.push(proposals[$(el).data("idx")].bank_transaction);
		});
		if (!names.length) {
			frappe.show_alert({ message: __("Select at least one proposal."), indicator: "orange" });
			return;
		}
		frappe.call({
			method: "recon_tool.api.categorize.apply_bank_rules",
			args: {
				bank_account: this.state.filters.bank_account,
				from_date: this.state.filters.from_date,
				to_date: this.state.filters.to_date,
				auto_apply: 1,
				transaction_names: JSON.stringify(names)
			},
			freeze: true,
			freeze_message: __("Applying rules..."),
			callback: (r) => {
				const data = r.message || {};
				frappe.show_alert({
					message: __("{0} categorized. {1} errors.", [data.applied_count || 0, (data.errors || []).length]),
					indicator: (data.errors || []).length ? "orange" : "green"
				});
				dialog.hide();
				this.fetch_transactions();
				this.fetch_balance_summary();
			}
		});
	}

	// ------------------------------------------------------------------
	// Reconciliation period
	// ------------------------------------------------------------------

	open_period_dialog() {
		this.sync_filters();
		const dialog = new frappe.ui.Dialog({
			title: __("Reconcile Period"),
			size: "large",
			fields: [
				{ fieldname: "from_date", fieldtype: "Date", label: __("From Date"), default: this.state.filters.from_date, reqd: 1 },
				{ fieldname: "to_date", fieldtype: "Date", label: __("To Date"), default: this.state.filters.to_date, reqd: 1 },
				{ fieldname: "statement_closing_balance", fieldtype: "Currency", label: __("Statement Closing Balance") },
				{ fieldname: "remarks", fieldtype: "Small Text", label: __("Remarks") },
				{ fieldname: "summary", fieldtype: "HTML" },
				{ fieldname: "periods", fieldtype: "HTML", label: __("Saved Periods") }
			],
			primary_action_label: __("Mark Reconciled"),
			primary_action: (values) => this.mark_period(values, dialog)
		});
		dialog.show();
		this.render_period_summary(dialog);
	}

	render_period_summary(dialog) {
		const get_val = (field) => dialog.fields_dict[field]?.get_value() || "";
		const from_date = get_val("from_date") || this.state.filters.from_date;
		const to_date = get_val("to_date") || this.state.filters.to_date;
		const statement_balance = get_val("statement_closing_balance");
		const bank_account = this.state.filters.bank_account;
		const $summary = dialog.fields_dict.summary.$wrapper;
		const $periods = dialog.fields_dict.periods.$wrapper;
		if (!bank_account) {
			$summary.html(`<div class="rt-empty">${__("Select a bank account first.")}</div>`);
			return;
		}
		$summary.html(`<div class="rt-empty">${__("Loading...")}</div>`);
		frappe.call({
			method: "recon_tool.api.bank_recon.get_balance_summary",
			args: {
				bank_account,
				from_date,
				to_date,
				statement_closing_balance: statement_balance
			},
			callback: (r) => {
				const data = r.message || {};
				$summary.html(`
					<div class="rt-period-summary">
						<div><span>${__("ERP Closing")}</span><strong>${this.money(data.erp_closing_balance)}</strong></div>
						<div><span>${__("Statement Closing")}</span><strong>${statement_balance === "" ? __("-") : this.money(statement_balance)}</strong></div>
						<div><span>${__("Difference")}</span><strong class="${Math.abs(flt(data.difference)) < 0.005 ? "rt-difference-ok" : "rt-difference-alert"}">${data.difference == null ? __("-") : this.money(data.difference)}</strong></div>
					</div>
				`);
			}
		});
		frappe.call({
			method: "recon_tool.api.bank_recon.get_bank_transactions",
			args: {
				bank_account,
				from_date,
				to_date,
				status: "unmatched",
				page_length: 1
			},
			callback: (r) => {
				const data = r.message || {};
				$summary.append(`
					<div class="rt-period-unmatched">
						${cint(data.unmatched_count) ? `<span class="rt-chip rt-chip-amber">${cint(data.unmatched_count)} ${__("unmatched")}</span>` : `<span class="rt-chip rt-chip-green">${__("All matched")}</span>`}
					</div>
				`);
			}
		});
		frappe.call({
			method: "recon_tool.api.categorize.get_recon_periods",
			args: { bank_account },
			callback: (r) => {
				const periods = r.message?.periods || [];
				if (!periods.length) {
					$periods.html("");
					return;
				}
				$periods.html(`
					<table class="rt-rules-table">
						<thead>
							<tr>
								<th>${__("Period")}</th>
								<th>${__("Statement")}</th>
								<th>${__("ERP")}</th>
								<th>${__("Diff")}</th>
								<th>${__("Unmatched")}</th>
								<th>${__("Status")}</th>
							</tr>
						</thead>
						<tbody>
							${periods.map((p) => `
								<tr>
									<td>${this.esc(p.period_start)} → ${this.esc(p.period_end)}</td>
									<td>${p.statement_closing_balance == null ? "-" : this.money(p.statement_closing_balance)}</td>
									<td>${this.money(p.erp_closing_balance)}</td>
									<td>${p.difference == null ? "-" : this.money(p.difference)}</td>
									<td>${cint(p.unmatched_count)}</td>
									<td><span class="rt-chip ${p.status === "Reconciled" ? "rt-chip-green" : "rt-chip-amber"}">${this.esc(p.status)}</span></td>
								</tr>
							`).join("")}
						</tbody>
					</table>
				`);
			}
		});
	}

	mark_period(values, dialog) {
		if (!this.state.filters.bank_account) {
			frappe.show_alert({ message: __("Select a bank account first."), indicator: "orange" });
			return;
		}
		frappe.call({
			method: "recon_tool.api.bank_recon.get_bank_transactions",
			args: {
				bank_account: this.state.filters.bank_account,
				from_date: values.from_date,
				to_date: values.to_date,
				status: "unmatched",
				page_length: 1
			},
			callback: (r) => {
				const unmatched = cint((r.message || {}).unmatched_count);
				if (unmatched > 0) {
					frappe.confirm(
						__("{0} unmatched transactions remain in this period. Mark as reconciled anyway?", [unmatched]),
						() => this.save_period(values, dialog, 1)
					);
					return;
				}
				this.save_period(values, dialog, 0);
			}
		});
	}

	save_period(values, dialog, force) {
		frappe.call({
			method: "recon_tool.api.categorize.mark_recon_period",
			args: {
				bank_account: this.state.filters.bank_account,
				from_date: values.from_date,
				to_date: values.to_date,
				statement_closing_balance: values.statement_closing_balance,
				remarks: values.remarks,
				force
			},
			freeze: true,
			freeze_message: __("Saving period..."),
			callback: (r) => {
				frappe.show_alert({ message: __("Period {0} saved.", [r.message?.period]), indicator: "green" });
				dialog.hide();
				this.fetch_transactions();
			}
		});
	}

	switch_panel(panel) {
		this.state.active_panel = panel;
		this.wrapper.find(".rt-tab").removeClass("active");
		this.wrapper.find(`.rt-tab[data-panel="${panel}"]`).addClass("active");
		this.wrapper.find("[data-panel-body]").addClass("hidden");
		this.wrapper.find(`[data-panel-body="${panel}"]`).removeClass("hidden");
	}

	change_page(direction) {
		const next = this.state.pagination.start + direction * this.state.pagination.page_length;
		if (next < 0 || next >= this.state.pagination.total) return;
		this.state.pagination.start = next;
		this.fetch_transactions();
	}

	on_keydown(event) {
		if ($(event.target).is("input, textarea, select")) return;
		if (event.key === "ArrowDown") {
			event.preventDefault();
			this.move_selection(1);
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			this.move_selection(-1);
		} else if (event.key.toLowerCase() === "r") {
			event.preventDefault();
			this.reconcile_selected();
		} else if (event.key.toLowerCase() === "a") {
			event.preventDefault();
			this.auto_reconcile(false);
		} else if (event.key >= "1" && event.key <= "5") {
			const panels = ["suggestions", "categorize", "voucher", "invoice", "split"];
			this.switch_panel(panels[cint(event.key) - 1]);
		}
	}

	move_selection(delta) {
		if (!this.state.transactions.length) return;
		const current = this.state.selected ? this.state.transactions.findIndex((row) => row.name === this.state.selected.name) : -1;
		const next = Math.max(0, Math.min(this.state.transactions.length - 1, current + delta));
		this.state.selected = this.state.transactions[next];
		this.state.selected_suggestions.clear();
		this.render_table();
		this.render_context();
		this.render_voucher_defaults();
		this.fetch_suggestions();
		this.fetch_category_suggestion();
		this.fetch_transaction_links();
		this.reset_split_rows();
	}

	highlight_selected_row() {
		this.wrapper.find(".rt-transaction-row").removeClass("active");
		if (this.state.selected?.name) {
			this.wrapper
				.find(".rt-transaction-row")
				.filter((_, row) => $(row).data("name") === this.state.selected.name)
				.addClass("active");
		}
	}

	skeleton_rows(count) {
		return Array.from({ length: count }).map(() => `<div class="rt-skeleton"></div>`).join("");
	}

	money(value) {
		return format_currency(flt(value), frappe.defaults.get_default("currency") || undefined);
	}

	esc(value) {
		return frappe.utils.escape_html(value == null ? "" : String(value));
	}

	debounce(fn, wait) {
		let timeout;
		return (...args) => {
			clearTimeout(timeout);
			timeout = setTimeout(() => fn.apply(this, args), wait);
		};
	}
};
