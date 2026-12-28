"""Personal ERP navigation. Document permissions and background jobs stay independent."""
import json

import frappe
from frappe.desk.doctype.sidebar.sidebar import get_module_landing_route

PREFERENCE = "vector_erp_modules"
OVERVIEW = "Operations Overview"
OVERVIEW_SECTIONS = {"sales": "Selling", "purchasing": "Buying", "accounting": "Accounts", "stock": "Stock"}
ASSISTANT = "AI Assistant"
# The internal Warehouse Core package also contains tools belonging to other modules.
OWNERS = {
    "Buying": {"Customs Shipment", "Stock Minimum", "Invoice Alert Rule", "Invoice Alert"},
    "Manufacturing": {"Machine Assembly Installation", "Machine Service History", "Expected Production"},
    "Selling": {"Commerce Order", "Commerce Channel", "Loyalty Card", "Loyalty Transaction",
                "Order Direct Cost", "Messaging Channel", "Vector Message"},
    "Accounts": {"COD Reconciliation", "COD Settlement", "NovaPay Payout", "Monobank Account",
                 "Payment Evidence"},
    "Setup": {"Automation Settings", "knowledge-base", "Knowledge Article", "Knowledge Attachment",
              "Knowledge Query Log", "support-tickets", "Vectoria Feedback"},
    OVERVIEW: {"operations-overview"},
}


def preferences(user=None):
    saved = frappe.db.get_value("DefaultValue", {"defkey": PREFERENCE, "parent": user or frappe.session.user},
                                "defvalue")
    if saved:
        try:
            names = json.loads(saved)
            if isinstance(names, list) and all(isinstance(name, str) for name in names):
                return set(names)
        except (TypeError, ValueError):
            pass
    return {"Stock"}


def erp_sidebars(sidebars):
    return {key: row for key, row in sidebars.items() if row.get("app") == "erpnext" and row.get("items")}


def overview_sources(user=None):
    sources = set(OVERVIEW_SECTIONS.values())
    if (user or frappe.session.user) == "Administrator":
        sources.add("Setup")  # Support tickets
    return sources


def selection(sidebars, user=None, *, requested=None):
    saved = preferences(user) if requested is None else requested
    enabled = saved.intersection({*sidebars, ASSISTANT})
    if OVERVIEW in saved and not enabled.isdisjoint(overview_sources(user)):
        enabled.add(OVERVIEW)
    if sidebars and enabled.isdisjoint(sidebars):
        enabled.add("Stock" if "Stock" in sidebars else next(iter(sidebars)))
    return enabled


def home(sidebars, enabled):
    if OVERVIEW in enabled and sidebars:
        return "/desk/operations-overview"
    for key in dict.fromkeys(["Stock", *sidebars]):
        if key in enabled and key in sidebars:
            if key in sidebars[key]["workspaces"]:
                return "/desk/" + frappe.utils.slug(key)
            route = get_module_landing_route(sidebars[key]["items"])
            if route:
                return route
    return "/desk"


def website_home(user):
    if user != "Guest" and frappe.get_cached_value("User", user, "user_type") == "System User":
        from frappe.boot import get_module_sidebars
        sidebars = erp_sidebars(get_module_sidebars())
        return home(sidebars, selection(sidebars, user)).lstrip("/")


@frappe.whitelist(methods=["POST"])
def save(modules):
    from frappe.boot import get_module_sidebars

    if frappe.get_cached_value("User", frappe.session.user, "user_type") != "System User":
        frappe.throw(frappe._("Not permitted"), frappe.PermissionError)
    modules = frappe.parse_json(modules)
    sidebars = erp_sidebars(get_module_sidebars())
    if (not isinstance(modules, list) or not all(isinstance(key, str) for key in modules)
            or set(modules) - sidebars.keys() - {OVERVIEW, ASSISTANT}):
        frappe.throw(frappe._("Choose only available ERP modules."))
    requested = set(modules)
    if requested.isdisjoint(sidebars):
        frappe.throw(frappe._("Keep at least one ERP module enabled."))
    enabled = selection(sidebars, requested=requested)
    # Use the signed-in account only. Frappe invalidates its boot and home caches.
    frappe.defaults.set_user_default(PREFERENCE, json.dumps(sorted(enabled)))
    return home(sidebars, enabled)


def boot_session(bootinfo):
    if not frappe.is_setup_complete():
        return
    sidebars = erp_sidebars(bootinfo.module_sidebars)
    if not sidebars:
        return
    enabled = selection(sidebars)
    options = {key: row["label"] for key, row in sidebars.items()}
    sources = overview_sources() if "operations-overview" in bootinfo.page_info else set()
    if not sources:
        enabled.discard(OVERVIEW)
    if bootinfo.get("vector_ai_chat") or bootinfo.get("vector_flow_chat"):
        options[ASSISTANT] = frappe._("AI Assistant")
    else:
        enabled.discard(ASSISTANT)
    disabled = sidebars.keys() - enabled
    bootinfo.vector_modules = [
        dict(key=key, caption=options[key], enabled=key in enabled, workspace=key in sidebars,
             overview_source=key in sources)
        for key in sorted(options, key=lambda key: (key not in sidebars, key != "Stock", options[key]))
    ]
    route = home(sidebars, enabled)
    bootinfo.vector_home = route
    bootinfo.home_page = route.removeprefix("/desk/") if route != "/desk" else "desktop"
    bootinfo.home_shell = next((key for key in ("Stock", *sidebars) if key in sidebars and key in enabled), None)
    bootinfo.vector_overview = OVERVIEW in enabled
    bootinfo.vector_assistant = ASSISTANT in enabled

    # Keep the original sidebar, dock order and customizations in the database.
    hidden = {kind: {name for name, key in mapping.items() if key in disabled}
              for kind, mapping in bootinfo.canonical_shell.items()}
    for key, names in OWNERS.items():
        for kind, mapping in bootinfo.canonical_shell.items():
            for name in names.intersection(mapping):
                if key in enabled:
                    hidden[kind].discard(name)
                else:
                    hidden[kind].add(name)
    pages = bootinfo.workspaces["pages"]
    hidden_modules = {sidebars[key]["module"] for key in disabled}
    hidden["Workspace"] = {page["name"] for page in pages
                           if page.get("module") in hidden_modules or page["name"] == "Warehouse Core"}
    bootinfo.workspaces = {**bootinfo.workspaces, "pages": [
        page for page in pages if page["name"] not in hidden["Workspace"]]}
    bootinfo.vector_hidden = {kind: sorted(names) for kind, names in hidden.items()}
    bootinfo.module_sidebars = {
        key: {**sidebar, "items": [row for row in sidebar["items"]
              if row.get("link_to") not in hidden.get(row.get("link_type"), ())]}
        for key, sidebar in bootinfo.module_sidebars.items() if key not in disabled}

    def dock(rows):
        return [{**row, "hidden": 0} if row["link_type"] == "Sidebar" else row for row in rows
                if (row["link_type"] == "Sidebar" and row["link_to"] in sidebars and row["link_to"] in enabled)
                or (row["link_type"] == "Workspace" and row["link_to"] not in hidden["Workspace"])]

    for app in bootinfo.app_data:
        if app.get("app_name") == "erpnext":
            app["app_route"] = route
            app["dock"] = dock(app["dock"])
    if "erpnext" in bootinfo.dock:
        bootinfo.dock["erpnext"] = dock(bootinfo.dock["erpnext"])
