"""Commerce intake and review. Sales Orders and reservations remain native ERPNext records."""
import csv
import json
from collections import Counter
from datetime import datetime, timezone

import frappe
import requests
from frappe import _
from frappe.utils import flt, get_datetime, getdate, now_datetime, nowdate

from warehouse_core.automation import AUTOMATIC, OFF, ReviewRequired, commerce_enabled, lock_document, source_key
from warehouse_core.commerce_csv import parse_orders
from warehouse_core import prom

SYNC_ERROR = "Prom.ua order retrieval failed. Check the connection, token, and permissions."
CANCELLED_SOURCE_STATES = {"canceled", "cancelled"}


@frappe.whitelist(methods=["POST"])
def import_orders(channel, content):
    source = lock_document("Commerce Channel", channel)
    source.check_permission("write")
    _check_channel(source)
    if source.provider != "Vector CSV":
        frappe.throw(_("Choose a CSV channel for this import."))
    try:
        orders = parse_orders(content)
    except (ValueError, csv.Error) as error:
        if isinstance(error, ValueError) and error.args:
            frappe.throw(_(error.args[0]).format(*error.args[1:]))
        frappe.throw(_("Read the CSV template and check the file format."))

    return _save_orders(source, orders)


@frappe.whitelist(methods=["POST"])
def fetch_prom_orders(channel):
    source = frappe.get_doc("Commerce Channel", channel)
    return _fetch_prom_orders(source)


def _fetch_prom_orders(source):
    source.check_permission("write")
    _check_channel(source)
    if source.provider != "Prom.ua" or not source.api_token:
        frappe.throw(_("Configure a Prom.ua channel and read-only seller token."))
    try:
        token = source.get_password("api_token")
        state = json.loads(source.sync_state or "{}")
        if source.automatic_sync:
            orders, state = prom.fetch_changes(token, state, getdate(source.sync_start_date),
                                               datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0))
        else:
            orders = prom.fetch_recent(token)
    except (requests.RequestException, ValueError, KeyError, TypeError):
        frappe.throw(_(SYNC_ERROR))
    locked = lock_document("Commerce Channel", source.name)
    locked.check_permission("write")
    _check_channel(locked)
    if locked.modified != source.modified or locked.last_sync_at != source.last_sync_at:
        frappe.throw(_("The channel changed during retrieval. Run the import again."))
    result = _save_orders(locked, orders)
    frappe.db.set_value("Commerce Channel", locked.name, {
        "sync_state": json.dumps(state), "last_sync_at": now_datetime(),
        "last_sync_count": len(orders), "sync_issue": None,
    }, update_modified=False)
    return result


def enqueue_prom_sync():
    if not commerce_enabled():
        return
    channels = frappe.get_all("Commerce Channel", filters={
        "automatic_sync": 1, "provider": "Prom.ua", "mode": ["!=", OFF],
    }, pluck="name")
    for channel in channels:
        frappe.enqueue(sync_prom_channel, channel=channel, queue="long", timeout=180,
                       job_id=f"commerce-prom-{channel}", deduplicate=True)


def sync_prom_channel(channel):
    source = frappe.get_doc("Commerce Channel", channel)
    if not commerce_enabled() or source.provider != "Prom.ua" or not source.automatic_sync or source.mode == OFF:
        return
    user = frappe.session.user
    frappe.db.savepoint("prom_sync")
    try:
        if not frappe.db.get_value("User", source.sync_user, "enabled"):
            frappe.throw(_("Choose an enabled user for scheduled imports."))
        frappe.set_user(source.sync_user)
        return _fetch_prom_orders(source)
    except (frappe.ValidationError, frappe.PermissionError):
        frappe.db.rollback(save_point="prom_sync")
        locked = lock_document("Commerce Channel", channel)
        if locked.modified == source.modified and locked.last_sync_at == source.last_sync_at:
            frappe.db.set_value("Commerce Channel", channel, "sync_issue", SYNC_ERROR, update_modified=False)
    finally:
        frappe.set_user(user)


def _save_orders(source, orders):
    names = []
    for reference, payload in orders.items():
        name = source_key(source.name, reference)
        snapshot = json.dumps(payload, ensure_ascii=False, indent=2)
        cancelled = source.provider == "Prom.ua" and payload.get("source_status") in CANCELLED_SOURCE_STATES
        if frappe.db.get_value("Commerce Order", name, "name", for_update=True):
            order = lock_document("Commerce Order", name)
            if order.source_data == snapshot and not (cancelled and not order.sales_order and order.status != "Source Cancelled"):
                names.append(name)
                continue
        else:
            order = frappe.new_doc("Commerce Order")
            order.update({
                "name": name, "channel": source.name, "company": source.company,
                "warehouse": source.warehouse, "source_reference": reference,
            })
        order.source_data = snapshot
        customer = payload.get("customer")
        order.customer = customer if customer and frappe.db.exists("Customer", customer) else None
        order.status = "Pending"
        order.review_reason = None
        if order.sales_order:
            order.status = "Needs Review"
            order.review_reason = ("The marketplace cancelled this order. Review the linked Sales Order."
                                   if cancelled else "Source order changed after a Sales Order was created.")
        elif cancelled:
            order.status = "Source Cancelled"
            order.review_reason = "The marketplace cancelled this order."
        elif source.provider == "Prom.ua":
            order.status = "Needs Review"
            order.review_reason = "Review the Prom.ua order before preparing a draft."
        if order.is_new():
            order.insert(ignore_permissions=True, set_name=name)
        else:
            order.save(ignore_permissions=True)
        names.append(order.name)
        if source.provider == "Vector CSV" and source.mode == AUTOMATIC and not order.sales_order:
            frappe.enqueue(process_order, name=order.name, automatic=True, enqueue_after_commit=True)
    return {"orders": names}


