"""Real ERPNext integration checks, rolled back and restricted to the demo site."""
import os
import uuid
from unittest import TestCase
from unittest.mock import patch

import frappe
from frappe.utils import flt, nowdate
from frappe.utils.change_log import add_message_to_redis, has_app_update_notifications, show_update_popup

from warehouse_core.demo import COMPANY, MAIN, SECONDARY, CUSTOMER, SUPPLIER
from warehouse_core.install import ROLE_PROFILES


def check_money_words(purchase):
    from frappe.utils import money_in_words

    original = frappe.local.lang
    try:
        for lang, expected, hryvnias in (
            ("uk", "Чотири тисячі шістсот вісімдесят доларів США 00 центів.",
             "Двадцять дві українські гривні 01 копійка."),
            ("ru", "Четыре тысячи шестьсот восемьдесят долларов США 00 центов.",
             "Двадцать две украинские гривны 01 копейка."),
            ("en", "Four thousand, six hundred and eighty US dollars and 00 cents.",
             "Twenty-two Ukrainian hryvnias and 01 kopiyka."),
        ):
            frappe.local.lang = lang
            assert money_in_words(4680, "USD") == expected
            assert money_in_words("22.01", "UAH") == hryvnias
            assert money_in_words("4679.995", "USD") == expected
            for currency in frappe.get_all("Currency", pluck="name"):
                text = money_in_words("2.4", currency)
                assert text.endswith(".") and not text.startswith(("Лише ", "Только ", currency + " ")), text

            doc = frappe.get_doc("Purchase Order", purchase.name)
            doc.in_words = doc.base_in_words = "Old words"
            doc.run_method("onload")
            assert doc.in_words == money_in_words(1000, doc.currency)
            doc.base_in_words = "Old words"
            doc.run_method("before_print", frappe._dict())
            assert doc.base_in_words == money_in_words(1000, doc.company_currency)
            doc.load_doc_before_save()
            doc.run_method("before_update_after_submit")
            assert (doc.in_words, doc.base_in_words) == (purchase.in_words, purchase.base_in_words)
            doc.validate_update_after_submit()
        assert money_in_words(0, "EUR") == "Zero euros and 00 cents."
        assert money_in_words("1.007", "KWD") == "One Kuwaiti dinar and 007 fils."
        assert money_in_words(1, "JPY") == "One Japanese yen."
        assert money_in_words("1.40", "MGA").endswith(" 2 iraimbilanja.")
        frappe.local.lang = "uk"
        assert money_in_words("1.12", "USD") == "Один долар США 12 центів."
        assert money_in_words("2.02", "EUR") == "Два євро 02 центи."
    finally:
        frappe.local.lang = original


