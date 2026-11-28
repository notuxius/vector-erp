"""Verify the opt-in POS pilot on the laptop without keeping any fixtures."""

from uuid import uuid4

import frappe
from erpnext.accounts.doctype.pos_invoice.pos_invoice import make_sales_return
from frappe.utils import now_datetime, nowdate

from warehouse_core import loyalty
from warehouse_core.demo import COMPANY, CUSTOMER, MAIN
from warehouse_core.verify_packing import _expect_failure, _item


def run():
    if not frappe.conf.get("warehouse_demo") or not frappe.db.exists("Company", COMPANY):
        frappe.throw("Run verification only on the configured demo site")
    user, was_in_test = frappe.session.user, frappe.flags.in_test
    frappe.set_user("Administrator")
    frappe.flags.in_test = True
    prefix = "VERIFY-LOYALTY-" + uuid4().hex[:7]
    try:
        frappe.db.set_single_value("POS Settings", "invoice_type", "POS Invoice")
        source = frappe.get_doc("Customer", CUSTOMER)
        customer = frappe.get_doc({
            "doctype": "Customer", "customer_name": prefix, "customer_type": "Individual",
            "customer_group": source.customer_group, "territory": source.territory,
        }).insert()
        card = frappe.get_doc({
            "doctype": loyalty.CARD, "company": COMPANY, "customer": customer.name,
            "tier": "Pilot", "earn_rate": 5,
        }).insert()
        profile, payment_mode = _open_profile(prefix)
        assert loyalty.lookup(profile, card.name.lower(), customer.name)["balance"] == 0
        assert len(loyalty.preview(card.name)["qr"]) > 21
        _expect_failure(lambda: loyalty.lookup(profile, card.name, CUSTOMER))
        _expect_failure(lambda: loyalty.lookup(profile, "VC-" + "0" * 32, customer.name))

        item = _item(prefix, 10)
        invoice = frappe.get_doc({
            "doctype": "POS Invoice", "company": COMPANY, "customer": customer.name, "currency": "UAH",
            "is_pos": 1, "pos_profile": profile, "posting_date": nowdate(), "set_warehouse": MAIN,
            "items": [{"item_code": item, "qty": 5, "rate": 100, "warehouse": MAIN}],
            "payments": [{"mode_of_payment": payment_mode, "amount": 500}],
            loyalty.CARD_FIELD: card.name,
        }).insert().submit()
        assert loyalty.lookup(profile, card.name, customer.name)["balance"] == 25
        loyalty.on_submit(invoice)
        assert frappe.db.count(loyalty.ENTRY, {"card": card.name}) == 1

        refund = make_sales_return(invoice.name)
        refund.items[0].qty = -2
        refund.payments[0].amount = -200
        refund.insert().submit()
        assert loyalty.lookup(profile, card.name, customer.name)["balance"] == 15
        loyalty.on_submit(refund)
        assert frappe.db.count(loyalty.ENTRY, {"card": card.name}) == 2
        refund.cancel()
        assert loyalty.lookup(profile, card.name, customer.name)["balance"] == 25
        invoice.reload().cancel()
        assert loyalty.lookup(profile, card.name, customer.name)["balance"] == 0
        assert frappe.db.count(loyalty.ENTRY, {"card": card.name}) == 4
        return {"ok": True, "checks": ["Card lookup and QR", "Paid POS sale and repeat",
                                      "Partial refund, repeat and cancellation", "Original sale cancellation"]}
    finally:
        frappe.db.rollback()
        frappe.set_user(user)
        frappe.flags.in_test = was_in_test


def _open_profile(prefix):
    company = frappe.get_doc("Company", COMPANY)
    payment_mode = frappe.get_doc({
        "doctype": "Mode of Payment", "mode_of_payment": prefix, "type": "Cash",
        "accounts": [{"company": COMPANY, "default_account": company.default_cash_account}],
    }).insert()
    write_off = company.get("write_off_account") or frappe.db.get_value("Account", {
        "company": COMPANY, "is_group": 0, "report_type": "Profit and Loss", "root_type": "Expense",
    })
    profile = frappe.get_doc({
        "doctype": "POS Profile", "name": prefix, "company": COMPANY, "currency": "UAH",
        "warehouse": MAIN, "write_off_account": write_off, "write_off_cost_center": company.cost_center,
        "selling_price_list": "Standard Selling", loyalty.PROFILE_FIELD: 1,
        "payments": [{"mode_of_payment": payment_mode.name, "default": 1}],
    }).insert()
    for existing in frappe.get_all("POS Opening Entry", filters={"user": frappe.session.user, "status": "Open"},
                                  pluck="name"):
        frappe.db.set_value("POS Opening Entry", existing, "status", "Closed", update_modified=False)
    frappe.get_doc({
        "doctype": "POS Opening Entry", "company": COMPANY, "user": frappe.session.user,
        "pos_profile": profile.name, "period_start_date": now_datetime(), "posting_date": nowdate(),
        "balance_details": [{"mode_of_payment": payment_mode.name, "opening_amount": 0}],
    }).insert().submit()
    return profile.name, payment_mode.name
