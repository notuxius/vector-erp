"""Demo-only integration checks. Roll back the orders, shipments, files and test user."""
import uuid
from decimal import Decimal
from unittest import TestCase

import frappe
from frappe.utils import nowdate

from warehouse_core.demo import COMPANY, ITEM, MAIN, SECONDARY, SUPPLIER
from warehouse_core.warehouse_core.doctype.customs_shipment import customs_shipment as customs


def run():
    assert frappe.conf.get("warehouse_demo") and frappe.db.exists("Company", COMPANY)
    original, in_test = frappe.session.user, frappe.flags.in_test
    frappe.set_user("Administrator")
    frappe.flags.in_test = True
    check = TestCase()
    suffix = uuid.uuid4().hex[:10]

    def balances():
        return [frappe.db.count(table) for table in ("Stock Ledger Entry", "GL Entry", "Purchase Receipt")]

    try:
        order = frappe.get_doc({"doctype": "Purchase Order", "company": COMPANY, "supplier": SUPPLIER,
            "schedule_date": nowdate(), "buying_price_list": "Standard Buying",
            "items": [{"item_code": ITEM, "qty": 3, "rate": 100, "warehouse": MAIN},
                      {"item_code": "ITEM-002", "qty": 1, "rate": 50, "warehouse": MAIN}]}).insert()
        with check.assertRaises(frappe.ValidationError):
            customs.order_details(order.name)
        order.submit()
        initial = balances()

        def shipment():
            return frappe.get_doc({"doctype": customs.SHIPMENT, "purchase_order": order.name,
                                   "dispatch_country": "China", "clearance_status": "In Transit",
                                   **customs.order_details(order.name)})

        doc = shipment()
        doc.items[0].qty = 2
        doc.items[0].duty, doc.items[0].import_vat = 15, 49
        doc.items[1].duty, doc.items[1].import_vat = 4, 13
        doc.items[0].item_code = "ITEM-002"
        doc.items[0].unit_cost = 1
        doc.exchange_rate = 10
        doc.freight, doc.brokerage, doc.other_charges = 30, 15, 5.01
        doc.insert()
        doc.reload()
        first, second = doc.items
        assert doc.exchange_rate == 1 and first.item_code == ITEM
        assert (first.shared_cost, second.shared_cost) == (40.01, 10)
        assert (first.unit_cost, second.unit_cost) == (127.51, 64)
        assert (doc.goods_total, doc.duty_total, doc.vat_total) == (250, 19, 62)
        assert (doc.landed_total, doc.cash_total) == (319.01, 381.01)
        assert customs._allocate(Decimal("0.02"), [Decimal(1)] * 3) == [Decimal("0.01"), Decimal("0.01"), 0]

        remaining = shipment()
        assert len(remaining.items) == 1 and remaining.items[0].qty == 1
        remaining.items[0].qty = 2
        with check.assertRaises(frappe.ValidationError):
            remaining.validate()
        for field, bad_value in (("qty", 0), ("duty", -1), ("order_item", "WRONG")):
            invalid = shipment()
            invalid.items[0].set(field, bad_value)
            with check.assertRaises(frappe.ValidationError):
                invalid.validate()
        duplicate = shipment()
        duplicate.append("items", dict(customs.order_details(order.name)["items"][0]))
        with check.assertRaises(frappe.ValidationError):
            duplicate.validate()
        foreign = shipment()
        foreign.currency, foreign.exchange_rate = "USD", 41.25
        foreign.items[0].unit_price = 2.50
        foreign.calculate_costs()
        assert foreign.goods_total == 103.13
        foreign.exchange_rate = 0
        with check.assertRaises(frappe.ValidationError):
            foreign.calculate_costs()

        extra = shipment().insert()
        assert customs.order_details(order.name)["items"] == []
        extra.clearance_status = "Cancelled"
        extra.save()
        assert shipment().items[0].qty == 1
        with check.assertRaises(frappe.ValidationError):
            customs.before_cancel_order(order)

        doc.clearance_status = "Customs cleared"
        with check.assertRaises(frappe.ValidationError):
            doc.validate()
        doc.declaration_number, doc.clearance_date = "TEST-" + suffix, nowdate()
        doc.invoice_file = "/files/public.pdf"
        with check.assertRaises(frappe.ValidationError):
            doc.validate()
        attachment = frappe.get_doc({"doctype": "File", "file_name": suffix + ".txt",
            "attached_to_doctype": customs.SHIPMENT, "attached_to_name": doc.name,
            "attached_to_field": "invoice_file", "content": suffix, "is_private": 1}).insert()
        doc.invoice_file = attachment.file_url
        doc.save()
        assert doc.reload().invoice_file.startswith("/private/files/")
        assert balances() == initial

        user = frappe.get_doc({"doctype": "User", "email": f"customs-{suffix}@example.test",
            "first_name": "Test", "enabled": 1, "send_welcome_email": 0, "user_type": "System User",
            "roles": [{"role": "Purchase User"}]}).insert()
        frappe.set_user(user.name)
        assert frappe.has_permission(customs.SHIPMENT, "write", doc=doc.name)
        assert frappe.get_list(customs.SHIPMENT, filters={"name": doc.name})
        assert customs.order_details(order.name)["items"]
        frappe.set_user("Administrator")
        frappe.get_doc({"doctype": "User Permission", "user": user.name, "allow": "Warehouse",
                        "for_value": SECONDARY, "apply_to_all_doctypes": 1}).insert()
        frappe.clear_cache(user=user.name)
        frappe.set_user(user.name)
        assert not frappe.has_permission(customs.SHIPMENT, "read", doc=doc.name)
        assert not frappe.get_list(customs.SHIPMENT, filters={"name": doc.name})
        with check.assertRaises(frappe.PermissionError):
            customs.order_details(order.name)
        return {"ok": True, "checks": ["Split shipments and cancellation", "Actual costs, FX, rounding and VAT",
                "Clearance and private files", "Warehouse restrictions", "No stock or accounting entries"]}
    finally:
        frappe.set_user(original)
        frappe.db.rollback()
        frappe.flags.in_test = in_test
