"""Incoming parcels belong to the purchase order. Only posted receipts move stock."""
import re
from collections import defaultdict

import frappe
from frappe import _
from frappe.utils import add_to_date, flt, now_datetime

from warehouse_core import nova_poshta

ORDER = "Purchase Order"
RECEIPT = "Purchase Receipt"
PARCEL = "Incoming Waybill"
TABLE = "custom_inbound_waybills"


def migrate_waybills():
    """Preserve old tracking data without resubmitting orders or guessing past receipts."""
    from warehouse_core.purchasing import install

    if not frappe.db.has_column(ORDER, "custom_inbound_ttn"):
        return
    install()
    legacy = frappe.db.exists("Custom Field", {"dt": ORDER, "fieldname": "custom_inbound_ttn"})
    if legacy:
        frappe.db.set_value("Custom Field", legacy, {"hidden": 1, "read_only": 1})
        frappe.clear_cache(doctype=ORDER)
    for name in frappe.get_all(ORDER, filters={"custom_inbound_ttn": ["is", "set"]}, pluck="name"):
        doc = frappe.get_doc(ORDER, name)
        copy_legacy_row(doc)
        frappe.db.set_value(ORDER, name, dict(custom_inbound_ttn=None, custom_inbound_status=None,
            custom_inbound_checked=None, custom_inbound_attempt=None), update_modified=False)


def copy_legacy_row(doc):
    if not any(p.waybill == doc.custom_inbound_ttn for p in doc.get(TABLE)):
        row = doc.append(TABLE, dict(waybill=doc.custom_inbound_ttn, carrier_status=doc.custom_inbound_status,
            checked_at=doc.custom_inbound_checked, attempted_at=doc.custom_inbound_attempt))
        row.docstatus = doc.docstatus
        row.db_insert()


def validate_waybills(doc, previous):
    old = {p.waybill: p for p in previous.get(TABLE)} if previous else {}
    seen = set()
    for parcel in doc.get(TABLE) or []:
        number = (parcel.waybill or "").strip()
        if not re.fullmatch(r"[0-9]{14}", number) or not int(number):
            frappe.throw(_("Enter a valid 14-digit Nova Poshta waybill number."))
        if number in seen:
            frappe.throw(_("Enter each waybill only once per purchase order."))
        seen.add(number)
        parcel.waybill = number
        prior = old.get(number)
        for key in ("carrier_status", "checked_at", "attempted_at"):
            parcel.set(key, prior.get(key) if prior else None)
    removed = set(old) - seen
    if previous and previous.per_received >= 100 and seen.difference(old):
        frappe.throw(_("All quantities have been received. Check the receipts before adding another waybill."))
    if removed and frappe.db.exists(RECEIPT, {"custom_inbound_order": doc.name,
            "custom_inbound_waybill": ["in", list(removed)], "docstatus": ["<", 2]}):
        frappe.throw(_("A waybill linked to a draft or submitted receipt cannot be removed or changed."))


def _active(doc):
    return doc.docstatus == 1 and doc.status not in ("Closed", "On Hold") and doc.per_received < 100


def _finished(order, number, *, lock=True):
    return frappe.db.get_value(RECEIPT, {"custom_inbound_order": order, "custom_inbound_waybill": number,
        "docstatus": 1, "custom_inbound_partial": 0, "is_return": 0}, "name", for_update=lock)


def _check_parcel(doc, number):
    if not _active(doc) or not any(p.waybill == number for p in doc.get(TABLE)):
        frappe.throw(_("Choose a waybill on the purchase order awaiting delivery."))
    if _finished(doc.name, number):
        frappe.throw(_("This waybill has already been fully received."))


