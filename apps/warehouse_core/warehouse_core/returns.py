"""Receive scanned goods against the original Delivery Note and prepare native returns."""
import json
import re
from collections import Counter, defaultdict

import frappe
from erpnext.controllers.sales_and_purchase_return import (
    get_returned_qty_map_for_row,
    get_returned_serial_nos,
    make_return_doc,
)
from erpnext.stock.doctype.serial_no.serial_no import get_serial_nos
from erpnext.stock.get_item_details import get_conversion_factor
from erpnext.stock.utils import scan_barcode
from frappe import _
from frappe.model.db_query import DatabaseQuery
from frappe.utils import flt

from warehouse_core.automation import lock_document, returns_enabled
from warehouse_core.cod_reconciliation import ROLES as ACCOUNTS_ROLES
from warehouse_core.nova_poshta import ROLES as STOCK_ROLES

INTAKE = "Return Intake"
STOCK = "Delivery Note"
INVOICE = "Sales Invoice"
PRECISION = 6


def _require(roles):
    if not returns_enabled():
        frappe.throw(_("Enable Return Intake in Automation Settings."))
    frappe.only_for(sorted(roles))


def _original(name, lock=False):
    doc = lock_document(STOCK, name) if lock else frappe.get_doc(STOCK, name)
    doc.check_permission("read")
    if doc.docstatus != 1 or doc.is_return:
        frappe.throw(_("Choose an original submitted Delivery Note."))
    return doc


@frappe.whitelist(methods=["POST"])
def start(delivery_note: str | None = None, waybill: str | None = None, company: str | None = None):
    _require(STOCK_ROLES)
    frappe.has_permission(STOCK, "create", throw=True)
    if not delivery_note:
        cleaned = (waybill or "").strip()
        if not company or not re.fullmatch(r"[0-9]{14}", cleaned) or cleaned == "00000000000000":
            frappe.throw(_("Select a company and scan a valid 14-digit waybill."))
        frappe.get_doc("Company", company).check_permission("read")
        matches = frappe.get_list(STOCK, filters={"company": company, "custom_nova_poshta_ttn": cleaned,
                                                 "docstatus": 1, "is_return": 0}, pluck="name", limit=2)
        if len(matches) != 1:
            frappe.throw(_("The waybill did not identify one delivery. Select the original Delivery Note."))
        delivery_note = matches[0]
    original = _original(delivery_note, lock=True)
    existing = frappe.db.get_values(INTAKE, {"delivery_note": original.name}, ["name", "return_delivery"],
                                    as_dict=True, for_update=True)
    for row in existing:
        if not row.return_delivery or frappe.db.get_value(STOCK, row.return_delivery, "docstatus", for_update=True) == 0:
            frappe.get_doc(INTAKE, row.name).check_permission("read")
            return row.name
    if not _returnable(original):
        frappe.throw(_("This delivery has no items available for scan-to-return."))
    intake = frappe.get_doc({"doctype": INTAKE, "company": original.company, "delivery_note": original.name,
                             "scans": "[]"}).insert(ignore_permissions=True)
    return intake.name


def _get(name, lock=False):
    case = frappe.get_doc(INTAKE, name)
    original = _original(case.delivery_note, lock=lock)
    if lock:
        case = lock_document(INTAKE, name)
    case.check_permission("read")
    return case, original


def _returnable(original):
    # ERPNext handles bundle components and batches through its standard return form.
    bundled = {row.parent_detail_docname for row in original.packed_items}
    lines = {}
    for row in original.items:
        item = frappe.get_cached_doc("Item", row.item_code)
        if not item.is_stock_item or item.has_batch_no or row.name in bundled:
            continue
        used = get_returned_qty_map_for_row(original.name, original.customer, row.name, STOCK)
        left = flt(row.stock_qty - flt(used.stock_qty), PRECISION)
        if left > 0:
            lines[row.name] = (row, left, item.has_serial_no)
    return lines


