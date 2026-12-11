# Copyright (c) 2026, Millenio Ventures LLP and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document


class BankReconRule(Document):
	def validate(self):
		self.match_text = (self.match_text or "").strip().upper()
		if not self.match_text:
			frappe.throw("Match Text is required")
		if self.action_type == "Payment Entry":
			if not self.party_type or not self.party:
				frappe.throw("Party Type and Party are required for Payment Entry rules")
		elif self.action_type in ("Journal Entry", "Internal Transfer"):
			if not self.account:
				frappe.throw(f"Account is required for {self.action_type} rules")
