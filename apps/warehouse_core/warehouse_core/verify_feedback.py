"""Real Desk report, admin notification and Codex write-back, rolled back together."""
import hashlib
import uuid
from inspect import unwrap
from io import BytesIO
from unittest.mock import patch

import frappe
from werkzeug.wrappers import Request

from warehouse_core.warehouse_core.doctype.vectoria_feedback import vectoria_feedback as feedback


def check_attachments(staff):
    request_id = uuid.uuid4().hex
    content = request_id.encode() + bytes([0, 255])

    def submit(filename):
        with Request.from_values(method="POST", data={"attachments": (BytesIO(content), filename)}) as request:
            with patch.object(frappe.local, "request", request, create=True):
                return unwrap(feedback.submit)("Пропозиція", request_id=request_id)

    try:
        submit("test.html")
    except frappe.ValidationError:
        pass
    else:
        raise AssertionError("Unsupported attachment accepted")
    name = submit("звіт.txt")
    assert submit("звіт.txt") == name
    attachment, = feedback.ticket(name)["attachments"]
    assert attachment.file_name == "звіт.txt"
    file = frappe.get_doc("File", attachment.name)
    assert file.is_private and file.owner == "Administrator"
    assert feedback.download_attachment(file.name).data == content
    frappe.set_user("Administrator")
    assert feedback.download_attachment(file.name).data == content
    frappe.db.set_value("Vectoria Feedback", name, "reported_by", "Administrator")
    frappe.set_user(staff)
    try:
        feedback.download_attachment(file.name)
    except frappe.PermissionError:
        pass
    else:
        raise AssertionError("Staff downloaded another sender's support attachment")


