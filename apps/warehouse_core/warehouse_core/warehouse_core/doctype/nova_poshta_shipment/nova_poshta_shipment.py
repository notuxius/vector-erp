import frappe
from frappe.model.document import Document

MANAGED = ("state", "waybill", "carrier_ref", "delivery_cost", "last_error", "requested_by", "requested_at")


class NovaPoshtaShipment(Document):
    def validate(self):
        from warehouse_core.nova_poshta import authorize, phone
        delivery = authorize(self.delivery_note)
        if self.is_new():
            if delivery.docstatus != 1 or delivery.is_return or delivery.custom_nova_poshta_ttn:
                frappe.throw(frappe._("Виберіть проведене відвантаження без ТТН, яке не є поверненням."))
            self.company = delivery.company
            if self.state != "Draft" or any(self.get(key) for key in MANAGED if key != "state"):
                frappe.throw(frappe._("Стан і ТТН заповнює інтеграція."))
        else:
            frappe.db.get_value(self.doctype, self.name, "name", for_update=True)
            previous = frappe.get_doc(self.doctype, self.name)
            if previous.state != "Draft":
                frappe.throw(frappe._("Після запиту до перевізника дані відправлення заблоковані."))
            if any(previous.get(key) != self.get(key) for key in (*MANAGED, "delivery_note", "company")):
                frappe.throw(frappe._("Службові дані відправлення змінює лише інтеграція."))
        if self.company != delivery.company:
            frappe.throw(frappe._("Компанія має відповідати відвантаженню."))
        if self.recipient_phone:
            self.recipient_phone = phone(self.recipient_phone)


def has_permission(doc, ptype=None, user=None):
    if not doc.delivery_note:
        return True
    if not frappe.has_permission("Delivery Note", "read", doc=doc.delivery_note, user=user):
        return False
    return True


def permission_query(user=None):
    from frappe.model.db_query import DatabaseQuery

    doctype = "Delivery Note"
    user = user or frappe.session.user
    link = "`tabNova Poshta Shipment`.`delivery_note`"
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

    # Frappe list permissions cover the Delivery Note header. Document read also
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
                f" and {child}.parenttype = 'Delivery Note' and {child}.parentfield = {escape(table.fieldname)}"
                f" and ({' or '.join(forbidden)}))")
    if not child_allowed:
        return parent_allowed

    exceptions = ["(" + " and ".join(child_allowed) + ")"]
    if shared := shared_condition():
        exceptions.append(shared)
    if frappe.permissions.get_role_permissions(doctype, user=user, is_owner=True).if_owner.get("read"):
        exceptions.append(f"{link} in (select name from `tabDelivery Note` where owner = {escape(user)})")
    return f"{parent_allowed} and ({' or '.join(exceptions)})"
