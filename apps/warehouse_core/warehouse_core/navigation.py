"""Place operations in Stock, and knowledge and support in Administration."""
import frappe

ADMINISTRATION_SECTIONS = (
    ("Знання та інструкції", "Page", (
        ("База знань", "knowledge-base"),
        ("Звернення в підтримку", "support-tickets"),
    )),
    ("Automation", "DocType", (
        ("Automation Settings", "Automation Settings"),
    )),
)

SECTIONS = (
    ("Відправлення та контроль", "DocType", (
        ("Журнал операцій", "Warehouse Operation Log"),
        ("Налаштування Нової пошти", "Nova Poshta Settings"),
        ("Відправлення Нової пошти", "Nova Poshta Shipment"),
        ("Packing Sessions", "Packing Session"),
        ("Встановлення серійних вузлів", "Machine Assembly Installation"),
    )),
    ("Звіти операцій", "Report", (
        ("Готовність замовлень до відправлення", "Order Readiness"),
        ("Щоденний список для комірника", "Daily Dispatch List"),
        ("Return Intake Queue", "Return Intake Queue"),
        ("Історія сервісу верстата", "Machine Service History"),
        ("Очікуваний випуск виробництва", "Expected Production"),
    )),
)

SECTION_ICONS = {
    "Знання та інструкції": "book-open",
    "Відправлення та контроль": "truck",
    "Звіти операцій": "sheet",
    "Automation": "settings",
    "Customs": "truck",
    "Replenishment": "package-plus",
}


def apply():
    _apply_sidebar("Setup", ADMINISTRATION_SECTIONS)
    _apply_sidebar("Buying", (
        ("Replenishment", "DocType", (("Stock minimums", "Stock Minimum"),)),
        ("Customs", "DocType", (("Customs shipments", "Customs Shipment"),)),
    ))

    # Retire the old entry, retaining its layout and all business records. The
    # code_only_modules hook makes bare document/report routes resolve to Stock.
    frappe.db.set_value("Workspace", "Warehouse Core", "is_hidden", 1, update_modified=False)
    for name in frappe.get_all("User", filters={"default_workspace": "Warehouse Core"}, pluck="name"):
        frappe.db.set_value("User", name, "default_workspace", "Stock", update_modified=False)
        frappe.clear_cache(user=name)


@frappe.whitelist(methods=["GET"])
def sidebar_layer(layer: str = "user", sidebar: str | None = None, module: str | None = None):
    """Keep shared labels in their original language when a manager saves a reorder."""
    from frappe.desk.doctype.custom_sidebar.custom_sidebar import SidebarAddress, get_sidebar_layer
    from frappe.desk.doctype.sidebar.sidebar import item_key

    state = get_sidebar_layer(layer, sidebar, module)  # Enforces the sidebar's editor roles.
    if layer != "site":
        return state
    site = SidebarAddress.of(sidebar, module).layer(None)
    if site:
        labels = {item_key(row): row.label for row in site.sidebar_items if row.added}
        for row in state["items"]:
            if row["key"] in labels:
                row["source_label"] = labels[row["key"]]
    return state


def install_daily_sidebars():
    """Seed once on installation or upgrade. Subsequent migrations respect sidebar edits."""
    _apply_sidebar("Stock", SECTIONS)
    _apply_sidebar("Selling", ())
    install_production_issue()
    install_production_requests()


def install_production_requests():
    """Keep the issue register beside Work Orders, including on existing sites."""
    _apply_sidebar("Manufacturing", ())
    for layer in frappe.get_all("Custom Sidebar", filters={"module": "Manufacturing"}, fields=["name", "sidebar"]):
        if layer.sidebar and layer.sidebar != "Manufacturing":
            continue
        sidebar = frappe.get_doc("Custom Sidebar", layer.name)
        rows = sidebar.sidebar_items
        if not rows or any(row.link_to == "production-requests" for row in rows):
            continue
        index = next((i + 1 for i, row in enumerate(rows) if row.link_to == "Work Order" and not row.child), 0)
        if not index:
            index = next((i for i, row in enumerate(rows) if row.type == "Section Break"), len(rows))
        sidebar.append("sidebar_items", dict(type="Link", label="Issue requests", icon="clipboard-list",
                       link_type="Page", link_to="production-requests", added=1), position=index)
        sidebar.save(ignore_permissions=True)


