"""Operational homepage with list permissions and Administrator support counts."""
import frappe
from frappe.utils import nowdate, now_datetime
from warehouse_core.dashboard_charts import get_charts
from warehouse_core.module_preferences import preferences

SECTIONS = {"sales": "Selling", "purchasing": "Buying", "accounting": "Accounts", "stock": "Stock"}
LINKS = {"Sales Order": "Selling", "Purchase Order": "Buying",
         "Sales Invoice": "Accounts", "Purchase Invoice": "Accounts"}


def overview_modules():
    from frappe.utils.modules import get_blocked_modules
    return preferences().difference(get_blocked_modules())


def permitted_companies(company):
    if frappe.session.user == "Guest" or frappe.get_cached_value(
        "User", frappe.session.user, "user_type"
    ) != "System User":
        frappe.throw(frappe._("Немає доступу."), frappe.PermissionError)
    companies = (frappe.get_list("Company", pluck="name", order_by="name", limit_page_length=0)
                 if frappe.has_permission("Company", "read") else [])
    if company and company not in companies:
        frappe.throw(frappe._("Немає доступу до компанії."), frappe.PermissionError)
    return companies


@frappe.whitelist()
def get_overview_charts(company=None, months=6, include_stock: int = 1):
    companies = permitted_companies(company)
    return get_charts([company] if company else companies, months, include_stock=bool(include_stock),
                      modules=overview_modules())