def _serials(row):
    if row.serial_and_batch_bundle:
        return frappe.get_all("Serial and Batch Entry", filters={"parent": row.serial_and_batch_bundle}, pluck="serial_no")
    return get_serial_nos(row.serial_no)


def _scan_totals(scans):
    totals, serials = Counter(), defaultdict(list)
    for scan in scans:
        totals[scan["line"]] = flt(totals[scan["line"]] + scan["qty"], PRECISION)
        if scan.get("serial"):
            serials[scan["line"]].append(scan["serial"])
    return totals, serials


@frappe.whitelist(methods=["GET"])
def progress(name: str):
    _require(STOCK_ROLES | ACCOUNTS_ROLES)
    case, original = _get(name)
    quantities, _serial_numbers = _scan_totals(json.loads(case.scans))
    status = frappe.db.get_value(STOCK, case.return_delivery, "docstatus") if case.return_delivery else None
    lines = _returnable(original) if status != 1 else {}
    result = {"lines": [{"item": row.item_code, "available": lines[row.name][1] if row.name in lines else None,
                        "received": quantities[row.name], "uom": row.stock_uom}
                       for row in original.items if row.name in lines or row.name in quantities],
              "return_status": status, "return_delivery": case.return_delivery}
    if _has_accounts_access():
        candidates, ambiguous = _invoices(original, quantities)
        result["invoice_state"] = _("Review Invoice Links") if ambiguous else _("No Linked Invoice")
        if len(candidates) == 1 and not ambiguous:
            invoice = frappe.get_doc(INVOICE, candidates[0])
            if invoice.has_permission("read"):
                result.update(invoice=invoice.name, invoice_state=_("Invoice Balance Due") if invoice.outstanding_amount > 0
                              else _("No Invoice Balance Due"),
                              ready_for_credit=status == 1 and not invoice.is_pos and not invoice.update_stock)
        elif not candidates:
            order_invoices = _order_invoices(original, quantities)
            if order_invoices:
                result["invoice_state"] = _("Sales Order invoice found. Review its credit manually.")
                if len(order_invoices) == 1:
                    result["invoice"] = order_invoices[0]
        if case.credit_note and frappe.has_permission(INVOICE, "read", doc=case.credit_note):
            credit = frappe.get_doc(INVOICE, case.credit_note)
            result["credit_note"] = case.credit_note
            result["credit_status"] = credit.docstatus
            if credit.docstatus == 1:
                result["credit_settlement"] = _("Refund or Allocation Pending") if credit.outstanding_amount < 0 else _("Credit Settled")
    return result


@frappe.whitelist(methods=["POST"])
def scan(name: str, code: str):
    _require(STOCK_ROLES)
    case, original = _get(name, lock=True)
    if case.return_delivery:
        frappe.throw(_("The stock return draft has already been prepared."))
    cleaned = code.strip()
    if not cleaned or len(cleaned) > 140:
        frappe.throw(_("Scan or enter an item barcode or serial number."))
    barcode = scan_barcode(cleaned)
    item, serial = barcode.get("item_code"), barcode.get("serial_no")
    scans = json.loads(case.scans)
    totals, serials = _scan_totals(scans)
    if serial and any(serial in numbers for numbers in serials.values()):
        frappe.throw(_("This serial number has already been scanned for return."))
    for key, (row, left, serialized) in _returnable(original).items():
        if row.item_code != item or bool(serial) != bool(serialized):
            continue
        if serial and (serial not in _serials(row) or serial in get_returned_serial_nos(row, original)):
            continue
        qty = 1
        if not serial and barcode.get("uom") and barcode["uom"] != row.stock_uom:
            qty = flt(get_conversion_factor(item, barcode["uom"]).get("conversion_factor"), PRECISION)
        if qty > 0 and flt(totals[key] + qty, PRECISION) <= left:
            scans.append({"line": key, "qty": qty, "serial": serial, "by": frappe.session.user})
            case.db_set("scans", json.dumps(scans))
            item_lines = {line.name for line in original.items if line.item_code == item}
            received = flt(sum(hit["qty"] for hit in scans if hit["line"] in item_lines), PRECISION)
            return {"item": item, "qty": qty, "uom": row.stock_uom, "received": received}
    frappe.throw(_("This scan does not match an item, serial number, or quantity eligible for return."))


