import re
from urllib.parse import urlsplit

import frappe
from frappe import _
from frappe.model.document import Document

from warehouse_core.invoice_alerts import accountant_access, channels
from warehouse_core.purchase_mail import _mailbox


class InvoiceAlertRule(Document):
    def validate(self):
        self.erp_url = (self.erp_url or "").strip().rstrip("/")
        try:
            url = urlsplit(self.erp_url)
            local = frappe.conf.get("warehouse_demo") and url.hostname in ("localhost", "127.0.0.1")
            valid = (url.hostname and not url.username and not url.password and not url.path
                     and not url.query and not url.fragment and not re.search(r"[\s\\]", self.erp_url)
                     and url.port != 0 and (url.scheme == "https" or local and url.scheme == "http"))
        except ValueError:
            valid = False
        if not valid:
            frappe.throw(_("Enter the HTTPS address of your ERP site without a path."))
        if not self.enabled:
            return
        if not channels(self):
            frappe.throw(_("Select at least one invoice alert channel."))
        if not accountant_access(self.accountant):
            frappe.throw(_("Choose an active user with access to purchase orders and payment entries."))
        if self.send_email and not _mailbox("enable_outgoing"):
            frappe.throw(_("Connect the outgoing email account in Buying Settings to enable invoice alerts by email."))
        if self.send_telegram and not (re.fullmatch(r"[1-9][0-9]{0,18}", self.telegram_chat or "")
                and re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", self.get_password("telegram_token", False) or "")):
            frappe.throw(_("Enter a private Telegram chat ID and a valid bot token."))
        if self.send_viber and not (self.viber_user and self.get_password("viber_token", False)):
            frappe.throw(_("Enter the Viber subscriber ID and bot token."))
        if self.send_whatsapp and not (re.fullmatch(r"[1-9][0-9]{6,14}", self.whatsapp_number or "")
                and re.fullmatch(r"[0-9]+", self.whatsapp_phone_id or "")
                and re.fullmatch(r"[a-z0-9_]+", self.whatsapp_template or "")
                and self.get_password("whatsapp_token", False)):
            frappe.throw(_("Check the WhatsApp number, sender ID, template name and access token."))