@frappe.whitelist()
def get_overview(company=None, months=6, include_charts: int = 1):
    companies = permitted_companies(company)
    modules = overview_modules()
    today = nowdate()
    base = {"company": company or ["in", companies]}
    open_sales = {**base, "docstatus": 1, "per_delivered": ["<", 100],
                  "status": ["not in", ["Closed", "Completed", "Cancelled", "On Hold"]]}
    overdue = {**open_sales, "delivery_date": ["<", today]}
    unpaid = {**base, "docstatus": 1, "outstanding_amount": [">", 0], "is_return": 0}
    purchases = {**base, "docstatus": 1, "per_received": ["<", 100],
                 "status": ["not in", ["Closed", "Completed", "Cancelled", "On Hold"]]}
    late_purchases = {**purchases, "schedule_date": ["<", today]}
    stock_drafts = {**base, "docstatus": 0}
    delivery_drafts = {**stock_drafts, "is_return": 0}
    sections = [
        dict(key="sales", label=frappe._("Продажі"), workspace="selling", color="blue"),
        dict(key="accounting", label=frappe._("Бухгалтерія"), workspace="accounting", color="purple"),
        dict(key="purchasing", label=frappe._("Закупівлі"), workspace="buying", color="orange"),
        dict(key="stock", label=frappe._("Склад"), workspace="stock", color="green"),
    ]
    definitions = [
        ("sales", "orders", frappe._("Замовлення до відвантаження"), "Sales Order", open_sales,
         frappe._("Підтверджені замовлення з невідвантаженим залишком"), "blue"),
        ("sales", "overdue", frappe._("Прострочені відвантаження"), "Sales Order", overdue,
         frappe._("Планова дата замовлення вже минула"), "orange"),
        ("accounting", "invoices", frappe._("Рахунки до отримання оплати"), "Sales Invoice", unpaid,
         frappe._("Кількість проведених рахунків клієнтам із залишком до сплати"), "purple"),
        ("accounting", "payables", frappe._("Рахунки до оплати постачальникам"), "Purchase Invoice", unpaid,
         frappe._("Кількість проведених рахунків постачальників із залишком до сплати"), "purple"),
        ("purchasing", "purchases", frappe._("Очікувані надходження"), "Purchase Order", purchases,
         frappe._("Підтверджені замовлення з неотриманим залишком"), "orange"),
        ("purchasing", "late_purchases", frappe._("Прострочені надходження"), "Purchase Order", late_purchases,
         frappe._("Планова дата отримання замовлення вже минула"), "orange"),
        ("stock", "deliveries", frappe._("Відвантаження до проведення"), "Delivery Note", delivery_drafts,
         frappe._("Чернетки видаткових накладних, без повернень"), "green"),
        ("stock", "stock_drafts", frappe._("Складські операції до проведення"), "Stock Entry", stock_drafts,
         frappe._("Чернетки переміщень, надходжень і списань"), "green"),
    ]
    cards = []
    for section, key, label, doctype, filters, description, color in definitions:
        if SECTIONS[section] not in modules or not frappe.has_permission(doctype, "read"):
            continue
        count = frappe.get_list(doctype, filters=filters, fields=[{"COUNT": "name", "as": "total"}])[0].total
        cards.append(dict(section=section, key=key, label=label, doctype=doctype, filters=filters,
                          value=count, description=description, color=color))
    tables = []
    for label, doctype, filters, fields, order_by in [
        (frappe._("Відвантаження, що потребують уваги"), "Sales Order", overdue,
         ["name", "customer_name", "delivery_date"], "delivery_date asc, name asc"),
        (frappe._("Надходження, що потребують уваги"), "Purchase Order", late_purchases,
         ["name", "supplier_name", "schedule_date"], "schedule_date asc, name asc"),
    ]:
        if LINKS[doctype] in modules and frappe.has_permission(doctype, "read"):
            rows = frappe.get_list(doctype, filters=filters, fields=fields,
                                   order_by=order_by, limit_page_length=6)
            tables.append(dict(label=label, doctype=doctype, filters=filters, rows=rows))
    links = []
    for label, kind, target, description in [
        (frappe._("Замовлення клієнтів"), "DocType", "Sales Order", frappe._("Продажі та строки відвантаження")),
        (frappe._("Замовлення постачальникам"), "DocType", "Purchase Order", frappe._("Закупівлі та очікувані надходження")),
        (frappe._("Товари"), "DocType", "Item", frappe._("Каталог товарів і послуг")),
        (frappe._("Готовність до відправлення"), "Report", "Order Readiness", frappe._("Наявність, оплати та залишок до відправлення")),
        (frappe._("Щоденний список для комірника"), "Report", "Daily Dispatch List", frappe._("План відвантажень на день")),
        (frappe._("Рахунки клієнтам"), "DocType", "Sales Invoice", frappe._("Рахунки та залишки до отримання оплати")),
        (frappe._("Рахунки постачальників"), "DocType", "Purchase Invoice", frappe._("Рахунки та залишки до сплати")),
        (frappe._("Складські операції"), "DocType", "Stock Entry", frappe._("Переміщення, надходження та списання")),
    ]:
        if LINKS.get(target, "Stock") not in modules:
            continue
        allowed = (frappe.has_permission(target, "read") if kind == "DocType"
                   else frappe.get_doc("Report", target).is_permitted())
        if allowed:
            links.append(dict(label=label, kind=kind, target=target, description=description))
    charts = get_charts([company] if company else companies, months, modules=modules) if include_charts else None
    support = {}
    if "Setup" in modules and frappe.session.user == "Administrator":
        statuses = ("Open", "In Progress")
        counts = {status: frappe.db.count("Vectoria Feedback", {"status": status}) for status in statuses}
        tickets = frappe.get_all("Vectoria Feedback",
            filters={"status": ["in", statuses]}, fields=["name", "message", "category", "status", "creation"],
            order_by="creation desc, name desc", limit_page_length=6)
        support = dict(support_count=sum(counts.values()), support_counts=counts, support_tickets=tickets)
    chart_sections = {"sales": "sales", "payments": "accounting", "purchases": "purchasing", "stock": "stock"}
    return dict(companies=companies, company=company, date=today, chart_data=charts,
                updated_at=str(now_datetime()), cards=cards, tables=tables, links=links,
                sections=[section for section in sections if SECTIONS[section["key"]] in modules and (charts is None
                          or any(card["section"] == section["key"] for card in cards)
                          or any(chart_sections[chart["key"]] == section["key"] for chart in charts["charts"]))], **support)
