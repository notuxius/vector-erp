"""Supplier correspondence through the site's purchasing mailbox."""
from html import escape

import frappe
from frappe import _

from warehouse_core.purchasing import ORDER, _order
from warehouse_core.automation import lock_document


def _payment(payment, lock=False):
    doc = lock_document("Payment Entry", payment) if lock else frappe.get_doc("Payment Entry", payment)
    for action in ("read", "email", "submit"):
        doc.check_permission(action)
    if doc.docstatus != 1 or doc.party_type != "Supplier" or doc.payment_type != "Pay":
        frappe.throw(_("Select a submitted supplier payment."))
    if doc.custom_supplier_proof_queued:
        frappe.throw(_("Payment confirmation has already been queued."))
    return doc


def _confirmation(doc):
    mailbox = _mailbox("enable_outgoing")
    if not mailbox:
        frappe.throw(_("Connect the outgoing email account in Buying Settings before sending confirmations."))
    supplier = frappe.get_doc("Supplier", doc.party)
    supplier.check_permission("read")
    address = (supplier.email_id or "").strip()
    if not address or frappe.utils.validate_email_address(address) != address or any(c in address for c in ",;\r\n"):
        frappe.throw(_("Set one primary email address for this supplier."))
    files = frappe.get_all("File", filters=dict(attached_to_doctype=doc.doctype,
        attached_to_name=doc.name, is_private=1, is_folder=0),
        fields=["name", "file_name", "file_url", "content_hash"])
    files = [f for f in files if f.file_url and f.file_url.startswith("/private/files/")
             and f.file_name.lower().endswith((".pdf", ".png", ".jpg", ".jpeg"))
             and frappe.has_permission("File", "read", doc=frappe.get_doc("File", f.name))]
    if not files:
        frappe.throw(_("Attach a private PDF, PNG or JPEG bank confirmation to this payment."))
    sender = frappe.db.get_value("Email Account", mailbox, "email_id")
    lang = supplier.language or frappe.local.lang
    return dict(sender=sender, recipient=address, files=files, mailbox=mailbox,
                subject=_("Payment confirmation for {0}", lang=lang).format(doc.name),
                body=_("Please find the bank confirmation for payment {0} attached.", lang=lang).format(doc.name))


@frappe.whitelist(methods=["GET"])
def confirmation_options(payment: str):
    return _confirmation(_payment(payment))


@frappe.whitelist(methods=["POST"])
def send_confirmation(payment: str, file: str, recipient: str, sender: str, content_hash: str):
    doc = _payment(payment, lock=True)
    options = _confirmation(doc)
    proof = next((f for f in options["files"] if f.name == file and f.content_hash == content_hash), None)
    if not proof or recipient != options["recipient"] or sender != options["sender"]:
        frappe.throw(_("Check the supplier address and attachment again."))
    job = frappe.sendmail(recipients=[recipient], sender=sender, subject=options["subject"],
        message=escape(options["body"]), reference_doctype=doc.doctype, reference_name=doc.name,
        attachments=[{"fid": proof.name}], delayed=True, add_unsubscribe_link=0)
    if (not job or job.email_account != options["mailbox"] or [r.recipient for r in job.recipients] != [recipient]
            or job.attachments_list != [{"fid": proof.name}]):
        frappe.throw(_("Could not queue a private email to this supplier. Check the outgoing mailbox."))
    doc.db_set("custom_supplier_proof_queued", frappe.utils.now_datetime())
    doc.add_comment("Comment", _("Payment confirmation queued for {0} with attachment {1}.").format(
        escape(recipient), escape(proof.file_name)))


def buyer_access():
    """One-time grants on install/upgrade. Keep the existing profiles and subsequent edits."""
    from frappe.permissions import update_permission_property

    for doctype, grant in (("Supplier", "create"), ("Request for Quotation", "submit")):
        update_permission_property(doctype, "Purchase User", 0, grant, 1)
        frappe.clear_cache(doctype=doctype)


def _mailbox(direction):
    name = frappe.db.get_single_value("Buying Settings", "fixed_email")
    if name and frappe.db.exists("Email Account", {
            "name": name, direction: 1, "awaiting_password": 0}):
        return name


