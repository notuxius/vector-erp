"""Internal purchasing notifications."""
from html import escape

import frappe
from frappe import _
from frappe.utils import nowdate

from warehouse_core.purchasing import ORDER, ORDER_FIELDS, _progress, needs_accounting


def _staff(roles):
    names = frappe.get_all("Has Role", filters={"parenttype": "User", "role": ["in", roles]}, pluck="parent")
    return frappe.get_all("User", filters={"enabled": 1, "user_type": "System User",
        "name": ["in", sorted(set(names) - set(frappe.STANDARD_USERS))]}, fields=["name", "language"])


def _notify(doc, user, title, daily=False):
    target = dict(for_user=user.name, type="Alert", document_type=doc.doctype, document_name=doc.name,
                  subject=title.format(escape(doc.name)))
    if not frappe.db.exists("Notification Log", {**target, **({"creation": [">=", nowdate()]} if daily else {})}):
        frappe.get_doc(dict(doctype="Notification Log", **target)).insert(ignore_permissions=True)


def notify_buyers(doc, method=None):
    if doc.material_request_type != "Purchase" or doc.docstatus != 1:
        return
    for user in _staff(["Purchase User", "Purchase Manager"]):
        if (user.name != frappe.session.user and frappe.has_permission(doc.doctype, "read", doc=doc, user=user.name)
                and frappe.has_permission(ORDER, "create", user=user.name)):
            lang = user.language or "uk"
            _notify(doc, user, _("New purchase request {0} is ready for review.", lang=lang))


def remind_accounts():
    users = _staff(["Accounts User", "Accounts Manager"])
    if not users:
        return
    filters = {"docstatus": 1, "status": ["not in", ["Closed", "On Hold"]]}
    candidates = frappe.get_all(ORDER, fields=ORDER_FIELDS, filters=filters, or_filters=[
        ["custom_payment_due", "<=", nowdate()], ["per_billed", ">", 0]])
    pending = [doc for doc in candidates if needs_accounting(doc)]
    for offset in range(0, len(pending), 200):
        for row in _progress(pending[offset:offset + 200]):
            if (row["state"] != "open" or row["payment"] == "paid" or not row["due"]
                    or str(row["due"]) > nowdate()):
                continue
            doc = frappe.get_doc(ORDER, row["name"])
            for user in users:
                if not (doc.has_permission("read", user=user.name)
                        and frappe.has_permission("Payment Entry", "read", user=user.name)):
                    continue
                lang = user.language or "uk"
                title = (_("Payment overdue for purchase order {0}.", lang=lang) if row["overdue"]
                         else _("Payment due today for purchase order {0}.", lang=lang))
                _notify(doc, user, title, daily=True)
