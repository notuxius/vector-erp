"""Rollback-only stockkeeper checks and a separate opt-in local training request."""
import uuid
from unittest import TestCase

import frappe
from erpnext.manufacturing.doctype.work_order.work_order import make_material_request
from erpnext.stock.doctype.material_request.material_request import make_stock_entry

from warehouse_core import production_requests as requests
from warehouse_core.demo import COMPANY, MAIN, PRODUCTION, SECONDARY
from warehouse_core.production_issues import available_quantities, create_purchase_request, issue, pending, purchase_preview
from warehouse_core.verify_automation import _item


def _order(prefix):
    if not frappe.conf.get("warehouse_demo"):
        frappe.throw("Training site only")
    parts = [_item(prefix + suffix) for suffix in ("-6204", "-DM542")]
    product = _item(prefix + "-KIT")
    frappe.get_doc({"doctype": "Stock Entry", "stock_entry_type": "Material Receipt", "company": COMPANY,
                    "items": [{"item_code": part.name, "qty": 12, "t_warehouse": MAIN, "basic_rate": 10}
                              for part in parts]}).insert().submit()
    bom = frappe.get_doc({"doctype": "BOM", "company": COMPANY, "item": product.name, "quantity": 1,
                          "currency": "UAH", "items": [{"item_code": part.name, "qty": qty, "rate": 10}
                                                       for part, qty in zip(parts, (10, 3))]}).insert()
    bom.submit()
    work = frappe.get_doc({"doctype": "Work Order", "company": COMPANY, "production_item": product.name,
                           "bom_no": bom.name, "qty": 1, "source_warehouse": MAIN, "wip_warehouse": PRODUCTION,
                           "fg_warehouse": MAIN, "skip_transfer": 0, "transfer_material_against": "Work Order"})
    work.get_items_and_operations_from_bom()
    work.insert().submit()
    return work


def _request(prefix):
    work = _order(prefix)
    request = make_material_request(work.name)
    request.insert().submit()
    return request


def seed():
    if not frappe.conf.get("warehouse_demo"):
        frappe.throw("Training site only")
    prefix = "TRAIN-ISSUE"
    if not frappe.db.exists("Item", prefix + "-KIT"):
        return _request(prefix).name


def seed_order():
    if not frappe.conf.get("warehouse_demo"):
        frappe.throw("Training site only")
    if not frappe.db.exists("Item", "TRAIN-REQUEST-KIT"):
        return _order("TRAIN-REQUEST").name


