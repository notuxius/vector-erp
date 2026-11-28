"""Opt-in local loyalty pilot for paid UAH transactions at Vector ERP POS."""

import json
import re
from collections import defaultdict
from decimal import Decimal

import frappe
from frappe import _
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields
from frappe.query_builder.functions import Sum
from frappe.utils import cint

from warehouse_core.automation import source_key
from warehouse_core.loyalty_amounts import cents, decimal, earn, reversed_earn

CARD = "Loyalty Card"
ENTRY = "Loyalty Transaction"
CARD_FIELD = "custom_vector_loyalty_card"
PROFILE_FIELD = "custom_vector_loyalty_pilot"
SALE = "Earn"
RETURN = "Reverse Earning"
CANCEL_SALE = "Cancel Earning"
CANCEL_RETURN = "Restore Earning"
POS = "POS Invoice"
INVOICE = "Sales Invoice"
CODE = re.compile(r"VC-[0-9A-F]{32}\Z")


def install_fields():
    fields = {
        "POS Profile": [{
            "fieldname": PROFILE_FIELD, "label": "Enable Loyalty Pilot", "fieldtype": "Check",
            "default": "0", "insert_after": "company",
        }],
    }
    for doctype in (POS, INVOICE):
        fields[doctype] = [{
            "fieldname": CARD_FIELD, "label": CARD, "fieldtype": "Data", "read_only": 1,
            "hidden": 1, "print_hide": 1, "no_copy": 1, "insert_after": "customer",
        }]
    create_custom_fields(fields)


def _permitted_company(company):
    permission = "select" if frappe.only_has_select_perm("Company") else "read"
    return frappe.has_permission("Company", permission, doc=company)


def _permitted_customer(customer):
    permission = "select" if frappe.only_has_select_perm("Customer") else "read"
    return frappe.has_permission("Customer", permission, doc=customer)


def _profile(name):
    return frappe.db.get_value("POS Profile", name, ("company", "disabled", PROFILE_FIELD), as_dict=True) if name else None


def _cashier_profile(name):
    from erpnext.selling.page.point_of_sale.point_of_sale import check_pos_profile_access

    check_pos_profile_access(name)
    profile = _profile(name)
    if not profile or not _permitted_company(profile.company) or not frappe.db.exists("POS Opening Entry", {
        "user": frappe.session.user, "pos_profile": name, "company": profile.company,
        "pos_closing_entry": ["in", ["", None]], "docstatus": 1, "status": "Open",
    }):
        frappe.throw(_("Open a POS shift for this profile to use loyalty."), frappe.PermissionError)
    if profile.disabled or not cint(profile[PROFILE_FIELD]):
        frappe.throw(_("The loyalty pilot is disabled for this POS profile."))
    return profile


def _find_card(code, company):
    if not isinstance(code, str):
        return None
    code = code.strip().upper()
    if CODE.fullmatch(code):
        return frappe.db.get_value(CARD, {"name": code, "company": company, "enabled": 1},
                                   ("name", "customer", "tier", "earn_rate"), as_dict=True)
    return None


def _balance(card):
    entry = frappe.qb.DocType(ENTRY)
    amount = frappe.qb.from_(entry).select(Sum(entry.amount)).where(entry.card == card).run()[0][0]
    return cents(amount)


def _details(card):
    return {
        "code": card.name,
        "customer_name": frappe.db.get_value("Customer", card.customer, "customer_name"),
        "tier": card.tier, "rate": float(card.earn_rate),
        "balance": _balance(card.name) / 100,
    }


@frappe.whitelist(methods=["POST"])
def lookup(pos_profile, code, customer=None):
    profile = _cashier_profile(pos_profile)
    card = _find_card(code, profile.company)
    if not card or not _permitted_customer(card.customer):
        frappe.throw(_("Loyalty card is unavailable for this POS profile."))
    if card.customer != customer:
        frappe.throw(_("Select the customer linked to this card before scanning it."))
    return _details(card)


@frappe.whitelist(methods=["POST"])
def preview(card):
    import pyqrcode

    doc = frappe.get_doc(CARD, card)
    doc.check_permission("read")
    if not _permitted_company(doc.company):
        frappe.throw(_("You do not have access to this company."), frappe.PermissionError)
    return {**_details(doc), "program": doc.company,
            "qr": pyqrcode.create(doc.name, error="M").text(quiet_zone=4).splitlines()}


def _primary_pos(doc):
    return doc.doctype == POS or (
        doc.doctype == INVOICE and doc.is_pos and doc.get("is_created_using_pos") and not doc.get("is_consolidated")
    )


def _paid(doc):
    total = cents(doc.rounded_total or doc.grand_total)
    cash_paid = cents(doc.paid_amount) - cents(doc.change_amount)
    return total > 0 and cash_paid >= total and not cents(doc.outstanding_amount)


def _valid_card(doc):
    profile = _cashier_profile(doc.pos_profile)
    if profile.company != doc.company:
        frappe.throw(_("Loyalty card is unavailable for this POS profile."))
    card = frappe.db.get_value(CARD, doc.get(CARD_FIELD),
                               ("name", "company", "customer", "enabled", "earn_rate"), as_dict=True, for_update=True)
    if not card or not card.enabled or card.company != doc.company or card.customer != doc.customer \
            or not _permitted_customer(doc.customer):
        frappe.throw(_("Loyalty card is unavailable for this POS profile."))
    if doc.get("loyalty_program") or doc.get("redeem_loyalty_points") or frappe.db.get_value(
        "Customer", doc.customer, "loyalty_program"
    ):
        frappe.throw(_("This customer already uses an ERPNext loyalty program. Remove the pilot card to continue."))
    if doc.currency != "UAH" or not _paid(doc):
        frappe.throw(_("A pilot card requires a fully paid sale in UAH. Complete payment or remove the card."))
    return card


