"""Real buying, payments and stock movements on the demo, rolled back at the end."""
import base64
from io import BytesIO
from unittest import TestCase
from pypdf import PdfWriter
from unittest.mock import patch
from uuid import uuid4

import frappe
from frappe.utils import add_days, nowdate
from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry
from erpnext.buying.doctype.purchase_order.purchase_order import make_purchase_receipt, make_purchase_invoice as bill_order
from erpnext.stock.doctype.purchase_receipt.purchase_receipt import make_purchase_invoice

from warehouse_core.order_workflow import complete
from warehouse_core import incoming, purchasing as buying, purchase_invoice_input as intake
from warehouse_core import purchase_followup as followup
from warehouse_core.demo import COMPANY, CUSTOMER, MAIN, SECONDARY
from warehouse_core.verify_packing import _enable_test_reservations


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
        assert buying._commitments(frappe._dict(reserved_stock=10, reserved_qty=3)) == 10
        assert buying._commitments(frappe._dict(reserved_stock=3, reserved_qty=3,
            reserved_qty_for_production=4, reserved_qty_for_production_plan=2,
            reserved_qty_for_sub_contract=1)) == 10
        covered = buying._balance("A", [MAIN, SECONDARY], {},
            {("A", MAIN): frappe._dict(name="test", actual_qty=0, reserved_qty=2)},
            {("A", MAIN): 3, ("A", SECONDARY): 0}, True)
        assert covered["free"] == -2 and covered["need"] == 0 and covered["implicit"]
        buyer, accountant, clerk = [user(r) for r in ("Purchase User", "Accounts User", "Stock User")]
        supplier = frappe.get_doc(dict(doctype="Supplier", supplier_name="UA-" + suffix,
            supplier_type="Company", supplier_group="Local", country="Ukraine")).insert().name
        code = frappe.get_doc(dict(doctype="Item", item_code="REPL-" + suffix, item_group="Products",
            stock_uom="Nos", is_stock_item=1, supplier_items=[dict(supplier=supplier)])).insert().name
        frappe.set_user(clerk)
        request = submit(frappe.get_doc(dict(doctype="Material Request", material_request_type="Purchase",
            company=COMPANY, schedule_date=today, items=[dict(item_code=code, qty=1, warehouse=MAIN,
                                                             schedule_date=today)])))
        def notifications(user, doc):
            return frappe.db.count("Notification Log", dict(for_user=user, document_type=doc.doctype,
                document_name=doc.name, type="Alert"))
        assert notifications(buyer, request) == 1 and not notifications(accountant, request)
        followup.notify_buyers(request)
        assert notifications(buyer, request) == 1
        frappe.set_user(buyer)
        minimum = dict(doctype="Stock Minimum", item_code=code, warehouse=MAIN, minimum_qty=10)
        limit = frappe.get_doc(minimum).insert()
        with check.assertRaises(frappe.ValidationError):
            frappe.get_doc(minimum).insert()
        filters = dict(supplier=supplier, country="Ukraine", item_group="Products", query=code, warehouse=MAIN,
                       available="below")
        assert buying.replenishment({**filters, "stock": "zero"})["rows"][0]["need"] == 20
        assert not buying.replenishment({**filters, "stock": "positive"})["rows"]
        assert not buying.replenishment({**filters, "warehouse": SECONDARY})["rows"]
        assert buying.replenishment({**filters, "supplier_group": "Local"})["rows"][0]["recommended"] == 20
        with check.assertRaises(frappe.ValidationError):
            buying.replenishment({**filters, "supplier_group": "unknown-" + suffix})
        frappe.db.savepoint("shared_stock")
        default = frappe.get_doc({**minimum, "warehouse": "", "minimum_scope": "Same for each warehouse"}).insert()
        with check.assertRaises(frappe.ValidationError):
            frappe.get_doc({**minimum, "warehouse": "", "minimum_scope": "Total across warehouses"}).insert()
        limit.minimum_qty = 15
        limit.save()
        places = [frappe._dict(name=w, company=COMPANY) for w in (MAIN, SECONDARY, "Third")]
        with patch.object(buying.availability, "scopes", return_value=("", places)):
            all_stock = {**filters, "warehouse": ""}
            row = buying.replenishment(all_stock)["rows"][0]
            assert (row["minimum"], row["recommended"], row["need"]) == (35, 70, 70), row
            assert buying.prepare_order(supplier, {row["name"]: 70}, today).items[0].warehouse == MAIN
            inherited = buying.replenishment({**filters, "warehouse": SECONDARY})["rows"][0]
            assert (inherited["minimum"], inherited["need"]) == (10, 20)
            assert buying.prepare_order(supplier, {inherited["name"]: 20}, today).items[0].warehouse == SECONDARY
            default.minimum_scope = "Total across warehouses"
            default.save()
            row = buying.replenishment(all_stock)["rows"][0]
            assert (row["minimum"], row["recommended"]) == (10, 20)
            assert not buying.replenishment(filters)["rows"]
        frappe.db.rollback(save_point="shared_stock")
        limit.reload()
        limit.manual_target = 1
        limit.recommended_qty = 9
        with check.assertRaises(frappe.ValidationError):
            limit.save()
        limit.reload()
        limit.manual_target = 1
        limit.recommended_qty = 10
        limit.save()
        assert buying.replenishment(filters)["rows"][0]["need"] == 10
        sample = f"Invoice {suffix}\nSupplier: {supplier}\nDue date: 2027-01-15\nCurrency: UAH\n{code} 10 100 1000"
        assert intake._local(sample)["items"][0]["rate"] == "100"
        assert not intake._local("035180 5 100 900")["items"]
        assert intake._local("Валюта: UAH Сплатити до: 2027-01-15")["due"] == "2027-01-15"
        assert intake._local("Валюта: UAH Оплатить до: 15.01.2027")["due"] == "15.01.2027"
        writer = PdfWriter()
        writer.add_blank_page(width=300, height=500)
        writer.add_metadata({"/Title": suffix})
        stream = BytesIO()
        writer.write(stream)
        content = base64.b64encode(stream.getvalue()).decode()
        with patch.object(intake.knowledge_extraction, "extract", return_value={"text": sample}):
            suggestion = intake.read_invoice(content)
            assert suggestion["items"] == [dict(code=code, qty=10, rate=100)]
            assert suggestion["number"] == suffix and suggestion["due"] == "2027-01-15"
            with patch.object(intake.ai_chat, "require_vectoria_user", return_value=buyer), \
                    patch.object(intake.ai_chat, "allowance"), patch.object(intake.ai, "generate_text",
                    return_value='{"items":[{"code":"001","qty":2,"rate":5}]}') as model:
                assert intake.read_invoice(content, 1)["items"][0]["code"] == "001"
                assert sample.splitlines()[0] in model.call_args.args[0]
        with check.assertRaises(frappe.ValidationError):
            intake.read_invoice("broken")
        frappe.db.savepoint("invoice_draft")
        draft = intake.save_draft(content, supplier, today, {limit.name: 10}, [],
            [dict(code=code, warehouse=MAIN, qty=10, rate=100)], suffix, "UAH")
        uploaded = frappe.get_doc("Purchase Order", draft)
        assert uploaded.docstatus == 0 and buying._private_bill(uploaded) and uploaded.grand_total == 1000
        frappe.db.rollback(save_point="invoice_draft")
        order = buying.prepare_order(supplier, {limit.name: 10}, today)
        assert order.is_new() and order.items[0].qty == 10 and order.items[0].warehouse == MAIN
        assert int(order.custom_automatic_status) == 1
        order.items[0].rate = 100
        order.insert()
        name = order.name
        draft_info = buying.replenishment(filters)["rows"][0]
        assert draft_info["need"] == 10 and draft_info["drafts"] == [dict(order=name, buyer=buyer, qty=10)]
        with check.assertRaises(frappe.ValidationError):
            buying.prepare_order(supplier, {limit.name: 10}, today)
        assert buying.prepare_order(supplier, {limit.name: 10}, today, [name]).is_new()
        assert buying.suppliers(code, COMPANY)[0]["name"] == supplier
        with check.assertRaises(frappe.ValidationError):
            buying.send_to_accounts(name)
        bill = frappe.get_doc(dict(doctype="File", file_name=suffix + ".txt", attached_to_doctype="Purchase Order",
            attached_to_name=name, attached_to_field="custom_supplier_bill", content=suffix, is_private=1)).insert()
        order.custom_invoice_number = suffix
        order.custom_supplier_bill = bill.file_url
        order.save()
        buying.send_to_accounts(name)
        buying.send_to_accounts(name)
        assert buying.progress(name)["sent"]
        frappe.set_user(accountant)
        review = buying.orders("payments", name)["rows"][0]
        assert review["state"] == "draft" and review["balance"] == 1000 and review["bill"] == bill.file_url
        assert not review["duplicate"] and review["buyer"] == buyer
        assert not buying.progress(name).get("advance")
        assert not frappe.has_permission("Purchase Order", "write", doc=name)
        frappe.set_user(buyer)
        order.reload().submit()
        assert buying.replenishment(filters)["rows"][0]["need"] == 0
        total = buying.replenishment({**filters, "warehouse": ""})["rows"][0]
        assert (total["minimum"], total["incoming"], total["need"]) == (10, 10, 0)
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
        frappe.set_user(clerk)
        assert not buying.progress(name)["can_receive"]
        with check.assertRaises(frappe.ValidationError):
            submit(make_purchase_receipt(name))
        frappe.set_user(accountant)
        assert buying.orders("payments", name, "partial")["rows"][0]["balance"] == 700
        pay(order.reload())
        assert buying.progress(name)["payment"] == "paid"
        assert not buying.orders("payments", name)["rows"]
        frappe.set_user(clerk)
        with check.assertRaises(frappe.PermissionError):
            buying.send_to_accounts(name)
        row = buying.orders("receipts", name)["rows"][0]
        assert row["can_receive"] and row["pending"][0]["qty"] == 10
        stale = make_purchase_receipt(name).insert()
        frappe.set_user(buyer)
        first = "204" + str(int(suffix, 16)).zfill(12)[-11:]
        second = "205" + first[3:]
        order.reload().append(incoming.TABLE, {"waybill": "123"})
        with check.assertRaises(frappe.ValidationError):
            order.save()
        order.reload().append(incoming.TABLE, {"waybill": first})
        order.append(incoming.TABLE, {"waybill": first})
        with check.assertRaises(frappe.ValidationError):
            order.save()
        order.reload()
        order.custom_inbound_ttn, order.custom_inbound_status = first, "Legacy status"
        order.custom_inbound_checked = order.custom_inbound_attempt = add_days(today, -1)
        incoming.copy_legacy_row(order)
        incoming.copy_legacy_row(order)
        assert order.reload().get(incoming.TABLE)[0].carrier_status == "Legacy status"
        order.append(incoming.TABLE, {"waybill": second})
        order.save()
        parcels = order.reload().get(incoming.TABLE)
        assert [p.waybill for p in parcels] == [first, second]
        frappe.set_user("Administrator")
        if frappe.db.exists("Nova Poshta Settings", COMPANY):
            frappe.db.set_value("Nova Poshta Settings", COMPANY, "enabled", 1)
        else:
            frappe.get_doc(dict(doctype="Nova Poshta Settings", company=COMPANY, enabled=1)).insert()
        with patch.object(incoming.nova_poshta, "fetch_tracking",
                          return_value={first: {"Status": "In transit"}, second: {"Status": "Arrived"}}) as fetch:
            incoming.refresh_incoming()
            assert any({first, second}.issubset(call.args[1]) for call in fetch.call_args_list)
            rows = buying.orders("receipts", name)["rows"][0]["shipments"]
            assert [r["carrier"] for r in rows] == ["In transit", "Arrived"]
            assert not incoming._store(name, COMPANY, parcels[0].name, second, {"Status": "Stale"})
            frappe.set_user(accountant)
            with check.assertRaises(frappe.PermissionError):
                incoming.track(name, first)
            frappe.set_user(clerk)
            fetch.return_value = {second: {"Status": "Delivered"}}
            incoming.track(name, second)
            assert [p["carrier"] for p in buying.progress(name)["shipments"]] == ["In transit", "Delivered"]

        def parcel_receipt(number, qty, partial=False):
            args = dict(waybill=number, quantities={order.items[0].name: qty}, partial=partial)
            with patch.dict(frappe.flags, args=frappe._dict(args)):
                return incoming.make_receipt(name)

        with check.assertRaises(frappe.ValidationError):
            parcel_receipt(first, 11)
        with check.assertRaises(frappe.ValidationError):
            parcel_receipt("206" + first[3:], 2)
        with check.assertRaises(frappe.ValidationError):
            make_purchase_receipt(name).insert()
        with check.assertRaises(frappe.ValidationError):
            stale.submit()
        with check.assertRaises(frappe.ValidationError):
            parcel_receipt(first, 10)
        # The standard form can be edited after mapping. Recheck on submission.
        draft = make_purchase_receipt(name)
        draft.custom_inbound_waybill = first
        draft.insert()
        with check.assertRaises(frappe.ValidationError):
            draft.submit()
        assert buying.progress(name)["pending"][0]["qty"] == 10
        received = submit(parcel_receipt(second, 4))
        assert received.items[0].qty == 4 and received.items[0].amount == 400
        row = buying.orders("receipts", name, "partial")["rows"][0]
        assert row["pending"][0]["qty"] == 6
        assert [p["state"] for p in row["shipments"]] == ["waiting", "received"]
        assert row["shipments"][1]["receipts"] == [received.name]
        with check.assertRaises(frappe.ValidationError):
            parcel_receipt(second, 1)
        assert not incoming._store(name, COMPANY, parcels[1].name, second, {"Status": "Stale"})
        frappe.set_user(buyer)
        order.reload().get(incoming.TABLE)[1].waybill = "206" + first[3:]
        with check.assertRaises(frappe.ValidationError):
            order.save()
        order.reload()
        part = buying.replenishment(filters)["rows"][0]
        assert (part["actual"], part["incoming"], part["need"]) == (4, 6, 0)
        # Outstanding demand can exceed the four units that can physically be reserved.
        frappe.set_user("Administrator")
        _enable_test_reservations()
        other = frappe.get_doc(dict(doctype="Item", item_code="SHORT-" + suffix, item_group="Products",
            stock_uom="Nos", is_stock_item=1, supplier_items=[dict(supplier=supplier)])).insert().name
        sale = submit(frappe.get_doc(dict(doctype="Sales Order", company=COMPANY, customer=CUSTOMER,
            delivery_date=today, items=[dict(item_code=code, qty=10, rate=150, warehouse=MAIN, reserve_stock=1),
                                       dict(item_code=other, qty=3, rate=10, warehouse=MAIN)])))
        sale.create_stock_reservation_entries(items_details=[dict(sales_order_item=sale.items[0].name,
            warehouse=MAIN, qty_to_reserve=2)], notify=False)
        assert frappe.db.get_value("Bin", dict(item_code=code, warehouse=MAIN), "reserved_stock") == 2
        frappe.set_user(buyer)
        limit.manual_target = 0
        limit.minimum_qty = 4
        limit.save()
        negative = {**filters, "available": "negative"}
        part = buying.replenishment(negative)["rows"][0]
        assert (part["actual"], part["reserved"], part["free"], part["incoming"], part["need"]) == (4, 10, -6, 6, 8), part
        assert not buying.replenishment({**filters, "available": "zero"})["rows"]
        assert not buying.replenishment({**negative, "warehouse": SECONDARY})["rows"]
        order.reload().update_status("On Hold")
        part = buying.replenishment(filters)["rows"][0]
        assert (part["free"], part["minimum"], part["incoming"], part["need"]) == (-6, 4, 0, 14), part
        missing = buying.replenishment({**filters, "query": other})["rows"][0]
        assert missing["implicit"] and (missing["minimum"], missing["free"], missing["need"]) == (0, -3, 3)
        selection = {limit.name: 14, missing["name"]: 3}
        draft = buying.prepare_order(supplier, selection, today)
        assert {i.item_code: i.qty for i in draft.items} == {code: 14, other: 3}
        # Adding a zero threshold keeps the shortage, but invalidates the old row identifier.
        zero = frappe.get_doc({**minimum, "item_code": other, "minimum_qty": 0}).insert()
        explicit = buying.replenishment({**negative, "query": other})["rows"][0]
        assert explicit["name"] == zero.name and not explicit["implicit"] and explicit["need"] == 3
        with check.assertRaises(frappe.ValidationError):
            buying.prepare_order(supplier, {missing["name"]: 3}, today)
        with check.assertRaises(frappe.ValidationError):
            zero.minimum_qty = -1
            zero.save()
        order.update_status("To Receive and Bill")
        with check.assertRaises(frappe.ValidationError):
            buying.prepare_order(supplier, {limit.name: 10}, today)
        frappe.set_user("Administrator")
        sale.reload().cancel()
        frappe.set_user(buyer)
        assert not buying.replenishment(negative)["rows"]
        assert not buying.replenishment({**filters, "query": other})["rows"]
        with check.assertRaises(frappe.ValidationError):
            buying.prepare_order(supplier, {zero.name: 3}, today)
        limit.minimum_qty = 10
        limit.save()
        frappe.set_user(clerk)
        buying.record_issue(name, "Incorrect packaging")
        submit(parcel_receipt(first, 2, partial=True))
        row = buying.progress(name)
        assert row["pending"][0]["qty"] == 4 and row["shipments"][0]["state"] == "partial"
        with check.assertRaises(frappe.ValidationError):
            parcel_receipt(first, 4, partial=True)
        draft = parcel_receipt(first, 4)
        draft.insert()
        draft.custom_inbound_partial = 1
        with check.assertRaises(frappe.ValidationError):
            draft.submit()
        final = submit(parcel_receipt(first, 4))
        assert [p["state"] for p in buying.progress(name)["shipments"]] == ["received", "received"]
        frappe.set_user("Administrator")
        final.reload().cancel()
        row = buying.progress(name)
        assert row["pending"][0]["qty"] == 4 and row["shipments"][0]["state"] == "partial"
        frappe.set_user(clerk)
        replacement = submit(parcel_receipt(first, 4))
        assert buying.orders("receipts", name, "issue")["total"] == 1
        assert buying.progress(name)["state"] == "open"
        buying.record_issue(name, "Replacement received", resolve=1)
        assert buying.progress(name)["state"] == "done"
        assert not buying.orders("receipts", name)["rows"]
        frappe.set_user(buyer)
        order.reload()
        order.custom_automatic_status = 0
        order.save()
        frappe.set_user(clerk)
        assert buying.progress(name)["state"] == "open"
        assert buying.orders("receipts", name)["rows"][0]["can_complete"]
        frappe.set_user(accountant)
        with check.assertRaises(frappe.PermissionError):
            complete("Purchase Order", name)
        frappe.set_user(clerk)
        complete("Purchase Order", name)
        assert buying.progress(name)["state"] == "done"
        assert not buying.orders("receipts", name)["rows"]
        frappe.set_user(accountant)
        pending = buying.orders("payments", name, "billing")["rows"][0]
        assert pending["can_bill"] and pending["accounting"] == "billing" and pending["balance"] == 0
        invoice = bill_order(name)
        invoice.allocate_advances_automatically = invoice.only_include_allocated_payments = 1
        invoice.bill_no = suffix
        submit(invoice)
        assert invoice.reload().outstanding_amount == 0 and invoice.total_advance == 1000
        assert buying.progress(name)["accounting"] == "posted" and buying.progress(name)["state"] == "done"
        assert not buying.orders("payments", name)["rows"]
        frappe.set_user(clerk)
        # Reproduce old inconsistent postings without adding any stock.
        for change in ({"custom_inbound_partial": 1}, {"custom_inbound_waybill": None}):
            frappe.db.savepoint("old_receipt")
            frappe.db.set_value("Purchase Receipt", replacement.name, change)
            row = buying.orders("receipts", name, "issue")["rows"][0]
            assert row["state"] == "open" and row["payment"] == "paid"
            assert not row["can_receive"] and not row["pending"]
            frappe.db.rollback(save_point="old_receipt")
        assert buying.progress(name)["state"] == "done"
        frappe.set_user(buyer)
        assert not buying.replenishment(filters)["rows"]
        history = buying.suppliers(code, COMPANY)[0]
        assert history["last"]["price"] == 100 and history["days"] == 0
        postpaid = submit(frappe.get_doc(dict(doctype="Purchase Order", company=COMPANY, supplier=supplier,
            schedule_date=today, custom_invoice_number=suffix, custom_deferred=1, custom_payment_due=add_days(today, -1),
            items=[dict(item_code=code, qty=2, rate=150, warehouse=MAIN, schedule_date=today)])))
        frappe.set_user(clerk)
        receipt = submit(make_purchase_receipt(postpaid.name))
        result = buying.progress(postpaid.name)
        assert (result["receipt"], result["payment"], result["state"]) == ("received", "deferred", "open")
        frappe.set_user(accountant)
        queued = buying.orders("payments", postpaid.name, "deferred")["rows"][0]
        assert not queued["sent"] and queued["receipt"] == "received" and queued["duplicate"]
        invoice = submit(make_purchase_invoice(receipt.name))
        assert buying.orders("payments", postpaid.name)["total"] == 1
        frappe.set_user("Administrator")
        followup.remind_accounts()
        followup.remind_accounts()
        assert notifications(accountant, postpaid) == 1 and not notifications(clerk, postpaid)
        frappe.set_user(accountant)
        assert buying.progress(postpaid.name)["invoice"] == invoice.name
        payment = pay(invoice)
        assert buying.progress(postpaid.name)["state"] == "done"
        assert not buying.orders("payments", postpaid.name)["total"]
        frappe.set_user("Administrator")
        frappe.db.delete("Notification Log", {"for_user": accountant, "document_name": postpaid.name})
        followup.remind_accounts()
        assert not notifications(accountant, postpaid)
        assert buying.stock_history(code, MAIN) is None
        original_list = buying._list

        def history_rows(doctype, *args, **kwargs):
            if doctype == "Stock Ledger Entry":
                return [frappe._dict(actual_qty=-95), frappe._dict(actual_qty=5)]
            rows = original_list(doctype, *args, **kwargs)
            if doctype == "Purchase Order":
                for row in rows:
                    row.transaction_date = add_days(today, -6 if row.name == name else -9)
            return rows

        with patch.object(buying, "_list", side_effect=history_rows):
            assert buying.stock_history(code, MAIN) == dict(used=90, days=7.5, buffer=8)
        payment.cancel()
        assert buying.progress(postpaid.name)["state"] == "open"
        assert buying.orders("payments", postpaid.name)["total"] == 1
        frappe.get_doc(dict(doctype="User Permission", user=buyer, allow="Warehouse",
                            for_value=SECONDARY, apply_to_all_doctypes=1)).insert()
        frappe.clear_cache(user=buyer)
        frappe.set_user(buyer)
        assert not buying.orders("orders", name)["rows"]
        with check.assertRaises(frappe.PermissionError):
            buying.progress(name)
        return {"ok": True, "checks": ["Reviewed invoice imports, draft conflicts, supplier history and posted billing",
            "Shared totals, defaults with overrides, editable targets, supplier categories and stale needs",
            "Purchase request alerts, incoming tracking, automatic payment queue and overdue reminders",
            "Independent waybills, out-of-order deliveries, partial parcel, cancellation and stale guards",
            "Automatic and manual completion, including deferred payment",
            "Tracked standard receipts, final quantities, stale drafts and historical discrepancies",
            "Signed availability, partial reservations, pending receipts and shortages without a minimum",
            "Private handoff and three role profiles", "Partial advances and split deliveries",
            "Discrepancies and deferred payment", "Payment cancellation and warehouse restrictions"]}
    finally:
        frappe.set_user(original)
        frappe.db.rollback()
        frappe.flags.in_test = in_test
