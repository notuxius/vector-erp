"""One durable alert per selected channel, committed with the purchasing handoff."""
from html import escape
from urllib.parse import quote

import frappe
import requests
from frappe import _

from warehouse_core.automation import lock_document
from warehouse_core.purchase_mail import _mailbox
from warehouse_core.purchasing import ORDER, _private_bill, _progress

RULE = "Invoice Alert Rule"
ALERT = "Invoice Alert"
CHANNELS = ("Email", "Telegram", "Viber", "WhatsApp")


def channels(rule):
    return [channel for channel in CHANNELS if rule.get("send_" + channel.lower())]


def accountant_access(user, doc=None):
    return (user not in frappe.STANDARD_USERS
            and frappe.db.exists("User", {"name": user, "enabled": 1, "user_type": "System User"})
            and frappe.has_permission("Payment Entry", "read", user=user)
            and frappe.has_permission(ORDER, "read", user=user, doc=doc))


def queue_alerts(doc):
    rule = frappe.db.get_value(RULE, {"company": doc.company, "enabled": 1},
        ["name", "accountant", "modified", *("send_" + ch.lower() for ch in CHANNELS)], as_dict=True)
    if rule:
        for channel in channels(rule):
            frappe.get_doc(doctype=ALERT, purchase_order=doc.name, sent_at=doc.custom_sent_to_accounts,
                channel=channel, rule=rule.name, rule_modified=rule.modified,
                accountant=rule.accountant, status="Pending").insert(ignore_permissions=True)


def _email(order, user, title, link, lang):
    mailbox = _mailbox("enable_outgoing")
    if not mailbox:
        return "Failed"
    sender = frappe.db.get_value("Email Account", mailbox, "email_id")
    label = _("Open purchase order", lang=lang)
    job = frappe.sendmail(recipients=[user.email], sender=sender, subject=title, delayed=True,
        message=f'<p>{escape(title)}</p><p><a href="{escape(link)}">{escape(label)}</a></p>',
        reference_doctype=ORDER, reference_name=order, add_unsubscribe_link=0, is_notification=True)
    # A mailbox with an automatic BCC must never copy an internal alert.
    if not job or job.email_account != mailbox or [r.recipient for r in job.recipients] != [user.email]:
        raise ValueError
    return "Email queued"


def _messenger(rule, channel, title, link, lang):
    token = rule.get_password(channel.lower() + "_token")
    text = title + "\n" + link
    headers = {}
    if channel == "Telegram":
        url = f"https://api.telegram.org/bot{token}/sendMessage"
        payload = dict(chat_id=rule.telegram_chat, text=text, link_preview_options={"is_disabled": True})
    elif channel == "Viber":
        url = "https://chatapi.viber.com/pa/send_message"
        headers = {"X-Viber-Auth-Token": token}
        payload = dict(receiver=rule.viber_user, sender={"name": "Vector ERP"}, type="text", text=text)
    elif channel == "WhatsApp":
        url = f"https://graph.facebook.com/v25.0/{rule.whatsapp_phone_id}/messages"
        headers = {"Authorization": f"Bearer {token}"}
        payload = dict(messaging_product="whatsapp", to=rule.whatsapp_number, type="template",
            template=dict(name=rule.whatsapp_template, language={"code": "en_US" if lang == "en" else lang},
                components=[dict(type="body", parameters=[dict(type="text", text=link)])]))
    else:
        return "Failed"
    response = requests.post(url, json=payload, headers=headers, timeout=(3, 8), allow_redirects=False)
    if response.status_code != 200:
        return "Failed"
    data = response.json()
    accepted = (data.get("ok") is True if channel == "Telegram" else
                data.get("status") == 0 if channel == "Viber" else data["messages"][0].get("id"))
    return "Accepted by provider" if accepted else "Failed"


def _deliver(alert):
    if not frappe.db.exists(RULE, alert.rule):
        return "Rule changed"
    rule = frappe.get_doc(RULE, alert.rule)
    if (not rule.enabled or rule.modified != alert.rule_modified or rule.accountant != alert.accountant
            or alert.channel not in channels(rule)):
        return "Rule changed"
    if not frappe.db.exists(ORDER, alert.purchase_order):
        return "No longer pending"
    doc = frappe.get_doc(ORDER, alert.purchase_order)
    if (doc.company != rule.company or doc.custom_sent_to_accounts != alert.sent_at
            or doc.docstatus == 2 or doc.status in ("Closed", "On Hold")
            or not _private_bill(doc) or _progress([doc])[0]["payment"] == "paid"):
        return "No longer pending"
    if not accountant_access(rule.accountant, doc):
        return "Access denied"
    user = frappe.db.get_value("User", rule.accountant, ["email", "language"], as_dict=True)
    lang = (user.language or frappe.db.get_single_value("System Settings", "language") or "uk").split("-")[0]
    if lang not in ("uk", "ru", "en"):
        lang = "en"
    title = _("A supplier invoice is ready for review in the payment queue.", lang=lang)
    link = rule.erp_url + "/desk/purchase-order/" + quote(doc.name, safe="")
    if alert.channel == "Email":
        return _email(doc.name, user, title, link, lang)
    return _messenger(rule, alert.channel, title, link, lang)


def dispatch(name):
    alert = lock_document(ALERT, name)
    if alert.status != "Pending":
        return
    frappe.db.savepoint("invoice_alert")
    try:
        status = _deliver(alert)
    except Exception:
        # HTTP exceptions may contain tokens or phone numbers. Do not persist their text.
        frappe.db.rollback(save_point="invoice_alert")
        status = "Failed"
    alert.db_set("status", status)


def flush():
    """Scheduled after commit. Keep each outcome even if a later provider is unavailable."""
    for name in frappe.get_all(ALERT, filters={"status": "Pending"}, pluck="name",
                               order_by="creation asc", limit_page_length=20):
        dispatch(name)
        frappe.db.commit()