def _check_remaining(order, receipt):
    # ERPNext updates the order in its own UOM, including rejected quantities.
    stock = defaultdict(float)
    for item in receipt.items:
        stock[item.purchase_order_item] += item.received_qty * item.conversion_factor
    for line in order.items:
        if not line.delivered_by_supplier and flt(
                line.qty - line.received_qty - stock[line.name] / line.conversion_factor, 9) > 0:
            return
    if receipt.custom_inbound_partial:
        frappe.throw(_("This receipt covers all remaining goods. Clear the partial receipt checkbox or reduce the quantities."))
    if any(p.waybill != receipt.custom_inbound_waybill and not _finished(order.name, p.waybill)
           for p in order.get(TABLE)):
        frappe.throw(_("Other waybills are still open. Enter only this parcel’s quantities or correct the waybills on the order."))


def validate_receipt(doc, method=None):
    number = (doc.custom_inbound_waybill or "").strip()
    if doc.is_return:
        doc.custom_inbound_waybill = doc.custom_inbound_order = None
        doc.custom_inbound_partial = 0
        return
    orders = {item.purchase_order for item in doc.items}
    # Stock updates follow the order item link even if the order field was cleared.
    links = [item.purchase_order_item for item in doc.items if item.purchase_order_item]
    parents = dict(frappe.db.get_values("Purchase Order Item", {"name": ["in", links]},
                                       ["name", "parent"])) if links else {}
    if any(item.purchase_order_item and parents.get(item.purchase_order_item) != item.purchase_order
           for item in doc.items):
        frappe.throw(_("Check the purchase order and order item on each receipt line."))
    if not number:
        for name in sorted(filter(None, orders)):
            frappe.db.get_value(ORDER, name, "name", for_update=True)
            if frappe.db.get_value(PARCEL, {"parent": name, "parenttype": ORDER, "parentfield": TABLE},
                                   "name", for_update=True):
                frappe.throw(_("This order has waybills. Choose the parcel in Expected receipts or enter its waybill on the receipt."))
        doc.custom_inbound_waybill = doc.custom_inbound_order = None
        doc.custom_inbound_partial = 0
        return
    if len(orders) != 1 or not all(orders):
        frappe.throw(_("All items in a waybill receipt must belong to the same purchase order."))
    # Serialize receipt submissions, including stale drafts, against the parent order.
    order = frappe.get_doc(ORDER, orders.pop(), for_update=True)
    order.check_permission("read")
    _check_parcel(order, number)
    doc.custom_inbound_waybill = number
    doc.custom_inbound_order = order.name
    if any(not item.purchase_order_item for item in doc.items):
        frappe.throw(_("Check the purchase order and order item on each receipt line."))
    if doc.docstatus == 1:
        _check_remaining(order, doc)


def shipments(names):
    result = defaultdict(list)
    by_number = {}
    for row in frappe.get_all(PARCEL, filters={"parenttype": ORDER, "parentfield": TABLE, "parent": ["in", names]},
            fields=["parent", "waybill", "carrier_status", "checked_at", "attempted_at"], order_by="idx asc"):
        parcel = dict(waybill=row.waybill, carrier=row.carrier_status, checked=row.checked_at,
                      attempted=row.attempted_at, state="waiting", receipts=[])
        result[row.parent].append(parcel)
        by_number[row.parent, row.waybill] = parcel
    if not result:
        return result
    for receipt in frappe.get_all(RECEIPT, filters={"custom_inbound_order": ["in", list(result)],
            "docstatus": 1, "is_return": 0}, order_by="creation asc",
            fields=["name", "custom_inbound_order", "custom_inbound_waybill", "custom_inbound_partial"]):
        parcel = by_number.get((receipt.custom_inbound_order, receipt.custom_inbound_waybill))
        if not parcel:
            continue
        if parcel["state"] != "received":
            parcel["state"] = "partial" if receipt.custom_inbound_partial else "received"
        if frappe.has_permission(RECEIPT, "read", doc=receipt.name):
            parcel["receipts"].append(receipt.name)
    return result