def _entry_key(doctype, name, kind):
    return source_key(doctype, f"{kind}\0{name}")


def _find_entry(doctype, name, kind):
    return frappe.db.get_value(ENTRY, {"event_key": _entry_key(doctype, name, kind)},
                               ("name", "card", "company", "basis", "amount", "earn_rate", "quantities"),
                               as_dict=True, for_update=True)


def _append(doc, card, kind, amount, *, sale=None, basis=None, rate=None, quantities=None):
    event_key = _entry_key(doc.doctype, doc.name, kind)
    if frappe.db.get_value(ENTRY, {"event_key": event_key}, "name", for_update=True):
        return
    frappe.get_doc({
        "doctype": ENTRY, "event_key": event_key, "company": doc.company, "card": card,
        "event_type": kind, "receipt_type": doc.doctype, "receipt": doc.name,
        "amount": Decimal(amount) / 100, "earn_rate": rate,
        "sale": sale, "basis": json.dumps(basis) if basis is not None else None,
        "quantities": json.dumps(quantities, default=str) if quantities is not None else None,
    }).insert(ignore_permissions=True)


def on_submit(doc, method=None):
    if doc.get("is_consolidated"):
        return
    if doc.is_return:
        if doc.return_against:
            _adjust_return(doc, cancelling=False)
        return
    if not doc.get(CARD_FIELD) or not _primary_pos(doc):
        return
    card = _valid_card(doc)
    # Customer discounts are reflected in net_amount. Taxes and cash rounding do not earn.
    basis = {
        row.name: {"qty": str(decimal(row.stock_qty)), "cents": cents(row.net_amount)}
        for row in doc.items if decimal(row.stock_qty) > 0 and cents(row.net_amount) >= 0
    }
    rate = decimal(card.earn_rate)
    _append(doc, card.name, SALE, earn(basis, rate), basis=basis, rate=rate)


def on_cancel(doc, method=None):
    if doc.get("is_consolidated"):
        return
    if doc.is_return:
        if doc.return_against:
            _adjust_return(doc, cancelling=True)
        return
    sale = _locked_sale(doc.doctype, doc.name)
    if sale:
        quantities, amount = _returns_so_far(sale.name, doc.company)
        if any(quantities.values()):
            frappe.throw(_("Cancel the loyalty returns before cancelling the original sale."))
        _append(doc, sale.card, CANCEL_SALE, -cents(sale.amount) - amount, sale=sale.name)


def _locked_sale(doctype, name):
    # Lock the same card row as earnings before taking current ledger reads.
    card = frappe.db.get_value(doctype, name, CARD_FIELD)
    if not card:
        return None
    frappe.db.get_value(CARD, card, "name", for_update=True)
    return _find_entry(doctype, name, SALE)


def _returns_so_far(sale, company):
    entries = frappe.db.get_values(ENTRY, {
        "sale": sale, "company": company, "event_type": ["in", [RETURN, CANCEL_RETURN]],
    }, ("quantities", "amount"), as_dict=True, for_update=True)
    quantities = defaultdict(Decimal)
    for entry in entries:
        for key, qty in json.loads(entry.quantities).items():
            quantities[key] += decimal(qty)
    return quantities, sum(cents(entry.amount) for entry in entries)


def _return_quantities(doc, basis):
    quantities = defaultdict(Decimal)
    field = "pos_invoice_item" if doc.doctype == POS else "sales_invoice_item"
    for row in doc.items:
        source = row.get(field)
        if not source:
            frappe.throw(_("Create the return from the original loyalty receipt."))
        if source in basis:
            quantities[source] += abs(decimal(row.stock_qty))
    return quantities


def _adjust_return(doc, *, cancelling):
    sale = _locked_sale(doc.doctype, doc.return_against)
    if not sale:
        if not cancelling and doc.doctype == INVOICE and _has_consolidated_loyalty(doc):
            frappe.throw(_("Create the return from the original POS receipt, using the POS return workflow."))
        return
    if sale.company != doc.company:
        frappe.throw(_("Create the return from the original loyalty receipt."))
    kind = CANCEL_RETURN if cancelling else RETURN
    if _find_entry(doc.doctype, doc.name, kind):
        return
    basis = json.loads(sale.basis)
    if cancelling:
        original = _find_entry(doc.doctype, doc.name, RETURN)
        if not original:
            return
        delta = {key: -decimal(qty) for key, qty in json.loads(original.quantities).items()}
    else:
        delta = _return_quantities(doc, basis)
    quantities, amount = _returns_so_far(sale.name, doc.company)
    for key, qty in delta.items():
        quantities[key] += qty
    try:
        target = -reversed_earn(basis, quantities, sale.earn_rate)
    except ValueError:
        frappe.throw(_("Returned quantities exceed the original loyalty receipt."))
    _append(doc, sale.card, kind, target - amount, sale=sale.name, quantities=delta)


def _has_consolidated_loyalty(doc):
    invoice = frappe.qb.DocType(POS)
    entry = frappe.qb.DocType(ENTRY)
    return bool(
        frappe.qb.from_(invoice).inner_join(entry).on(entry.receipt == invoice.name)
        .select(entry.name)
        .where((invoice.consolidated_invoice == doc.return_against) & (entry.event_type == SALE)
               & (entry.receipt_type == POS) & (entry.company == doc.company))
        .limit(1).run()
    )
