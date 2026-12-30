"""Site-wide form requirements, separate from browser layout and native DocFields."""
import json

import frappe
from frappe import _
from frappe.model import NO_VALUE_FIELDS, table_fields
from frappe.utils import cint, cstr, escape_html, strip_html

PARENT = "__vector_field_rules"


def rules():
    # One query per request, including imports. Never use a user's default values.
    if frappe.flags.vector_field_rules is None:
        rows = frappe.get_all("DefaultValue", filters={"parent": PARENT}, fields=["defkey", "defvalue"])
        frappe.flags.vector_field_rules = {row.defkey: json.loads(row.defvalue) for row in rows}
    return frappe.flags.vector_field_rules


def extend_bootinfo(bootinfo):
    bootinfo.vector_field_rules = rules()


def eligible(meta):
    # Client-only visibility expressions cannot safely be enforced on API saves.
    tab = section = column = False
    for df in meta.fields:
        restricted = df.hidden or df.depends_on or df.permlevel
        if df.fieldtype == "Tab Break":
            tab, section, column = restricted, False, False
        elif df.fieldtype == "Section Break":
            section, column = restricted, False
        elif df.fieldtype == "Column Break":
            column = restricted
        elif not (tab or section or column or restricted or df.reqd or df.mandatory_depends_on
                  or df.read_only or df.read_only_depends_on or df.is_virtual or not df.label
                  or df.fieldtype in ("Read Only", "Password")
                  or (df.fieldtype in NO_VALUE_FIELDS and df.fieldtype not in table_fields)
                  or (df.fieldtype in table_fields and df.get("cannot_add_rows"))):
            yield df.fieldname


@frappe.whitelist()
def options(doctype: str):
    frappe.only_for("System Manager")
    meta = frappe.get_meta(doctype)
    if meta.istable or meta.is_virtual or not frappe.has_permission(doctype, "write"):
        return []
    return list(eligible(meta))


@frappe.whitelist(methods=["POST"])
def save(doctype: str, previous: list[str] | str, fields: list[str] | str):
    frappe.only_for("System Manager")
    meta = frappe.get_meta(doctype)
    if meta.istable or meta.is_virtual or not frappe.has_permission(doctype, "write"):
        raise frappe.PermissionError

    # Desk sends arrays as JSON form parameters. REST clients can send arrays directly.
    previous, fields = frappe.parse_json(previous), frappe.parse_json(fields)
    if not all(isinstance(values, list) and all(isinstance(name, str) for name in values)
               for values in (previous, fields)):
        frappe.throw(_("Invalid Value"))

    # Serialize even the first edit, when there is no DefaultValue to lock yet.
    frappe.db.get_value("DocType", doctype, "name", for_update=True)
    current = frappe.db.get_value("DefaultValue", {"parent": PARENT, "defkey": doctype},
                                  "defvalue", for_update=True)
    if sorted(previous) != json.loads(current or "[]"):
        frappe.throw(_("Field requirements have changed. Reload the page and try again."))
    if set(fields) - set(previous) - set(eligible(meta)):
        frappe.throw(_("Only editable optional fields can be made required for everyone."))

    names = sorted(set(fields))
    frappe.db.set_default(doctype, json.dumps(names) if names else None, parent=PARENT)
    frappe.flags.vector_field_rules = None
    frappe.publish_realtime("vector_field_rules", {"doctype": doctype, "fields": names}, after_commit=True)
    return names


def validate(doc, method=None):
    if frappe.flags.in_install or frappe.flags.in_migrate or doc.doctype == "DefaultValue":
        return
    names = rules().get(doc.doctype)
    if not names:
        return
    missing = []
    for name in eligible(doc.meta):
        if name not in names:
            continue
        df = doc.meta.get_field(name)
        if method == "before_update_after_submit" and not df.allow_on_submit:
            continue
        value = doc.get(name)
        if df.fieldtype == "Check":
            empty = not cint(value)
        elif df.fieldtype in table_fields:
            empty = not value
        else:
            empty = not cstr(value).strip()
            if df.fieldtype == "Text Editor" or (df.fieldtype == "Code" and df.options == "HTML"):
                empty = not strip_html(cstr(value)).strip() and "<img" not in cstr(value)
        if empty:
            missing.append(_("{0} is required.").format(escape_html(_(df.label, context=doc.doctype))))
    if missing:
        frappe.throw("<br>".join(missing), frappe.MandatoryError, title=_("Missing Fields"))

