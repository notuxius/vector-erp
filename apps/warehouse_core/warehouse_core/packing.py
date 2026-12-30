"""Verify warehouse picks before creating and posting a native Delivery Note."""
import json
from collections import Counter, defaultdict
from decimal import Decimal, InvalidOperation

import frappe
from erpnext.selling.doctype.sales_order.sales_order import make_delivery_note
from erpnext.stock.doctype.stock_reservation_entry.stock_reservation_entry import (
    get_serial_batch_entries_for_voucher,
    get_sre_details_for_voucher,
    get_sre_reserved_serial_nos_details,
)
from erpnext.stock.get_item_details import get_conversion_factor
from erpnext.stock.utils import scan_barcode
from frappe import _
from frappe.utils import flt, now_datetime

from warehouse_core import nova_poshta
from warehouse_core.automation import lock_document

OPEN = ("Packing", "Ready to Dispatch", "Delivery Draft")
PRECISION = 6


def _order(name, warehouse):
    if not nova_poshta.ROLES.intersection(frappe.get_roles()):
        frappe.throw(_("Packing is available to warehouse staff."), frappe.PermissionError)
    order = lock_document("Sales Order", name)
    order.check_permission("read")
    location = frappe.get_doc("Warehouse", warehouse)
    location.check_permission("read")
    if order.docstatus != 1 or order.status in {"Closed", "On Hold", "Completed"}:
        frappe.throw(_("Choose an open submitted sales order."))
    if location.company != order.company or location.disabled or location.is_group:
        frappe.throw(_("Choose an active warehouse for this company."))
    return order


def _open_lines(order, warehouse):
    reserved = defaultdict(list)
    for reservation in get_sre_details_for_voucher("Sales Order", order.name):
        reserved[reservation.voucher_detail_no].append(reservation)

    lines = {}
    for row in order.items:
        remaining = (flt(row.qty) - flt(row.delivered_qty)) * flt(row.conversion_factor)
        if remaining <= 0 or row.delivered_by_supplier:
            continue
        if reserved[row.name]:
            own = [entry for entry in reserved[row.name] if entry.warehouse == warehouse]
            remaining = min(remaining, sum(flt(entry.reserved_qty) for entry in own))
        elif row.warehouse != warehouse:
            continue
        else:
            own = []
        if remaining <= 0:
            continue
        item = frappe.get_cached_doc("Item", row.item_code)
        if not item.is_stock_item or item.disabled:
            continue
        lines[row.name] = frappe._dict(item_code=row.item_code, item_name=row.item_name, uom=row.stock_uom,
                                      stock_qty=flt(remaining, PRECISION), idx=row.idx, serialized=item.has_serial_no,
                                      batched=item.has_batch_no, reservations=own, conversion_factor=row.conversion_factor)
    return lines


@frappe.whitelist(methods=["POST"])
def start(sales_order: str, warehouse: str):
    order = _order(sales_order, warehouse)
    frappe.has_permission("Delivery Note", "create", throw=True)
    name = frappe.db.get_value("Packing Session", {"sales_order": order.name, "warehouse": warehouse,
                                                   "status": ["in", OPEN]}, "name", for_update=True)
    if name:
        frappe.get_doc("Packing Session", name).check_permission("read")
        return name
    lines = _open_lines(order, warehouse)
    if not lines:
        frappe.throw(_("This order has no stock items to pack at this warehouse."))
    if any(line.batched for line in lines.values()):
        frappe.throw(_("Use the standard Delivery Note for batch-tracked items."))
    plan = {key: {field: line[field] for field in ("item_code", "item_name", "uom", "idx", "serialized", "stock_qty")}
            for key, line in lines.items()}
    session = frappe.get_doc({"doctype": "Packing Session", "sales_order": order.name, "company": order.company,
                              "warehouse": warehouse, "status": "Packing", "plan": json.dumps(plan), "scans": "[]"})
    session.insert(ignore_permissions=True)
    return session.name


def authorize_session(name, mutable=False, allow_delivery=False):
    session = frappe.get_doc("Packing Session", name)
    session.check_permission("read")
    order = _order(session.sales_order, session.warehouse) if mutable else None
    if not mutable:
        return session, order
    frappe.has_permission("Delivery Note", "create", throw=True)
    session = lock_document("Packing Session", name)
    if (session.delivery_note and not allow_delivery) or session.status not in OPEN:
        frappe.throw(_("Packing is locked after the delivery draft is prepared."))
    return session, order


