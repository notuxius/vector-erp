"""Dashboard comparisons with temporary role fixtures; all changes roll back."""
import uuid
from collections import defaultdict
from decimal import Decimal
from unittest.mock import patch

import frappe
from warehouse_core.dashboard import get_overview, get_overview_charts


def check_financial_charts(companies, chart_data):
    filters = {"company": ["in", companies], "docstatus": 1,
               "posting_date": ["between", [chart_data["start"], chart_data["end"]]]}
    sources = {
        "sales": ("Sales Invoice", [("base_net_total", None)]),
        "purchases": ("Purchase Invoice", [("base_net_total", None)]),
        "payments": ("Payment Entry", [("base_received_amount", "Receive"), ("base_paid_amount", "Pay")]),
    }
    for chart in chart_data["charts"]:
        if chart["key"] not in sources:
            continue
        doctype, amounts = sources[chart["key"]]
        for dataset, (field, payment_type) in zip(chart["datasets"], amounts, strict=True):
            criteria = {**filters, "payment_type": payment_type} if payment_type else filters
            expected = defaultdict(Decimal)
            for row in frappe.get_list(doctype, fields=["posting_date", field],
                    filters=criteria, limit_page_length=0):
                expected[str(row.posting_date)[:7]] += Decimal(str(row[field] or 0))
            assert dataset["values"] == [float(expected[month]) for month in chart["labels"]], (doctype, dataset)


@patch("warehouse_core.dashboard.preferences", return_value={"Stock", "Selling", "Buying", "Accounts", "Setup"})
def run(_preferences):
    original = frappe.session.user
    users = frappe.get_all("User", filters={"enabled": 1, "user_type": "System User"}, pluck="name")
    checked = []
    temporary_users = []
    try:
        frappe.set_user("Administrator")
        for role in ("Sales User", "Accounts User", "Purchase User", "Stock User", None):
            email = f"verify-dashboard-{uuid.uuid4().hex[:12]}@example.test"
            frappe.get_doc({"doctype": "User", "email": email, "first_name": "Dashboard check",
                            "user_type": "System User", "send_welcome_email": 0,
                            "roles": [{"role": role}] if role else [{"role": "Desk User"}]}).insert()
            users.append(email)
            temporary_users.append(email)
        before_support = frappe.db.count("Vectoria Feedback", {"status": ["in", ["Open", "In Progress"]]})
        fixtures = {}
        for user in ("Administrator", temporary_users[-1]):
            fixtures[user] = []
            for status in ["Open", "In Progress"] * 4 + ["Resolved"]:
                ticket = frappe.get_doc({"doctype": "Vectoria Feedback", "reported_by": user,
                                        "category": "Помилка", "message": "Dashboard check", "status": status}).insert()
                if status != "Resolved":
                    fixtures[user].append(ticket.name)
        for user in users:
            frappe.set_user(user)
            data = get_overview()
            assert get_overview(include_charts=0)["chart_data"] is None
            assert get_overview_charts(include_stock=0)["charts"] == [
                chart for chart in data["chart_data"]["charts"] if chart["key"] != "stock"]
            if user == "Administrator":
                assert data["support_count"] == before_support + 16
                assert data["support_count"] == sum(data["support_counts"].values())
                assert [row.name for row in data["support_tickets"]] == list(reversed(fixtures[temporary_users[-1]][-6:]))
                assert all(row.status in ("Open", "In Progress") for row in data["support_tickets"])
            else:
                assert {"support_count", "support_counts", "support_tickets"}.isdisjoint(data)
            for company in [None, *data["companies"]]:
                overview = get_overview(company)
                check_financial_charts([company] if company else overview["companies"], overview["chart_data"])
                returned = {card["doctype"] for card in overview["cards"]}
                for doctype in ("Sales Order", "Sales Invoice", "Purchase Invoice", "Purchase Order", "Delivery Note", "Stock Entry"):
                    assert (doctype in returned) == bool(frappe.has_permission(doctype, "read")), (user, doctype)
                chart_sections = {"sales": "sales", "payments": "accounting", "purchases": "purchasing", "stock": "stock"}
                assert {section["key"] for section in overview["sections"]} == ({card["section"] for card in overview["cards"]}
                    | {chart_sections[chart["key"]] for chart in overview["chart_data"]["charts"]})
                from warehouse_core.dashboard_charts import can_read
                chart_keys = {chart["key"] for chart in overview["chart_data"]["charts"]}
                if overview["chart_data"]["currency"]:
                    for key, dt, fields in [("sales", "Sales Invoice", ["posting_date", "base_net_total"]),
                            ("purchases", "Purchase Invoice", ["posting_date", "base_net_total"]),
                            ("payments", "Payment Entry", ["posting_date", "payment_type", "base_received_amount", "base_paid_amount"])]:
                        assert (key in chart_keys) == bool(can_read(dt, fields)), (user, key)
                for card in overview["cards"]:
                    rows = frappe.get_list(card["doctype"], filters=card["filters"],
                                           pluck="name", limit_page_length=0)
                    assert card["value"] == len(rows), (user, company, card["key"])
                for table in overview["tables"]:
                    permitted = set(frappe.get_list(table["doctype"], filters=table["filters"],
                                                   pluck="name", limit_page_length=0))
                    assert {row.name for row in table["rows"]}.issubset(permitted)
                    assert len(table["rows"]) <= 6
            try:
                get_overview("__inaccessible_company__")
                raise AssertionError("Invalid company was accepted")
            except frappe.PermissionError:
                frappe.clear_messages()
            checked.append(user)
        frappe.set_user("Guest")
        try:
            get_overview()
            raise AssertionError("Guest was allowed")
        except frappe.PermissionError:
            frappe.clear_messages()
        return {"ok": True, "users_checked": len(checked), "counts_match_visible_records": True,
                "company_scope_checked": True, "guest_denied": True}
    finally:
        frappe.db.rollback()
        frappe.set_user(original)
