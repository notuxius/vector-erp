"""NovaPay cash-on-delivery evidence for submitted Nova Poshta deliveries."""
import csv
import re
from collections import defaultdict
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from io import StringIO

import frappe
from frappe import _
from frappe.utils import add_to_date, cint, escape_html, now_datetime

from warehouse_core import nova_poshta
from warehouse_core.automation import cod_enabled, lock_document, source_key

SETTLEMENT = "COD Settlement"
PAYOUT = "NovaPay Payout"
ROLES = {"Accounts User", "Accounts Manager", "System Manager"}
HEADER = ("reference", "waybill", "paid_on", "gross", "fee", "net")
PAYOUT_FIELDS = ["name", *HEADER, "correction_count"]
REVIEW_ROLES = ["Accounts Manager", "System Manager"]
CENTS = Decimal("0.01")
DELIVERED = {"9", "10", "11"}


def allow_company(company, *, write=False):
    if not cod_enabled():
        frappe.throw(_("Enable COD Reconciliation in Automation Settings."))
    frappe.only_for(list(ROLES))
    frappe.get_doc("Company", company).check_permission("read")
    if write:
        # Serialize evidence imports, registration and review within each company.
        frappe.db.get_value("Company", company, "name", for_update=True)


def _amount(value):
    value = str(value).strip()
    if not re.fullmatch(r"[0-9]{1,10}(?:[.,][0-9]{1,2})?", value):
        raise ValueError
    return Decimal(value.replace(",", ".")).quantize(CENTS)


def _money(value):
    return Decimal(str(value or 0)).quantize(CENTS, ROUND_HALF_UP)


def _valid_waybill(value):
    return bool(re.fullmatch(r"[0-9]{14}", value or "") and value != "00000000000000")


def _parse(content):
    if not isinstance(content, str) or len(content.encode("utf-8")) > 500_000:
        frappe.throw(_("Choose a NovaPay CSV of at most 500 KB."))
    source = StringIO(content.lstrip("\ufeff"), newline="")
    delimiter = ";" if ";" in source.readline() else ","
    source.seek(0)
    reader = csv.reader(source, delimiter=delimiter, strict=True)
    rows = []
    try:
        if tuple(next(reader, [])) != HEADER:
            frappe.throw(_("Use the columns reference, waybill, paid_on, gross, fee, net in that order."))
        for row in reader:
            if not row or all(not cell.strip() for cell in row):
                continue
            if len(rows) == 2000:
                frappe.throw(_("Import at most 2,000 NovaPay payout rows at a time."))
            reference, waybill, paid_on, gross, fee, net = (cell.strip() for cell in row)
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/\-]{0,99}", reference) or not _valid_waybill(waybill):
                raise ValueError
            if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", paid_on):
                raise ValueError
            paid_on = date.fromisoformat(paid_on)
            gross, fee, net = map(_amount, (gross, fee, net))
            if gross <= 0:
                raise ValueError
            rows.append(dict(zip(HEADER, (reference, waybill, paid_on, gross, fee, net), strict=True)))
    except (ValueError, csv.Error):
        frappe.throw(_("Invalid NovaPay payout on CSV line {0}.").format(reader.line_num))
    if not rows:
        frappe.throw(_("The NovaPay CSV contains no payout rows."))
    return rows


def _linked_invoice(delivery, invoice):
    return (delivery.docstatus == 1 and not delivery.is_return and invoice.docstatus == 1
            and not invoice.is_return and invoice.currency == "UAH"
            and invoice.company == delivery.company and invoice.customer == delivery.customer
            and any(item.delivery_note == delivery.name for item in invoice.items))