@frappe.whitelist(methods=["POST"])
def undo(name: str):
    _require(STOCK_ROLES)
    case, _original_doc = _get(name, lock=True)
    scans = json.loads(case.scans)
    if case.return_delivery or not scans:
        frappe.throw(_("There are no open return scans to undo."))
    case.db_set("scans", json.dumps(scans[:-1]))


@frappe.whitelist(methods=["POST"])
def prepare_stock(name: str, warehouse: str, disposition: str):
    _require(STOCK_ROLES)
    case, original = _get(name, lock=True)
    if case.return_delivery:
        frappe.get_doc(STOCK, case.return_delivery).check_permission("read")
        return case.return_delivery
    if disposition not in {"Restock", "Inspection"}:
        frappe.throw(_("Choose restocking or inspection for these goods."))
    location = frappe.get_doc("Warehouse", warehouse)
    location.check_permission("read")
    if location.company != original.company or location.is_group or location.disabled:
        frappe.throw(_("Choose an active warehouse for this company."))
    quantities, serials = _scan_totals(json.loads(case.scans))
    if not quantities:
        frappe.throw(_("Scan the received goods before preparing a return."))
    if disposition == "Inspection" and warehouse in {row.warehouse for row in original.items if row.name in quantities}:
        frappe.throw(_("Choose a separate warehouse for goods awaiting inspection."))
    draft = make_return_doc(STOCK, original.name)
    rows = [row for row in draft.items if row.dn_detail in quantities]
    if {row.dn_detail for row in rows} != set(quantities):
        frappe.throw(_("Return availability changed. Review the scanned items."))
    for row in rows:
        row.warehouse = warehouse
        row.target_warehouse = None
        row.qty = -flt(quantities[row.dn_detail] / row.conversion_factor, row.precision("qty"))
        row.serial_and_batch_bundle = None
        row.serial_no = "\n".join(serials[row.dn_detail])
        row.use_serial_batch_fields = int(bool(row.serial_no))
    draft.set("items", rows)
    draft.set_warehouse = warehouse
    draft.custom_nova_poshta_ttn = None
    draft.custom_nova_poshta_status = None
    draft.custom_nova_poshta_status_code = None
    draft.custom_nova_poshta_checked_at = None
    draft.insert()
    case.update({"warehouse": warehouse, "disposition": disposition, "return_delivery": draft.name})
    _check_stock(draft, case, original)
    case.save(ignore_permissions=True)
    return draft.name


@frappe.whitelist(methods=["POST"])
def reopen(name: str):
    _require(STOCK_ROLES)
    case, _original_doc = _get(name, lock=True)
    if not case.return_delivery:
        return
    draft = lock_document(STOCK, case.return_delivery)
    draft.check_permission("delete")
    if draft.docstatus != 0:
        frappe.throw(_("Only an unsubmitted delivery draft can be reopened."))
    case.update({"return_delivery": None, "warehouse": None, "disposition": None})
    case.save(ignore_permissions=True)
    frappe.delete_doc(STOCK, draft.name)


def _check_stock(doc, case, original):
    quantities, serials = _scan_totals(json.loads(case.scans))
    lines = _returnable(original)
    if (not doc.is_return or doc.return_against != original.name or doc.company != original.company
            or len(doc.items) != len(quantities) or {row.dn_detail for row in doc.items} != set(quantities)):
        frappe.throw(_("The return draft must match the scanned receipt."))
    for row in doc.items:
        key = row.dn_detail
        if (key not in lines or quantities[key] > lines[key][1] or row.item_code != lines[key][0].item_code
                or row.warehouse != case.warehouse or row.target_warehouse
                or flt(row.stock_qty, PRECISION) != -quantities[key] or sorted(_serials(row)) != sorted(serials[key])
                or any(serial in get_returned_serial_nos(lines[key][0], original) for serial in serials[key])):
            frappe.throw(_("The return draft must match the scanned receipt."))