@frappe.whitelist(methods=["POST"])
def prepare_draft(name, customer=None, delivery_date=None):
    return process_order(name, automatic=False, customer=customer, delivery_date=delivery_date)


@frappe.whitelist(methods=["POST"])
def run_rule(name):
    if not rule_available(name):
        frappe.throw(_("This channel is not in Automatic mode. Prepare a draft for review."))
    return process_order(name, automatic=True)


@frappe.whitelist(methods=["GET"])
def rule_available(name):
    order = frappe.get_doc("Commerce Order", name)
    order.check_permission("read")
    source = frappe.get_doc("Commerce Channel", order.channel)
    source.check_permission("read")
    return commerce_enabled() and source.provider == "Vector CSV" and source.mode == AUTOMATIC


def before_submit(doc, method=None):
    linked = frappe.db.get_value("Commerce Order", {"sales_order": doc.name}, "status", for_update=True)
    if linked in {"Needs Review", "Source Cancelled"}:
        frappe.throw(_("Review the latest source order in Commerce before submitting this Sales Order."))


@frappe.whitelist(methods=["POST"])
def resolve_source_change(name, revision, discard=0):
    frappe.only_for(["Sales Manager", "System Manager"])
    snapshot = frappe.get_doc("Commerce Order", name)
    snapshot.check_permission("read")
    if not snapshot.sales_order:
        frappe.throw(_("The source order changed again. Reload it and review the latest version."))
    sale = lock_document("Sales Order", snapshot.sales_order)
    sale.check_permission("write")
    order = lock_document("Commerce Order", name)
    order.check_permission("read")
    if (not revision or order.sales_order != sale.name or order.status != "Needs Review"
            or get_datetime(revision) != order.modified):
        frappe.throw(_("The source order changed again. Reload it and review the latest version."))
    cancelled = json.loads(order.source_data).get("source_status") in CANCELLED_SOURCE_STATES
    if str(discard) == "1":
        if sale.docstatus != 0:
            frappe.throw(_("Only an unsubmitted commerce draft can be discarded."))
        order.sales_order = None
        order.status = "Source Cancelled" if cancelled else "Pending"
    else:
        if cancelled and sale.docstatus != 2:
            frappe.throw(_("Discard or cancel the Sales Order before resolving a marketplace cancellation."))
        if sale.docstatus == 2:
            order.sales_order = None
        order.status = ("Source Cancelled" if cancelled else
                        {0: "Draft Created", 1: "Order Accepted", 2: "Pending"}[sale.docstatus])
    order.update({"review_reason": None, "processed_by": frappe.session.user})
    order.save(ignore_permissions=True)
    if str(discard) == "1":
        frappe.delete_doc("Sales Order", sale.name)


def process_order(name, automatic, customer=None, delivery_date=None):
    snapshot = frappe.get_doc("Commerce Order", name)
    snapshot.check_permission("read")
    source = lock_document("Commerce Channel", snapshot.channel)
    source.check_permission("read")
    order = lock_document("Commerce Order", name)
    if automatic and (source.provider != "Vector CSV" or source.mode != AUTOMATIC or not commerce_enabled()):
        return {"status": order.status, "sales_order": order.sales_order}
    _check_channel(source)
    if order.sales_order:
        return {"status": order.status, "sales_order": order.sales_order}
    frappe.has_permission("Sales Order", "create", throw=True)
    frappe.db.savepoint("commerce_order")
    try:
        payload = json.loads(order.source_data)
        if source.provider == "Prom.ua":
            if payload.get("source_status") in CANCELLED_SOURCE_STATES | {"draft"}:
                raise ReviewRequired("This marketplace order cannot be prepared in its current status.")
            if not isinstance(customer, str) or not isinstance(delivery_date, str) or not customer or not delivery_date:
                raise ReviewRequired("Select the customer and delivery date for this marketplace order.")
            payload.update({"customer": customer, "delivery_date": delivery_date})
            if not payload["items"]:
                raise ReviewRequired("The marketplace order has no items.")
            try:
                for row in payload["items"]:
                    row["rate"] = prom.amount(row["rate"])
                    row["quantity"] = prom.amount(row["quantity"])
                    if flt(row["quantity"]) <= 0:
                        raise ValueError
            except ValueError:
                raise ReviewRequired("A marketplace quantity or amount requires review.") from None
        sale = _sales_order(source, payload, automatic)
        sale.insert()
        if automatic:
            _check_sale_totals(sale, payload)
            sale.submit()
            _check_sale_totals(sale, payload)
            _verify_reservations(sale)
    except ReviewRequired as error:
        frappe.db.rollback(save_point="commerce_order")
        order.update({"status": "Needs Review", "review_reason": error.args[0]})
    except (frappe.ValidationError, frappe.LinkValidationError, frappe.PermissionError):
        frappe.db.rollback(save_point="commerce_order")
        order.update({
            "status": "Needs Review",
            "review_reason": "ERPNext could not validate the order. Check permissions and order details.",
        })
    else:
        order.update({
            "sales_order": sale.name, "status": "Order Accepted" if automatic else "Draft Created",
            "review_reason": None, "customer": sale.customer,
        })
    order.processed_by = frappe.session.user
    order.save(ignore_permissions=True)
    return {"status": order.status, "sales_order": order.sales_order}


