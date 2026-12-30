"""Rollback-only packing checks using native stock, reservations and delivery documents."""
import uuid
from unittest.mock import patch

import frappe
from erpnext.stock.doctype.stock_reservation_entry.stock_reservation_entry import (
    get_serial_batch_entries_for_voucher,
    get_sre_details_for_voucher,
)
from frappe.utils import nowdate

from warehouse_core import packing
from warehouse_core.demo import COMPANY, CUSTOMER, MAIN
from warehouse_core.warehouse_core.report.daily_dispatch_list.daily_dispatch_list import execute


def _enable_test_reservations(**options):
    assert frappe.conf.get("warehouse_demo") and frappe.flags.in_test
    frappe.db.set_single_value("Stock Settings", {"enable_stock_reservation": 1, **options})
    # The shared cache can be refilled by a concurrent request with committed settings.
    # Keep this transaction's real, uncommitted document local until Frappe rolls it back.
    key = frappe.get_document_cache_key("Stock Settings", "Stock Settings")
    frappe.local.cache[frappe.cache.make_key(key)] = frappe.get_doc("Stock Settings")
    assert frappe.get_single_value("Stock Settings", "enable_stock_reservation")


def run():
    if not frappe.conf.get("warehouse_demo") or not frappe.db.exists("Company", COMPANY):
        frappe.throw("Run verification only on the configured demo site")
    original_user, original_test = frappe.session.user, frappe.flags.in_test
    frappe.set_user("Administrator")
    frappe.flags.in_test = True
    prefix = "VERIFY-PACK-" + uuid.uuid4().hex[:8]
    try:
        _enable_test_reservations(auto_reserve_serial_and_batch=1)
        item = _item(prefix, 5)
        wrong = _item(prefix + "-OTHER", 1)
        order = _order(item, 5)
        assert len(get_sre_details_for_voucher("Sales Order", order.name)) == 1
        name = packing.start(order.name, MAIN)
        assert packing.start(order.name, MAIN) == name
        row = packing.progress(name)[0]
        assert row["stock_qty"] == 5 and row["packed_qty"] == 0
        assert any(line["sales_order"] == order.name and line.get("packing") == "Packing"
                   for line in execute({"company": COMPANY, "date": nowdate()})[1])
        with patch.object(frappe, "get_roles", return_value=["Sales Manager"]):
            _expect_failure(lambda: packing.start(order.name, MAIN), frappe.PermissionError)
        packing.set_quantity(name, row["line"], "3")
        _expect_failure(lambda: packing.prepare_delivery(name))
        _expect_failure(lambda: packing.pack_scan(name, wrong))
        assert packing.pack_scan(name, item + "-BOX")["qty"] == 2
        _expect_failure(lambda: packing.set_quantity(name, row["line"], "1"))
        assert packing.pack_scan(name, item)["qty"] == 1
        _expect_failure(lambda: packing.pack_scan(name, item))
        packing.undo_scan(name)
        assert packing.progress(name)[0]["packed_qty"] == 2
        packing.pack_scan(name, item)
        delivery = create_delivery(name)
        _expect_failure(lambda: _submit_altered_delivery(delivery.name))
        packing.reopen(name)
        assert not frappe.db.exists("Delivery Note", delivery.name) and packing.progress(name)[0]["packed_qty"] == 3
        packing.undo_scan(name)
        packing.pack_scan(name, item)
        delivery = create_delivery(name)
        assert packing.prepare_waybill(name)["values"]["delivery_note"] == delivery.name
        delivery.submit()
        assert delivery.items[0].qty == 3
        assert frappe.db.get_value("Packing Session", name, "status") == "Dispatched"
        assert frappe.db.get_value("Packing Session", name, "confirmed_by") == "Administrator"
        assert get_sre_details_for_voucher("Sales Order", order.name)[0].reserved_qty == 2
        assert packing.prepare_waybill(name)["values"]["delivery_note"] == delivery.name
        next_name = packing.start(order.name, MAIN)
        assert next_name != name and packing.progress(next_name)[0]["stock_qty"] == 2
        _verify_serial(prefix, item)
        return {"ok": True, "checks": ["Dispatch resume action and warehouse permissions", "Partial packing with case barcode",
                                        "Wrong item, overpack, reduction and undo", "Native delivery cannot exceed confirmed picks",
                                        "Reservation balance and Nova Poshta draft", "Exact reserved serial and duplicate protection"]}
    finally:
        frappe.db.rollback()
        frappe.set_user(original_user)
        frappe.flags.in_test = original_test


