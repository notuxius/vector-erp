"""Permission-scoped Vector data for client agents and Frappe Flow tools."""
import frappe
from frappe import _
from frappe.utils import cint

from warehouse_core.automation import commerce_enabled, payment_checks_enabled

ROLE = "Vector Agent"
MODULES = {
    "catalog": ("Item", ("item_name", "item_group", "stock_uom", "disabled")),
    "inventory": ("Bin", ("item_code", "warehouse", "actual_qty", "reserved_stock", "ordered_qty")),
    "sales": ("Sales Order", ("company", "status", "delivery_date", "currency", "grand_total")),
    "fulfillment": ("Delivery Note", ("company", "status", "posting_date")),
    "billing": ("Sales Invoice", ("company", "status", "currency", "grand_total", "outstanding_amount")),
    "payment_evidence": ("Payment Evidence", ("company", "sales_invoice", "amount", "verification_status")),
    "reporting": ("Sales Invoice", ("company", "posting_date", "currency", "net_total", "outstanding_amount")),
    "purchasing": ("Purchase Order", ("company", "status", "schedule_date", "currency", "grand_total")),
    "manufacturing": ("Work Order", ("company", "status", "production_item", "qty", "produced_qty")),
    "service": ("Maintenance Visit", ("company", "mntc_date", "completion_status")),
    "sales_channels": ("Commerce Order", ("company", "channel", "status", "sales_order")),
}
API_PATHS = {f"/api/method/warehouse_core.agent_access.{name}" for name in ("modules", "records")}


def restrict_api():
    if frappe.session.user in {"Guest", "Administrator"} or ROLE not in frappe.get_roles():
        return
    if (frappe.request.method != "GET" or frappe.request.path not in API_PATHS
            or "cmd" in frappe.form_dict):
        frappe.throw(_("This account is limited to the Vector agent API."), frappe.PermissionError)


def _require_enabled():
    if frappe.session.user == "Guest" or not cint(frappe.db.get_single_value("Automation Settings", "enable_agents")):
        frappe.throw(_("Enable agent access in Automation Settings."), frappe.PermissionError)


def _accessible(module):
    if module == "sales_channels" and not commerce_enabled():
        return False
    if module == "payment_evidence" and not payment_checks_enabled():
        return False
    doctype, fields = MODULES[module]
    if not frappe.has_permission(doctype, "read"):
        return False
    meta = frappe.get_meta(doctype)
    return (set(fields).issubset(meta.get_permitted_fieldnames(user=frappe.session.user))
            and not any(field.fieldname in fields for field in meta.get_masked_fields()))


@frappe.whitelist(methods=["GET"])
def modules():
    _require_api_user()
    return {name: list(fields) for name, (_, fields) in MODULES.items() if _accessible(name)}


@frappe.whitelist(methods=["GET"])
def records(module: str, reference: str | None = None):
    _require_api_user()
    return read_records(module, reference)


def _require_api_user():
    _require_enabled()
    if frappe.session.user == "Administrator" or ROLE not in frappe.get_roles():
        frappe.throw(_("Use a dedicated Vector Agent account."), frappe.PermissionError)


def read_records(module, reference=None):
    _require_enabled()
    if not isinstance(module, str) or module not in MODULES or not _accessible(module):
        frappe.throw(_("Your account cannot read this module."), frappe.PermissionError)
    if reference and (not isinstance(reference, str) or len(reference) > 140):
        frappe.throw(_("Enter a valid record reference."))
    doctype, fields = MODULES[module]
    rows = frappe.get_list(doctype, fields=["name", *fields], filters={"name": reference} if reference else {},
                           order_by="modified desc, name desc", limit_page_length=20)
    return [row for row in rows if frappe.has_permission(doctype, "read", doc=frappe.get_doc(doctype, row.name))]
