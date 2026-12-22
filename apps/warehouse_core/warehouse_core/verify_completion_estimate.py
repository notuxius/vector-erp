"""Rollback-only checks for assembly estimates and sales order readiness."""
import uuid

import frappe
from frappe.utils import add_days, getdate, nowdate

from warehouse_core.completion_estimate import _labor, get_inputs
from warehouse_core.demo import COMPANY, CUSTOMER, MAIN, SECONDARY, SUPPLIER
from warehouse_core.verify_packing import _enable_test_reservations, _item, _order


def run():
    if not frappe.conf.get("warehouse_demo") or not frappe.db.exists("Company", COMPANY):
        frappe.throw("Run estimation checks only on the configured demo site")
    user, testing = frappe.session.user, frappe.flags.in_test
    frappe.set_user("Administrator")
    frappe.flags.in_test = True
    token = "VERIFY-TIME-" + uuid.uuid4().hex[:8]

    def submit(doctype, **values):
        return frappe.get_doc({"doctype": doctype, "company": COMPANY, **values}).insert().submit()

    try:
        # Batch of five, two finished and one lost. The first operation is farther along.
        work = frappe._dict(qty=5, produced_qty=2, process_loss_qty=1, operations=[
            frappe._dict(time_in_mins=300, completed_qty=3, process_loss_qty=1),
            frappe._dict(time_in_mins=600, completed_qty=2),
        ])
        assert _labor(work) == 5
        work.operations[0].status = "Completed"
        assert _labor(work) == 4
        work.operations[1].time_in_mins = 0
        assert _labor(work) is None

        _enable_test_reservations()
        part = _item(token, 3)
        reserved = _order(part, 2)
        own, = get_inputs("Sales Order", reserved.name)["parts"]
        assert own.available == 3 and own.shortage == 0
        finished = frappe.get_doc({"doctype": "Item", "item_code": token + "-FG",
            "item_group": "Products", "is_stock_item": 1, "stock_uom": "Nos"}).insert()
        bom = submit("BOM", item=finished.name, quantity=1, currency="UAH",
                     items=[{"item_code": part, "qty": 2, "rate": 10}])
        sale = submit("Sales Order", customer=CUSTOMER, delivery_date=nowdate(),
                      items=[{"item_code": finished.name, "qty": 2, "warehouse": MAIN, "rate": 100}])
        work = frappe.get_doc({"doctype": "Work Order", "company": COMPANY, "production_item": finished.name,
            "bom_no": bom.name, "sales_order": sale.name, "sales_order_item": sale.items[0].name,
            "qty": 2, "source_warehouse": MAIN, "wip_warehouse": SECONDARY, "fg_warehouse": MAIN,
            "skip_transfer": 1, "from_wip_warehouse": 0})
        work.get_items_and_operations_from_bom()
        work.insert().submit()
        result = get_inputs("Sales Order", sale.name)
        assert result["batches"] == [work.name] and result["hours"] is None, result
        row, = result["parts"]
        assert (row.item, row.required, row.available, row.shortage, row.ready) == (part, 4, 1, 3, None), row

        def purchase(qty, days, warehouse=MAIN):
            due = add_days(nowdate(), days)
            return submit("Purchase Order", supplier=SUPPLIER, transaction_date=nowdate(), schedule_date=due,
                          items=[{"item_code": part, "qty": qty, "warehouse": warehouse, "rate": 10, "schedule_date": due}])

        purchase(3, 1, SECONDARY)
        purchase(2, 2)
        assert get_inputs("Work Order", work.name)["parts"][0].ready is None
        last = purchase(1, 4)
        assert get_inputs("Sales Order", sale.name)["parts"][0].ready == getdate(add_days(nowdate(), 4))
        last.cancel()
        assert get_inputs("Work Order", work.name)["parts"][0].ready is None
        assert not work.reload().produced_qty and not sale.reload().per_delivered
        frappe.set_user("Guest")
        try:
            get_inputs("Sales Order", sale.name)
        except frappe.PermissionError:
            pass
        else:
            raise AssertionError("Guest could read a sales estimate")
        return {"ok": True, "checks": ["Batch progress and process loss", "Physical reservations",
            "Linked production", "Warehouse-specific staged purchases and cancellation", "Guest denied"]}
    finally:
        frappe.db.rollback()
        frappe.set_user(user)
        frappe.flags.in_test = testing
