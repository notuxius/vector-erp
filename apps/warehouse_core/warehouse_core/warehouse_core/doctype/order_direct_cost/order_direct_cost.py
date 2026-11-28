import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt

from warehouse_core.automation import source_key


class OrderDirectCost(Document):
    def autoname(self):
        reference = (self.source_reference or "").strip()
        if not reference:
            frappe.throw(_("Enter an invoice or payout reference for this cost."))
        self.name = source_key(self.sales_order, f"{self.cost_type}:{reference.casefold()}")

    def validate(self):
        order = frappe.get_doc("Sales Order", self.sales_order)
        order.check_permission("read")
        if order.docstatus != 1:
            frappe.throw(_("Choose a submitted Sales Order for this direct cost."))
        if flt(self.amount) <= 0:
            frappe.throw(_("Enter a direct cost greater than zero."))
        self.company = order.company
        self.currency = frappe.get_cached_value("Company", order.company, "default_currency")

    def validate_update_after_submit(self):
        frappe.throw(_("Cancel and amend this direct cost to record a correction."))