def _check_standalone(production, staff, key, order_request):
    from erpnext.stock.utils import get_stock_balance

    check = TestCase()
    purpose = "Ремонт верстата"
    parts = [{"code": key + "-6204", "qty": 6}, {"code": key + "-DM542", "qty": 1}]
    with check.assertRaises(frappe.PermissionError):
        requests.submit_manual(MAIN, PRODUCTION, purpose, parts)
    frappe.set_user(production)
    for invalid in ([], parts + parts, [dict(parts[0], qty=0)], [dict(parts[0], qty=-1)], [{}]):
        with check.assertRaises(frappe.ValidationError):
            requests.submit_manual(MAIN, PRODUCTION, purpose, invalid)
    for target, reason in ((MAIN, purpose), (PRODUCTION, " "), (PRODUCTION, "x" * 141)):
        with check.assertRaises(frappe.ValidationError):
            requests.submit_manual(MAIN, target, reason, parts)
    codes = [part["code"] for part in parts]
    def balances(warehouse):
        return {r["code"]: r["qty"] for r in requests.stock_levels(warehouse, frappe.as_json(codes))}

    assert balances(MAIN) == dict.fromkeys(codes, 12)
    assert balances(PRODUCTION) == dict.fromkeys(codes, 0)
    assert balances("") == dict.fromkeys(codes, None)
    empty_source = requests.submit_manual(SECONDARY, PRODUCTION, purpose, parts)
    name = requests.submit_manual(MAIN, PRODUCTION, purpose, frappe.as_json(parts))
    request = frappe.get_doc("Material Request", name)
    assert request.docstatus == 1 and not request.work_order and request.custom_production_issue_purpose == purpose
    assert get_stock_balance(key + "-6204", MAIN) == 12
    forged = frappe.copy_doc(request)
    forged.custom_production_issue_purpose = purpose
    forged.insert()
    with check.assertRaises(frappe.ValidationError):
        forged.submit()
    ordinary = frappe.copy_doc(request)
    ordinary.custom_production_issue_purpose = None
    ordinary.insert().submit()
    assert not ordinary.custom_production_issue_purpose
    assert ordinary.name not in {r["name"] for r in requests.register()}
    frappe.set_user(staff)
    queue = {r["name"]: r for r in pending()}
    assert order_request in queue and ordinary.name not in queue
    assert queue[name]["purpose"] == purpose and not queue[name]["work"]
    def stock(rows):
        return [(r["remaining"], r["on_hand"], r["shortfall"]) for r in rows]

    assert stock(queue[empty_source]["rows"]) == [(6, 0, 6), (1, 0, 1)]
    assert stock(queue[name]["rows"]) == [(6, 12, 0), (1, 12, 0)]
    current = {r["id"]: r["remaining"] for r in queue[name]["rows"]}
    first, second = current
    assert current == {first: 6, second: 1}
    empty = {r["id"]: r["remaining"] for r in queue[empty_source]["rows"]}
    assert all(r["available"] == 0 for r in available_quantities(empty_source, empty).values())
    assert not purchase_preview(name, current)["parts"]
    with check.assertRaises(frappe.ValidationError):
        create_purchase_request(name, current, {})
    purchase_plan = purchase_preview(empty_source, empty)
    assert [(r["code"], r["warehouse"], r["qty"]) for r in purchase_plan["parts"]] == [
        (codes[0], SECONDARY, 6), (codes[1], SECONDARY, 1)]
    purchase_name = create_purchase_request(empty_source, frappe.as_json(empty), frappe.as_json(purchase_plan))
    purchase = frappe.get_doc("Material Request", purchase_name)
    assert purchase.docstatus == 1 and purchase.material_request_type == "Purchase"
    assert purchase.custom_source_issue_request == empty_source and not purchase.work_order
    assert [(r.item_code, r.warehouse, r.stock_qty) for r in purchase.items] == [
        (codes[0], SECONDARY, 6), (codes[1], SECONDARY, 1)]
    assert next(r for r in pending() if r["name"] == empty_source)["purchases"] == [purchase_name]
    assert not purchase_preview(empty_source, empty)["parts"]
    with check.assertRaises(frappe.ValidationError):
        create_purchase_request(empty_source, empty, purchase_plan)
    frappe.set_user("Administrator")
    purchase.cancel()
    frappe.set_user(staff)
    assert purchase_preview(empty_source, empty) == purchase_plan
    assert {k: v["available"] for k, v in available_quantities(name, frappe.as_json(current)).items()} == current
    assert get_stock_balance(codes[0], MAIN) == 12
    with check.assertRaises(frappe.ValidationError):
        available_quantities(ordinary.name, {r.name: r.qty for r in ordinary.items})
    with check.assertRaises(frappe.ValidationError):
        issue(ordinary.name, {ordinary.items[0].name: 1}, {r.name: r.qty for r in ordinary.items})
    with check.assertRaises(frappe.ValidationError):
        issue(name, {first: 7}, current)
    entry = frappe.get_doc("Stock Entry", issue(name, {first: 2, second: 1}, current))
    assert entry.purpose == "Material Transfer" and not entry.work_order
    assert all(r.material_request == name for r in entry.items)
    assert get_stock_balance(key + "-6204", MAIN) == 10
    assert get_stock_balance(key + "-6204", PRODUCTION) == 2
    with check.assertRaises(frappe.ValidationError):
        issue(name, {first: 1}, current)
    with check.assertRaises(frappe.ValidationError):
        available_quantities(name, current)
    frappe.set_user(production)
    result = next(r for r in requests.register() if r["name"] == name)
    assert balances(MAIN) == {codes[0]: 10, codes[1]: 11}
    assert balances(PRODUCTION) == {codes[0]: 2, codes[1]: 1}
    assert result["state"] == "partial" and result["purpose"] == purpose
    assert [(r["issued"], r["remaining"]) for r in result["rows"]] == [(2, 4), (1, 0)]
    frappe.set_user(staff)
    rows = next(r for r in pending() if r["name"] == name)["rows"]
    remaining = {r["id"]: r["remaining"] for r in rows}
    assert remaining == {first: 4}
    assert stock(rows) == [(4, 10, 0)]
    issue(name, remaining, remaining)
    assert name not in {r["name"] for r in pending()}
    with check.assertRaises(frappe.ValidationError):
        issue(name, remaining, remaining)
    assert get_stock_balance(key + "-6204", PRODUCTION) == 6
    # The separate work order now has 6 on hand for 10 outstanding. Partial issue leaves the gap unchanged.
    order_lines = next(r["rows"] for r in pending() if r["name"] == order_request)
    assert stock(order_lines) == [(10, 6, 4), (3, 11, 0)]
    issue(order_request, {order_lines[0]["id"]: 2}, {r["id"]: r["remaining"] for r in order_lines})
    order_lines = next(r["rows"] for r in pending() if r["name"] == order_request)
    assert stock(order_lines) == [(8, 4, 4), (3, 11, 0)]
    outstanding = {r["id"]: r["remaining"] for r in order_lines}
    first, second = outstanding
    suggested = available_quantities(order_request, outstanding)
    assert (suggested[first]["available"], suggested[second]["available"]) == (4, 3)
    plan = purchase_preview(order_request, outstanding)
    assert [(r["code"], r["warehouse"], r["qty"]) for r in plan["parts"]] == [(codes[0], MAIN, 4)]
    with check.assertRaises(frappe.ValidationError):
        create_purchase_request(order_request, outstanding, dict(plan, parts=[dict(plan["parts"][0], qty=7)]))
    order_purchase = create_purchase_request(order_request, outstanding, plan)
    assert frappe.get_doc("Material Request", order_purchase).items[0].stock_qty == 4
    assert get_stock_balance(codes[0], MAIN) == 4 and not purchase_preview(order_request, outstanding)["parts"]
    # A fresh fill must account for stock reserved by another transaction after the queue was opened.
    from frappe.utils import nowdate
    from warehouse_core.demo import CUSTOMER
    from warehouse_core.verify_packing import _enable_test_reservations

    frappe.set_user("Administrator")
    _enable_test_reservations()
    sale = frappe.get_doc({"doctype": "Sales Order", "customer": CUSTOMER, "company": COMPANY,
        "transaction_date": nowdate(), "delivery_date": nowdate(), "selling_price_list": "Standard Selling",
        "items": [{"item_code": codes[0], "qty": 3, "rate": 100, "warehouse": MAIN, "reserve_stock": 1}]})
    sale.insert().submit()
    sale.create_stock_reservation_entries(items_details=[{"sales_order_item": sale.items[0].name,
        "warehouse": MAIN, "qty_to_reserve": 3}], notify=False)
    frappe.set_user(staff)
    levels = available_quantities(order_request, outstanding)
    assert levels[first] == dict(on_hand=4, shortfall=4, available=1), levels
    extra = purchase_preview(order_request, outstanding)
    assert [r["qty"] for r in extra["parts"]] == [3]
    fill = {k: v["available"] for k, v in levels.items() if v["available"]}
    assert fill == {first: 1, second: 3}
    issue(order_request, fill, outstanding)
    left = next(r["rows"] for r in pending() if r["name"] == order_request)
    assert stock(left) == [(7, 3, 4)]
    with check.assertRaises(frappe.ValidationError):
        create_purchase_request(order_request, outstanding, extra)
    assert available_quantities(order_request, {first: 7})[first]["available"] == 0
    frappe.set_user(production)
    assert next(r for r in requests.register() if r["name"] == name)["state"] == "complete"