@frappe.whitelist(methods=["POST"])
def register(company: str, delivery_note: str, sales_invoice: str, expected_gross, expected_fee, correction_reason=None):
    allow_company(company, write=True)
    if correction_reason is not None:
        frappe.only_for(REVIEW_ROLES)
        correction_reason = _correction_reason(correction_reason)
    delivery = lock_document("Delivery Note", delivery_note)
    invoice = lock_document("Sales Invoice", sales_invoice)
    delivery.check_permission("read")
    invoice.check_permission("read")
    waybill = delivery.custom_nova_poshta_ttn
    if delivery.company != company or not _linked_invoice(delivery, invoice) or not _valid_waybill(waybill):
        frappe.throw(_("Choose a submitted delivery with a valid Nova Poshta waybill and its linked UAH sales invoice."))
    try:
        gross, fee = _amount(expected_gross), _amount(expected_fee)
    except ValueError:
        frappe.throw(_("Enter the expected payout amount and fee in UAH."))
    if gross <= 0 or fee > gross:
        frappe.throw(_("The expected payout must be positive and the fee cannot exceed it."))
    existing = frappe.db.get_value(SETTLEMENT, {"delivery_note": delivery_note},
                                   ["name", "waybill", "sales_invoice", "expected_gross", "expected_fee"],
                                   as_dict=True, for_update=True)
    if existing:
        if (existing.waybill, existing.sales_invoice, _money(existing.expected_gross), _money(existing.expected_fee)) == (
                waybill, sales_invoice, gross, fee):
            return existing.name
        if not correction_reason or existing.waybill != waybill or existing.sales_invoice != sales_invoice:
            frappe.throw(_("This delivery already has a COD registration with different terms."))
    elif correction_reason:
        frappe.throw(_("Register this delivery for COD reconciliation first."))
    name = existing.name if existing else source_key(company, waybill)
    if not existing and frappe.db.get_value(SETTLEMENT, name, "name", for_update=True):
        frappe.throw(_("This waybill is already registered to another delivery."))
    invoiced = frappe.db.get_values(SETTLEMENT, {"sales_invoice": sales_invoice, "name": ["!=", name]},
                                     "expected_gross", for_update=True)
    if gross + sum(_money(row[0]) for row in invoiced) > _money(invoice.rounded_total or invoice.grand_total):
        frappe.throw(_("The registered COD amounts exceed the sales invoice total."))
    if existing:
        settlement = lock_document(SETTLEMENT, name)
        _audit_correction(settlement, correction_reason, ("expected_gross", "expected_fee", "bank_reference"))
        settlement.update({"expected_gross": gross, "expected_fee": fee, "review_signature": None})
        settlement.save(ignore_permissions=True)
    else:
        frappe.get_doc({"doctype": SETTLEMENT, "company": company, "delivery_note": delivery_note,
                        "sales_invoice": sales_invoice, "waybill": waybill, "expected_gross": gross,
                        "expected_fee": fee}).insert(ignore_permissions=True, set_name=name)
    return name


@frappe.whitelist(methods=["POST"])
def import_payouts(company: str, content: str):
    allow_company(company, write=True)
    rows = _parse(content)
    new = {}
    for row in rows:
        name = source_key(company, f"{row['reference']}\0{row['waybill']}")
        existing = new.get(name) or frappe.db.get_value(PAYOUT, name, list(HEADER), as_dict=True, for_update=True)
        if existing:
            if any((_money(existing[key]) if key in ("gross", "fee", "net") else existing[key]) != row[key]
                   for key in HEADER):
                frappe.throw(_("A payout with the same reference and waybill already has different values."))
        else:
            new[name] = row
    for name, row in new.items():
        frappe.get_doc({"doctype": PAYOUT, "company": company, **row}).insert(ignore_permissions=True, set_name=name)
    return {"imported": len(new), "duplicates": len(rows) - len(new)}


@frappe.whitelist(methods=["POST"])
def correct_payout(company: str, content: str, correction_reason: str):
    allow_company(company, write=True)
    frappe.only_for(REVIEW_ROLES)
    reason = _correction_reason(correction_reason)
    rows = _parse(content)
    if len(rows) != 1:
        frappe.throw(_("Upload a CSV with exactly one corrected payout row."))
    row = rows[0]
    name = source_key(company, f"{row['reference']}\0{row['waybill']}")
    if not frappe.db.get_value(PAYOUT, name, "name", for_update=True):
        frappe.throw(_("Import the original payout before correcting it."))
    payout = lock_document(PAYOUT, name)
    fields = ("paid_on", "gross", "fee", "net")
    if all((payout.get(field) if field == "paid_on" else _money(payout.get(field))) == row[field] for field in fields):
        return
    _audit_correction(payout, reason, fields)
    payout.update({**row, "correction_count": cint(payout.correction_count) + 1})
    payout.save(ignore_permissions=True)


