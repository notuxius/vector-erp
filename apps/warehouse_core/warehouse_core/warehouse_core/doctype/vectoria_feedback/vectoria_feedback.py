"""Private Desk reports; pending and record_analysis are bench-only Codex operations."""
import hashlib
import json
import re
import sys
import time
import uuid
from pathlib import PurePath
from urllib.parse import quote

import frappe
from frappe.model.document import Document
from frappe.model.naming import getseries
from frappe.rate_limiter import rate_limit
from werkzeug.wrappers import Response

from warehouse_core.ai_chat import require_desk_user


class VectoriaFeedback(Document):
    pass


ATTACHMENT_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".txt", ".log", ".csv", ".docx", ".xlsx", ".zip"}
MAX_ATTACHMENT_SIZE = 4 * 1024 * 1024


def desk_error_location(context):
    # Older Desk reports use the same lines. Ignore the timestamp, trace ID and repeat count.
    lines = context.splitlines()
    if len(lines) >= 3 and lines[1].startswith("/") and re.fullmatch(r"× \d+", lines[-1]):
        return lines[1], lines[2] if lines[2].startswith("HTTP ") else ""


def matching_open_error(message, location, for_update=False):
    messages = [message.strip()]
    for translations in (("Internal Server Error", "Внутрішня помилка сервера"), ("Request Timed Out", "Час очікування минув")):
        if messages[0] in translations:
            messages = list(translations)
            break
    reports = frappe.db.get_values("Vectoria Feedback",
        {"category": "Помилка", "reported_by": frappe.session.user,
         "status": ["in", ("Open", "In Progress")], "message": ["in", messages]},
        ["name", "context"], for_update=for_update)
    return next((name for name, context in reports if desk_error_location(context or "") == location), None)


@frappe.whitelist(methods=["POST"])
@rate_limit(limit=120, seconds=600)
def error_received(message: str, page: str, request: str = ""):
    require_desk_user()
    if len(message) <= 4000 and page.startswith("/") and len(page) + len(request) <= 8000:
        return matching_open_error(message, (page, request))


def save_report(request_key, user, category, message, context, attachments=()):
    # Serialize retries and matching Desk errors before allocating a receipt.
    frappe.db.get_value("DocType", "Vectoria Feedback", "name", for_update=True)
    for lookup in (request_key, {"request_key": request_key}):  # Older reports used the key as their name.
        existing = frappe.db.get_value("Vectoria Feedback", lookup, "name", for_update=True)
        if existing:
            return existing
    location = desk_error_location(context) if category == "Помилка" and not attachments else None
    if location and (existing := matching_open_error(message, location, for_update=True)):
        return existing
    company = frappe.db.get_single_value("Global Defaults", "default_company")
    prefix = (frappe.db.get_value("Company", company, "abbr") if company else None) or "ERP"
    prefix = prefix.strip().upper()
    name = prefix + "-" + getseries("Vectoria Feedback:" + prefix, 1)
    frappe.get_doc({
        "doctype": "Vectoria Feedback", "category": category, "reported_by": user, "request_key": request_key,
        "message": message.strip(), "context": context.strip(),
    }).insert(ignore_permissions=True, set_name=name)
    for filename, content in attachments:
        attachment = frappe.get_doc({
            "doctype": "File", "file_name": filename, "is_private": 1, "content": content,
            "attached_to_doctype": "Vectoria Feedback", "attached_to_name": name,
        }).insert(ignore_permissions=True)
        # Downloads follow ticket access. The File owner can otherwise change its privacy.
        attachment.db_set("owner", "Administrator", update_modified=False)
    frappe.get_doc({
        "doctype": "Notification Log", "type": "Alert", "for_user": "Administrator",
        "from_user": user, "subject": "Векторія: " + category,
        "document_type": "Vectoria Feedback", "document_name": name,
    }).insert(ignore_permissions=True)
    return name