def _check_channel(source):
    if not commerce_enabled() or source.mode == OFF:
        frappe.throw(_("Enable the commerce channel before processing orders."))
    frappe.get_doc("Company", source.company).check_permission("read")
    frappe.get_doc("Warehouse", source.warehouse).check_permission("read")


def _sales_order(source, payload, automatic):
    if not frappe.db.exists("Customer", payload["customer"]):
        raise ReviewRequired("The source customer does not match a Vector customer.")
    frappe.get_doc("Customer", payload["customer"]).check_permission("read")
    currency = frappe.get_cached_value("Company", source.company, "default_currency")
    if getdate(payload["delivery_date"]) < getdate(nowdate()):
        raise ReviewRequired("The source delivery date is in the past.")
    sale = frappe.get_doc({
        "doctype": "Sales Order", "company": source.company, "customer": payload["customer"],
        "delivery_date": payload["delivery_date"], "set_warehouse": source.warehouse,
        "selling_price_list": source.selling_price_list, "currency": currency,
        "conversion_rate": 1, "reserve_stock": int(automatic),
    })
    quantities = Counter()
    for line in payload["items"]:
        code = line["item_code"]
        item = frappe.db.get_value("Item", code, ["disabled", "has_serial_no", "has_batch_no", "is_stock_item", "stock_uom"], as_dict=True)
        if not item or item.disabled:
            raise ReviewRequired("A source item is missing or disabled.")
        frappe.get_doc("Item", code).check_permission("read")
        if automatic and (not item.is_stock_item or item.has_serial_no or item.has_batch_no):
            raise ReviewRequired("This item requires manual order review.")
        row = sale.append("items", {
            "item_code": code, "qty": line["quantity"], "warehouse": source.warehouse,
            "uom": item.stock_uom, "conversion_factor": 1, "reserve_stock": int(automatic),
        })
        if not automatic:
            row.rate = line["rate"]
        quantities[code] += flt(line["quantity"])

    if automatic:
        if not frappe.db.get_single_value("Stock Settings", "enable_stock_reservation"):
            raise ReviewRequired("Enable ERPNext stock reservation for automatic orders.")
        for code, quantity in sorted(quantities.items()):
            available = frappe.db.get_value("Bin", {"item_code": code, "warehouse": source.warehouse},
                                            ["actual_qty", "reserved_stock"], as_dict=True, for_update=True)
            if not available or flt(available.actual_qty - available.reserved_stock, 6) < flt(quantity, 6):
                raise ReviewRequired("There is insufficient available stock to reserve the order.")
    sale.set_missing_values()
    sale.calculate_taxes_and_totals()
    return sale


def _check_sale_totals(sale, payload):
    if len(sale.items) != len(payload["items"]) or any(
        row.item_code != line["item_code"]
        or flt(row.qty, row.precision("qty")) != flt(line["quantity"], row.precision("qty"))
        or flt(row.rate, row.precision("rate")) != flt(line["rate"], row.precision("rate"))
        for row, line in zip(sale.items, payload["items"])
    ):
        raise ReviewRequired("An item, quantity, or price differs from the source order.")
    precision = sale.precision("grand_total")
    if flt(sale.grand_total, precision) != flt(payload["expected_total"], precision):
        raise ReviewRequired("The order total differs from the source total.")


def _verify_reservations(sale):
    rows = frappe.get_all("Stock Reservation Entry", filters={
        "voucher_type": "Sales Order", "voucher_no": sale.name, "docstatus": 1,
    }, fields=["voucher_detail_no", "reserved_qty"])
    quantities = Counter()
    for row in rows:
        quantities[row.voucher_detail_no] += row.reserved_qty
    if any(flt(quantities[row.name], 6) != flt(row.stock_qty, 6) for row in sale.items):
        raise ReviewRequired("ERPNext could not reserve the full order quantity.")