class QuotationMail:
    """Use the standard RFQ renderer and queue, without inviting contacts to the portal."""

    def send_to_supplier(self):
        recipients = [row for row in self.suppliers if row.send_email]
        if not recipients:
            return
        self.check_permission("submit")
        for row in recipients:
            self.validate_email_id(row)
            email = frappe.utils.validate_email_address(row.email_id, throw=True)
            if not email or "," in email:
                frappe.throw(_("Enter one email address per supplier."))
        if not _mailbox("enable_outgoing"):
            frappe.throw(_("Connect the outgoing email account in Buying Settings before sending requests."))
        return super().send_to_supplier()

    def update_supplier_contact(self, rfq_supplier, link):
        # ERPNext otherwise creates website logins and sends additional password emails.
        return "", rfq_supplier.contact


def _invoice_order(order, lock=False):
    doc = _order(order, lock=lock)
    doc.check_permission("write")
    if doc.docstatus == 2 or doc.status in ("Closed", "On Hold"):
        frappe.throw(_("Select an active purchase order."))
    return doc


def _sender_addresses(doc):
    supplier = frappe.get_doc("Supplier", doc.supplier)
    supplier.check_permission("read")
    emails = {supplier.email_id, doc.contact_email}
    for contact in frappe.get_list("Contact", filters={
            "links.link_doctype": "Supplier", "links.link_name": doc.supplier},
            fields=["email_ids.email_id as address"], limit_page_length=0):
        emails.add(contact.address)
    return {address.strip().lower() for address in emails if address}


def _invoices(doc):
    account = _mailbox("enable_incoming")
    if not account:
        return dict(rows=[], notice=_("Connect the incoming email account in Buying Settings to receive invoices."))
    from frappe.core.doctype.communication.communication import get_user_email_accounts

    roles = set(frappe.get_roles())
    assigned = "Inbox User" in roles and account in get_user_email_accounts(frappe.session.user)
    if not assigned and not roles.intersection({"System Manager", "Super Email User"}):
        frappe.throw(_("Ask an administrator for access to the purchasing inbox."), frappe.PermissionError)
    addresses = _sender_addresses(doc)
    if not addresses:
        return dict(rows=[], notice=_("Add an email address to the supplier contact first."))

    # The list restricts mailboxes. Document permissions also protect replies linked to other records.
    messages = frappe.get_list("Communication", filters={
        "communication_medium": "Email", "sent_or_received": "Received", "email_account": account,
        "sender": ["in", sorted(addresses)], "has_attachment": 1},
        fields=["name", "sender", "subject", "communication_date", "reference_doctype", "reference_name"],
        order_by="creation desc", limit_page_length=50)
    rows = []
    for message in messages:
        if message.reference_doctype == ORDER and message.reference_name != doc.name:
            continue
        if not frappe.has_permission("Communication", "read", doc=message.name):
            continue
        for file in frappe.get_all("File", filters={"attached_to_doctype": "Communication",
                "attached_to_name": message.name, "is_private": 1, "is_folder": 0},
                fields=["name", "file_name", "file_url"]):
            if (file.file_url and file.file_url.startswith("/private/files/")
                    and file.file_name.lower().endswith((".pdf", ".png", ".jpg", ".jpeg"))
                    and frappe.has_permission("File", "read", doc=file.name)):
                rows.append(dict(file=file.name, filename=file.file_name, url=file.file_url,
                                 sender=message.sender, subject=message.subject, date=message.communication_date))
    return dict(rows=rows, notice="" if rows else _("No PDF or image attachments from this supplier in the last 50 emails with attachments."))


@frappe.whitelist(methods=["GET"])
def invoice_emails(order: str):
    return _invoices(_invoice_order(order))


@frappe.whitelist(methods=["POST"])
def attach_invoice(order: str, file: str, modified: str):
    doc = _invoice_order(order, lock=True)
    if str(doc.modified) != modified:
        frappe.throw(_("The order changed. Refresh it and select the invoice again."))
    # Recheck the mailbox, sender and file permissions on the server before sharing with order readers.
    if not any(row["file"] == file for row in _invoices(doc)["rows"]):
        frappe.throw(_("Select an available attachment from this supplier."), frappe.PermissionError)
    source = frappe.get_doc("File", file)
    if doc.custom_supplier_bill == source.file_url:
        return
    attachment = source.create_attachment_copy(ORDER, doc.name, "custom_supplier_bill")
    doc.custom_supplier_bill = attachment.file_url
    doc.save()