def install_production_issue():
    """Add one shortcut without rebuilding personal or shared Stock layouts."""
    for layer in frappe.get_all("Custom Sidebar", filters={"module": "Stock"}, fields=["name", "sidebar"]):
        if layer.sidebar and layer.sidebar != "Stock":
            continue
        sidebar = frappe.get_doc("Custom Sidebar", layer.name)
        rows = sidebar.sidebar_items
        if not rows or any(row.link_type == "Page" and row.link_to == "production-issue" for row in rows):
            continue
        index = next((i for i, row in enumerate(rows) if row.type == "Section Break" and not row.hidden), len(rows))
        sidebar.append("sidebar_items", dict(type="Link", label="Issue to production", icon="package-check",
                       link_type="Page", link_to="production-issue", added=1), position=index)
        sidebar.save(ignore_permissions=True)


def restore_module_homes():
    """Restore only the native Home reference in pre-existing sidebar layouts."""
    from frappe.desk.doctype.sidebar.sidebar import item_key

    modules = ("Stock", "Selling", "Buying", "Accounts", "Manufacturing", "CRM", "Projects",
               "Quality", "Assets", "Support", "Setup")
    for layer in frappe.get_all("Custom Sidebar", filters={"module": ["in", modules]},
                                fields=["name", "sidebar", "module"]):
        if layer.sidebar and layer.sidebar != layer.module:
            continue
        sidebar = frappe.get_doc("Custom Sidebar", layer.name)
        target = {"Accounts": "Accounting", "Setup": "Home"}.get(layer.module, layer.module)
        kind = "Dashboard" if layer.module == "CRM" else "Workspace"
        for row in sidebar.sidebar_items:
            if row.added or item_key(row) != f"Link|{kind}|{target}||":
                continue
            old = {"Stock": "Stock on hand", "Selling": "Orders"}.get(layer.module)
            if row.hidden or (old and row.label == old):
                row.hidden = 0
                if old and row.label == old:
                    row.update(dict(label="Home", icon="house"))
                sidebar.save(ignore_permissions=True)
            break


def _compact_daily(sidebar):
    from frappe.desk.doctype.sidebar.sidebar import item_key

    # Only convert the original Vector layout. Keep site-authored arrangements intact.
    base = frappe.get_doc("Sidebar", sidebar.module).items
    shipped = {item_key(row): row for row in base}
    rows = sidebar.sidebar_items
    refs = [row for row in rows if not row.added]
    keys = [item_key(row) for row in refs]
    if (keys != [key for key in shipped if key in keys]
            or any(row.label or row.icon or row.hidden or row.child != shipped[item_key(row)].child for row in refs)):
        return False
    headings = {label for label, _, _ in SECTIONS}
    targets = {target for _, _, entries in SECTIONS for _, target in entries}
    if any(row.added and (row.hidden or (row.label not in headings and row.link_to not in targets))
           for row in rows):
        return False

    # A newer app version may also supply links the old site layer never named.
    seen = {item_key(row) for row in rows}
    for key, row in shipped.items():
        if key not in seen:
            sidebar.append("sidebar_items", _reference(row))
    for row in list(rows):
        if row.type == "Section Break":
            if row.added:
                rows.remove(row)
            else:
                row.hidden = 1
        else:
            row.child = 1

    primary = []

    def promote(kind, target, label, icon):
        row = next(row for row in rows if row.link_type == kind and row.link_to == target
                   and not row.filters and not row.route_options)
        row.update(dict(label=label, icon=icon, child=0))
        primary.append(row)

    if sidebar.module == "Stock":
        promote("Workspace", "Stock", "Home", "house")
        promote("DocType", "Purchase Receipt", "Receipts", "package-plus")
        # Filters are part of Frappe's key, so Transfers and the full Stock Entry list
        # remain independently movable, hideable and routable.
        primary.append(sidebar.append("sidebar_items", dict(
            type="Link", label="Transfers", icon="arrow-left-right", link_type="DocType", link_to="Stock Entry",
            filters='[["Stock Entry","stock_entry_type","=","Material Transfer"]]', added=1)))
        promote("Report", "Daily Dispatch List", "Dispatch", "truck")
        frequent = ["Delivery Note", "Stock Reconciliation", "Packing Session", "Return Intake Queue",
                    "Nova Poshta Shipment", "Item", "Warehouse", "Stock Entry", "Serial No"]
    else:
        promote("Workspace", "Selling", "Home", "house")
        promote("DocType", "Customer", "Customers", "users")
        promote("DocType", "Quotation", "Quotations", "file-text")
        promote("DocType", "Delivery Note", "Delivery Notes", "truck")
        promote("DocType", "Sales Invoice", "Invoices", "receipt")
        frequent = ["Sales Order", "Item", "Price List", "point-of-sale"]

    primary.append(sidebar.append("sidebar_items", dict(
        type="Section Break", label="More", icon="ellipsis", collapsible=1, keep_closed=1, indent=1, added=1)))
    primary.append(sidebar.append("sidebar_items", dict(
        type="Link", label="Reports and charts", link_type="URL", url=f"/desk/{frappe.utils.slug(sidebar.module)}?reports=1",
        icon="chart-no-axes-column", child=1, added=1)))
    other = [row for row in rows if row not in primary]
    order = {name: index for index, name in enumerate(frequent)}
    other.sort(key=lambda row: (bool(row.hidden), order.get(row.link_to, len(order))))
    sidebar.set("sidebar_items", primary + other)
    return True


