"""Use the same quantity fields for Desk and server-rendered documents."""
import re

import frappe
from frappe.locale import get_number_format


QUANTITY = re.compile(
    r"(?:^|_)(?:qty|quantity)(?:_|$)(?!allowance$)"
    r"|^(?:available_stock|company_total_stock|current_stock|opening_stock|reserved_stock|"
    r"safety_stock|stock_available|stock_balance|stock_capacity|in_production|(?:warehouse_)?re_?order_level)$",
    re.IGNORECASE,
)


def boot_session(bootinfo):
    bootinfo["vector_quantity_pattern"] = QUANTITY.pattern


def trim_quantity(text, df):
    if not (df.get("vector_quantity") or df.get("convertible") == "qty" or QUANTITY.search(df.get("fieldname") or "")):
        return text
    separator = get_number_format().decimal_separator
    if not separator or separator not in text:
        return text
    whole, fraction = text.split(separator)
    digits = fraction.rstrip("0")
    return whole + separator + digits if digits else whole


# These legacy reports use translated captions or warehouse names as field IDs.
def mark_report_quantities(report_name, columns):
    excluded = {
        "Warehouse wise Item Balance Age and Value": "Age",
        "Batch-Wise Balance History": "Valuation Rate",
        "Itemwise Recommended Reorder Level": "Lead Time Days",
        "Total Stock Summary": None,
        "Item Wise Consumption": None,
        "Batch Item Expiry Status": None,
    }
    trends = {"Sales Order Trends", "Quotation Trends", "Sales Invoice Trends", "Delivery Note Trends",
              "Purchase Order Trends", "Purchase Invoice Trends", "Purchase Receipt Trends"}
    if report_name not in excluded and report_name not in trends:
        return
    skip = excluded.get(report_name)
    for column in columns:
        if column.get("fieldtype") != "Float" or "insert_after_index" in column:
            continue
        if skip and column.get("label") in (skip, frappe._(skip)):
            continue
        column["vector_quantity"] = True