def _effective(history):
    active = []
    for entry in history:
        if entry.get("undo"):
            active.pop()
        else:
            active.append(entry)
    return active


def _quantities(active):
    quantities = Counter()
    for scan in active:
        quantities[scan["line"]] = flt(quantities[scan["line"]] + scan["qty"], PRECISION)
    return quantities


def _ready(plan, quantities):
    return all(line["stock_qty"] == quantities[key] for key, line in plan.items())


def _save(session, plan, history):
    session.plan, session.scans = json.dumps(plan), json.dumps(history)
    session.status = "Ready to Dispatch" if _ready(plan, _quantities(_effective(history))) else "Packing"
    session.save(ignore_permissions=True)


@frappe.whitelist(methods=["GET"])
def progress(name: str):
    session, _ = authorize_session(name)
    quantities = _quantities(_effective(json.loads(session.scans)))
    return [{"line": key, **line, "packed_qty": quantities[key]} for key, line in json.loads(session.plan).items()]


@frappe.whitelist(methods=["POST"])
def set_quantity(name: str, line: str, quantity: str):
    session, order = authorize_session(name, mutable=True)
    plan = json.loads(session.plan)
    limit = _open_lines(order, session.warehouse).get(line)
    if line not in plan or not limit:
        frappe.throw(_("Choose an open line in this packing session."))
    try:
        number = Decimal(quantity)
        if not number.is_finite() or number < 0 or number > Decimal(str(limit.stock_qty)):
            raise InvalidOperation
    except InvalidOperation:
        frappe.throw(_("Enter a packing quantity within the outstanding quantity."))
    qty = flt(number, PRECISION)
    if limit.serialized and qty != int(qty):
        frappe.throw(_("A serial-tracked item must be packed in whole units."))
    history = json.loads(session.scans)
    if qty < _quantities(_effective(history))[line]:
        frappe.throw(_("Undo scans before reducing the quantity below what was packed."))
    if not qty and not any(row["stock_qty"] for key, row in plan.items() if key != line):
        frappe.throw(_("Keep at least one item in this shipment."))
    plan[line]["stock_qty"] = qty
    _save(session, plan, history)


@frappe.whitelist(methods=["POST"])
def pack_scan(name: str, code: str):
    session, order = authorize_session(name, mutable=True)
    if not code.strip() or len(code) > 140:
        frappe.throw(_("Scan or enter an item barcode or serial number."))
    barcode = scan_barcode(code.strip())
    item_code, serial = barcode.get("item_code"), barcode.get("serial_no")
    if not item_code or (barcode.get("batch_no") and not serial):
        frappe.throw(_("This barcode does not match a packable item."))
    plan, history = json.loads(session.plan), json.loads(session.scans)
    active = _effective(history)
    if serial and any(hit.get("serial") == serial for hit in active):
        frappe.throw(_("This serial number has already been packed."))
    lines = _open_lines(order, session.warehouse)
    candidates = [key for key in plan if key in lines and plan[key]["item_code"] == item_code]
    if not candidates:
        frappe.throw(_("This item is outside the packing plan for this warehouse."))
    first = lines[candidates[0]]
    if first.batched:
        frappe.throw(_("Use the standard Delivery Note for batch-tracked items."))
    if first.serialized and not serial:
        frappe.throw(_("Scan the individual serial number for this item."))
    qty = 1
    if not serial and barcode.get("uom") and barcode["uom"] != first.uom:
        qty = flt(get_conversion_factor(item_code, barcode["uom"]).get("conversion_factor"), PRECISION)
        if qty <= 0:
            frappe.throw(_("This barcode has no valid stock unit conversion."))
    quantities = _quantities(active)
    available = [key for key in candidates if flt(quantities[key] + qty, PRECISION)
                 <= min(plan[key]["stock_qty"], lines[key].stock_qty)]
    if not available:
        frappe.throw(_("That scan would exceed the quantity left to pack."))
    line = next((key for key in available if not serial or _allowed_serial(lines[key], session, serial)), None)
    if not line:
        frappe.throw(_("This serial number is unavailable or reserved for another order line."))
    packed_at_location = sum(quantities[key] for key in plan if plan[key]["item_code"] == item_code)
    _check_available(lines, session.warehouse, item_code, packed_at_location + qty)
    history.append({"line": line, "qty": qty, "serial": serial, "by": frappe.session.user, "at": str(now_datetime())})
    _save(session, plan, history)
    return {"item": item_code, "qty": qty, "uom": first.uom}


