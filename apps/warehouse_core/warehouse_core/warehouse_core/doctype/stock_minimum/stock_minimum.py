"""Manual replenishment thresholds. These never trigger ERPNext's auto-reorder jobs."""
from math import isfinite

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint, flt


class StockMinimum(Document):
    def validate(self):
        item = frappe.get_doc("Item", self.item_code)
        item.check_permission("read")
        if item.disabled or not item.is_stock_item or item.has_variants or not item.is_purchase_item:
            frappe.throw(_("Choose an active stock item available for purchase."))
        if not self.minimum_scope:
            self.minimum_scope = "Specific warehouse"
        if self.minimum_scope == "Specific warehouse":
            if not self.warehouse:
                frappe.throw(_("Choose an active receiving warehouse."))
            warehouse = frappe.get_doc("Warehouse", self.warehouse)
            warehouse.check_permission("read")
            if (warehouse.disabled or warehouse.is_group or warehouse.is_rejected_warehouse
                    or warehouse.warehouse_type == "Transit"):
                frappe.throw(_("Choose an active receiving warehouse."))
        else:
            # Keep one shared rule per item under the existing unique index.
            self.warehouse = ""
        if not cint(self.manual_target):
            self.recommended_qty = 2 * flt(self.minimum_qty)
        if not isfinite(flt(self.recommended_qty)) or flt(self.recommended_qty) < flt(self.minimum_qty):
            frappe.throw(_("Recommended stock cannot be below the minimum."))
        if self.minimum_qty in (None, "") or not isfinite(flt(self.minimum_qty)) or flt(self.minimum_qty) < 0:
            frappe.throw(_("Enter zero or a positive minimum quantity."))
        existing = frappe.db.get_value(self.doctype, {"item_code": self.item_code, "warehouse": self.warehouse})
        if existing and existing != self.name:
            if not self.warehouse:
                frappe.throw(_("Edit the existing shared minimum for this item."))
            frappe.throw(_("This item already has a minimum for this warehouse."))


def on_doctype_update():
    # Existing warehouse rules predate both fields. Preserve their quantities.
    frappe.db.sql("""update `tabStock Minimum` set minimum_scope='Specific warehouse'
                     where ifnull(minimum_scope, '')='' and warehouse != ''""")
    frappe.db.sql("""update `tabStock Minimum` set recommended_qty=2*minimum_qty
                     where ifnull(manual_target,0)=0 and ifnull(recommended_qty,0) != 2*minimum_qty""")
    frappe.db.add_unique("Stock Minimum", ["item_code", "warehouse"])
