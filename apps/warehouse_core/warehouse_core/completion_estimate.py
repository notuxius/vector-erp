"""Read-only inputs for one assembly or dispatch scenario, in stock units."""
from collections import defaultdict

import frappe
from frappe import _
from frappe.utils import flt, getdate, nowdate

CLOSED = ("Stopped", "Closed", "Completed", "Cancelled", "On Hold")


def _remaining(work):
    return max(0, flt(work.qty) - flt(work.produced_qty) - flt(work.process_loss_qty))


def _labor(work):
    """Work Order operation times are already scaled to the batch by ERPNext."""
    if not work.operations:
        return None
    minutes = 0
    for op in work.operations:
        left = min(_remaining(work), flt(work.qty) - flt(op.completed_qty) - flt(op.process_loss_qty))
        if left <= 0 or op.status == "Completed":
            continue
        if op.is_subcontracted or flt(op.time_in_mins) <= 0:
            return None
        minutes += flt(op.time_in_mins) * left / flt(work.qty)
    return minutes / 60


def _stock(parts, company):
    if not parts:
        return
    codes = {item for item, _ in parts}
    stores = {warehouse for _, warehouse in parts}
    if not all(stores):
        frappe.throw(_("Set a warehouse for each outstanding item before estimating completion."))
    for doctype, names, filters in (("Item", codes, {}), ("Warehouse", stores, {"company": company})):
        visible = frappe.get_list(doctype, filters={**filters, "name": ["in", list(names)]},
                                  pluck="name", limit_page_length=0)
        if set(visible) != names:
            frappe.throw(_("You need access to all items and warehouses in this estimate."), frappe.PermissionError)
    meta = frappe.get_meta("Bin")
    fields = {"item_code", "warehouse", "actual_qty", "reserved_stock"}
    if not fields.issubset(meta.get_permitted_fieldnames(user=frappe.session.user)) or any(
            field.fieldname in fields for field in meta.get_masked_fields()):
        frappe.throw(_("You need access to all stock balances in this estimate."), frappe.PermissionError)
    filters = {"item_code": ["in", list(codes)], "warehouse": ["in", list(stores)]}
    bins = {(b.item_code, b.warehouse): b for b in frappe.get_list("Bin", filters=filters,
            fields=sorted(fields), limit_page_length=0)}
    # A missing Bin is zero. A hidden balance cannot be used to infer a shortage.
    for b in frappe.get_all("Bin", filters=filters, fields=["item_code", "warehouse"]):
        key = b.item_code, b.warehouse
        if key in parts and key not in bins:
            frappe.throw(_("You need access to all stock balances in this estimate."), frappe.PermissionError)
    for key, part in parts.items():
        b = bins.get(key)
        # ERPNext stores outstanding reservations net of deliveries, transfers and consumption.
        other = max(0, flt(b.reserved_stock) - part.reserved) if b else 0
        part.available = max(0, flt(b.actual_qty) - other) if b else 0
        part.shortage = max(0, flt(part.required - part.available, 6))


def _supply(parts, company, today, excluded):
    codes = list({part.item for part in parts.values() if part.shortage})
    if not codes:
        return
    incoming = defaultdict(list)
    filters = {"company": company, "docstatus": 1, "status": ["not in", CLOSED]}
    if frappe.has_permission("Purchase Order", "read"):
        for row in frappe.get_list("Purchase Order", filters={**filters, "items.item_code": ["in", codes],
                "items.schedule_date": [">=", today]}, fields=["name", "items.item_code as item",
                "items.warehouse as warehouse", "items.schedule_date as due", "items.qty as qty",
                "items.received_qty as received", "items.conversion_factor as factor"], limit_page_length=0):
            qty = (flt(row.qty) - flt(row.received)) * flt(row.factor)
            if qty > 0:
                incoming[row.item, row.warehouse].append((getdate(row.due), qty))
    if frappe.has_permission("Work Order", "read"):
        for work in frappe.get_list("Work Order", filters={**filters, "production_item": ["in", codes],
                "planned_end_date": [">=", today], "sales_order": ["is", "not set"], "track_semi_finished_goods": 0},
                fields=["name", "production_item", "fg_warehouse", "planned_end_date", "qty", "produced_qty",
                        "process_loss_qty"], limit_page_length=0):
            if work.name not in excluded:
                incoming[work.production_item, work.fg_warehouse].append((getdate(work.planned_end_date), _remaining(work)))
    for key, part in parts.items():
        if not part.shortage:
            continue
        missing = part.shortage
        for due, qty in sorted(incoming[key]):
            missing = flt(missing - qty, 6)
            if missing <= 0:
                part.ready = due
                break


