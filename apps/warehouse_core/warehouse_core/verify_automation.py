"""Native transaction checks for both product workflows, rolled back on the demo."""
import uuid
import json
from unittest.mock import patch

import frappe
from frappe.utils import nowdate
from werkzeug.test import EnvironBuilder
from werkzeug.wrappers import Request

from warehouse_core import agent_access, commerce, material_planning, messaging, order_profitability, payment_evidence, prom
from warehouse_core.commerce_csv import COLUMNS
from warehouse_core.demo import COMPANY, CUSTOMER, MAIN, SECONDARY
from warehouse_core.verify_packing import _enable_test_reservations, _expect_failure


def run():
    if not frappe.conf.get("warehouse_demo") or not frappe.db.exists("Company", COMPANY):
        frappe.throw("Run verification only on the configured demo site")
    original_user, original_test = frappe.session.user, frappe.flags.in_test
    frappe.set_user("Administrator")
    frappe.flags.in_test = True
    token = "VERIFY-COMMERCE-" + uuid.uuid4().hex[:8]
    try:
        frappe.db.set_single_value("Automation Settings", "enable_commerce", 1)
        frappe.db.set_single_value("Automation Settings", "enable_agents", 1)
        frappe.db.set_single_value("Automation Settings", "material_planning", "Suggest")
        _enable_test_reservations()
        price_list = frappe.get_doc({"doctype": "Price List", "price_list_name": token, "currency": "UAH",
                                     "enabled": 1, "selling": 1}).insert()
        item = _item(token)
        frappe.get_doc({"doctype": "Item Price", "item_code": item.name, "price_list": price_list.name,
                        "price_list_rate": 120, "uom": "Nos"}).insert()
        receipt = frappe.get_doc({
            "doctype": "Stock Entry", "stock_entry_type": "Material Receipt", "company": COMPANY,
            "items": [{"item_code": item.name, "qty": 1, "t_warehouse": MAIN, "basic_rate": 10}],
        }).insert()
        receipt.submit()
        channel = frappe.get_doc({"doctype": "Commerce Channel", "channel_name": token, "company": COMPANY,
                                  "warehouse": MAIN, "selling_price_list": price_list.name,
                                  "mode": "Automatic"}).insert()

        def stage(reference, quantity=1, rate=120):
            data = ",".join(COLUMNS) + f"\n{reference},{CUSTOMER},{item.name},{quantity},{rate},{quantity * rate},{nowdate()}"
            with patch.object(frappe, "enqueue"):
                name, = commerce.import_orders(channel.name, data)["orders"]
            return name

        first, second = stage("TEST-1"), stage("TEST-2")
        assert first == stage("TEST-1")
        accepted = commerce.run_rule(first)
        assert accepted["status"] == "Order Accepted", frappe.db.get_value("Commerce Order", first, "review_reason")
        assert frappe.get_doc("Sales Order", accepted["sales_order"]).docstatus == 1
        assert commerce.run_rule(first) == accepted
        assert commerce.run_rule(second)["status"] == "Needs Review"
        assert not frappe.db.get_value("Commerce Order", second, "sales_order")
        assert stage("TEST-1", rate=90) == first
        assert commerce.run_rule(first)["status"] == "Needs Review"
        assert frappe.db.get_value("Commerce Order", first, "sales_order") == accepted["sales_order"]
        channel.mode = "Suggest"
        channel.save()
        staged = stage("TEST-3")
        assert not commerce.rule_available(staged)
        _expect_failure(lambda: commerce.run_rule(staged))
        draft = commerce.prepare_draft(staged)["sales_order"]
        assert draft and frappe.get_doc("Sales Order", draft).docstatus == 0
        assert agent_access.read_records("sales", draft)[0].name == draft
        old_revision = frappe.db.get_value("Commerce Order", staged, "modified")
        assert stage("TEST-3", rate=130) == staged
        _expect_failure(lambda: frappe.get_doc("Sales Order", draft).submit())
        _expect_failure(lambda: commerce.resolve_source_change(staged, old_revision))
        revision = frappe.db.get_value("Commerce Order", staged, "modified")
        commerce.resolve_source_change(staged, revision, discard=1)
        assert not frappe.db.exists("Sales Order", draft)
        replacement = commerce.prepare_draft(staged)["sales_order"]
        assert frappe.get_doc("Sales Order", replacement).items[0].rate == 130
        assert stage("TEST-3", rate=140) == staged
        order = frappe.get_doc("Sales Order", replacement)
        order.items[0].rate = 140
        order.save()
        commerce.resolve_source_change(staged, frappe.db.get_value("Commerce Order", staged, "modified"))
        order.reload().submit()

        finished = _item(token + "-FG")
        bom = frappe.get_doc({"doctype": "BOM", "company": COMPANY, "item": finished.name, "quantity": 1,
                              "currency": "UAH", "items": [{"item_code": item.name, "qty": 2, "rate": 10}]}).insert()
        bom.submit()
        work = frappe.get_doc({"doctype": "Work Order", "company": COMPANY, "production_item": finished.name,
                               "bom_no": bom.name, "qty": 1, "source_warehouse": MAIN,
                               "wip_warehouse": SECONDARY, "fg_warehouse": MAIN, "skip_transfer": 1})
        work.get_items_and_operations_from_bom()
        work.insert()
        work.submit()
        result = material_planning.prepare_request(work.name)
        assert result == material_planning.prepare_request(work.name)
        request = frappe.get_doc("Material Request", result["name"])
        assert request.docstatus == 0 and request.custom_automation_work_order == work.name
        assert request.items[0].qty == 2
        request.submit().cancel()
        new_request = frappe.get_doc("Material Request", material_planning.prepare_request(work.name)["name"])
        assert request.name != new_request.name and new_request.items[0].qty == 2
        assert request.reload().custom_automation_work_order == work.name
        assert prom.parse_orders({"orders": [{"id": 123, "products": []}]})["123"]["source"] == "Prom.ua"
        _verify_sync(token, price_list.name)
        _verify_messaging(token)
        _verify_payment(accepted["sales_order"])
        return {"ok": True, "checks": ["Commerce deduplication, source review guard, draft replacement and mode",
                                        "MTech planning replaces a cancelled shortage request",
                                        "Agent reads a permitted Sales Order reference",
                                        "Signed message is stored once and incorrect secret is rejected",
                                        "Prom.ua sync resumes and keeps its checkpoint after an error",
                                        "Commerce shipment, invoice, payment evidence, margin and return"]}
    finally:
        frappe.db.rollback()
        frappe.set_user(original_user)
        frappe.flags.in_test = original_test


