"""Exercise real Desk permissions with temporary, rolled-back account preferences."""
import frappe
from frappe.boot import get_module_sidebars, load_desktop_data
from frappe.desk.desk_views import DeskViews

from warehouse_core import module_preferences as modules
from warehouse_core.dashboard import get_overview


def snapshot():
    assert frappe.conf.get("warehouse_demo") and frappe.session.user == "Administrator"
    return {"value": frappe.db.get_default(modules.PREFERENCE, parent=frappe.session.user)}


def enable_all():
    assert frappe.conf.get("warehouse_demo") and frappe.session.user == "Administrator"
    modules.save([*modules.erp_sidebars(get_module_sidebars()), modules.OVERVIEW, modules.ASSISTANT])


def boot():
    data = frappe._dict(user=frappe.get_user().load_user())
    views = DeskViews()
    views.build_entities()
    views.add_to_boot(data)
    load_desktop_data(data, views)
    modules.boot_session(data)
    return data


def run():
    assert frappe.conf.get("warehouse_demo")
    original = frappe.session.user
    users = ["Administrator"]
    try:
        frappe.set_user("Administrator")
        previous = modules.preferences()
        assert modules.save(["Stock"]) == "/desk/stock"
        data = boot()
        assert set(modules.erp_sidebars(data.module_sidebars)) == {"Stock"}
        assert [row["link_to"] for row in data.dock["erpnext"]] == ["Stock"]
        assert data.vector_home == "/desk/stock" and data.home_page == "stock"
        assert modules.OVERVIEW not in {item["key"] for item in data.vector_modules}
        assert {item["key"] for item in data.vector_modules if item["overview_source"]} == {
            "Stock", "Selling", "Buying", "Accounts", "Setup"}
        links = {row.get("link_to") for row in data.module_sidebars["Stock"]["items"]}
        assert {"Item", "Warehouse", "Purchase Receipt", "Delivery Note", "Stock Entry",
                "Stock Balance", "Stock Reconciliation", "Daily Dispatch List", "Packing Session",
                "Nova Poshta Shipment", "Return Intake Queue"}.issubset(links)
        assert links.isdisjoint(modules.OWNERS["Manufacturing"])
        assert "Customs Shipment" in data.vector_hidden["DocType"]
        assert "Sales Order" in data.vector_hidden["DocType"] and "Item" not in data.vector_hidden["DocType"]
        overview = get_overview()
        assert {card["section"] for card in overview["cards"]} == {"stock"}
        assert not overview["tables"] and "support_counts" not in overview
        assert all(chart["key"] == "stock" for chart in overview["chart_data"]["charts"])
        for invalid in ([], ["Stock", "System"], [modules.OVERVIEW], [modules.ASSISTANT], ["Stock", {}]):
            try:
                modules.save(invalid)
            except frappe.ValidationError:
                frappe.clear_messages()
            else:
                raise AssertionError(invalid)
        staff = frappe.db.get_value("User", {"enabled": 1, "user_type": "System User",
                                             "name": ["!=", "Administrator"]})
        assert staff
        users.append(staff)
        staff_modules = modules.preferences(staff)
        assert "Setup" not in modules.overview_sources(staff)
        assert modules.save(["Manufacturing", modules.OVERVIEW]) != "/desk/operations-overview"
        assert modules.preferences() == {"Manufacturing"} and not boot().vector_overview
        assert modules.save(["Setup", modules.OVERVIEW]) == "/desk/operations-overview"
        assert "support_counts" in get_overview()
        buying_home = modules.save(["Buying"])
        assert buying_home == "/desk/buying", buying_home
        buying = boot()
        assert set(modules.erp_sidebars(buying.module_sidebars)) == {"Buying"}
        assert "Customs Shipment" not in buying.vector_hidden["DocType"]
        assert any(row.get("link_to") == "Customs Shipment" for row in buying.module_sidebars["Buying"]["items"])
        assert modules.save(["Stock", "Selling", modules.OVERVIEW]) == "/desk/operations-overview"
        assert set(modules.erp_sidebars(boot().module_sidebars)) == {"Stock", "Selling"}
        assert {card["section"] for card in get_overview()["cards"]} == {"stock", "sales"}
        frappe.set_user(staff)
        assert modules.preferences() == staff_modules
        available = modules.erp_sidebars(get_module_sidebars())
        if "Stock" in available:
            allowed = set(frappe.get_user().load_user().can_read)
            modules.save(["Stock"])
            assert set(boot().user.can_read) == allowed
        frappe.set_user("Administrator")
        assert modules.preferences() == {"Stock", "Selling", modules.OVERVIEW}
    finally:
        frappe.db.rollback()
        for user in users:
            frappe.clear_cache(user=user)
        frappe.set_user(original)
    assert modules.preferences("Administrator") == previous
    return {"stock": True, "switches": True, "separate_users": True, "rolled_back": True}
