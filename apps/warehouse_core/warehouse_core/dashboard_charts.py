"""Read-only chart data, aggregated only after Frappe applies record permissions."""
from decimal import Decimal

import frappe
from frappe.utils import add_months, getdate, nowdate
from pypika import CustomFunction
from pypika.functions import Sum


DateFormat = CustomFunction("DATE_FORMAT", ["value", "format"])


def can_read(doctype, fields):
    if not frappe.has_permission(doctype, "read"):
        return False
    meta = frappe.get_meta(doctype)
    return set(fields).issubset(meta.get_permitted_fieldnames(user=frappe.session.user)) and not any(
        field.fieldname in fields for field in meta.get_masked_fields())


def number(value):
    return Decimal(str(value or 0))


def monthly_totals(doctype, filters, amounts, split_by=None):
    table = frappe.qb.DocType(doctype)
    period = DateFormat(table.posting_date, "%Y-%m")
    groups = [period]
    fields = [period.as_("month_key"), *(Sum(table[field]).as_(field) for field in amounts)]
    if split_by:
        groups.append(table[split_by])
        fields.append(table[split_by])
    return (frappe.qb.get_query(doctype, fields=fields, filters=filters, ignore_permissions=False)
            .groupby(*groups).run(as_dict=True))


def get_charts(companies, months=6, include_stock=True, modules=None):
    if str(months) not in {"3", "6", "12"}:
        frappe.throw(frappe._("Оберіть період: 3, 6 або 12 місяців."))
    months = int(months)
    today = getdate(nowdate())
    start = getdate(add_months(today.replace(day=1), 1 - months))
    month_keys = [str(add_months(start, offset))[:7] for offset in range(months)]
    currencies = {frappe.get_cached_value("Company", name, "default_currency") for name in companies}
    result = dict(months=months, start=str(start), end=str(today), currency=None, charts=[])
    if len(currencies) != 1 or None in currencies:
        result["message"] = (frappe._("Графіки не об’єднують компанії з різними валютами.")
                             if companies else frappe._("Немає доступних компаній для побудови графіків."))
        return result
    result["currency"] = currencies.pop()
    filters = {"company": ["in", companies], "docstatus": 1, "posting_date": ["between", [str(start), str(today)]]}

    def series(rows, field):
        values = {row.month_key: number(row[field]) for row in rows}
        return [float(values.get(key, 0)) for key in month_keys]

    for module, key, title, doctype, color in [
        ("Selling", "sales", frappe._("Продажі за місяцями"), "Sales Invoice", "#4b80d0"),
        ("Buying", "purchases", frappe._("Закупівлі за місяцями"), "Purchase Invoice", "#cc873d"),
    ]:
        if modules is not None and module not in modules:
            continue
        if not can_read(doctype, ["posting_date", "base_net_total"]):
            continue
        rows = monthly_totals(doctype, filters, ["base_net_total"])
        result["charts"].append(dict(key=key, title=title, type="bar", labels=month_keys,
            datasets=[dict(name=frappe._("Сума без податків"), values=series(rows, "base_net_total"))],
            colors=[color], has_data=bool(rows),
            description=frappe._("Проведені рахунки без податків. Повернення зменшують суму; поточний місяць — до сьогодні.")))

    if (modules is None or "Accounts" in modules) and can_read("Payment Entry", ["posting_date", "payment_type", "base_received_amount", "base_paid_amount"]):
        rows = monthly_totals("Payment Entry", {**filters, "payment_type": ["in", ["Receive", "Pay"]]},
            ["base_received_amount", "base_paid_amount"], split_by="payment_type")
        result["charts"].append(dict(key="payments", title=frappe._("Надходження та виплати"), type="bar", labels=month_keys,
            datasets=[dict(name=frappe._("Надходження"), values=series([row for row in rows if row.payment_type == "Receive"], "base_received_amount")),
                      dict(name=frappe._("Виплати"), values=series([row for row in rows if row.payment_type == "Pay"], "base_paid_amount"))],
            colors=["#449780", "#9270c3"], has_data=bool(rows),
            description=frappe._("Проведені платіжні документи у валюті компанії. Внутрішні перекази та журнальні проводки не включено.")))

    if (include_stock and (modules is None or "Stock" in modules) and can_read("Bin", ["warehouse", "item_code", "stock_value"])
            and frappe.has_permission("Warehouse", "read") and frappe.has_permission("Item", "read")):
        warehouses = frappe.qb.get_query("Warehouse", fields=["name"],
            filters={"company": ["in", companies], "is_group": 0}, ignore_permissions=False)
        items = frappe.qb.get_query("Item", fields=["name"], ignore_permissions=False)
        bins = frappe.qb.DocType("Bin")
        totals = (frappe.qb.get_query("Bin", fields=[bins.warehouse, Sum(bins.stock_value).as_("total")],
                    ignore_permissions=False)
                  .where(bins.warehouse.isin(warehouses) & bins.item_code.isin(items))
                  .groupby(bins.warehouse).run(as_dict=True))
        ranked = sorted(((row.warehouse, number(row.total)) for row in totals),
                        key=lambda row: (-abs(row[1]), row[0]))
        shown = ranked[:7]
        if len(ranked) > 7:
            shown.append((frappe._("Інші склади"), sum((value for _, value in ranked[7:]), Decimal(0))))
        result["charts"].append(dict(key="stock", title=frappe._("Вартість запасів за складами"), type="bar",
            labels=[name for name, _ in shown], datasets=[dict(name=frappe._("Вартість запасів"), values=[float(value) for _, value in shown])],
            colors=["#449780"], has_data=any(value != 0 for _, value in ranked),
            description=frappe._("Поточна облікова вартість доступних товарів і складів; не залежить від обраного періоду. До 7 складів, решта — разом.")))
    order = {key: index for index, key in enumerate(["sales", "payments", "purchases", "stock"])}
    result["charts"].sort(key=lambda chart: order[chart["key"]])
    return result
