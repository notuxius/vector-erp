"""Real buying, payments and stock movements on the demo, rolled back at the end."""
from unittest import TestCase
from uuid import uuid4

import frappe
from frappe.utils import add_days, nowdate
from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry
from erpnext.buying.doctype.purchase_order.purchase_order import make_purchase_receipt
from erpnext.stock.doctype.purchase_receipt.purchase_receipt import make_purchase_invoice

from warehouse_core import purchasing as buying
from warehouse_core.demo import COMPANY, MAIN, SECONDARY


def run():
    assert frappe.conf.get("warehouse_demo") and frappe.db.exists("Company", COMPANY)
    original, in_test = frappe.session.user, frappe.flags.in_test
    frappe.set_user("Administrator")
    frappe.flags.in_test = True
    suffix = uuid4().hex[:10]
    check = TestCase()
    today = nowdate()

    def user(role):
        return frappe.get_doc(dict(doctype="User", first_name="Purchase check", user_type="System User",
            email=f"test-{role.split()[0]}-{suffix}@example.test", enabled=1, send_welcome_email=0,
            roles=[dict(role=role)])).insert().name

    def submit(doc):
        doc.insert()
        doc.submit()
        return doc

    def pay(document, amount=None):
        entry = get_payment_entry(document.doctype, document.name)
        entry.reference_no = "CHECK-" + suffix
        entry.reference_date = today
        if amount:
            entry.paid_amount = entry.received_amount = entry.references[0].allocated_amount = amount
        return submit(entry)

    try:
        buyer, accountant, clerk = [user(r) for r in ("Purchase User", "Accounts User", "Stock User")]
        supplier = frappe.get_doc(dict(doctype="Supplier", supplier_name="UA-" + suffix,
            supplier_type="Company", supplier_group="Local", country="Ukraine")).insert().name
        code = frappe.get_doc(dict(doctype="Item", item_code="REPL-" + suffix, item_group="Products",
            stock_uom="Nos", is_stock_item=1, supplier_items=[dict(supplier=supplier)])).insert().name
        frappe.set_user(buyer)
        minimum = dict(doctype="Stock Minimum", item_code=code, warehouse=MAIN, minimum_qty=10)
        limit = frappe.get_doc(minimum).insert()
        with check.assertRaises(frappe.ValidationError):
            frappe.get_doc(minimum).insert()
        filters = dict(supplier=supplier, country="Ukraine", item_group="Products", query=code, warehouse=MAIN,
                       available="below")
        assert buying.replenishment({**filters, "stock": "zero"})["rows"][0]["need"] == 10
        assert not buying.replenishment({**filters, "stock": "positive"})["rows"]
        assert not buying.replenishment({**filters, "warehouse": SECONDARY})["rows"]
        order = buying.prepare_order(supplier, {limit.name: 10}, today)
        assert order.is_new() and order.items[0].qty == 10 and order.items[0].warehouse == MAIN
        order.items[0].rate = 100
        order.insert()
        name = order.name
        with check.assertRaises(frappe.ValidationError):
            buying.send_to_accounts(name)
        bill = frappe.get_doc(dict(doctype="File", file_name=suffix + ".txt", attached_to_doctype="Purchase Order",
            attached_to_name=name, attached_to_field="custom_supplier_bill", content=suffix, is_private=1)).insert()
        order.custom_supplier_bill = bill.file_url
        order.save()
        buying.send_to_accounts(name)
        buying.send_to_accounts(name)
        assert buying.progress(name)["sent"]
        frappe.set_user(accountant)
        assert buying.orders("payments", name)["rows"][0]["state"] == "draft"
        assert not buying.progress(name).get("advance")
        assert not frappe.has_permission("Purchase Order", "write", doc=name)
        frappe.set_user(buyer)
        order.reload().submit()
        assert buying.replenishment(filters)["rows"][0]["need"] == 0
        order.update_status("On Hold")
        assert buying.replenishment(filters)["rows"][0]["need"] == 10
        order.update_status("To Receive and Bill")
        with check.assertRaises(frappe.ValidationError):
            buying.prepare_order(supplier, {limit.name: 10}, today)
        with check.assertRaises(frappe.PermissionError):
            buying.orders("payments")
        frappe.set_user(accountant)
        assert buying.progress(name)["advance"]
        pay(order, 300)
        assert buying.orders("payments", name, "partial")["total"] == 1
        pay(order.reload())
        assert buying.progress(name)["payment"] == "paid"
        assert not buying.orders("payments", name)["rows"]
        frappe.set_user(clerk)
        with check.assertRaises(frappe.PermissionError):
            buying.send_to_accounts(name)
        row = buying.orders("receipts", name)["rows"][0]
        assert row["can_receive"] and row["pending"][0]["qty"] == 10
        received = make_purchase_receipt(name)
        received.items[0].qty = 4
        submit(received)
        row = buying.orders("receipts", name, "partial")["rows"][0]
        assert row["pending"][0]["qty"] == 6
        frappe.set_user(buyer)
        part = buying.replenishment(filters)["rows"][0]
        assert (part["actual"], part["incoming"], part["need"]) == (4, 6, 0)
        frappe.set_user(clerk)
        buying.record_issue(name, "Incorrect packaging")
        submit(make_purchase_receipt(name))
        assert buying.orders("receipts", name, "issue")["total"] == 1
        buying.record_issue(name, "Replacement received", resolve=1)
        assert buying.progress(name)["state"] == "done"
        assert not buying.orders("receipts", name)["rows"]
        frappe.set_user(buyer)
        assert not buying.replenishment(filters)["rows"]
        postpaid = submit(frappe.get_doc(dict(doctype="Purchase Order", company=COMPANY, supplier=supplier,
            schedule_date=today, custom_deferred=1, custom_payment_due=add_days(today, 7),
            items=[dict(item_code=code, qty=2, rate=150, warehouse=MAIN, schedule_date=today)])))
        frappe.set_user(clerk)
        receipt = submit(make_purchase_receipt(postpaid.name))
        result = buying.progress(postpaid.name)
        assert (result["receipt"], result["payment"], result["state"]) == ("received", "deferred", "open")
        frappe.set_user(accountant)
        invoice = submit(make_purchase_invoice(receipt.name))
        assert buying.progress(postpaid.name)["invoice"] == invoice.name
        payment = pay(invoice)
        assert buying.progress(postpaid.name)["state"] == "done"
        frappe.set_user("Administrator")
        payment.cancel()
        assert buying.progress(postpaid.name)["state"] == "open"
        frappe.get_doc(dict(doctype="User Permission", user=buyer, allow="Warehouse",
                            for_value=SECONDARY, apply_to_all_doctypes=1)).insert()
        frappe.clear_cache(user=buyer)
        frappe.set_user(buyer)
        assert not buying.orders("orders", name)["rows"]
        with check.assertRaises(frappe.PermissionError):
            buying.progress(name)
        return {"ok": True, "checks": ["Warehouse minimum, supplier, stock filters and stale needs",
            "Private handoff and three role profiles", "Partial advances and split deliveries",
            "Discrepancies and deferred payment", "Payment cancellation and warehouse restrictions"]}
    finally:
        frappe.set_user(original)
        frappe.db.rollback()
        frappe.flags.in_test = in_test