def _correction_reason(value):
    reason = str(value or "").strip()
    if not reason or len(reason) > 500:
        frappe.throw(_("Enter a correction reason of up to 500 characters."))
    return reason


def _audit_correction(doc, reason, fields):
    original = ", ".join(f"{_(doc.meta.get_label(field))} = {doc.get(field) or 0}" for field in fields)
    doc.add_comment("Comment", escape_html(_("Correction noted as {0}. Previous values were {1}.").format(reason, original)))


def _assessment(settlement, delivery, invoice, payouts):
    if not _linked_invoice(delivery, invoice) or delivery.custom_nova_poshta_ttn != settlement.waybill:
        return "Needs Review", "The delivery, waybill, or linked invoice has changed."
    delivered = delivery.custom_nova_poshta_status_code in DELIVERED
    if not payouts:
        if delivered:
            return "Awaiting Payout", "The parcel is delivered and no payout has been imported."
        return "No Payout Recorded", ""
    if any(_money(row.gross) != _money(row.net) + _money(row.fee) for row in payouts):
        return "Needs Review", "At least one payout has a gross, fee, and net mismatch."
    if sum(_money(row.gross) for row in payouts) != _money(settlement.expected_gross):
        return "Needs Review", "The payout gross differs from the expected amount."
    if sum(_money(row.fee) for row in payouts) != _money(settlement.expected_fee):
        return "Needs Review", "The payout fee differs from the expected fee."
    if not delivered:
        return "Needs Review", "Nova Poshta has not confirmed delivery of this parcel."
    if settlement.review_signature == _signature(payouts):
        return "Reconciled", ""
    return "Ready for Review", ""


def _signature(payouts):
    return source_key("novapay", "\n".join(sorted(
        f"{row.name}:{row.correction_count}" if row.get("correction_count") else row.name for row in payouts)))


@frappe.whitelist(methods=["POST"])
def confirm(company: str, delivery_note: str, bank_reference: str):
    allow_company(company, write=True)
    frappe.only_for(REVIEW_ROLES)
    bank_reference = (bank_reference or "").strip()
    if not re.fullmatch(r"[\w./ -]{1,140}", bank_reference):
        frappe.throw(_("Enter the bank statement reference used to verify the payout."))
    name = frappe.db.get_value(SETTLEMENT, {"delivery_note": delivery_note, "company": company},
                               "name", for_update=True)
    if not name:
        frappe.throw(_("Register this delivery for COD reconciliation first."))
    settlement = lock_document(SETTLEMENT, name)
    delivery = lock_document("Delivery Note", delivery_note)
    invoice = lock_document("Sales Invoice", settlement.sales_invoice)
    delivery.check_permission("read")
    invoice.check_permission("read")
    payouts = frappe.db.get_values(PAYOUT, {"company": company, "waybill": settlement.waybill},
                                   PAYOUT_FIELDS, as_dict=True, for_update=True)
    state, _reason = _assessment(settlement, delivery, invoice, payouts)
    if state == "Reconciled" and settlement.bank_reference == bank_reference:
        return
    if state != "Ready for Review":
        frappe.throw(_("Only matching payouts awaiting review can be confirmed."))
    settlement.update({"bank_reference": bank_reference, "reviewed_by": frappe.session.user,
                       "reviewed_at": now_datetime(), "review_signature": _signature(payouts)})
    settlement.save(ignore_permissions=True)


