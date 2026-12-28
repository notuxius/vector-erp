"""Rollback-only RFQ queue and MIME invoice checks. No network delivery."""
from email.message import EmailMessage
from io import BytesIO
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

import frappe
from frappe.core.doctype.file.utils import find_file_by_url
from frappe.email.receive import InboundMail
from frappe.utils import add_days, nowdate
from pypdf import PdfWriter

from warehouse_core import invoice_alerts as alerts, purchase_mail, purchasing
from warehouse_core.demo import COMPANY, MAIN


def run():
    assert frappe.conf.get("warehouse_demo") and frappe.db.exists("Company", COMPANY)
    original, in_test = frappe.session.user, frappe.flags.in_test
    frappe.flags.in_test = True
    frappe.set_user("Administrator")
    tag = uuid4().hex[:10]
    check = TestCase()
    today = nowdate()
    address = f"supplier-{tag}@example.test"

    def user(role, mailbox=None):
        return frappe.get_doc(dict(doctype="User", first_name="Mail check", user_type="System User",
            email=f"test-{role.replace(' ', '-')}-{tag}@example.test", enabled=1, send_welcome_email=0,
            roles=[dict(role=role)] + ([dict(role="Inbox User")] if mailbox else []),
            user_emails=[dict(email_account=mailbox)] if mailbox else [])).insert().name

    def incoming(sender, filename, reply=None):
        msg = EmailMessage()
        msg["Subject"] = "Invoice " + tag
        msg["From"], msg["To"] = sender, account.email_id
        msg["Message-ID"] = f"<{uuid4().hex}@example.test>"
        if reply:
            msg["In-Reply-To"] = f"<{reply}>"
        msg.set_content("Invoice attached")
        if filename.endswith(".pdf"):
            writer = PdfWriter()
            writer.add_blank_page(width=300, height=500)
            writer.add_metadata({"/Title": filename})
            stream = BytesIO()
            writer.write(stream)
            msg.add_attachment(stream.getvalue(), maintype="application", subtype="pdf", filename=filename)
        else:
            msg.add_attachment(tag, filename=filename)
        return InboundMail(msg.as_bytes(), account).process()

    try:
        with patch.object(frappe, "in_test", True):
            account = frappe.get_doc(dict(doctype="Email Account", email_account_name="Test-" + tag,
                email_id=f"buyer-{tag}@example.test", enable_incoming=1, enable_outgoing=1, create_contact=0,
                always_use_account_email_id_as_sender=1, awaiting_password=1)).insert()
        frappe.db.set_single_value("Buying Settings", "fixed_email", account.name)
        buyer = user("Purchase User", account.name)
        other, clerk, accounts = user("Purchase Manager"), user("Stock User"), user("Accounts User")
        frappe.set_user(buyer)
        supplier = frappe.get_doc(dict(doctype="Supplier", supplier_name="Test-" + tag, supplier_type="Company",
            supplier_group="Local", country="Ukraine", email_id=address)).insert()
        assert supplier.supplier_primary_contact and not supplier.has_permission("delete")
        assert not frappe.has_permission("Purchase Invoice", "create")
        second = frappe.get_doc(dict(doctype="Supplier", supplier_name="Other-" + tag, supplier_type="Company",
            supplier_group="Local", country="Ukraine", email_id=f"other-{tag}@example.test")).insert()
        data = dict(item_code="ITEM-001", qty=3, warehouse=MAIN, uom="Nos", stock_uom="Nos",
                    conversion_factor=1, schedule_date=add_days(today, 7))
        rfq = frappe.get_doc(dict(doctype="Request for Quotation", company=COMPANY, transaction_date=today,
            schedule_date=data["schedule_date"], items=[data.copy()], message_for_supplier="Quote " + tag,
            suppliers=[dict(supplier=s.name, contact=s.supplier_primary_contact, send_email=1)
                       for s in (supplier, second)],
            send_document_print=1)).insert()
        with check.assertRaises(frappe.ValidationError):
            rfq.send_to_supplier()
        frappe.db.set_value("Email Account", account.name, "awaiting_password", 0)
        with patch("frappe.email.doctype.email_queue.email_queue.EmailQueue.send",
                   side_effect=AssertionError("No live mail in demo checks")):
            rfq.submit()
        assert all(row.email_sent for row in rfq.reload().suppliers)
        jobs = frappe.get_all("Email Queue", filters=dict(reference_doctype=rfq.doctype, reference_name=rfq.name),
                              fields=["name", "sender", "status", "attachments"])
        assert len(jobs) == 2
        recipients = set()
        for job in jobs:
            assert account.email_id in job.sender and job.status == "Not Sent" and job.attachments
            emails = frappe.get_all("Email Queue Recipient", filters={"parent": job.name}, pluck="recipient")
            assert len(emails) == 1
            recipients.update(emails)
        assert recipients == {address, second.email_id}
        assert not frappe.db.exists("User", {"name": ["in", list(recipients)]})
        order = frappe.get_doc(dict(doctype="Purchase Order", company=COMPANY, supplier=supplier.name,
            schedule_date=data["schedule_date"], items=[dict(data, rate=100)])).insert()
        order.submit()
        frappe.set_user("Administrator")
        message_id = frappe.db.get_value("Communication", {"reference_doctype": rfq.doctype,
            "reference_name": rfq.name, "sent_or_received": "Sent", "recipients": address}, "message_id")
        assert message_id
        mail = incoming(address, tag + ".pdf", message_id)
        assert mail.reference_doctype == rfq.doctype and mail.reference_name == rfq.name
        incoming(f"other-{tag}@example.test", tag + "-wrong.pdf")
        incoming(address, tag + ".txt")
        frappe.set_user(clerk)
        with check.assertRaises(frappe.PermissionError):
            purchase_mail.invoice_emails(order.name)
        frappe.set_user(other)
        with check.assertRaises(frappe.PermissionError):
            purchase_mail.invoice_emails(order.name)
        frappe.set_user(buyer)
        files = purchase_mail.invoice_emails(order.name)["rows"]
        assert len(files) == 1 and files[0]["filename"] == tag + ".pdf", files
        assert find_file_by_url(files[0]["url"])
        frappe.set_user(accounts)
        assert not find_file_by_url(files[0]["url"])
        frappe.set_user(buyer)
        modified = str(order.reload().modified)
        with check.assertRaises(frappe.PermissionError):
            purchase_mail.attach_invoice(order.name, "not-in-inbox", modified)
        with check.assertRaises(frappe.ValidationError):
            purchase_mail.attach_invoice(order.name, files[0]["file"], "stale")
        purchase_mail.attach_invoice(order.name, files[0]["file"], modified)
        assert order.reload().custom_supplier_bill == files[0]["url"] and purchasing._private_bill(order)
        assert not order.custom_sent_to_accounts
        assert frappe.db.get_value("File", files[0]["file"], "attached_to_name") == mail.name
        _check_alerts(order, buyer, accounts, clerk)
        frappe.set_user(accounts)
        assert find_file_by_url(files[0]["url"]).attached_to_name == order.name
        _check_confirmation(order, accounts, clerk, address, tag)
        return {"ok": True, "checks": ["Buyer creates supplier and contact", "RFQ queued privately with PDF",
            "Supplier payment confirmation, recipient, attachment and duplicate guards",
            "Restricted mailbox and sender", "Received invoice attached to submitted order and sent to accounting",
            "Private email, Telegram, Viber and WhatsApp alerts, permissions, failures and duplicate prevention"]}
    finally:
        frappe.set_user(original)
        frappe.db.rollback()
        frappe.flags.in_test = in_test


