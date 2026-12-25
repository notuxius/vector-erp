"""Keep Desk requests in the page language and guest sign-in in the site language."""
import frappe
from frappe.translate import get_lang_code

from warehouse_core.localization import LANGUAGES


def before_request():
    request = frappe.local.request
    if frappe.session.user != "Guest":
        language = request.headers.get("X-Vector-Desk-Language")
        if (language in (*LANGUAGES, "en") and request.path.startswith("/api/")
                and not frappe.form_dict.get("_lang")):
            frappe.local.lang = language
        return

    # The native guest resolver prefers browser headers and old language cookies
    # over System Settings. These entry pages should match the site's interface.
    if (request.method not in {"GET", "HEAD"}
            or request.path.rstrip("/") not in {"/login", "/update-password"}):
        return
    explicit_language = frappe.form_dict.get("_lang")
    if explicit_language and get_lang_code(explicit_language):
        return
    frappe.local.lang = frappe.get_system_settings("language") or "en"
