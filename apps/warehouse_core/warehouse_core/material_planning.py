"""Suggest purchases for approved work orders using native Material Requests."""
from collections import Counter

import frappe
from frappe import _
from frappe.utils import flt, getdate, nowdate

from warehouse_core.automation import lock_document, material_planning_enabled


@frappe.whitelist(methods=["POST"])
def prepare_request(work_order):
    if not material_planning_enabled():
        frappe.throw(_("Enable manufacturing material planning before preparing a request."))
    source = lock_document("Work Order", work_order)
    source.check_permission("read")
    if source.docstatus != 1 or source.status in {"Completed", "Stopped", "Closed"}:
        frappe.throw(_("Choose an open submitted work order."))
    existing = frappe.db.get_value("Material Request", {"custom_automation_work_order": source.name,
                                                          "docstatus": ["<", 2]}, "name", for_update=True)
    if existing:
        frappe.get_doc("Material Request", existing).check_permission("read")
        return {"name": existing}
    frappe.has_permission("Material Request", "create", throw=True)

    due = max(getdate(nowdate()), getdate(source.planned_start_date or nowdate()))
    request = frappe.get_doc({
        "doctype": "Material Request", "company": source.company,
        "material_request_type": "Purchase", "schedule_date": due,
        "custom_automation_work_order": source.name,
    })
    needed = Counter()
    own_reservations = Counter()
    for row in source.required_items:
        if not frappe.get_cached_value("Item", row.item_code, "is_purchase_item"):
            continue
        warehouse = row.source_warehouse or source.source_warehouse
        if not warehouse:
            frappe.throw(_("Set a source warehouse for every purchased component."))
        frappe.get_doc("Warehouse", warehouse).check_permission("read")
        key = row.item_code, warehouse
        issued = flt(row.consumed_qty) if source.skip_transfer else flt(row.transferred_qty)
        needed[key] += max(0, flt(row.required_qty) - issued)
        own_reservations[key] += max(0, flt(row.stock_reserved_qty) - issued)

    for (item, warehouse), quantity in needed.items():
        stock = frappe.db.get_value("Bin", {"item_code": item, "warehouse": warehouse},
                                   ["actual_qty", "reserved_stock"], as_dict=True) or {}
        physical = flt(stock.get("actual_qty"))
        reserved = flt(stock.get("reserved_stock"))
        available = max(0, physical - max(0, reserved - own_reservations[item, warehouse]))
        shortage = flt(max(0, quantity - available - _incoming(source.company, item, warehouse, due)), 6)
        if shortage:
            uom = frappe.get_cached_value("Item", item, "stock_uom")
            request.append("items", {
                "item_code": item, "warehouse": warehouse, "qty": shortage,
                "schedule_date": due, "uom": uom, "stock_uom": uom, "conversion_factor": 1,
            })
    if not request.items:
        return {"name": None}
    request.insert()
    return {"name": request.name}


def _incoming(company, item, warehouse, due):
    return flt(frappe.db.sql("""
        SELECT COALESCE(SUM((line.qty - line.received_qty) * line.conversion_factor), 0)
        FROM `tabPurchase Order Item` line
        JOIN `tabPurchase Order` purchase ON purchase.name = line.parent
        WHERE purchase.company = %s AND purchase.docstatus = 1
          AND purchase.status NOT IN ('Closed', 'Completed', 'On Hold')
          AND line.item_code = %s AND line.warehouse = %s
          AND line.schedule_date <= %s AND line.qty > line.received_qty
    """, (company, item, warehouse, due))[0][0])