def _item(code):
    return frappe.get_doc({"doctype": "Item", "item_code": code, "item_group": "Products", "stock_uom": "Nos",
                           "is_stock_item": 1, "is_purchase_item": 1}).insert()


def _verify_messaging(token):
    frappe.db.set_single_value("Automation Settings", "enable_messaging", 1)
    channel = frappe.get_doc({"doctype": "Messaging Channel", "company": COMPANY, "channel_name": token,
                              "provider": "Telegram", "signing_secret": "fixture-token", "enabled": 1}).insert()
    payload = {"update_id": 101, "message": {"chat": {"id": 22, "type": "private"}, "text": "Fixture"}}

    def deliver(secret):
        request = Request(EnvironBuilder(method="POST", data=json.dumps(payload), content_type="application/json",
                                         headers={"X-Telegram-Bot-Api-Secret-Token": secret}).get_environ())
        with patch.object(frappe.local, "request", request, create=True):
            return messaging.receive(channel.name).status_code

    assert deliver("incorrect-token") == 403
    assert deliver("fixture-token") == deliver("fixture-token") == 200
    assert frappe.db.count("Vector Message", {"channel": channel.name}) == 1


def _verify_payment(sales_order):
    from erpnext.accounts.doctype.sales_invoice.sales_invoice import make_sales_return
    from erpnext.selling.doctype.sales_order.sales_order import make_delivery_note
    from erpnext.stock.doctype.delivery_note.delivery_note import make_sales_invoice

    from warehouse_core.order_workflow import issue_request
    issue_request(sales_order, "Deferred payment", pickup=1)
    delivery = make_delivery_note(sales_order).insert()
    delivery.submit()
    invoice = make_sales_invoice(delivery.name).insert()
    invoice.submit()
    frappe.db.set_single_value("Automation Settings", "enable_payment_checks", 1)
    account_name = frappe.db.get_value("Monobank Account", {"company": COMPANY}, "name")
    account = frappe.get_doc("Monobank Account", account_name) if account_name else frappe.new_doc("Monobank Account")
    account.update({"company": COMPANY, "enabled": 1, "merchant_token": "fixture-merchant-token"})
    account.save()
    source = {"invoiceId": "fixture-invoice", "reference": invoice.name, "status": "success",
              "ccy": 980, "amount": 12000, "finalAmount": 12000}
    with patch.object(payment_evidence, "fetch_status", return_value=source):
        result = payment_evidence.verify_monobank(invoice.name, "fixture-invoice")
        assert result["status"] == "Payment Verified"
        assert payment_evidence.verify_monobank(invoice.name, "fixture-invoice") == result
    assert frappe.get_doc("Sales Invoice", invoice.name).outstanding_amount == 120
    cost = frappe.get_doc({"doctype": "Order Direct Cost", "sales_order": sales_order, "amount": 7,
                          "cost_type": "Packaging", "source_reference": "fixture-cost"}).insert()
    cost.submit()
    summary = order_profitability.summarize(sales_order)
    assert summary.get("revenue") == 120 and summary.get("cogs") == 10, summary
    assert summary["contribution"] == 103 and summary["costs"] == {"Packaging": 7}, summary
    credit = make_sales_return(invoice.name).insert()
    credit.submit()
    summary = order_profitability.summarize(sales_order)
    assert summary.get("revenue") == 0 and summary.get("contribution") == -7, summary
    try:
        payment_evidence.verify_source({**source, "ccy": 840}, "fixture-invoice", invoice.name, 12000)
    except frappe.ValidationError:
        pass
    else:
        raise AssertionError("Payment evidence accepted the wrong currency")


