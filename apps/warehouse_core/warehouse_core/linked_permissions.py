"""List permissions for shipment records linked to a business document."""
import frappe


def linked_document_query(doctype, target, fieldname, user=None):
    from frappe.model.db_query import DatabaseQuery

    user = user or frappe.session.user
    link = f"`tab{target}`.`{fieldname}`"
    escape = frappe.db.escape

    def shared_condition():
        shared = frappe.share.get_shared(doctype, user=user)
        return f"{link} in ({', '.join(escape(name) for name in shared)})" if shared else None

    # A role with only Select never grants access to shipment contents.
    if not frappe.permissions.get_role_permissions(doctype, user=user).get("read"):
        return shared_condition() or "1=0"
    permitted = DatabaseQuery(doctype, user=user).execute(
        fields=["name"], user=user, limit_page_length=0, order_by="", run=False)
    parent_allowed = f"{link} in ({permitted})"
    rules = frappe.permissions.get_user_permissions(user)
    if not rules:
        return parent_allowed

    # Frappe list permissions cover the document header. Document read also
    # checks restricted Link fields in its child rows, including item warehouses.
    strict = frappe.get_system_settings("apply_strict_user_permissions")
    child_allowed = []
    for table in frappe.get_meta(doctype).get_table_fields(include_computed=True):
        child = f"`tab{table.options}`"
        forbidden = []
        for field in frappe.get_meta(table.options).get_link_fields():
            if field.ignore_user_permissions:
                continue
            allowed = frappe.permissions.get_allowed_docs_for_doctype(rules.get(field.options, []), doctype)
            if allowed:
                value = f"coalesce({child}.`{field.fieldname}`, '')"
                denied = f"{value} not in ({', '.join(escape(name) for name in allowed)})"
                forbidden.append(denied if strict else f"({value} != '' and {denied})")
        if forbidden:
            child_allowed.append(f"not exists (select 1 from {child} where {child}.parent = {link}"
                f" and {child}.parenttype = {escape(doctype)} and {child}.parentfield = {escape(table.fieldname)}"
                f" and ({' or '.join(forbidden)}))")
    if not child_allowed:
        return parent_allowed

    exceptions = ["(" + " and ".join(child_allowed) + ")"]
    if shared := shared_condition():
        exceptions.append(shared)
    if frappe.permissions.get_role_permissions(doctype, user=user, is_owner=True).if_owner.get("read"):
        exceptions.append(f"{link} in (select name from `tab{doctype}` where owner = {escape(user)})")
    return f"{parent_allowed} and ({' or '.join(exceptions)})"
