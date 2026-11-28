import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import getdate, nowdate

from warehouse_core.automation import AUTOMATIC, OFF


class CommerceChannel(Document):
    def validate(self):
        existing = self.get_doc_before_save()
        if self.provider == "Prom.ua":
            if self.mode == AUTOMATIC:
                frappe.throw(_("Use Suggest mode to review imported Prom.ua orders."))
            if self.mode != OFF and not self.api_token:
                frappe.throw(_("Configure a Prom.ua channel and read-only seller token."))
            if self.automatic_sync:
                if not self.sync_start_date or getdate(self.sync_start_date) > getdate(nowdate()):
                    frappe.throw(_("Choose an import start date that is today or earlier."))
                if (not self.sync_user or not frappe.db.get_value("User", self.sync_user, "enabled")
                        or self.sync_user == "Guest"
                        or "System Manager" not in frappe.get_roles(self.sync_user)
                        or "Vector Agent" in frappe.get_roles(self.sync_user) and self.sync_user != "Administrator"):
                    frappe.throw(_("Choose an enabled System Manager for scheduled imports."))
                if (existing and existing.sync_state not in (None, "", "{}")
                        and getdate(existing.sync_start_date) != getdate(self.sync_start_date)):
                    frappe.throw(_("Keep the import start date after the first scheduled import."))
        elif self.automatic_sync:
            frappe.throw(_("Scheduled imports require a Prom.ua channel."))
        warehouse = frappe.get_doc("Warehouse", self.warehouse)
        if warehouse.company != self.company or warehouse.is_group or warehouse.disabled:
            frappe.throw(_("Choose an active warehouse for this company."))
        price_list = frappe.get_doc("Price List", self.selling_price_list)
        if not price_list.enabled or not price_list.selling:
            frappe.throw(_("Choose an active selling price list."))
        if price_list.currency != frappe.get_cached_value(
            "Company", self.company, "default_currency"
        ):
            frappe.throw(_("The selling price list must use the company currency."))
        if existing and (existing.company != self.company or existing.warehouse != self.warehouse
                         or existing.provider != self.provider):
            if frappe.db.exists("Commerce Order", {"channel": self.name}):
                frappe.throw(_("Create a new channel to change the order source, company, or warehouse."))
        if self.mode != OFF:
            warehouse.check_permission("read")
            price_list.check_permission("read")