def _verify_sync(token, price_list):
    import requests

    channel = frappe.get_doc({"doctype": "Commerce Channel", "channel_name": token + "-PROM", "company": COMPANY,
                              "warehouse": MAIN, "selling_price_list": price_list, "provider": "Prom.ua",
                              "mode": "Suggest", "api_token": "fixture", "automatic_sync": 1,
                              "sync_start_date": "2020-01-01", "sync_user": "Administrator"}).insert()

    def page(*references):
        return prom.parse_orders({"orders": [{"id": n, "products": []} for n in references]})

    with patch.object(prom, "PAGE_SIZE", 2), patch.object(prom, "PAGES_PER_RUN", 1):
        with patch.object(prom, "fetch_page", return_value=page(11, 10)):
            assert len(commerce.sync_prom_channel(channel.name)["orders"]) == 2
        state = json.loads(channel.reload().sync_state)
        assert state["last_id"] == 9 and state["window_end"].startswith("2020-01-02"), state
        with patch.object(prom, "fetch_page", side_effect=requests.ConnectionError):
            assert commerce.sync_prom_channel(channel.name) is None
        assert json.loads(channel.reload().sync_state) == state and channel.sync_issue
        with patch.object(prom, "fetch_page", return_value=page(9)) as fetch:
            assert len(commerce.sync_prom_channel(channel.name)["orders"]) == 1
            assert fetch.call_args.args[1]["last_id"] == 9
        assert json.loads(channel.reload().sync_state) == {"checkpoint": state["window_end"]}
        assert not channel.sync_issue and frappe.db.count("Commerce Order", {"channel": channel.name}) == 3