@frappe.whitelist(methods=["POST"])
@rate_limit(limit=30, seconds=600)
def submit(category: str, message: str = "", context: str = "", request_id: str = ""):
    user = require_desk_user()
    if category not in ("Помилка", "Пропозиція", "Повідомлення") or len(message) > 4000 or len(context) > 8000:
        frappe.throw(frappe._("Перевірте тип звернення, повідомлення (до 4000 символів) і контекст (до 8000)."))
    try:
        token = uuid.UUID(request_id).hex
    except ValueError:
        frappe.throw(frappe._("Не вдалося розпізнати звернення. Відкрийте форму ще раз."))
    files = frappe.request.files.getlist("attachments") if frappe.request else []
    if len(files) > 5:
        frappe.throw(frappe._("До звернення можна додати до 5 файлів."))
    attachments = []
    for file in files:
        filename = file.filename or ""
        if (len(filename) > 180 or PurePath(filename).suffix.lower() not in ATTACHMENT_EXTENSIONS
                or any(char in "/\\" or ord(char) < 32 for char in filename)):
            frappe.throw(frappe._("Назва або формат вкладення не підтримується."))
        content = file.stream.read(MAX_ATTACHMENT_SIZE + 1)
        if not 0 < len(content) <= MAX_ATTACHMENT_SIZE:
            frappe.throw(frappe._("Додайте файл розміром понад 0 байтів і до 4 МБ."))
        attachments.append((filename, content))
    if not (message.strip() or context.strip() or attachments):
        frappe.throw(frappe._("Додайте повідомлення, контекст або файл."))
    key = "VF-" + hashlib.sha256(f"{user}:{token}".encode()).hexdigest()[:20]
    return save_report(key, user, category, message, context, attachments)