def report_rows(company, sales_order=None):
    allow_company(company)
    filters = {"company": company}
    if sales_order:
        order = frappe.get_doc("Sales Order", sales_order)
        order.check_permission("read")
        if order.company != company:
            return []
        notes = frappe.db.get_all("Delivery Note Item", filters={"against_sales_order": sales_order},
                                  pluck="parent")
        filters["delivery_note"] = ["in", notes]
    settlements = frappe.get_all(SETTLEMENT, filters=filters, fields=["*"], order_by="modified desc")
    payout_filters = {"company": company}
    if sales_order:
        payout_filters["waybill"] = ["in", [row.waybill for row in settlements]]
    by_waybill = defaultdict(list)
    for row in frappe.get_all(PAYOUT, filters=payout_filters, fields=PAYOUT_FIELDS, order_by="paid_on desc, name"):
        by_waybill[row.waybill].append(row)
    rows = []
    for settlement in settlements:
        payouts = by_waybill.pop(settlement.waybill, [])
        delivery = frappe.get_doc("Delivery Note", settlement.delivery_note)
        invoice = frappe.get_doc("Sales Invoice", settlement.sales_invoice)
        if not delivery.has_permission("read") or not invoice.has_permission("read"):
            continue
        state, reason = _assessment(settlement, delivery, invoice, payouts)
        rows.append(frappe._dict(
            waybill=settlement.waybill, delivery_note=delivery.name, sales_invoice=invoice.name,
            expected_gross=settlement.expected_gross, expected_fee=settlement.expected_fee,
            carrier_status=delivery.custom_nova_poshta_status, payment_status=_(state), reason=_(reason) if reason else "",
            bank_reference=settlement.bank_reference if state == "Reconciled" else None,
            reviewed_by=settlement.reviewed_by if state == "Reconciled" else None,
            reviewed_at=settlement.reviewed_at if state == "Reconciled" else None, **_totals(payouts)))
    for waybill, payouts in by_waybill.items():
        rows.append(frappe._dict(waybill=waybill, payment_status=_("Needs Review"),
                                reason=_("No COD delivery is registered for this waybill."), **_totals(payouts)))
    return rows


def _totals(payouts):
    return {"paid_on": payouts[0].paid_on if payouts else None,
            "payout_references": ", ".join(dict.fromkeys(row.reference for row in payouts)),
            **{key: sum(_money(row[key]) for row in payouts) for key in ("gross", "fee", "net")}}


def enqueue_tracking():
    if _tracking_enabled():
        frappe.enqueue(refresh_tracking, job_id="vector-cod-tracking", deduplicate=True, timeout=300)


def _tracking_enabled():
    return cod_enabled() and frappe.db.get_single_value("Automation Settings", "enable_cod_tracking_refresh")


def refresh_tracking():
    if not _tracking_enabled():
        return
    cutoff = add_to_date(now_datetime(), minutes=-30)
    pending = frappe.db.sql("""
        select s.name, s.company, s.delivery_note, s.waybill
        from `tabCOD Settlement` s
        join `tabDelivery Note` d on d.name = s.delivery_note and d.custom_nova_poshta_ttn = s.waybill
        join `tabNova Poshta Settings` n on n.name = s.company and n.enabled = 1
        where d.docstatus = 1 and coalesce(d.custom_nova_poshta_status_code, '') not in ('9', '11')
            and (s.last_tracking_attempt is null or s.last_tracking_attempt < %(cutoff)s)
            and (d.custom_nova_poshta_checked_at is null or d.custom_nova_poshta_checked_at < %(cutoff)s)
        order by s.last_tracking_attempt, s.creation, s.name limit 100
    """, {"cutoff": cutoff}, as_dict=True)
    by_company = defaultdict(list)
    for row in pending:
        by_company[row.company].append(row)
    for company, rows in by_company.items():
        try:
            statuses = nova_poshta.fetch_tracking(company, [row.waybill for row in rows])
        except nova_poshta.CarrierError:
            statuses = {}
        # New attempts go to the back of the queue even if the carrier is unavailable.
        for row in rows:
            frappe.db.set_value(SETTLEMENT, row.name, "last_tracking_attempt", now_datetime(), update_modified=False)
            if row.waybill in statuses:
                nova_poshta.store_tracking(row.delivery_note, row.waybill, statuses[row.waybill])
