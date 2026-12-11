# Copyright (c) 2026, Millenio Ventures LLP and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document
from frappe.utils import getdate


class BankReconPeriod(Document):
	def validate(self):
		if getdate(self.period_start) > getdate(self.period_end):
			frappe.throw("Period Start cannot be after Period End")

		overlap = frappe.db.sql(
			"""
			SELECT name FROM `tabBank Recon Period`
			WHERE bank_account = %(bank_account)s
				AND name != %(name)s
				AND period_start <= %(period_end)s
				AND period_end >= %(period_start)s
			LIMIT 1
			""",
			{
				"bank_account": self.bank_account,
				"name": self.name or "",
				"period_start": self.period_start,
				"period_end": self.period_end,
			},
		)
		if overlap:
			frappe.throw(f"An overlapping reconciliation period already exists: {overlap[0][0]}")
