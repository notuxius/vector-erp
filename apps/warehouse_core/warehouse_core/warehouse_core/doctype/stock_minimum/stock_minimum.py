"""Manual replenishment thresholds. These never trigger ERPNext's auto-reorder jobs."""
from math import isfinite

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt


class StockMinimum(Document):
    def validate(self):
        item = frappe.get_doc("Item", self.item_code)
        warehouse = frappe.get_doc("Warehouse", self.warehouse)
        item.check_permission("read")
        warehouse.check_permission("read")
        if item.disabled or not item.is_stock_item or item.has_variants or not item.is_purchase_item:
            frappe.throw(_("Choose an active stock item available for purchase."))
        if (warehouse.disabled or warehouse.is_group or warehouse.is_rejected_warehouse
                or warehouse.warehouse_type == "Transit"):
            frappe.throw(_("Choose an active receiving warehouse."))
        if self.minimum_qty in (None, "") or not isfinite(flt(self.minimum_qty)) or flt(self.minimum_qty) < 0:
            frappe.throw(_("Enter zero or a positive minimum quantity."))
        existing = frappe.db.get_value(self.doctype, {"item_code": self.item_code, "warehouse": self.warehouse})
        if existing and existing != self.name:
            frappe.throw(_("This item already has a minimum for this warehouse."))


def on_doctype_update():
    frappe.db.add_unique("Stock Minimum", ["item_code", "warehouse"])
