"""Demo-only permission and validation checks. Roll back all rule changes."""
from unittest import TestCase

import frappe

from warehouse_core import field_rules


def run():
    assert frappe.conf.get("warehouse_demo")
    original = frappe.session.user
    check = TestCase()
    try:
        frappe.set_user("Administrator")
        staff = next(user for user in frappe.get_all("User", filters={"enabled": 1, "user_type": "System User"},
                                                     pluck="name") if "System Manager" not in frappe.get_roles(user))
        options = field_rules.options("Item")
        assert {"item_name", "is_sales_item"}.issubset(options)
        before = field_rules.rules().get("Item", [])
        for protected in ("item_code", "not_a_field", "supplier_items"):
            assert protected not in options
            with check.assertRaises(frappe.ValidationError):
                field_rules.save("Item", before, [protected])
        required = field_rules.save("Item", frappe.as_json(before), '["item_name", "is_sales_item"]')
        with check.assertRaises(frappe.ValidationError):
            field_rules.save("Item", ["stale"], [])
        doc = frappe.get_doc("Item", "ITEM-001")
        frappe.set_user(staff)
        assert field_rules.rules()["Item"] == required
        with check.assertRaises(frappe.PermissionError):
            field_rules.save("Item", required, [])
        with check.assertRaises(frappe.PermissionError):
            field_rules.options("Item")
        for title, sale in (("  ", 1), ("Valid", 0)):
            doc.item_name, doc.is_sales_item = title, sale
            with check.assertRaises(frappe.MandatoryError):
                field_rules.validate(doc)
        # Exercise the actual document lifecycle too, even when internal code skips write permission checks.
        with check.assertRaises(frappe.MandatoryError):
            doc.save(ignore_permissions=True)
        doc.is_sales_item = 1
        field_rules.validate(doc)
        frappe.set_user("Administrator")
        table = field_rules.save("Item", required, ["uoms"])
        doc.set("uoms", [])
        with check.assertRaises(frappe.MandatoryError):
            field_rules.validate(doc)
        field_rules.save("Item", table, [])
        doc.is_sales_item = 0
        field_rules.validate(doc)
        assert doc.meta.get_field("item_code").reqd and not doc.meta.get_field("item_name").reqd
    finally:
        frappe.db.rollback()
        frappe.flags.vector_field_rules = None
        frappe.set_user(original)
    assert field_rules.rules().get("Item", []) == before
    return {"admin_only": True, "mandatory": True, "optional": True, "rolled_back": True}

