"""Order-level financial visibility based on the native Gross Profit report."""
from collections import defaultdict

import frappe
from erpnext.accounts.report.gross_profit.gross_profit import GrossProfitGenerator
from frappe import _
from frappe.utils import flt, nowdate


@frappe.whitelist(methods=["GET"])
def summarize(sales_order: str):
    frappe.only_for("Accounts Manager")
    order = frappe.get_doc("Sales Order", sales_order)
    order.check_permission("read")
    frappe.get_doc("Company", order.company).check_permission("read")
    frappe.has_permission("Sales Invoice", "read", throw=True)
    frappe.has_permission("Order Direct Cost", "read", throw=True)
    result = {"currency": frappe.get_cached_value("Company", order.company, "default_currency")}

    names = frappe.get_all("Sales Invoice Item", filters={"sales_order": order.name, "docstatus": 1,
                                                         "parenttype": "Sales Invoice"}, pluck="parent", distinct=True)
    if not names:
        return {**result, "issue": _("Post a Sales Invoice for this order to see its profitability.")}
    returns = frappe.get_all("Sales Invoice", filters={"return_against": ["in", names], "docstatus": 1}, pluck="name")
    invoices = {name: frappe.get_doc("Sales Invoice", name) for name in dict.fromkeys([*names, *returns])}
    for invoice in invoices.values():
        invoice.check_permission("read")
        if invoice.company != order.company or invoice.is_opening == "Yes":
            return {**result, "issue": _("Review the order's linked invoices before calculating profitability.")}
        if any(row.sales_order != order.name and (row.sales_order or not invoice.return_against) for row in invoice.items):
            return {**result, "issue": _("A linked invoice combines orders or contains unallocated items.")}

    date_from = min(invoice.posting_date for invoice in invoices.values())
    date_to = max([nowdate(), *(str(invoice.posting_date) for invoice in invoices.values())])
    native = OrderGrossProfit(frappe._dict(company=order.company, from_date=date_from, to_date=date_to,
                                          group_by="Invoice", include_returned_invoices=1), invoices)
    headers = [row for row in native.si_list if row.indent == 0 and row.invoice_or_item in invoices]
    revenue = flt(sum(row.base_amount for row in headers), native.currency_precision)
    expected_revenue = flt(sum(invoice.base_net_total for invoice in invoices.values()), native.currency_precision)
    if revenue != expected_revenue or any(
        row.indent == 1 and row.qty and not row.buying_amount and row.item_code
        and frappe.get_cached_value("Item", row.item_code, "is_stock_item") for row in native.si_list
    ):
        return {**result, "issue": _("A linked invoice has incomplete revenue or stock cost data.")}

    cost_names = frappe.get_all("Order Direct Cost", filters={"sales_order": order.name, "docstatus": 1}, pluck="name")
    breakdown = defaultdict(float)
    for name in cost_names:
        cost = frappe.get_doc("Order Direct Cost", name)
        cost.check_permission("read")
        breakdown[cost.cost_type] += cost.amount
    cogs = flt(sum(row.buying_amount for row in headers), native.currency_precision)
    gross = flt(revenue - cogs, native.currency_precision)
    direct_cost = flt(sum(breakdown.values()), native.currency_precision)
    contribution = flt(gross - direct_cost, native.currency_precision)
    return {**result, "revenue": revenue, "cogs": cogs, "gross_profit": gross, "direct_cost": direct_cost,
            "costs": dict(breakdown), "contribution": contribution,
            "contribution_percent": flt(contribution * 100 / revenue, 2) if revenue > 0 else None}


class OrderGrossProfit(GrossProfitGenerator):
    def __init__(self, filters, invoices):
        self.invoice_names = set(invoices)
        super().__init__(filters)

    def prepare_invoice_query(self):
        return super().prepare_invoice_query().where(
            frappe.qb.DocType("Sales Invoice").name.isin(sorted(self.invoice_names))
        )

    def get_returned_invoice_items(self):
        super().get_returned_invoice_items()
        for mapping in (self.returned_invoices, self.legacy_returned_invoices):
            for invoice in list(mapping):
                if invoice not in self.invoice_names:
                    del mapping[invoice]
                    continue
                mapping[invoice] = {line: [row for row in rows if row.name in self.invoice_names]
                                    for line, rows in mapping[invoice].items()}
