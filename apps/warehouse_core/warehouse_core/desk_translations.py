"""Serve the Ukrainian Desk dictionary separately from the signed-in HTML."""
from hashlib import sha256

import frappe
import orjson
from frappe.translate import get_all_translations
from werkzeug.wrappers import Response


INLINE_PARAM = "_vector_inline_translations"
CATALOG_PATH = "/api/method/warehouse_core.desk_translations.ukrainian"


def _catalog(messages):
    script = (b"frappe._messages = frappe.boot.__messages = "
              + orjson.dumps(messages, option=orjson.OPT_SORT_KEYS) + b";\n")
    return sha256(script).hexdigest(), script


def prepare(context):
    if context["lang"] != "uk":
        return

    # Read the current site dictionary even when the user's Desk boot is cached.
    messages = get_all_translations("uk")
    if not messages or frappe.form_dict.get(INLINE_PARAM) == "1":
        context["boot"]["__messages"] = messages or context["boot"].get("__messages", {})
        return

    version, _ = _catalog(messages)
    url = f"{CATALOG_PATH}?v={version}"
    context["boot"].pop("__messages", None)
    context["desk_translation_url"] = url
    frappe.local.preload_assets["script"].append(url)


@frappe.whitelist(methods=["GET"])
def ukrainian(v: str):
    if frappe.session.data.user_type != "System User":
        frappe.throw(frappe._("Not permitted"), frappe.PermissionError)

    version, script = _catalog(get_all_translations("uk"))
    if v != version:
        return Response(status=404)

    return Response(script, mimetype="application/javascript", headers={
        "Cache-Control": "private, max-age=31536000, immutable",
        "Vary": "Cookie",
        "Cross-Origin-Resource-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
    })