def run():
    from erpnext.stock.utils import get_stock_balance
    original, testing = frappe.session.user, frappe.flags.in_test
    frappe.set_user("Administrator")
    frappe.flags.in_test = True
    key = "TEST-ISSUE-" + uuid.uuid4().hex[:8]
    try:
        work = _order(key)
        production = frappe.get_doc(dict(doctype="User", email=key + "-production@example.test", first_name="Production",
            enabled=1, send_welcome_email=0, user_type="System User",
            roles=[{"role": "Stock User"}, {"role": "Manufacturing User"}])).insert()
        frappe.set_user(production.name)
        check = TestCase()
        assert work.name in {order["name"] for order in requests.orders()}
        parts = requests.preview(work.name)
        assert [r["qty"] for r in parts] == [10, 3], parts
        for invalid in ([11, 3], [0, 0], [-1, 3], [1], [0, "3"]):
            with check.assertRaises(frappe.ValidationError):
                requests.submit_request(work.name, parts, invalid)
        frappe.db.savepoint("partial_request")
        split = requests.submit_request(work.name, parts, [4, 0])
        assert [(r.item_code, r.qty) for r in frappe.get_doc("Material Request", split).items] == [(key + "-6204", 4)]
        assert [r["qty"] for r in requests.preview(work.name)] == [6, 3]
        with check.assertRaises(frappe.ValidationError):
            requests.submit_request(work.name, parts, [4, 0])
        frappe.db.rollback(save_point="partial_request")
        name = requests.submit_request(work.name, frappe.as_json(parts), "[10, 3]")
        request = frappe.get_doc("Material Request", name)
        assert request.docstatus == 1 and request.work_order == work.name
        with check.assertRaises(frappe.ValidationError):
            requests.submit_request(work.name, parts, [10, 3])
        assert work.name not in {order["name"] for order in requests.orders()}

        def progress(state):
            frappe.set_user(production.name)
            row = next(r for r in requests.register() if r["name"] == name)
            assert row["state"] == state and len(row["rows"]) == 2
            return [(r["issued"], r["remaining"]) for r in row["rows"]]

        assert progress("waiting") == [(0, 10), (0, 3)]
        frappe.set_user("Administrator")
        staff = frappe.get_doc(dict(doctype="User", email=key + "@example.test", first_name="Stock",
            enabled=1, send_welcome_email=0, user_type="System User", roles=[{"role": "Stock User"}])).insert()
        frappe.set_user(staff.name)

        frappe.db.savepoint("standalone")
        _check_standalone(production.name, staff.name, key, name)
        frappe.db.rollback(save_point="standalone")
        frappe.set_user(staff.name)

        def lines():
            return next((row["rows"] for row in pending() if row["name"] == request.name), [])

        with check.assertRaises(frappe.PermissionError):
            requests.stock_levels(MAIN, [key + "-6204"])
        with check.assertRaises(frappe.PermissionError):
            requests.register()
        with check.assertRaises(frappe.PermissionError):
            requests.submit_request(work.name, parts, [1, 1])
        current = {r["id"]: r["remaining"] for r in lines()}
        assert sorted(current.values()) == [3, 10], current
        part = next(k for k, v in current.items() if v == 10)
        for invalid in ({}, {part: -1}, {part: 11}, {"other": 1}, {part: 0}):
            with check.assertRaises(frappe.ValidationError):
                issue(request.name, invalid, current)
        assert not make_stock_entry(request.name).has_permission("submit")
        assert not frappe.get_doc(dict(doctype="Stock Entry", purpose="Manufacture")).has_permission("submit")
        first = issue(request.name, frappe.as_json({part: 6}), frappe.as_json(current))
        assert get_stock_balance(key + "-6204", MAIN) == 6
        assert get_stock_balance(key + "-6204", PRODUCTION) == 6
        assert progress("partial") == [(6, 4), (0, 3)]
        frappe.set_user(staff.name)
        assert not frappe.get_doc("Stock Entry", first).has_permission("cancel")
        with check.assertRaises(frappe.ValidationError):
            issue(request.name, {part: 1}, current)
        remaining = {r["id"]: r["remaining"] for r in lines()}
        assert sorted(remaining.values()) == [3, 4], remaining
        issue(request.name, remaining, remaining)
        assert not lines()
        assert get_stock_balance(key + "-6204", PRODUCTION) == 10
        assert get_stock_balance(key + "-DM542", PRODUCTION) == 3
        with check.assertRaises(frappe.ValidationError):
            issue(request.name, remaining, remaining)
        assert progress("complete") == [(10, 0), (3, 0)]
        frappe.set_user("Administrator")
        work = frappe.get_doc("Work Order", request.work_order)
        assert not work.produced_qty and sorted(r.transferred_qty for r in work.required_items) == [3, 10]
        assert request.reload().per_ordered == 100
        frappe.get_doc("Stock Entry", first).cancel()
        assert [(row["code"], row["remaining"]) for row in lines()] == [(key + "-6204", 6)]
        assert progress("partial") == [(4, 6), (3, 0)]
        frappe.set_user("Administrator")
        frappe.get_doc({"doctype": "User Permission", "user": staff.name, "allow": "Warehouse",
                        "for_value": SECONDARY, "apply_to_all_doctypes": 1}).insert()
        frappe.clear_cache(user=staff.name)
        frappe.set_user(staff.name)
        assert not lines()
        with check.assertRaises(frappe.PermissionError):
            issue(request.name, {part: 6}, {part: 6})
        with check.assertRaises(frappe.PermissionError):
            available_quantities(request.name, {part: 6})
        with check.assertRaises(frappe.PermissionError):
            purchase_preview(request.name, {part: 6})
        frappe.set_user("Administrator")
        frappe.get_doc({"doctype": "User Permission", "user": production.name, "allow": "Warehouse",
                        "for_value": SECONDARY, "apply_to_all_doctypes": 1}).insert()
        frappe.clear_cache(user=production.name)
        frappe.set_user(production.name)
        assert all(row["qty"] is None for row in requests.stock_levels(MAIN, [key + "-6204"]))
        frappe.set_user("Guest")
        with check.assertRaises(frappe.PermissionError):
            pending()
        return {"ok": True, "purchase_shortfall": 4, "partial": 6, "remaining": 4, "completed": True}
    finally:
        frappe.db.rollback()
        frappe.flags.in_test = testing
        frappe.set_user(original)
