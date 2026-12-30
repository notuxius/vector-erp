"""Verify physical returns and accounting drafts with rollback-only demo data."""
import uuid

import frappe
from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry
from erpnext.selling.doctype.sales_order.sales_order import make_delivery_note
from erpnext.selling.doctype.sales_order.sales_order import make_sales_invoice as invoice_from_order
from erpnext.stock.doctype.delivery_note.delivery_note import make_sales_invoice
from erpnext.stock.utils import get_stock_balance
from frappe import _
from frappe.utils import nowdate

from warehouse_core import returns
from warehouse_core.demo import COMPANY, CUSTOMER, MAIN, SECONDARY
from warehouse_core.verify_packing import _expect_failure, _item


def run():
    if not frappe.conf.get("warehouse_demo") or not frappe.db.exists("Company", COMPANY):
        frappe.throw("Run verification only on the configured demo site")
    user, was_in_test = frappe.session.user, frappe.flags.in_test
    frappe.set_user("Administrator")
    frappe.flags.in_test = True
    token = uuid.uuid4().hex[:7]
    prefix = "VERIFY-RET-" + token
    tt = "204" + str(int(token, 16)).zfill(10) + "1"
    try:
        frappe.db.set_single_value("Automation Settings", "enable_return_intake", 1)
        item = _item(prefix, 3)
        sales_order, refused = _ship(item, 1, waybill=tt)
        refused.db_set({"custom_nova_poshta_status_code": "103", "custom_nova_poshta_status": "Refused"})
        assert returns.queue(COMPANY, sales_order.name)[0]["state"] == _("Awaiting Return")
        intake = returns.start(waybill=tt, company=COMPANY)
        assert returns.start(delivery_note=refused.name) == intake
        _expect_failure(lambda: returns.scan(intake, prefix + "-OTHER"))
        returns.scan(intake, item)
        _expect_failure(lambda: returns.scan(intake, item))
        returns.undo(intake)
        returns.scan(intake, item)
        draft = _prepare(intake)
        assert draft.items[0].qty == -1 and draft.return_against == refused.name
        assert draft.docstatus == 0 and not draft.custom_nova_poshta_ttn and get_stock_balance(item, MAIN) == 2
        _expect_failure(lambda: _edit_and_submit(draft.name))
        returns.reopen(intake)
        assert not frappe.db.exists("Delivery Note", draft.name) and returns.progress(intake)["lines"][0]["received"] == 1
        returns.undo(intake)
        assert returns.scan(intake, item)["received"] == 1
        _prepare(intake).submit()
        assert get_stock_balance(item, MAIN) == 3
        assert returns.queue(COMPANY, sales_order.name)[0]["state"] == _("Goods Received")
        assert returns.progress(intake)["invoice_state"] == _("No Linked Invoice")
        _expect_failure(lambda: returns.prepare_credit(intake))

        _sale, delivery = _ship(item, 2)
        invoice = make_sales_invoice(delivery.name).insert().submit()
        payment = get_payment_entry(invoice.doctype, invoice.name)
        payment.update({"reference_no": "VERIFY-" + token, "reference_date": nowdate()})
        payment.insert().submit()
        assert invoice.reload().outstanding_amount == 0
        case = returns.start(delivery_note=delivery.name)
        returns.scan(case, item)
        _expect_failure(lambda: returns.prepare_credit(case))
        _prepare(case).submit()
        credit_name = returns.prepare_credit(case)
        assert returns.prepare_credit(case) == credit_name
        credit = frappe.get_doc("Sales Invoice", credit_name)
        assert credit.return_against == invoice.name and credit.items[0].qty == -1
        assert credit.docstatus == 0 and not credit.update_stock and not credit.payments
        balance = get_stock_balance(item, MAIN)
        credit.submit()
        assert get_stock_balance(item, MAIN) == balance
        assert returns.progress(case)["credit_status"] == 1
        assert returns.progress(case)["credit_settlement"] == _("Refund or Allocation Pending")
        assert returns.start(delivery_note=delivery.name) != case
        order, direct_delivery = _ship(item, 1)
        direct_invoice = invoice_from_order(order.name).insert().submit()
        direct_case = returns.start(delivery_note=direct_delivery.name)
        direct = returns.progress(direct_case)
        assert direct["invoice"] == direct_invoice.name and not direct.get("ready_for_credit")

        serial_item = _item(prefix + "-SERIAL", 2, serial=True)
        serial, other = frappe.get_all("Serial No", filters={"item_code": serial_item}, pluck="name")
        _sale, serialized = _ship(serial_item, 1, serial=serial)
        inspection = returns.start(delivery_note=serialized.name)
        _expect_failure(lambda: returns.scan(inspection, serial_item))
        _expect_failure(lambda: returns.scan(inspection, other))
        returns.scan(inspection, serial)
        _expect_failure(lambda: returns.scan(inspection, serial))
        _expect_failure(lambda: returns.prepare_stock(inspection, MAIN, "Inspection"))
        _prepare(inspection, SECONDARY, "Inspection").submit()
        assert frappe.db.get_value("Serial No", serial, "warehouse") == SECONDARY
        assert frappe.db.get_value("Serial No", other, "warehouse") == MAIN
        return {"ok": True, "checks": ["Unpaid refused parcel and stock receipt", "Paid partial return and linked credit",
                                       "Exact serial to inspection", "Duplicate, excess and wrong scans blocked",
                                       "Edited return draft blocked and no second stock movement on credit"]}
    finally:
        frappe.db.rollback()
        frappe.set_user(user)
        frappe.flags.in_test = was_in_test


def _ship(item, qty, waybill=None, serial=None):
    order = frappe.get_doc({"doctype": "Sales Order", "company": COMPANY, "customer": CUSTOMER,
                            "delivery_date": nowdate(), "reserve_stock": 0,
                            "items": [{"item_code": item, "qty": qty, "warehouse": MAIN, "rate": 100}]}).insert().submit()
    from warehouse_core.order_workflow import issue_request
    issue_request(order.name, "Cash on delivery", pickup=int(not waybill))
    delivery = make_delivery_note(order.name)
    delivery.custom_nova_poshta_ttn = waybill
    if serial:
        delivery.items[0].use_serial_batch_fields = 1
        delivery.items[0].serial_no = serial
    delivery.insert().submit()
    return order, delivery


def _prepare(name, warehouse=MAIN, disposition="Restock"):
    docname = returns.prepare_stock(name, warehouse, disposition)
    assert returns.prepare_stock(name, warehouse, disposition) == docname
    return frappe.get_doc("Delivery Note", docname)


def _edit_and_submit(docname):
    doc = frappe.get_doc("Delivery Note", docname)
    doc.items[0].warehouse = SECONDARY
    doc.submit()
