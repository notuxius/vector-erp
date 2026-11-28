"""Receive customer messages into the site inbox through verified webhooks."""
import json
from hmac import compare_digest

import frappe
from frappe.utils import cint
from werkzeug.wrappers import Response

from warehouse_core.automation import lock_document, source_key
from warehouse_core.messaging_payloads import inbound_text, signature_valid


@frappe.whitelist(allow_guest=True, methods=["GET", "POST"])
def receive(channel):
    request = frappe.local.request
    if (not isinstance(channel, str) or len(channel) > 140
            or not cint(frappe.db.get_single_value("Automation Settings", "enable_messaging"))
            or not frappe.db.exists("Messaging Channel", channel)):
        return Response(status=404)
    config = frappe.get_doc("Messaging Channel", channel)
    if not config.enabled:
        return Response(status=404)
    if request.method == "GET":
        token = config.get_password("verify_token", raise_exception=False)
        if (config.provider == "WhatsApp" and token and request.args.get("hub.mode") == "subscribe"
                and compare_digest(request.args.get("hub.verify_token", "").encode(), token.encode())):
            return Response(request.args.get("hub.challenge", ""), mimetype="text/plain")
        return Response(status=403)

    body = request.get_data(cache=True)
    if len(body) > 256_000:
        return Response(status=413)
    if not _authenticated(config, body, request.headers):
        return Response(status=403)
    config = lock_document("Messaging Channel", channel)
    if not config.enabled or not _authenticated(config, body, request.headers):
        return Response(status=403)
    try:
        rows = inbound_text(config.provider, json.loads(body), config.provider_account)
    except (ValueError, TypeError, AttributeError):
        return Response(status=400)

    for row in rows:
        name = source_key(config.name, row.pop("reference"))
        if not frappe.db.get_value("Vector Message", name, "name", for_update=True):
            frappe.get_doc({
                "doctype": "Vector Message", "channel": config.name, "company": config.company,
                "provider": config.provider, **row,
            }).insert(ignore_permissions=True, set_name=name)
    return Response(status=200)


def _authenticated(config, body, headers):
    return signature_valid(config.provider, config.get_password("signing_secret", raise_exception=False), body, headers)