def run():
    original = frappe.session.user
    staff = frappe.db.get_value("User", {"user_type": "System User", "enabled": 1, "name": ["!=", "Administrator"]})
    assert staff, "A non-administrator Desk user is needed"
    token = uuid.uuid4().hex
    try:
        frappe.set_user("Guest")
        try:
            feedback.submit("Помилка", "example", "", token)
        except frappe.PermissionError:
            pass
        else:
            raise AssertionError("Guest submitted feedback")
        frappe.set_user(staff)
        try:
            feedback.submit("Помилка", " ", " ", token)
        except frappe.ValidationError:
            pass
        else:
            raise AssertionError("Empty feedback was accepted")
        context_only = feedback.submit("Помилка", context="Лише контекст", request_id=uuid.uuid4().hex)
        saved = frappe.get_doc("Vectoria Feedback", context_only)
        assert not saved.message and saved.context == "Лише контекст" and saved.reported_by == staff
        name = feedback.submit("Помилка", "Приклад помилки", "Приклад контексту", token)
        company = frappe.db.get_single_value("Global Defaults", "default_company")
        prefix = frappe.db.get_value("Company", company, "abbr").strip().upper()
        assert context_only.rsplit("-", 1)[0] == prefix
        assert name == f"{prefix}-{int(context_only.rsplit('-', 1)[1]) + 1}"
        assert name == feedback.submit("Помилка", "Приклад помилки", "Приклад контексту", token)
        assert not frappe.has_permission("Vectoria Feedback", doc=name, ptype="read")
        assert frappe.db.count("Notification Log", {"document_type": "Vectoria Feedback", "document_name": name,
                                                    "for_user": "Administrator", "type": "Alert"}) == 1
        frappe.set_user("Administrator")
        doc = frappe.get_doc("Vectoria Feedback", name)
        assert doc.has_permission("read") and doc.reported_by == staff
        assert {"name": name, "category": "Помилка", "message": "Приклад помилки", "creation": doc.creation,
                "context": "Приклад контексту"} in feedback.pending()["reports"] or frappe.db.count("Vectoria Feedback") > 5
        feedback.record_analysis(name, "Перевірено")
        feedback.record_analysis(name, "Повтор")
        assert doc.reload().analysis == "Перевірено"
        assert name not in [r.name for r in feedback.pending()["reports"]]
        page = "/desk/operations-overview"
        operation = "HTTP 502 · vector.test_" + token
        context = f"2026-11-17T10:00:00.000Z\n{page}\n{operation}\ntrace-id\n× 1"
        message = "Внутрішня помилка сервера"
        # Older receipts remain usable, with duplicate detection scoped to the sender.
        legacy_token = uuid.uuid4().hex
        legacy = "VF-" + hashlib.sha256(f"{staff}:{legacy_token}".encode()).hexdigest()[:20]
        frappe.get_doc({"doctype": "Vectoria Feedback", "reported_by": staff, "category": "Помилка",
                        "message": message, "context": context}).insert(set_name=legacy)
        frappe.set_user(staff)
        assert legacy == feedback.submit("Помилка", message, context, legacy_token)
        assert feedback.error_received("Internal Server Error", page, operation) == legacy
        assert not feedback.error_received(message, page, operation + "_other")
        assert not feedback.error_received(message, "/desk/other", operation)
        assert legacy == feedback.submit("Помилка", message, context.replace("× 1", "× 4"), uuid.uuid4().hex)
        assert not frappe.db.count("Notification Log", {"document_name": legacy})
        frappe.set_user("Administrator")
        feedback.record_analysis(legacy, "Перевірено")
        feedback.update_status(legacy, "In Progress")
        frappe.set_user(staff)
        assert feedback.error_received(message, page, operation) == legacy
        assert feedback.submit("Помилка", message, context, uuid.uuid4().hex) == legacy
        frappe.set_user("Administrator")
        feedback.update_status(legacy, "Resolved")
        frappe.set_user(staff)
        assert not feedback.error_received(message, page, operation)
        fresh = feedback.submit("Помилка", message, context, uuid.uuid4().hex)
        assert fresh != legacy and feedback.error_received(message, page, operation) == fresh
        with patch.object(feedback, "time") as clock:
            clock.time.return_value = 3600
            auto = feedback.report_error("send", "knowledge", "503",
                '{"observed_at":"2026-11-17T09:10:00.000Z","build":"abc012345678","viewport":"390x800",'
                '"page":"/desk/private-record","connection":"offline","message":"private text"}')
            context = frappe.db.get_value("Vectoria Feedback", auto, "context")
            assert all(value in context for value in ("09:10:00.000Z", "abc012345678", "390x800", "offline"))
            assert "private" not in context
            frappe.set_user("Administrator")
            other_auto = feedback.report_error("send", "knowledge", "503")
            assert other_auto != auto
            frappe.set_user(staff)
            assert auto == feedback.report_error("send", "knowledge", "503")
            assert not frappe.has_permission("Vectoria Feedback", doc=auto, ptype="read")
            assert frappe.db.count("Notification Log", {"document_name": auto, "for_user": "Administrator"}) == 1
            try:
                feedback.report_error("send", "knowledge", "403")
            except frappe.ValidationError:
                pass
            else:
                raise AssertionError("Permission error accepted as a technical failure")
        own = feedback.tickets()
        assert not own["admin"] and all(row.reported_by == staff for row in own["tickets"])
        assert "analysis" not in feedback.ticket(name)
        assert "request_key" not in feedback.ticket(name)
        for action in (lambda: feedback.ticket(other_auto), lambda: feedback.update_status(name, "Resolved")):
            try:
                action()
            except frappe.PermissionError:
                pass
            else:
                raise AssertionError("Staff accessed another sender's ticket or changed status")
        check_attachments(staff)
        frappe.set_user("Administrator")
        assert feedback.tickets()["admin"]
        assert feedback.ticket(name)["analysis"] == "Перевірено"
        for status in feedback.STATUSES:
            assert feedback.update_status(name, status) == status
        try:
            feedback.update_status(name, "Unknown")
        except frappe.ValidationError:
            pass
        else:
            raise AssertionError("Invalid ticket status accepted")
        frappe.set_user(staff)
        assert feedback.ticket(name)["status"] == "Resolved"
        assert all(row.status == "Resolved" for row in feedback.tickets("Resolved")["tickets"])
        assert not feedback.tickets(start=1000000)["tickets"]
        frappe.set_user("Guest")
        for action in (feedback.tickets, lambda: feedback.ticket(name)):
            try:
                action()
            except frappe.PermissionError:
                pass
            else:
                raise AssertionError("Guest read support tickets")
        return {"passed": True, "receipts": [context_only, name], "report_and_notification": "rolled back"}
    finally:
        frappe.db.rollback()
        frappe.set_user(original)
