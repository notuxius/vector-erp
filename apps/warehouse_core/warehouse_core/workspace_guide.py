"""Serve the guide bundled with this build to signed-in ERP users."""

from pathlib import Path

import frappe


@frappe.whitelist(methods=["GET"])
def open_guide():
    language = (frappe.local.lang or "en").lower().replace("_", "-").split("-")[0]
    if language not in ("uk", "ru", "en"):
        language = "en"
    filename = f"Vector-ERP-personalization-{language}.pdf"
    frappe.local.response.update({
        "type": "pdf",
        "filename": filename,
        "filecontent": (Path(__file__).with_name("guides") / filename).read_bytes(),
    })