def _check_confirmation(order, accountant, clerk, address, tag):
    from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry

    check = TestCase()
    entry = get_payment_entry(order.doctype, order.name)
    entry.reference_no, entry.reference_date = tag, nowdate()
    entry.insert()
    with check.assertRaises(frappe.ValidationError):
        purchase_mail.confirmation_options(entry.name)
    entry.submit()
    frappe.set_user(clerk)
    with check.assertRaises(frappe.PermissionError):
        purchase_mail.confirmation_options(entry.name)
    frappe.set_user(accountant)
    with check.assertRaises(frappe.ValidationError):
        purchase_mail.confirmation_options(entry.name)
    stream = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=300, height=500)
    writer.add_metadata({"/Title": tag + "-bank"})
    writer.write(stream)
    proof = frappe.get_doc(dict(doctype="File", file_name=tag + "-bank.pdf", attached_to_doctype=entry.doctype,
        attached_to_name=entry.name, content=stream.getvalue(), is_private=1)).insert()
    options = purchase_mail.confirmation_options(entry.name)
    assert options["recipient"] == address and [f.name for f in options["files"]] == [proof.name]
    args = dict(payment=entry.name, file=proof.name, recipient=address, sender=options["sender"],
                content_hash=proof.content_hash)
    with patch("frappe.email.doctype.email_queue.email_queue.EmailQueue.send",
               side_effect=AssertionError("No live mail in demo checks")):
        for key in ("recipient", "file", "sender", "content_hash"):
            with check.assertRaises(frappe.ValidationError):
                purchase_mail.send_confirmation(**{**args, key: "wrong@example.test"})
        purchase_mail.send_confirmation(**args)
        with check.assertRaises(frappe.ValidationError):
            purchase_mail.send_confirmation(**args)
    job = frappe.get_doc("Email Queue", {"reference_doctype": entry.doctype, "reference_name": entry.name})
    assert job.status == "Not Sent" and job.attachments_list == [{"fid": proof.name}]
    assert [r.recipient for r in job.recipients] == [address] and entry.reload().custom_supplier_proof_queued