@frappe.whitelist(methods=["POST"])
def make_receipt(source_name: str):
    from erpnext.buying.doctype.purchase_order.purchase_order import make_purchase_receipt
    from warehouse_core.purchasing import _order

    frappe.has_permission(RECEIPT, "create", throw=True)
    args = frappe.flags.args or {}
    number, quantities = args.get("waybill"), args.get("quantities")
    order = _order(source_name)
    _check_parcel(order, number)
    if not isinstance(quantities, dict) or not quantities:
        frappe.throw(_("Enter the quantities received in this parcel."))
    receipt = make_purchase_receipt(source_name, args={"filtered_children": list(quantities)})
    if {i.purchase_order_item for i in receipt.items} != set(quantities):
        frappe.throw(_("Refresh the order and check the remaining quantities."))
    for item in receipt.items:
        qty = flt(quantities[item.purchase_order_item], item.precision("qty"))
        if not 0 < qty <= item.qty:
            frappe.throw(_("Refresh the order and check the remaining quantities."))
        item.qty = item.received_qty = qty
        item.stock_qty = qty * item.conversion_factor
    receipt.custom_inbound_waybill = number
    receipt.custom_inbound_order = source_name
    receipt.custom_inbound_partial = int(bool(args.get("partial")))
    _check_remaining(order, receipt)
    receipt.calculate_taxes_and_totals()
    return receipt


def _store(name, company, row_id, number, status):
    current = frappe.db.get_value(ORDER, name, ["company", "status", "docstatus", "per_received"],
                                  as_dict=True, for_update=True)
    if not current or current.company != company or not _active(current):
        return False
    # The waybill could have been corrected, removed or received during the HTTP request.
    if not frappe.db.get_value(PARCEL, {"parent": name, "name": row_id, "waybill": number},
                               "name", for_update=True) or _finished(name, number):
        return False
    values = dict(attempted_at=now_datetime())
    if status:
        values.update(carrier_status=str(status["Status"])[:140], checked_at=values["attempted_at"])
    frappe.db.set_value(PARCEL, row_id, values, update_modified=False)
    return True


@frappe.whitelist(methods=["POST"])
def track(order: str, waybill: str):
    from warehouse_core.purchasing import _order

    doc = _order(order)
    if not (doc.has_permission("write") or frappe.has_permission(RECEIPT, "create")):
        raise frappe.PermissionError
    parcel = next((p for p in doc.get(TABLE) if p.waybill == waybill), None)
    if not parcel or not _active(doc):
        frappe.throw(_("Save a waybill on an order awaiting delivery."))
    if _finished(order, waybill, lock=False):
        frappe.throw(_("This waybill has already been fully received."))
    try:
        status = nova_poshta.fetch_tracking(doc.company, [waybill]).get(waybill)
    except nova_poshta.CarrierError as exc:
        frappe.throw(str(exc))
    if not status:
        frappe.throw(_("Nova Poshta returned no status for this waybill."))
    if not _store(doc.name, doc.company, parcel.name, waybill, status):
        frappe.throw(_("Refresh the order and check the current waybill."))


def refresh_incoming():
    cutoff = add_to_date(now_datetime(), minutes=-30)
    rows = frappe.db.sql("""
        select p.name, p.company, w.name as row_id, w.waybill
        from `tabIncoming Waybill` w join `tabPurchase Order` p on p.name=w.parent
        join `tabNova Poshta Settings` n on n.name=p.company and n.enabled=1
        where p.docstatus=1 and p.status not in ('Closed', 'On Hold') and p.per_received < 100
          and (w.attempted_at is null or w.attempted_at < %s)
          and not exists (select 1 from `tabPurchase Receipt` r where r.custom_inbound_order=p.name
              and r.custom_inbound_waybill=w.waybill and r.docstatus=1
              and r.custom_inbound_partial=0 and r.is_return=0)
        order by w.attempted_at, p.name, w.idx limit 100
    """, (cutoff,), as_dict=True)
    groups = defaultdict(list)
    for row in rows:
        groups[row.company].append(row)
    for company, orders in groups.items():
        try:
            statuses = nova_poshta.fetch_tracking(company, sorted({row.waybill for row in orders}))
        except nova_poshta.CarrierError:
            statuses = {}
        for row in orders:
            _store(row.name, company, row.row_id, row.waybill, statuses.get(row.waybill))