def _reference(row):
    from frappe.desk.doctype.sidebar.sidebar import LINKED_IDENTITY_FIELDS, item_key

    return {**{field: row.get(field) for field in LINKED_IDENTITY_FIELDS},
            "key": item_key(row), "child": row.child, "added": 0}


def _apply_sidebar(module, sections):
    from frappe.desk.doctype.custom_sidebar.custom_sidebar import get_customization
    from frappe.desk.doctype.sidebar.sidebar import item_key

    existing = get_customization(module, None)
    if existing:
        if module in ("Stock", "Selling") and any(
                row.url == f"/desk/{frappe.utils.slug(module)}?reports=1" for row in existing.sidebar_items):
            return
        sidebar = frappe.get_doc("Custom Sidebar", existing.name)
    else:
        sidebar = frappe.new_doc("Custom Sidebar")
        sidebar.update({"module": module, "user": ""})
        # References preserve the shipped order and inherit future label changes.
        # Copying whole base rows would freeze upstream labels and destinations.
        for row in frappe.get_doc("Sidebar", module).items:
            sidebar.append("sidebar_items", _reference(row))
    changed = sidebar.is_new()
    # The shared homepage lives above individual modules. Retire only our old link.
    for row in list(sidebar.sidebar_items):
        if (module == "Stock" and row.added and row.link_type == "Page"
                and row.link_to in {"operations-overview", "knowledge-base"}):
            sidebar.sidebar_items.remove(row)
            changed = True
    # Remove our retired knowledge heading only when it has no remaining links.
    if module == "Stock":
        for row in list(sidebar.sidebar_items):
            if row.added and row.type == "Section Break" and row.label == "Знання та інструкції":
                index = sidebar.sidebar_items.index(row)
                following = sidebar.sidebar_items[index + 1:]
                if not following or following[0].type == "Section Break":
                    sidebar.sidebar_items.remove(row)
                    changed = True
    seen = {item_key(row): row for row in sidebar.sidebar_items}
    for label, kind, entries in sections:
        # Use the same native icon-row presentation as Stock's Tools/Setup groups.
        rows = [{"type": "Section Break", "label": label, "collapsible": 1,
                 "keep_closed": 0, "indent": 1, "icon": SECTION_ICONS[label]}]
        rows.extend({"type": "Link", "label": title, "link_type": kind, "link_to": target, "child": 1}
                    for title, target in entries)
        for row in rows:
            key = item_key(row)
            if key not in seen:
                seen[key] = sidebar.append("sidebar_items", {**row, "added": 1})
                changed = True
            elif row["type"] == "Section Break" and seen[key].added:
                # Upgrade existing app-owned headings without replacing their
                # rows, ordering, links, or saved expanded/collapsed choices.
                for field in ("indent", "icon"):
                    if seen[key].get(field) != row[field]:
                        seen[key].set(field, row[field])
                        changed = True
    if module in ("Stock", "Selling") and _compact_daily(sidebar):
        changed = True
    if module == "Setup":
        knowledge = next(row for row in sidebar.sidebar_items if row.link_to == "knowledge-base")
        support = next(row for row in sidebar.sidebar_items if row.link_to == "support-tickets")
        if sidebar.sidebar_items.index(support) != sidebar.sidebar_items.index(knowledge) + 1:
            sidebar.sidebar_items.remove(support)
            sidebar.sidebar_items.insert(sidebar.sidebar_items.index(knowledge) + 1, support)
            changed = True
    if changed:
        for index, item in enumerate(sidebar.sidebar_items, 1):
            item.idx = index
        sidebar.save(ignore_permissions=True)