def run():
    if not frappe.conf.get("warehouse_demo") or not frappe.db.exists("Company", COMPANY):
        frappe.throw("Run these checks only on the explicitly configured demo site")
    from erpnext.buying.doctype.purchase_order.purchase_order import make_purchase_receipt
    from erpnext.stock.doctype.purchase_receipt.purchase_receipt import make_purchase_invoice
    from erpnext.selling.doctype.sales_order.sales_order import make_delivery_note
    from erpnext.stock.doctype.delivery_note.delivery_note import make_sales_invoice, make_sales_return
    from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry

    suffix = uuid.uuid4().hex[:10]
    code = f"VERIFY-{suffix}"
    checks = []
    original_user = frappe.session.user
    original_test = frappe.flags.in_test
    frappe.flags.in_test = True
    frappe.set_user("Administrator")

    from warehouse_core.dashboard_charts import get_charts

    def chart_totals():
        return {chart["key"]: [sum(dataset["values"]) for dataset in chart["datasets"]]
                for chart in get_charts([COMPANY])["charts"]}

    initial_charts = chart_totals()

    def submit(doc):
        doc.insert()
        doc.submit()
        return doc

    def quantity(warehouse):
        return flt(frappe.db.get_value("Bin", {"item_code": code, "warehouse": warehouse}, "actual_qty"))

    def pay(invoice):
        payment = get_payment_entry(invoice.doctype, invoice.name)
        payment.reference_no = "DEMO-VERIFY"
        payment.reference_date = nowdate()
        submit(payment)
        invoice.reload()
        assert flt(invoice.outstanding_amount) == 0, "Invoice was not settled"

    try:
        owner = "notuxius@gmail.com"
        with (
            patch.dict(os.environ, ADMIN_LOGIN_EMAIL=owner),
            patch.object(frappe.db, "exists", return_value=None) as account,
            patch.object(frappe, "cache") as cache,
            patch.object(frappe, "get_system_settings", return_value=False),
        ):
            cache.sismember.return_value = True  # Simulate a notice queued before the restriction.
            add_message_to_redis({})
            cache.sadd.assert_called_once_with("changelog-update-user-set", "Administrator")
            assert has_app_update_notifications(), "Owner login alias lost update notices"
            with patch.dict(os.environ, ADMIN_LOGIN_EMAIL="other@example.test"):
                assert not has_app_update_notifications(), "Unrelated administrator can see updates"
                show_update_popup()
            account.return_value = owner
            cache.sadd.reset_mock()
            add_message_to_redis({})
            cache.sadd.assert_called_once_with("changelog-update-user-set", owner)
            assert not has_app_update_notifications(), "A real owner account must override the alias"
            with patch.object(frappe, "session", frappe._dict(user=owner)):
                assert has_app_update_notifications(), "Owner account lost update notices"
            with (
                patch.object(frappe, "session", frappe._dict(user="manager@example.test")),
                patch.object(frappe, "get_roles", return_value=["System Manager"]),
            ):
                assert not has_app_update_notifications(), "Another System Manager can see updates"
                show_update_popup()
            cache.get_value.assert_not_called()
        checks.append("Only the owner's login receives Desk update notices, including previously queued updates")
        for doctype in ("Item", "Customer", "Supplier"):
            fields = frappe.get_meta(doctype).fields
            assert fields[0].fieldtype == "Tab Break", f"{doctype} has an implicit Details tab"
            tab, source_id = fields[-2:]
            assert tab.fieldtype == "Tab Break" and tab.label == "MoySklad Data", doctype
            assert source_id.fieldname == "custom_moysklad_id", doctype
        checks.append("Item, Customer and Supplier open on their standard tabs with MoySklad data last")

        from frappe.locale import get_number_format
        separator = get_number_format().decimal_separator
        for value, expected in [(10, "10"), (2.5, f"2{separator}5"), (0.125, f"0{separator}125")]:
            row = frappe.get_doc({"doctype": "Sales Order Item", "qty": value})
            assert row.get_formatted("qty") == expected and row.qty == value
        checks.append("Printed quantities hide padding and preserve fractional units")

        item = frappe.get_doc({"doctype": "Item", "item_code": code, "item_name": code,
            "item_group": "Products", "stock_uom": "Nos", "is_stock_item": 1,
            "custom_moysklad_id": f"verify-{suffix}",
            "item_defaults": [{"company": COMPANY, "default_warehouse": MAIN}]}).insert()
        assert not frappe.copy_doc(item, ignore_no_copy=False).custom_moysklad_id, "Source ID was copied to another product"
        frappe.db.savepoint("duplicate_source")
        try:
            frappe.get_doc({"doctype": "Item", "item_code": code + "-duplicate",
                "item_group": "Products", "stock_uom": "Nos",
                "custom_moysklad_id": f"verify-{suffix}"}).insert()
        except (frappe.UniqueValidationError, frappe.DuplicateEntryError):
            frappe.db.rollback(save_point="duplicate_source")
        else:
            raise AssertionError("Duplicate source ID was accepted")
        checks.append("Migration source IDs are unique and are not copied")

        purchase = submit(frappe.get_doc({"doctype": "Purchase Order", "custom_deferred": 1, "custom_payment_due": nowdate(), "supplier": SUPPLIER,
            "company": COMPANY, "schedule_date": nowdate(), "buying_price_list": "Standard Buying",
            "items": [{"item_code": code, "qty": 10, "rate": 100, "warehouse": MAIN}]}))
        check_money_words(purchase)
        checks.append("Localized transaction and company totals on load and print in UK, EN and RU")
        receipt = submit(make_purchase_receipt(purchase.name))
        assert quantity(MAIN) == 10, "Purchase receipt did not add 10 units"
        purchase_invoice = submit(make_purchase_invoice(receipt.name))
        assert flt(purchase_invoice.grand_total) == 1000
        pay(purchase_invoice)
        checks.append("Purchase order → receipt → supplier invoice → payment")

        sale = submit(frappe.get_doc({"doctype": "Sales Order", "customer": CUSTOMER,
            "company": COMPANY, "delivery_date": nowdate(), "selling_price_list": "Standard Selling",
            "items": [{"item_code": code, "qty": 4, "rate": 150, "warehouse": MAIN}]}))
        from warehouse_core.order_workflow import issue_request
        issue_request(sale.name, "Deferred payment", pickup=1)
        delivery = submit(make_delivery_note(sale.name))
        assert quantity(MAIN) == 6, "Delivery did not deduct 4 units"
        invoice = submit(make_sales_invoice(delivery.name))
        assert flt(invoice.grand_total) == 600
        pay(invoice)
        assert quantity(MAIN) == 6, "Invoice duplicated stock movement"
        checks.append("Sales order → delivery → customer invoice → payment; no double stock deduction")

        totals = chart_totals()
        for key, expected in {"sales": [600], "purchases": [1000], "payments": [600, 1000], "stock": [600]}.items():
            for index, delta in enumerate(expected):
                assert abs(totals[key][index] - initial_charts[key][index] - delta) < 0.01, (key, totals)
        from erpnext.accounts.doctype.sales_invoice.sales_invoice import make_sales_return as make_credit_note
        credit = make_credit_note(invoice.name)
        credit.items[0].qty = -1
        credit.update_stock = 0
        submit(credit)
        assert abs(chart_totals()["sales"][0] - initial_charts["sales"][0] - 450) < 0.01, "Chart did not deduct sales return"
        credit.cancel()
        assert abs(chart_totals()["sales"][0] - initial_charts["sales"][0] - 600) < 0.01, "Cancelled return still counted"
        draft = frappe.get_doc({"doctype": "Sales Invoice", "company": COMPANY, "customer": CUSTOMER,
            "items": [{"item_code": code, "qty": 1, "rate": 99999, "warehouse": MAIN}]}).insert()
        assert draft.docstatus == 0
        assert abs(chart_totals()["sales"][0] - initial_charts["sales"][0] - 600) < 0.01, "Draft invoice counted as sales"
        checks.append("Chart totals reconcile sales, purchases, receipts, payments and stock; returns deducted; drafts/cancellations excluded")

        submit(frappe.get_doc({"doctype": "Stock Entry", "stock_entry_type": "Material Transfer",
            "company": COMPANY, "items": [{"item_code": code, "qty": 2,
                "s_warehouse": MAIN, "t_warehouse": SECONDARY}]}))
        assert (quantity(MAIN), quantity(SECONDARY)) == (4, 2)
        returned = make_sales_return(delivery.name)
        returned.items[0].qty = -1
        submit(returned)
        assert (quantity(MAIN), quantity(SECONDARY)) == (5, 2)
        checks.append("Warehouse transfer and partial sales return update balances")

        accountant = frappe.get_doc({"doctype": "User", "email": f"verify-accounts-{suffix}@example.test",
            "first_name": "Verification", "enabled": 1, "send_welcome_email": 0, "user_type": "System User",
            "roles": [{"role": "Accounts User"}]}).insert().name

        def approve(doc):
            doc.insert()
            frappe.set_user(accountant)
            try:
                frappe.get_doc(doc.doctype, doc.name).submit()
            finally:
                frappe.set_user("Administrator")

        approve(frappe.get_doc({"doctype": "Stock Reconciliation", "company": COMPANY,
            "purpose": "Stock Reconciliation", "items": [{"item_code": code,
                "warehouse": MAIN, "qty": 7, "valuation_rate": 100}]}))
        assert quantity(MAIN) == 7
        checks.append("Stock reconciliation sets the counted quantity")

        from erpnext.stock.stock_ledger import NegativeStockError
        for document in (frappe.get_doc("Stock Settings"), frappe.get_doc("Item", code)):
            assert not document.allow_negative_stock
            document.allow_negative_stock = 1
            try:
                document.save()
            except frappe.ValidationError:
                frappe.clear_messages()
            else:
                raise AssertionError(f"{document.doctype} allowed negative stock")
        frappe.db.savepoint("negative_stock")
        try:
            approve(frappe.get_doc({"doctype": "Stock Entry", "stock_entry_type": "Material Issue",
                "company": COMPANY, "items": [{"item_code": code, "qty": 99999,
                    "s_warehouse": MAIN}]}))
        except NegativeStockError:
            frappe.db.rollback(save_point="negative_stock")
        else:
            raise AssertionError("Stock issue allowed negative inventory")
        checks.append("Insufficient-stock issue is rejected")

        actions = {"Sales Order", "Purchase Order", "Purchase Receipt", "Delivery Note", "Stock Entry",
                   "Stock Reconciliation", "Payment Entry", "Work Order", "Maintenance Visit"}
        actors = {}
        for profile, allowed in {
            "Warehouse Sales": {"Sales Order"},
            "Warehouse Purchasing": {"Purchase Order"},
            "Warehouse Staff": {"Stock Entry", "Purchase Receipt", "Delivery Note"},
            "Warehouse Manufacturing": {"Stock Entry", "Purchase Receipt", "Delivery Note", "Work Order"},
            "Warehouse Operations Manager": {"Sales Order", "Purchase Order", "Purchase Receipt", "Delivery Note", "Stock Entry"},
            "Warehouse Service": {"Maintenance Visit"},
            "Warehouse Accounting": {"Payment Entry", "Stock Entry", "Stock Reconciliation"},
        }.items():
            email = f"verify-{profile.split()[-1].lower()}-{suffix}@example.test"
            user = frappe.get_doc({"doctype": "User", "email": email, "first_name": "Verification",
                "enabled": 1, "send_welcome_email": 0, "user_type": "System User",
                "roles": [{"role": role} for role in ROLE_PROFILES[profile]]}).insert()
            actors[profile] = user.name
            frappe.set_user(user.name)
            actual = {dt for dt in actions if frappe.has_permission(dt, "submit")}
            assert actual == allowed, (profile, actual, allowed)
            for dt in allowed - {"Stock Entry", "Stock Reconciliation"}:
                assert frappe.has_permission(dt, "create"), (profile, dt)
            for purpose, permitted in {
                "Material Issue": profile == "Warehouse Accounting",
                "Manufacture": profile == "Warehouse Manufacturing",
                "Material Transfer": "Stock Entry" in allowed and profile != "Warehouse Accounting",
            }.items():
                entry = frappe.get_doc(dict(doctype="Stock Entry", purpose=purpose))
                for action in ("submit", "cancel"):
                    assert entry.has_permission(action) == permitted, (profile, purpose, action)
            assert not frappe.has_permission("Item", "delete")
            creates_items = profile in ("Warehouse Staff", "Warehouse Manufacturing")
            assert bool(frappe.has_permission("Item", "create")) == creates_items, profile
            if creates_items:
                created = frappe.get_doc(dict(doctype="Item", item_code=f"{code}-{profile.split()[-1]}",
                    item_group="Products", stock_uom="Nos", is_stock_item=1)).insert()
                assert not created.has_permission("write")
            if profile == "Warehouse Purchasing":
                assert frappe.has_permission("Purchase Receipt", "read")
                assert not any(frappe.has_permission("Purchase Receipt", p) for p in ("create", "write", "delete"))
            if profile == "Warehouse Accounting":
                tax = frappe.db.get_value("Account", {"company": COMPANY, "account_type": "Tax", "is_group": 0})
                note = frappe.get_doc(dict(doctype="Delivery Note", company=COMPANY, customer=CUSTOMER,
                    items=[dict(item_code=code, qty=1, rate=100, warehouse=MAIN)],
                    taxes=[dict(charge_type="On Net Total", account_head=tax, rate=20, description="VAT")])).insert()
                assert note.docstatus == 0 and flt(note.grand_total) == 120 and quantity(MAIN) == 7
                assert note.has_permission("print") and note.has_permission("write")
                assert not any(note.has_permission(p) for p in ("submit", "cancel", "delete"))
                assert not frappe.get_doc("Delivery Note", delivery.name).has_permission("write")
                assert not frappe.get_doc(dict(doctype="Delivery Note", is_return=1)).has_permission("create")
                with TestCase().assertRaises(frappe.PermissionError):
                    note.submit()
                assert quantity(MAIN) == 7
            assert not frappe.has_permission("User", "create"), f"{profile} can create users"
            assert not frappe.has_permission("User", "write", doc="Administrator"), f"{profile} can administer other users"
            with (
                patch.object(frappe.cache, "sismember", return_value=True),
                patch.object(frappe.cache, "get_value", wraps=frappe.cache.get_value) as read_cache,
            ):
                assert not has_app_update_notifications(), f"{profile} can see queued update notices"
                show_update_popup()
                assert all(call.args != ("changelog-update-info",) for call in read_cache.call_args_list), profile
            frappe.set_user("Administrator")
        checks.append("Seven role profiles enforce orders, physical movements, manufacturing and accounting boundaries")
        checks.append("Warehouse and production create items, buyers cannot receive and accounting saves VAT drafts only")
        frappe.set_user(actors["Warehouse Manufacturing"])
        frappe.get_doc("Delivery Note", note.name).submit()
        assert quantity(MAIN) == 6
        frappe.set_user(actors["Warehouse Service"])
        repair = frappe.get_doc(dict(doctype="Sales Order", customer=CUSTOMER, company=COMPANY,
            delivery_date=nowdate(), selling_price_list="Standard Selling",
            items=[dict(item_code=code, qty=1, rate=150, warehouse=MAIN)])).insert()
        frappe.set_user(actors["Warehouse Sales"])
        repair.reload().submit()
        frappe.set_user(actors["Warehouse Accounting"])
        issue_request(repair.name, "Deferred payment", pickup=1)
        frappe.set_user(actors["Warehouse Staff"])
        submit(make_delivery_note(repair.name))
        assert quantity(MAIN) == 5
        frappe.set_user("Administrator")
        checks.append("Production dispatches the VAT draft and a repair part ships once through a delivery note")
        unused = frappe.get_doc(dict(doctype="Item", item_code=code + "-UNUSED", item_group="Products",
                                    stock_uom="Nos", is_stock_item=1)).insert()
        for role in ("Item Manager", "System Manager"):
            actor = frappe.get_doc(dict(doctype="User", email=f"verify-{role.split()[0]}-{suffix}@example.test",
                first_name="Verification", enabled=1, send_welcome_email=0, user_type="System User",
                roles=[dict(role=role)])).insert()
            frappe.set_user(actor.name)
            if role == "Item Manager":
                with TestCase().assertRaises(frappe.PermissionError):
                    unused.delete()
                assert frappe.db.exists("Item", unused.name)
            else:
                unused.delete()
                assert not frappe.db.exists("Item", unused.name)
            frappe.set_user("Administrator")
        checks.append("Only system administration can delete an unused item")
    finally:
        frappe.set_user(original_user)
        frappe.db.rollback()
        frappe.flags.in_test = original_test
    assert not frappe.db.exists("Item", code), "Verification data was not rolled back"
    return {"passed": len(checks), "checks": checks, "test_data": "rolled back"}
