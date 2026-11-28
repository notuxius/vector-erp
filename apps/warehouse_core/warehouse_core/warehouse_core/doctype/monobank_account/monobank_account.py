import frappe
from frappe import _
from frappe.model.document import Document


class MonobankAccount(Document):
    def validate(self):
        if self.enabled and not self.merchant_token:
            frappe.throw(_("Enter the monobank merchant token."))
        previous = self.get_doc_before_save()
        if previous and previous.company != self.company:
            frappe.throw(_("Create a new monobank account to change the company."))
