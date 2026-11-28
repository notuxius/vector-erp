"""Read monobank acquiring evidence against an existing ERPNext invoice."""
import re
from decimal import Decimal, ROUND_HALF_UP

import frappe
import requests
from frappe import _
from frappe.utils import now_datetime

from warehouse_core.automation import lock_document, payment_checks_enabled, source_key

STATUS_URL = "https://api.monobank.ua/api/merchant/invoice/status"


@frappe.whitelist(methods=["POST"])
def verify_monobank(sales_invoice: str, invoice_id: str):
    if not payment_checks_enabled():
        frappe.throw(_("Enable payment verification in Automation Settings."))
    frappe.has_permission("Payment Evidence", "read", throw=True)
    if not re.fullmatch(r"[A-Za-z0-9_-]{5,140}", invoice_id or ""):
        frappe.throw(_("Enter a valid monobank invoice ID."))
    invoice = frappe.get_doc("Sales Invoice", sales_invoice)
    invoice.check_permission("read")
    _eligible(invoice)
    account_name = frappe.db.get_value("Monobank Account", {"company": invoice.company, "enabled": 1}, "name")
    if not account_name:
        frappe.throw(_("Configure an enabled monobank account for this company."))
    account = frappe.get_doc("Monobank Account", account_name)
    try:
        source = fetch_status(invoice_id, account.get_password("merchant_token"))
    except (requests.RequestException, ValueError):
        frappe.throw(_("Monobank could not verify this invoice ID. Check the account and try again."))

    current = lock_document("Monobank Account", account.name)
    if not payment_checks_enabled() or not current.enabled or current.modified != account.modified:
        frappe.throw(_("The payment account changed during verification. Run the check again."))
    invoice = lock_document("Sales Invoice", sales_invoice)
    invoice.check_permission("read")
    _eligible(invoice)
    expected = Decimal(str(invoice.rounded_total or invoice.grand_total)).quantize(Decimal("0.01"), ROUND_HALF_UP)
    status = verify_source(source, invoice_id, invoice.name, int(expected * 100))

    name = source_key("monobank", invoice_id)
    if frappe.db.exists("Payment Evidence", name):
        evidence = lock_document("Payment Evidence", name)
        evidence.check_permission("read")
        if evidence.sales_invoice != invoice.name or evidence.company != invoice.company:
            frappe.throw(_("This provider invoice is linked to another ERP invoice."))
    else:
        evidence = frappe.get_doc({"doctype": "Payment Evidence", "sales_invoice": invoice.name,
                                   "company": invoice.company, "provider_invoice": invoice_id, "currency": "UAH"})
    evidence.update({"amount": str(expected), "provider_status": source["status"], "verification_status": status,
                     "checked_by": frappe.session.user, "checked_at": now_datetime()})
    if evidence.is_new():
        evidence.insert(ignore_permissions=True, set_name=name)
    else:
        evidence.save(ignore_permissions=True)
    return {"name": name, "status": status}


def _eligible(invoice):
    if invoice.docstatus != 1 or invoice.is_return or invoice.currency != "UAH":
        frappe.throw(_("Choose a submitted UAH sales invoice for payment verification."))


def fetch_status(invoice_id, token):
    response = requests.get(STATUS_URL, params={"invoiceId": invoice_id}, headers={"X-Token": token},
                            timeout=15, allow_redirects=False)
    response.raise_for_status()
    if response.status_code != 200:
        raise ValueError("Unexpected monobank response")
    return response.json()


def verify_source(source, invoice_id, reference, minor_units):
    if (not isinstance(source, dict) or source.get("invoiceId") != invoice_id
            or source.get("reference") != reference or source.get("ccy") != 980
            or source.get("amount") != minor_units or minor_units <= 0):
        frappe.throw(_("The provider reference, amount, or currency does not match the ERP invoice."))
    status = source.get("status")
    if not isinstance(status, str) or not re.fullmatch(r"[a-z_]{2,40}", status):
        frappe.throw(_("Monobank returned an invalid payment status."))
    if status == "success" and source.get("finalAmount") == minor_units:
        return "Payment Verified"
    if status in {"created", "processing", "hold"}:
        return "Pending"
    return "Needs Review"