def _check_available(lines, warehouse, item_code, quantity):
    bin_row = frappe.db.get_value("Bin", {"item_code": item_code, "warehouse": warehouse},
                                  ["actual_qty", "reserved_stock"], as_dict=True) or {}
    owned = sum(flt(reservation.reserved_qty) for line in lines.values() if line.item_code == item_code
                for reservation in line.reservations)
    available = flt(bin_row.get("actual_qty")) - max(0, flt(bin_row.get("reserved_stock")) - owned)
    if flt(quantity, PRECISION) > flt(available, PRECISION):
        frappe.throw(_("This warehouse does not have enough available stock for those scans."))


def _allowed_serial(line, session, serial):
    details = frappe.db.get_value("Serial No", serial, ["item_code", "warehouse", "company"], as_dict=True)
    if not details or (details.item_code, details.warehouse, details.company) != (
        line.item_code, session.warehouse, session.company
    ):
        return False
    reserved = get_sre_reserved_serial_nos_details(line.item_code, session.warehouse, [serial]).get(serial)
    if reserved and reserved not in {entry.name for entry in line.reservations}:
        return False
    exact = [entry.name for entry in line.reservations if entry.reservation_based_on == "Serial and Batch"]
    return not exact or any(row.serial_no == serial for row in get_serial_batch_entries_for_voucher(exact))


@frappe.whitelist(methods=["POST"])
def undo_scan(name: str):
    session, _ = authorize_session(name, mutable=True)
    history = json.loads(session.scans)
    if not _effective(history):
        frappe.throw(_("There are no packing scans to undo."))
    history.append({"undo": True, "by": frappe.session.user, "at": str(now_datetime())})
    _save(session, json.loads(session.plan), history)


@frappe.whitelist(methods=["POST"])
def prepare_delivery(name: str):
    session, _ = authorize_session(name)
    if session.delivery_note:
        frappe.get_doc("Delivery Note", session.delivery_note).check_permission("read")
        return session.delivery_note
    session, order = authorize_session(name, mutable=True, allow_delivery=True)
    if session.delivery_note:
        frappe.get_doc("Delivery Note", session.delivery_note).check_permission("read")
        return session.delivery_note
    plan, serials = _packed_plan(session, order)
    delivery = make_delivery_note(order.name, kwargs={"filtered_children": list(plan)})
    if {row.so_detail for row in delivery.items} != set(plan):
        frappe.throw(_("The sales order changed. Check the packing quantities."))
    for row in delivery.items:
        row.warehouse = session.warehouse
        row.qty = flt(plan[row.so_detail]["stock_qty"] / flt(row.conversion_factor), row.precision("qty"))
        if serials[row.so_detail]:
            row.use_serial_batch_fields = 1
            row.serial_no = "\n".join(serials[row.so_detail])
    delivery.set_warehouse = session.warehouse
    delivery.insert()
    _check_delivery(delivery, session, plan, serials)
    session.update({"delivery_note": delivery.name, "status": "Delivery Draft", "confirmed_by": frappe.session.user,
                    "confirmed_at": now_datetime()})
    session.save(ignore_permissions=True)
    return delivery.name


@frappe.whitelist(methods=["POST"])
def reopen(name: str):
    session, _order_doc = authorize_session(name, mutable=True, allow_delivery=True)
    if not session.delivery_note:
        return
    draft = lock_document("Delivery Note", session.delivery_note)
    draft.check_permission("delete")
    if draft.docstatus != 0:
        frappe.throw(_("Only an unsubmitted delivery draft can be reopened."))
    session.update({"delivery_note": None, "confirmed_by": None, "confirmed_at": None})
    _save(session, json.loads(session.plan), json.loads(session.scans))
    frappe.delete_doc("Delivery Note", draft.name)


def _packed_plan(session, order):
    plan = json.loads(session.plan)
    active = _effective(json.loads(session.scans))
    quantities = _quantities(active)
    remaining = _open_lines(order, session.warehouse)
    if not _ready(plan, quantities):
        frappe.throw(_("Complete the packing scans before preparing a delivery."))
    plan = {key: item for key, item in plan.items() if item["stock_qty"]}
    if any(key not in remaining or item["stock_qty"] > remaining[key].stock_qty or remaining[key].batched
           or item["item_code"] != remaining[key].item_code or item["serialized"] != remaining[key].serialized
           for key, item in plan.items()):
        frappe.throw(_("The sales order changed. Check the packing quantities."))
    items = Counter()
    for line in plan.values():
        items[line["item_code"]] += line["stock_qty"]
    for item_code, quantity in items.items():
        _check_available(remaining, session.warehouse, item_code, quantity)
    serials = defaultdict(list)
    for scan in active:
        if scan.get("serial"):
            if not _allowed_serial(remaining[scan["line"]], session, scan["serial"]):
                frappe.throw(_("This serial number is unavailable or reserved for another order line."))
            serials[scan["line"]].append(scan["serial"])
    return plan, serials