def verify():
    """Check real resolved navigation, idempotence, and preservation of roles/data."""
    from frappe.boot import get_module_sidebars, build_entity_module_map
    from frappe.desk.desk_views import DeskViews
    from frappe.desk.doctype.sidebar.sidebar import build_canonical_shells, item_key
    from frappe.desk.doctype.custom_sidebar.custom_sidebar import get_customization

    def snapshot():
        return {
            "records": {dt: frappe.db.count(dt) for dt in (
                "Delivery Note", "Sales Order", "Stock Ledger Entry", "GL Entry",
                "Warehouse Operation Log", "Nova Poshta Shipment", "Nova Poshta Settings",
                "Knowledge Article", "Knowledge Attachment", "Knowledge Access Role", "Knowledge Access User")},
            "roles": sorted((r.parent, r.role) for r in frappe.get_all("Has Role", fields=["parent", "role"])),
        }

    original = frappe.session.user
    try:
        frappe.set_user("Administrator")
        before = snapshot()
        apply()
        modules = ("Stock", "Selling", "Setup", "Buying", "Manufacturing")
        first = {module: get_customization(module, None).as_dict() for module in modules}
        install_daily_sidebars()
        restore_module_homes()
        apply()
        second_by_module = {module: get_customization(module, None).as_dict() for module in modules}
        second = second_by_module["Stock"]
        assert first == second_by_module, "Navigation migration is not idempotent"
        assert snapshot() == before, "Navigation changed business data or role assignments"
        for module, customization in second_by_module.items():
            keys = [item_key(row) for row in customization.sidebar_items]
            assert len(keys) == len(set(keys)), f"Duplicate sidebar rows in {module}"
        admin_links = [row.link_to for row in second_by_module["Setup"].sidebar_items]
        assert admin_links.index("support-tickets") == admin_links.index("knowledge-base") + 1
        visible = [row for row in second.sidebar_items if not row.hidden]
        for module in ("Stock", "Selling"):
            home = second_by_module[module].sidebar_items[0]
            assert (home.link_to, home.label, home.icon, home.hidden) == (module, "Home", "house", 0)
        assert [row.label for row in visible[:7]] == [
            "Home", "Receipts", "Transfers", "Dispatch", "Issue to production", "More", "Reports and charts"]
        assert all(row.child for row in visible[6:])
        assert len([row for row in visible if row.link_to == "Stock Entry"]) == 2
        sidebars = get_module_sidebars()
        assert "Warehouse Core" not in sidebars, "Separate operations shell is still visible"
        assert sidebars["Stock"]["app"] == "erpnext"
        canonical, _ = build_canonical_shells(sidebars, build_entity_module_map(sidebars), DeskViews())
        assert canonical["Page"]["production-requests"] == "Manufacturing"
        assert canonical["DocType"]["Customs Shipment"] == "Buying"
        for _, kind, entries in SECTIONS:
            for _, target in entries:
                assert any(row.get("link_to") == target for row in sidebars["Stock"]["items"]), target
                assert canonical[kind][target] == "Stock", target
        for _, kind, entries in ADMINISTRATION_SECTIONS:
            for _, target in entries:
                assert any(row.get("link_to") == target for row in sidebars["Setup"]["items"]), target
                assert not any(row.get("link_to") == target for row in sidebars["Stock"]["items"]), target
                assert canonical[kind][target] == "Setup", target
        assert frappe.db.get_value("Workspace", "Warehouse Core", "is_hidden")
        assert {"frappe", "erpnext", "warehouse_core"}.issubset(frappe.get_installed_apps())
        staff = frappe.db.get_value("User", {"enabled": 1, "user_type": "System User", "name": ["!=", "Administrator"]})
        assert staff, "A non-administrator Desk user is needed"
        frappe.set_user(staff)
        staff_links = [row.get("link_to") for row in get_module_sidebars()["Setup"]["items"]]
        assert staff_links.index("support-tickets") == staff_links.index("knowledge-base") + 1
        return {"ok": True, "destination": "Vector ERP / Stock", "knowledge_destination": "Vector ERP / Administration",
                "moved_links": sum(len(entries) for _, _, entries in SECTIONS + ADMINISTRATION_SECTIONS),
                "separate_shell_hidden": True, "repeatable": True, "records_and_roles_preserved": True}
    finally:
        frappe.db.rollback()
        frappe.set_user(original)
