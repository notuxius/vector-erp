"""Small shared primitives for rules that create native ERP documents."""
from hashlib import sha256

import frappe
from frappe.utils import cint

OFF = "Off"
SUGGEST = "Suggest"
AUTOMATIC = "Automatic"


def commerce_enabled():
    return bool(cint(frappe.db.get_single_value("Automation Settings", "enable_commerce")))


def material_planning_enabled():
    return (frappe.db.get_single_value("Automation Settings", "material_planning") or SUGGEST) == SUGGEST


def payment_checks_enabled():
    return bool(cint(frappe.db.get_single_value("Automation Settings", "enable_payment_checks")))


def cod_enabled():
    return bool(cint(frappe.db.get_single_value("Automation Settings", "enable_cod_reconciliation")))


def returns_enabled():
    return bool(cint(frappe.db.get_single_value("Automation Settings", "enable_return_intake")))


def boot_session(bootinfo):
    bootinfo.vector_material_planning = material_planning_enabled()
    bootinfo.vector_commerce_enabled = commerce_enabled()
    bootinfo.vector_payment_checks = payment_checks_enabled()
    bootinfo.vector_cod_enabled = cod_enabled()
    bootinfo.vector_returns_enabled = returns_enabled()


class ReviewRequired(Exception):
    """A business exception an operator can resolve and retry."""


def source_key(source, reference):
    return sha256(f"{source}\0{reference}".encode()).hexdigest()


def lock_document(doctype, name):
    return frappe.get_doc(doctype, name, for_update=True)