def _check_alerts(order, buyer, accountant, clerk):
    from unittest.mock import Mock

    frappe.set_user("Administrator")
    frappe.db.set_value("User", accountant, "language", "uk")
    # The test replaces routing only inside the rolled-back demo transaction.
    existing = frappe.db.get_value(alerts.RULE, {"company": COMPANY})
    if existing:
        frappe.db.set_value(alerts.RULE, existing, "company", "test-" + uuid4().hex)
    rule = frappe.get_doc(dict(doctype=alerts.RULE, company=COMPANY, accountant=accountant,
        erp_url="https://erp.example.test", enabled=0, send_email=1,
        send_telegram=1, telegram_chat="123456", telegram_token="12345:fake-token",
        send_viber=1, viber_user="private-viber", viber_token="fake-viber-token",
        send_whatsapp=1, whatsapp_number="380000000000", whatsapp_phone_id="987654",
        whatsapp_template="supplier_invoice", whatsapp_token="fake-wa-token")).insert()
    alerts.queue_alerts(order)
    assert not frappe.db.exists(alerts.ALERT, {"purchase_order": order.name})
    rule.enabled = 1
    rule.telegram_chat = "-1234"
    with TestCase().assertRaises(frappe.ValidationError):
        rule.validate()
    rule.telegram_chat, rule.accountant = "123456", clerk
    with TestCase().assertRaises(frappe.ValidationError):
        rule.validate()
    rule.accountant = accountant
    rule.save()
    assert not frappe.has_permission(alerts.RULE, "read", user=buyer)
    assert not frappe.has_permission(alerts.ALERT, "read", user=accountant)
    frappe.set_user(buyer)
    with patch("requests.post") as post, patch("frappe.email.doctype.email_queue.email_queue.EmailQueue.send") as smtp:
        purchasing.send_to_accounts(order.name)
        purchasing.send_to_accounts(order.name)
        assert purchasing.progress(order.name)["sent"]
        frappe.set_user("Administrator")
        rows = frappe.get_all(alerts.ALERT, filters={"purchase_order": order.name},
                              fields=["name", "channel", "status"])
        assert len(rows) == 4 and all(r.status == "Pending" for r in rows)
        jobs = {row.channel: row.name for row in rows}
        assert set(jobs) == set(alerts.CHANNELS)
        assert not post.called and not smtp.called
        post.return_value = Mock(status_code=200)
        post.return_value.json.side_effect = [{"ok": True}, {"status": 0}, {"messages": [{"id": "wamid.test"}]}]
        for channel in alerts.CHANNELS:
            name = jobs[channel]
            alerts.dispatch(name)
            alerts.dispatch(name)
            status = frappe.db.get_value(alerts.ALERT, name, "status")
            assert status == ("Email queued" if channel == "Email" else "Accepted by provider"), (channel, status)
        assert post.call_count == 3 and not smtp.called
        telegram, viber, whatsapp = post.call_args_list
        link = rule.erp_url + "/desk/purchase-order/" + order.name
        assert telegram.kwargs["json"]["chat_id"] == rule.telegram_chat
        assert viber.kwargs["json"]["receiver"] == rule.viber_user
        assert viber.kwargs["headers"]["X-Viber-Auth-Token"] == "fake-viber-token"
        assert whatsapp.kwargs["json"]["to"] == rule.whatsapp_number
        template = whatsapp.kwargs["json"]["template"]
        assert template["name"] == rule.whatsapp_template and template["language"] == {"code": "uk"}
        assert template["components"][0]["parameters"] == [dict(type="text", text=link)]
        for call in (telegram, viber):
            text = call.kwargs["json"]["text"]
            assert "У черзі на оплату" in text and text.endswith(link) and "/private/files/" not in text
        job = frappe.get_doc("Email Queue", {"reference_doctype": order.doctype, "reference_name": order.name})
        assert job.status == "Not Sent" and not frappe.parse_json(job.attachments)
        assert [r.recipient for r in job.recipients] == [accountant]
        sample = frappe.get_doc(alerts.ALERT, jobs["Telegram"])
        frappe.db.set_value("User", accountant, "enabled", 0)
        assert alerts._deliver(sample) == "Access denied"
        frappe.db.set_value("User", accountant, "enabled", 1)
        sample.rule_modified = None
        assert alerts._deliver(sample) == "Rule changed"
        sample.reload()
        sample.sent_at = None
        assert alerts._deliver(sample) == "No longer pending"
        assert post.call_count == 3
        post.side_effect = TimeoutError("secret")
        sample.db_set("status", "Pending")
        alerts.dispatch(sample.name)
        assert sample.reload().status == "Failed" and post.call_count == 4
        assert not smtp.called