def _item(code, quantity, serial=False):
    barcode_rows = [{"barcode": code}]
    item = frappe.get_doc({"doctype": "Item", "item_code": code, "item_group": "Products", "stock_uom": "Nos",
                           "is_stock_item": 1, "has_serial_no": int(serial), "barcodes": barcode_rows})
    if serial:
        item.serial_no_series = code + "-.####"
    else:
        if not frappe.db.exists("UOM", "Box"):
            frappe.get_doc({"doctype": "UOM", "uom_name": "Box", "must_be_whole_number": 1}).insert()
        item.append("uoms", {"uom": "Box", "conversion_factor": 2})
        item.append("barcodes", {"barcode": code + "-BOX", "uom": "Box"})
    item.insert()
    receipt = frappe.get_doc({"doctype": "Stock Entry", "stock_entry_type": "Material Receipt", "company": COMPANY,
                              "items": [{"item_code": code, "qty": quantity, "t_warehouse": MAIN, "basic_rate": 10}]}).insert()
    receipt.submit()
    return code


def _order(item, quantity):
    order = frappe.get_doc({"doctype": "Sales Order", "company": COMPANY, "customer": CUSTOMER,
                            "delivery_date": nowdate(), "reserve_stock": 1,
                            "items": [{"item_code": item, "qty": quantity, "warehouse": MAIN,
                                       "rate": 100, "reserve_stock": 1}]}).insert()
    from warehouse_core.order_workflow import issue_request
    order.submit()
    issue_request(order.name, "Deferred payment", pickup=1)
    return order.reload()


def create_delivery(session):
    name = packing.prepare_delivery(session)
    assert packing.prepare_delivery(session) == name
    return frappe.get_doc("Delivery Note", name)


def _verify_serial(prefix, other):
    item = _item(prefix + "-SERIAL", 2, serial=True)
    order = _order(item, 1)
    reservations = get_sre_details_for_voucher("Sales Order", order.name)
    serial, = [entry.serial_no for entry in get_serial_batch_entries_for_voucher([entry.name for entry in reservations])]
    unused, = frappe.get_all("Serial No", filters={"item_code": item, "name": ["!=", serial]}, pluck="name")
    name = packing.start(order.name, MAIN)
    _expect_failure(lambda: packing.pack_scan(name, item))
    _expect_failure(lambda: packing.pack_scan(name, other))
    _expect_failure(lambda: packing.pack_scan(name, unused))
    packing.pack_scan(name, serial)
    _expect_failure(lambda: packing.pack_scan(name, serial))
    delivery = create_delivery(name)
    delivery.submit()
    assert frappe.db.get_value("Serial No", unused, "warehouse") == MAIN
    assert not frappe.db.get_value("Serial No", serial, "warehouse")


def _submit_altered_delivery(name):
    delivery = frappe.get_doc("Delivery Note", name)
    delivery.items[0].qty -= 1
    delivery.submit()


def _expect_failure(action, exception=frappe.ValidationError):
    savepoint = "rejected_" + uuid.uuid4().hex[:8]
    frappe.db.savepoint(savepoint)
    try:
        action()
    except exception:
        frappe.db.rollback(save_point=savepoint)
    else:
        raise AssertionError("Invalid packing operation was accepted")