@frappe.whitelist(methods=["POST"])
@rate_limit(limit=90, seconds=600)
def report_error(operation: str, mode: str, code: str, diagnostics: str = ""):
    user = require_desk_user()
    operations = {"status", "options", "route", "send", "combined", "reset", "usage", "render", "feedback"}
    reasons = {
        "network": "З’єднання з ERP перервано.", "response": "ERP повернула некоректну відповідь.",
        "widget": "Сталася помилка інтерфейсу чату.", "lookup": "Не вдалося виконати пошук в ERP.",
        "gateway": "Шлюз ШІ не відповів коректно.", "provider": "Збій під час звернення шлюзу до постачальника ШІ.",
        "empty": "ШІ повернув порожню відповідь.",
        "cloud_usage": "Не вдалося отримати звіт про використання Cloudflare.",
        "stock_plan": "ШІ повернув некоректні фільтри пошуку залишків.",
    }
    if operation not in operations or mode not in {"assistant", "draft", "availability", "knowledge"}:
        frappe.throw(frappe._("Некоректна операція Векторії."))
    if code in reasons:
        reason = reasons[code]
    elif code.isascii() and code.isdigit() and len(code) == 3 and (500 <= int(code) <= 599 or code in {"404", "408"}):
        reason = f"ERP повернула HTTP {code}."
    else:
        frappe.throw(frappe._("Некоректний код помилки Векторії."))
    signature = f"auto:{user}:{int(time.time()) // 3600}:{operation}:{mode}:{code}"
    name = "VF-" + hashlib.sha256(signature.encode()).hexdigest()[:20]
    context = [f"Вебчат Векторії · операція: {operation} · режим: {mode} · код: {code}"]
    if diagnostics and len(diagnostics) <= 512:
        try:
            snapshot = json.loads(diagnostics)
        except ValueError:
            snapshot = None
        if isinstance(snapshot, dict):
            for field, label, pattern in [
                ("observed_at", "Час збою за годинником браузера (UTC)", r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z"),
                ("build", "Версія вебчату", r"[a-f0-9]{12}"),
                ("viewport", "Розмір вікна", r"[0-9]{1,5}x[0-9]{1,5}"),
                ("page", "Тип сторінки", r"Form|List|Tree|Workspaces|query-report|Desk"),
                ("connection", "З’єднання браузера", r"online|offline"),
            ]:
                value = snapshot.get(field)
                if isinstance(value, str) and re.fullmatch(pattern, value):
                    context.append(f"{label}: {value}")
    return save_report(name, user, "Автоматична помилка", reason, "\n".join(context))


STATUSES = ("Open", "In Progress", "Resolved")


@frappe.whitelist()
def tickets(status: str = "", start: int = 0):
    user = require_desk_user()
    admin = user == "Administrator"
    if status and status not in STATUSES:
        frappe.throw(frappe._("Некоректний статус звернення."))
    start = max(0, frappe.utils.cint(start))
    filters = {} if admin else {"reported_by": user}
    counts = {value: frappe.db.count("Vectoria Feedback", {**filters, "status": value}) for value in STATUSES}
    if status:
        filters["status"] = status
    rows = frappe.get_all("Vectoria Feedback", filters=filters,
        fields=["name", "category", "reported_by", "message", "status", "creation", "modified"],
        order_by="creation desc, name desc", limit_start=start, limit_page_length=50)
    return {"admin": admin, "counts": counts, "tickets": rows,
            "total": counts[status] if status else sum(counts.values())}


def read_ticket(name, user):
    doc = frappe.get_doc("Vectoria Feedback", name)
    if user != "Administrator" and doc.reported_by != user:
        frappe.throw(frappe._("Це звернення недоступне."), frappe.PermissionError)
    return doc


@frappe.whitelist()
def ticket(name: str):
    user = require_desk_user()
    doc = read_ticket(name, user)
    fields = ["name", "category", "message", "context", "status", "creation", "modified"]
    if user == "Administrator":
        fields += ["reported_by", "analysis"]
    return {**{field: doc.get(field) for field in fields}, "attachments": frappe.get_all("File",
        filters={"attached_to_doctype": doc.doctype, "attached_to_name": doc.name, "is_private": 1},
        fields=["name", "file_name"], order_by="creation asc")}


@frappe.whitelist(methods=["GET"])
def download_attachment(name: str):
    user = require_desk_user()
    attachment = frappe.get_doc("File", name)
    if attachment.attached_to_doctype != "Vectoria Feedback" or not attachment.is_private:
        frappe.throw(frappe._("Вкладення недоступне."), frappe.PermissionError)
    read_ticket(attachment.attached_to_name, user)
    return Response(attachment.get_content(encodings=[]), mimetype="application/octet-stream", headers={
        "Content-Disposition": "attachment; filename*=UTF-8''" + quote(attachment.file_name, safe=""),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    })


@frappe.whitelist(methods=["POST"])
def update_status(name: str, status: str):
    if require_desk_user() != "Administrator":
        frappe.throw(frappe._("Статус змінює лише адміністратор."), frappe.PermissionError)
    if status not in STATUSES:
        frappe.throw(frappe._("Некоректний статус звернення."))
    doc = frappe.get_doc("Vectoria Feedback", name, for_update=True)
    doc.status = status
    doc.save()
    return doc.status


def pending():
    reports = frappe.get_all("Vectoria Feedback", filters={"analysis": ["is", "not set"]},
                             fields=["name", "category", "message", "context", "creation"], order_by="creation asc", limit=5)
    return {"reports": reports, "site_timezone": frappe.utils.get_system_timezone()} if reports else {"reports": []}


def record_analysis(name: str, analysis: str):
    if not isinstance(analysis, str) or not analysis.strip() or len(analysis) > 8000:
        frappe.throw(frappe._("Аналіз має містити від 1 до 8000 символів."))
    report = frappe.get_doc("Vectoria Feedback", name, for_update=True)
    if not report.analysis:
        report.db_set("analysis", analysis.strip())


def save_finding():
    record_analysis(**json.load(sys.stdin))
