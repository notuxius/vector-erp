import frappe
from frappe import _
from frappe.model.document import Document


class MessagingChannel(Document):
    def validate(self):
        previous = self.get_doc_before_save()
        if previous and (previous.company != self.company or previous.provider != self.provider
                         or previous.provider_account != self.provider_account):
            if frappe.db.exists("Vector Message", {"channel": self.name}):
                frappe.throw(_("Create a new channel to change this messaging account."))
        if self.provider == "WhatsApp" and (not self.provider_account or not self.verify_token):
            frappe.throw(_("WhatsApp requires a phone number ID and webhook verification token."))