def _has_accounts_access():
    return bool(ACCOUNTS_ROLES.intersection(frappe.get_roles()))


def _invoices(original, quantities):
    relevant = set(quantities) or {row.name for row in original.items}
    rows = frappe.db.sql("""
        select i.name, l.dn_detail
        from `tabSales Invoice` i join `tabSales Invoice Item` l on l.parent = i.name
        where i.docstatus = 1 and i.is_return = 0 and i.company = %s and i.customer = %s
            and l.delivery_note = %s
    """, (original.company, original.customer, original.name), as_dict=True)
    matches = [row for row in rows if row.dn_detail in relevant]
    names = list(dict.fromkeys(row.name for row in matches))
    return names, bool(rows and (len(names) != 1 or {row.dn_detail for row in matches} != relevant))


def _order_invoices(original, quantities):
    orders = {row.against_sales_order for row in original.items
              if row.against_sales_order and (not quantities or row.name in quantities)}
    if not orders:
        return []
    names = frappe.get_all("Sales Invoice Item", filters={"sales_order": ["in", list(orders)], "docstatus": 1,
                           "parenttype": INVOICE}, pluck="parent", distinct=True)
    invoices = [frappe.get_doc(INVOICE, name) for name in names]
    return [doc.name for doc in invoices if not doc.is_return and doc.company == original.company
            and doc.customer == original.customer and doc.has_permission("read")]


@frappe.whitelist(methods=["POST"])
def prepare_credit(name: str):
    _require(ACCOUNTS_ROLES)
    case, original = _get(name, lock=True)
    if case.credit_note:
        credit = frappe.get_doc(INVOICE, case.credit_note)
        credit.check_permission("read")
        if credit.docstatus != 2:
            return credit.name
    if not case.return_delivery:
        frappe.throw(_("Submit the stock return before preparing a credit note."))
    receipt = lock_document(STOCK, case.return_delivery)
    receipt.check_permission("read")
    if receipt.docstatus != 1:
        frappe.throw(_("Submit the stock return before preparing a credit note."))
    quantities, _serial_numbers = _scan_totals(json.loads(case.scans))
    candidates, ambiguous = _invoices(original, quantities)
    if ambiguous or len(candidates) != 1:
        frappe.throw(_("Review the linked invoices in Accounting before issuing a credit."))
    source = lock_document(INVOICE, candidates[0])
    source.check_permission("read")
    frappe.has_permission(INVOICE, "create", throw=True)
    if source.docstatus != 1 or source.is_return or source.is_pos or source.update_stock:
        frappe.throw(_("Review the linked invoices in Accounting before issuing a credit."))
    if frappe.db.get_value(INVOICE, {"return_against": source.name, "docstatus": 0, "is_return": 1},
                           "name", for_update=True):
        frappe.throw(_("Review the existing credit draft for this invoice first."))
    credit = make_return_doc(INVOICE, source.name)
    rows = [row for row in credit.items if row.dn_detail in quantities and row.delivery_note == original.name]
    if len(rows) != len(quantities) or {row.dn_detail for row in rows} != set(quantities):
        frappe.throw(_("Review the linked invoices in Accounting before issuing a credit."))
    for row in rows:
        qty = flt(quantities[row.dn_detail] / row.conversion_factor, row.precision("qty"))
        if qty <= 0 or qty > -row.qty or flt(qty * row.conversion_factor, PRECISION) != quantities[row.dn_detail]:
            frappe.throw(_("The received quantity exceeds what can be credited on the linked invoice."))
        row.qty = -qty
    credit.set("items", rows)
    credit.set("payments", [])
    credit.update_stock = 0
    credit.insert()
    case.db_set({"credit_note": credit.name, "sales_invoice": source.name})
    return credit.name


