from frappe import _
from frappe.utils import cint

from warehouse_core.automation import cod_enabled
from warehouse_core.cod_reconciliation import report_rows


def execute(filters=None):
    filters = filters or {}
    columns = [{"fieldname": field, "label": _(label), "fieldtype": type_,
                "options": options, "width": width}
               for field, label, type_, options, width in (
        ("waybill", "Waybill", "Data", None, 135),
        ("carrier_status", "Nova Poshta Status", "Data", None, 215),
        ("payment_status", "COD Payment Status", "Data", None, 160),
        ("reason", "Review Reason", "Data", None, 290),
        ("delivery_note", "Delivery Note", "Link", "Delivery Note", 150),
        ("sales_invoice", "Sales Invoice", "Link", "Sales Invoice", 150),
        ("expected_gross", "Expected COD Amount", "Currency", "UAH", 130),
        ("expected_fee", "Expected Payout Fee", "Currency", "UAH", 130),
        ("gross", "Payout Gross", "Currency", "UAH", 130),
        ("fee", "Payout Fee", "Currency", "UAH", 115),
        ("net", "Payout Net", "Currency", "UAH", 115),
        ("paid_on", "Payout Date", "Date", None, 115),
        ("payout_references", "Payout References", "Data", None, 175),
        ("bank_reference", "Bank Statement Reference", "Data", None, 170),
        ("reviewed_by", "Reviewed By", "Link", "User", 140),
        ("reviewed_at", "Reviewed At", "Datetime", None, 155),
    )]
    if not cod_enabled():
        return columns, [], _("Enable COD Reconciliation in Automation Settings.")
    rows = report_rows(filters["company"], filters.get("sales_order")) if filters.get("company") else []
    if cint(filters.get("exceptions_only")):
        exceptions = {_("Needs Review"), _("Awaiting Payout")}
        rows = [row for row in rows if row.payment_status in exceptions]
    return columns, rows