def _check_delivery(delivery, session, plan, serials):
    from erpnext.stock.doctype.serial_no.serial_no import get_serial_nos

    if delivery.is_return or delivery.company != session.company or len(delivery.items) != len(plan):
        frappe.throw(_("This delivery must match the confirmed packing session."))
    seen = set()
    for row in delivery.items:
        item = plan.get(row.so_detail)
        if (not item or row.so_detail in seen or row.item_code != item["item_code"] or row.warehouse != session.warehouse
                or row.against_sales_order != session.sales_order or flt(row.stock_qty, PRECISION) != item["stock_qty"]):
            frappe.throw(_("This delivery must match the confirmed packing session."))
        if row.serial_and_batch_bundle:
            selected = frappe.get_all("Serial and Batch Entry", filters={"parent": row.serial_and_batch_bundle}, pluck="serial_no")
        else:
            selected = get_serial_nos(row.serial_no)
        if sorted(serial or "" for serial in selected) != sorted(serials[row.so_detail]):
            frappe.throw(_("The delivery serial numbers must match the packing scans."))
        seen.add(row.so_detail)


def before_submit(delivery, method=None):
    name = frappe.db.get_value("Packing Session", {"delivery_note": delivery.name}, "name")
    if name:
        session, _ = authorize_session(name)
        order = _order(session.sales_order, session.warehouse)
        plan, serials = _packed_plan(session, order)
        _check_delivery(delivery, session, plan, serials)


def update_session(delivery, method=None):
    name = frappe.db.get_value("Packing Session", {"delivery_note": delivery.name}, "name")
    if name:
        frappe.db.set_value("Packing Session", name, "status", "Dispatched" if method == "on_submit" else "Shipment Cancelled")


@frappe.whitelist(methods=["GET"])
def prepare_waybill(name: str):
    session, _ = authorize_session(name)
    if not session.delivery_note or session.status not in ("Delivery Draft", "Dispatched"):
        frappe.throw(_("Save the delivery note before preparing a waybill."))
    delivery = nova_poshta.authorize(session.delivery_note)
    existing = frappe.db.get_value("Nova Poshta Shipment", {"delivery_note": delivery.name}, "name")
    if existing:
        frappe.get_doc("Nova Poshta Shipment", existing).check_permission("read")
        return {"name": existing}
    if delivery.docstatus == 2 or delivery.is_return or delivery.custom_nova_poshta_ttn:
        frappe.throw(_("Select a saved delivery without a waybill. Returns and cancellations are excluded."))
    frappe.has_permission("Nova Poshta Shipment", "create", throw=True)
    values = {"delivery_note": delivery.name, "company": delivery.company}
    if delivery.currency == "UAH":
        values["declared_value"] = delivery.grand_total
    if all((row.weight_uom or "").casefold() in {"kg", "кг", "kilogram"} and flt(row.total_weight) > 0
           for row in delivery.items):
        values["weight"] = sum(flt(row.total_weight) for row in delivery.items)
    return {"values": values}


def has_permission(doc, ptype=None, user=None):
    for doctype, name in (("Sales Order", doc.sales_order), ("Warehouse", doc.warehouse)):
        if name and not frappe.has_permission(doctype, "read", doc=name, user=user):
            return False
    return True


def permission_query(user=None):
    from frappe.model.db_query import DatabaseQuery

    user = user or frappe.session.user
    if any(not frappe.has_permission(doctype, "read", user=user) for doctype in ("Sales Order", "Warehouse")):
        return "1 = 0"
    orders, warehouses = (
        DatabaseQuery(doctype, user=user).execute(fields=["name"], user=user, limit_page_length=0, order_by="", run=False)
        for doctype in ("Sales Order", "Warehouse")
    )
    return (f"`tabPacking Session`.`sales_order` in ({orders})"
            f" and `tabPacking Session`.`warehouse` in ({warehouses})")