@frappe.whitelist(methods=["GET"])
def get_inputs(doctype: str, name: str):
    if doctype not in ("Work Order", "Sales Order") or not name:
        frappe.throw(_("Choose a work order or sales order."))
    order = frappe.get_doc(doctype, name, check_permission="read")
    if order.docstatus == 2 or order.status in CLOSED:
        frappe.throw(_("Choose an open order to estimate completion."))
    company = frappe.get_doc("Company", order.company, check_permission="read")
    today = getdate(nowdate())
    parts, works = {}, []

    def need(row, warehouse, qty):
        if flt(qty, 6) <= 0:
            return
        key = row.item_code, warehouse
        part = parts.setdefault(key, frappe._dict(item=row.item_code, warehouse=warehouse, uom=row.stock_uom,
                                                  required=0, reserved=0, ready=None))
        part.required += qty
        part.reserved += min(qty, flt(row.stock_reserved_qty))

    if doctype == "Work Order":
        if _remaining(order) <= 0:
            return {"empty": True}
        works.append(order)
        target = order.planned_end_date
    else:
        target = order.delivery_date
        for row in order.items:
            if row.is_stock_item:
                need(row, row.warehouse, (flt(row.qty) - flt(row.delivered_qty)) * flt(row.conversion_factor))
        if not parts:
            return {"empty": True}
        _stock(parts, company.name)
        # Use finished stock first. Count each required linked batch once, including its remaining labor.
        if frappe.has_permission("Work Order", "read") and any(p.shortage for p in parts.values()):
            for row in frappe.get_list("Work Order", filters={"company": company.name, "sales_order": name,
                    "docstatus": 1, "status": ["not in", CLOSED]}, fields=["name", "production_item",
                    "fg_warehouse", "qty", "produced_qty", "process_loss_qty"],
                    order_by="planned_start_date asc, name asc", limit_page_length=0):
                part = parts.get((row.production_item, row.fg_warehouse))
                if part and part.shortage and _remaining(row):
                    works.append(frappe.get_doc("Work Order", row.name, check_permission="read"))
                    used = min(part.shortage, _remaining(row))
                    part.required -= used
                    part.shortage = flt(part.shortage - used, 6)
        parts = {key: part for key, part in parts.items() if flt(part.required, 6) > 0}

    for work in works:
        if work.track_semi_finished_goods:
            frappe.throw(_("Estimate orders with operation-level semi-finished goods separately."))
        for row in work.required_items:
            store = row.source_warehouse or work.source_warehouse
            if work.skip_transfer and work.from_wip_warehouse:
                store = work.wip_warehouse
            issued = row.consumed_qty if work.skip_transfer else row.transferred_qty
            need(row, store, flt(row.required_qty) - flt(issued))
    if works:
        _stock(parts, company.name)
    batches = [work.name for work in works]
    _supply(parts, company.name, today, batches)
    hours = [_labor(work) for work in works]
    holidays = []
    if company.default_holiday_list and frappe.has_permission("Holiday List", "read", company.default_holiday_list):
        calendar = frappe.get_doc("Holiday List", company.default_holiday_list, check_permission="read")
        holidays = [d.holiday_date for d in calendar.holidays if getdate(d.holiday_date) >= today]
    starts = [getdate(work.planned_start_date) for work in works if work.planned_start_date]
    return {
        "today": today, "start": max([today, *starts]), "target": getdate(target) if target else None,
        "holidays": holidays, "batches": batches, "hours": None if None in hours else flt(sum(hours), 4),
        "parts": sorted(parts.values(), key=lambda part: (not part.shortage, part.item, part.warehouse)),
    }
