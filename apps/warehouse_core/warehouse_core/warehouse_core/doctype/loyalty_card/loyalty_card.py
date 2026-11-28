from uuid import uuid4

import frappe
from frappe import _
from frappe.model.document import Document

from warehouse_core.automation import source_key
from warehouse_core.loyalty_amounts import decimal


class LoyaltyCard(Document):
    def autoname(self):
        self.name = f"VC-{uuid4().hex.upper()}"

    def validate(self):
        if not frappe.has_permission("Company", "read", doc=self.company):
            frappe.throw(_("You do not have access to this company."), frappe.PermissionError)
        if not frappe.has_permission("Customer", "read", doc=self.customer):
            frappe.throw(_("You do not have access to this customer."), frappe.PermissionError)
        if not self.is_new() and (self.has_value_changed("company") or self.has_value_changed("customer")):
            frappe.throw(_("The company and customer of an issued loyalty card cannot change."))
        if not 0 < decimal(self.earn_rate) <= 100:
            frappe.throw(_("Enter a loyalty earning rate greater than 0 and up to 100 percent."))
        self.membership_key = source_key(self.company, self.customer)