def before_submit(doc, method=None):
    field = "return_delivery" if doc.doctype == STOCK else "credit_note"
    name = frappe.db.get_value(INTAKE, {field: doc.name}, "name")
    if not name:
        return
    case, original = _get(name, lock=True)
    if doc.doctype == STOCK:
        _check_stock(doc, case, original)
    else:
        receipt = lock_document(STOCK, case.return_delivery)
        quantities, _serial_numbers = _scan_totals(json.loads(case.scans))
        actual = {row.dn_detail: -flt(row.qty * row.conversion_factor, PRECISION) for row in doc.items}
        if (receipt.docstatus != 1 or not doc.is_return or doc.update_stock or doc.is_pos or doc.payments
                or case.sales_invoice != doc.return_against or original.company != doc.company
                or len(actual) != len(doc.items) or actual != dict(quantities)
                or any(row.delivery_note != original.name for row in doc.items)):
            frappe.throw(_("The credit draft must match the received goods."))


def has_permission(doc, ptype=None, user=None):
    return frappe.has_permission(STOCK, "read", doc=doc.delivery_note, user=user)


def permission_query(user=None):
    user = user or frappe.session.user
    if not frappe.has_permission(STOCK, "read", user=user):
        return "1 = 0"
    allowed = DatabaseQuery(STOCK, user=user).execute(fields=["name"], limit_page_length=0, order_by="", run=False)
    return f"`tabReturn Intake`.`delivery_note` in ({allowed})"


def queue(company, sales_order=None):
    _require(STOCK_ROLES | ACCOUNTS_ROLES)
    frappe.get_doc("Company", company).check_permission("read")
    filters = {"company": company, "docstatus": 1, "is_return": 0}
    if sales_order:
        order = frappe.get_doc("Sales Order", sales_order)
        order.check_permission("read")
        if order.company != company:
            return []
        filters["name"] = ["in", frappe.get_all("Delivery Note Item", filters={"against_sales_order": sales_order}, pluck="parent")]
    cases = frappe.get_all(INTAKE, filters={"company": company},
                           fields=["name", "delivery_note", "return_delivery", "credit_note"],
                           order_by="creation desc")
    by_delivery = defaultdict(list)
    for case in cases:
        by_delivery[case.delivery_note].append(case)
    deliveries = frappe.get_list(STOCK, filters=filters, fields=["name", "custom_nova_poshta_ttn",
        "custom_nova_poshta_status", "custom_nova_poshta_status_code"], limit_page_length=0)
    rows = []
    for delivery in deliveries:
        active = by_delivery[delivery.name]
        status = delivery.custom_nova_poshta_status or ""
        carrier_flag = delivery.custom_nova_poshta_status_code in {"102", "103"} or status.startswith("Повернення:")
        if not active and not carrier_flag:
            continue
        for case in active or [frappe._dict()]:
            posted = frappe.db.get_value(STOCK, case.return_delivery, "docstatus") if case.return_delivery else None
            state = {0: "Stock Return Draft", 1: "Goods Received", 2: "Return Cancelled"}.get(posted)
            accounting = settlement = None
            if _has_accounts_access() and case.name:
                payment = progress(case.name)
                credit_state = {0: "Credit Draft", 1: "Credit Posted", 2: "Credit Cancelled"}.get(payment.get("credit_status"))
                accounting = _(credit_state) if credit_state else payment.get("invoice_state")
                settlement = payment.get("credit_settlement")
            rows.append({"delivery_note": delivery.name, "waybill": delivery.custom_nova_poshta_ttn, "carrier_status": status,
                         "intake": case.name, "state": _(state or ("Receiving Return" if case.name else "Awaiting Return")),
                         "accounting": accounting, "credit_settlement": settlement})
    return rows
