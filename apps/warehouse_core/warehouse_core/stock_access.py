"""Posting rights complement Frappe's document, company and warehouse permissions."""
import frappe
from frappe import _

WAREHOUSE = {"Stock User", "Stock Manager"}
PRODUCTION = {"Manufacturing User", "Manufacturing Manager"}
ACCOUNTING = {"Accounts User", "Accounts Manager"}
MANUFACTURING_PURPOSES = {
    "Manufacture", "Material Consumption for Manufacture", "Material Transfer for Manufacture",
    "Repack", "Disassemble",
}
ISSUE = "Material Issue"


def install():
    """One-time changes to level zero only. Leave profile and user assignments alone."""
    from frappe.permissions import add_permission, setup_custom_perms
    from frappe.core.doctype.custom_docperm.custom_docperm import update_custom_docperm

    def change(doctype, role, **rights):
        setup_custom_perms(doctype)
        key = dict(parent=doctype, role=role, permlevel=0, if_owner=0)
        name = frappe.db.get_value("Custom DocPerm", key)
        if not name and rights.get("read"):
            name = add_permission(doctype, role)
        if name:
            update_custom_docperm(name, rights)

    change("Item", "Item Manager", delete=0)
    change("Item", "System Manager", read=1, delete=1)
    for doctype, role in (("Delivery Note", "Sales User"), ("Purchase Receipt", "Purchase User"),
                          ("Sales Order", "Maintenance User"), ("Stock Reconciliation", "Stock Manager")):
        change(doctype, role, submit=0, cancel=0, amend=0)
    for role in ACCOUNTING:
        for doctype in ("Stock Entry", "Stock Reconciliation"):
            change(doctype, role, read=1, write=1, submit=1, cancel=1)


def accounting_only(user):
    roles = set(frappe.get_roles(user))
    return bool(roles & ACCOUNTING and not roles & (WAREHOUSE | PRODUCTION))


def entry_query(user=None):
    if accounting_only(user):
        return "`tabStock Entry`.`purpose` = 'Material Issue'"


def entry_permission(doc, ptype, user=None):
    # An accountant can open saved issues without gaining access to other stock entries.
    if doc.purpose != ISSUE and accounting_only(user):
        return False
    if ptype in ("submit", "cancel"):
        return can_post(doc.doctype, doc.purpose, user)
    return True


def can_post(doctype, purpose, user):
    roles = set(frappe.get_roles(user))
    if doctype == "Stock Reconciliation" or purpose == ISSUE:
        # Frappe synthesizes all roles for Administrator. Require a named accountant.
        return user != "Administrator" and bool(roles & ACCOUNTING)
    if doctype == "Sales Order":
        return bool(roles & {"Sales User", "Sales Manager"})
    if purpose in MANUFACTURING_PURPOSES:
        return bool(roles & PRODUCTION)
    return bool(roles & WAREHOUSE)


def check_posting(doc, method=None):
    # A shared Submit permission must not bypass the business rule. On cancellation
    # check the stored purpose even when the client sends a different document.
    purpose = None
    if doc.doctype == "Stock Entry":
        purpose = doc.purpose
        if method in ("before_cancel", "before_update_after_submit"):
            purpose = doc.get_value_before_save("purpose")
            if doc.purpose != purpose:
                frappe.throw(_("Check the stock entry type and purpose."), frappe.PermissionError)
        if frappe.flags.get("training_issue") is doc:
            return
    if not can_post(doc.doctype, purpose, frappe.session.user):
        if purpose == ISSUE or doc.doctype == "Stock Reconciliation":
            frappe.throw(_("Only an accountant can submit or cancel write-offs and inventory adjustments."), frappe.PermissionError)
        frappe.throw(_("Your role cannot submit or cancel this document."), frappe.PermissionError)


def check_entry_edit(doc, method=None):
    if doc.purpose != frappe.get_cached_value("Stock Entry Type", doc.stock_entry_type, "purpose"):
        frappe.throw(_("Check the stock entry type and purpose."))
    if accounting_only(frappe.session.user) and (doc.purpose != ISSUE or doc.get_value_before_save("purpose") != ISSUE):
        frappe.throw(_("Accounting can only review existing write-offs here."), frappe.PermissionError)


def check_item_delete(doc, method=None):
    if "System Manager" not in frappe.get_roles():
        frappe.throw(_("Only a system administrator can delete an item."), frappe.PermissionError)


def boot_session(bootinfo):
    user = frappe.session.user
    bootinfo["vector_posting"] = {
        "accounting": can_post("Stock Entry", ISSUE, user),
        "production": can_post("Stock Entry", "Manufacture", user),
        "warehouse": can_post("Stock Entry", "Material Transfer", user),
        "production_purposes": sorted(MANUFACTURING_PURPOSES),
    }
