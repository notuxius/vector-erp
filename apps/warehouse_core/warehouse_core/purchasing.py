"""Buying workspace. Stock and accounting always move through native vouchers."""
from collections import defaultdict

import frappe
from frappe import _
from frappe.utils import cint, flt, getdate, nowdate, now_datetime

from warehouse_core import availability, incoming, order_workflow
from warehouse_core.automation import lock_document

ORDER = "Purchase Order"
MINIMUM = "Stock Minimum"
PAGE_SIZE = 40
ORDER_FIELDS = ["name", "supplier", "supplier_name", "docstatus", "status", "per_received", "per_billed",
                "schedule_date", "custom_deferred", "custom_payment_due", "custom_sent_to_accounts",
                "custom_receipt_issue", "custom_automatic_status", "custom_order_process", "custom_completed_by", "currency", "party_account_currency", "rounded_total", "grand_total",
                "base_rounded_total", "base_grand_total", "owner", "company", "custom_supplier_bill",
                "custom_invoice_number", "custom_payment_details", "payment_terms_template"]
DEMAND_FIELDS = ("reserved_qty", "reserved_qty_for_production", "reserved_qty_for_production_plan",
                 "reserved_qty_for_sub_contract")


def install():
    from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

    fields = [
        dict(fieldname="custom_purchase_section", fieldtype="Section Break"),
        dict(fieldname="custom_purchase_progress", label="Purchase progress", fieldtype="HTML"),
        dict(fieldname="custom_automatic_status", fieldtype="Check", label="Automatic status",
             default="1", allow_on_submit=1, depends_on="eval:doc.__islocal || doc.custom_order_process"),
        dict(fieldname="custom_purchase_column", fieldtype="Column Break"),
        dict(fieldname="custom_supplier_bill", label="Supplier invoice file", fieldtype="Attach",
             depends_on="eval:!doc.__islocal", allow_on_submit=1),
        dict(fieldname="custom_invoice_number", label="Supplier invoice number", fieldtype="Data", allow_on_submit=1),
        dict(fieldname="custom_payment_details", label="Invoice payment details", fieldtype="Small Text", allow_on_submit=1),
        dict(fieldname="custom_payment_due", label="Payment due date", fieldtype="Date", allow_on_submit=1),
        dict(fieldname="custom_deferred", label="Deferred payment", fieldtype="Check", allow_on_submit=1),
        dict(fieldname="custom_sent_to_accounts", label="Sent to accounting", fieldtype="Datetime", read_only=1, allow_on_submit=1),
        dict(fieldname="custom_receipt_issue", label="Receiving discrepancy", fieldtype="Small Text", read_only=1, hidden=1),
        dict(fieldname="custom_inbound_waybills", label="Incoming Nova Poshta waybills", fieldtype="Table",
             options="Incoming Waybill", allow_on_submit=1),
    ]
    previous = "supplier_warehouse"
    for field in fields:
        field.update(insert_after=previous, no_copy=1, print_hide=1)
        previous = field["fieldname"]
    create_custom_fields({ORDER: fields, "Item": [
        dict(fieldname="custom_stock_minimums_section", fieldtype="Section Break", label="Stock minimums",
             insert_after="last_purchase_rate", print_hide=1),
        dict(fieldname="custom_stock_minimums", fieldtype="HTML", label="Stock minimums",
             insert_after="custom_stock_minimums_section", print_hide=1),
    ], "Purchase Receipt": [
        dict(fieldname="custom_inbound_waybill", label="Incoming Nova Poshta waybill", fieldtype="Data",
             insert_after="supplier_delivery_note", depends_on="eval:!doc.is_return", no_copy=1),
        dict(fieldname="custom_inbound_partial", label="More goods expected under this waybill", fieldtype="Check",
             insert_after="custom_inbound_waybill", depends_on="eval:!doc.is_return && doc.custom_inbound_waybill",
             no_copy=1, print_hide=1),
        dict(fieldname="custom_inbound_order", label="Purchase Order", fieldtype="Data", hidden=1,
             read_only=1, no_copy=1, print_hide=1, search_index=1, insert_after="custom_inbound_partial"),
    ], "Payment Entry": [
        dict(fieldname="custom_supplier_proof_queued", fieldtype="Datetime", label="Payment confirmation queued",
             insert_after="reference_date", read_only=1, no_copy=1, print_hide=1,
             depends_on="eval:doc.custom_supplier_proof_queued")
    ]})


def accounting_access():
    # The standard Accounts User can post payments, but lacks read access to
    # purchase orders. Install once, respecting existing site permission rules.
    from frappe.permissions import add_permission

    if not any(d.role == "Accounts User" for d in frappe.get_meta(ORDER).permissions):
        add_permission(ORDER, "Accounts User", ptype="read")


def _private_bill(doc):
    return (doc.custom_supplier_bill and doc.custom_supplier_bill.startswith("/private/files/")
            and frappe.db.exists("File", {"file_url": doc.custom_supplier_bill, "is_private": 1,
                                         "attached_to_doctype": ORDER, "attached_to_name": doc.name}))


def check_upload(doc, method=None):
    if (doc.attached_to_doctype == ORDER and doc.attached_to_field == "custom_supplier_bill"
            and (not doc.is_private or doc.is_remote_file)):
        frappe.throw(_("Attach a private supplier invoice to this order."))


def validate_order(doc, method=None):
    previous = doc.get_doc_before_save()
    incoming.validate_waybills(doc, previous)
    if doc.is_new() and doc.get("custom_automatic_status") is None:
        doc.custom_automatic_status = 1
    if previous and cint(previous.custom_automatic_status) != cint(doc.custom_automatic_status):
        doc.custom_completed_by = None
    for field in ("custom_sent_to_accounts", "custom_receipt_issue"):
        if str(doc.get(field) or "") != str((previous and previous.get(field)) or ""):
            frappe.throw(_("Use the purchasing actions to update this order."))
    if doc.custom_supplier_bill and not _private_bill(doc):
        frappe.throw(_("Attach a private supplier invoice to this order."))
    if doc.custom_deferred and not doc.custom_payment_due:
        frappe.throw(_("Set a payment due date for deferred payment."))
    if previous and previous.custom_sent_to_accounts and (
            previous.custom_supplier_bill != doc.custom_supplier_bill or
            previous.custom_invoice_number != doc.custom_invoice_number or
            previous.custom_payment_details != doc.custom_payment_details or
            (previous.docstatus == 0 and (previous.supplier != doc.supplier or previous.currency != doc.currency
             or previous.grand_total != doc.grand_total))):
        doc.custom_sent_to_accounts = None
        doc.custom_completed_by = None


def _order(name, lock=False):
    if not isinstance(name, str) or not name or len(name) > 140:
        frappe.throw(_("Select a purchase order."))
    doc = lock_document(ORDER, name) if lock else frappe.get_doc(ORDER, name)
    doc.check_permission("read")
    return doc


@frappe.whitelist(methods=["POST"])
def send_to_accounts(order):
    doc = _order(order, lock=True)
    doc.check_permission("write")
    if doc.custom_order_process:
        order_workflow.require_role(order_workflow.BUYERS)
    if doc.docstatus == 2 or doc.status in ("Closed", "On Hold"):
        frappe.throw(_("Select an active purchase order."))
    if not _private_bill(doc):
        frappe.throw(_("Attach a private supplier invoice to this order."))
    if not doc.custom_sent_to_accounts:
        doc.db_set("custom_sent_to_accounts", now_datetime())
        doc.add_comment("Comment", _("Supplier invoice sent to accounting."))
        from warehouse_core.invoice_alerts import queue_alerts
        queue_alerts(doc)


@frappe.whitelist(methods=["POST"])
def record_issue(order, note, resolve=0):
    doc = _order(order, lock=True)
    if not (frappe.has_permission("Purchase Receipt", "create") or doc.has_permission("write")):
        raise frappe.PermissionError
    if doc.docstatus != 1 or bool(cint(resolve)) != bool(doc.custom_receipt_issue):
        frappe.throw(_("Refresh the order and check the current discrepancy."))
    if not isinstance(note, str) or not 0 < len(note.strip()) <= 500:
        frappe.throw(_("Enter a description of up to 500 characters."))
    note = note.strip()
    doc.db_set({"custom_receipt_issue": None if cint(resolve) else note, "custom_completed_by": None})
    action = _("Discrepancy resolved") if cint(resolve) else _("Receiving discrepancy")
    doc.add_comment("Comment", f"{action} — {frappe.utils.escape_html(note)}")


def _filters(values, allowed):
    values = frappe.parse_json(values or {})
    if (not isinstance(values, dict) or set(values) - set(allowed)
            or any(not isinstance(v, str) or len(v) > 140 for v in values.values())):
        frappe.throw(_("Check your purchasing filters."))
    return frappe._dict({key: values.get(key, "").strip() for key in allowed})


def _search(text, fields):
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") if text else ""
    pattern = "%" + escaped + "%"
    return [[key, "like", pattern] for key in fields] if text else None


def _list(doctype, fields, filters=None, **kwargs):
    return frappe.get_list(doctype, fields=fields, filters=filters or {}, limit_page_length=0, **kwargs)


def _commitments(stock):
    # The ERP's open demand already includes the quantities physically reserved
    # for those orders. Never deduct the same reservation twice.
    demand = sum(max(0, availability.qty(stock.get(field))) for field in DEMAND_FIELDS)
    return max(demand, availability.qty(stock.reserved_stock))


def _targets(scope):
    # Also fetch positive balances for items with a deficit at another warehouse.
    limits = {"warehouse": ["in", [*scope, ""]]}
    minima = _list(MINIMUM, ["name", "item_code", "warehouse", "minimum_scope", "minimum_qty",
                             "manual_target", "recommended_qty"], limits)
    places = {"warehouse": ["in", scope]}
    demand = [[field, ">", 0] for field in (*DEMAND_FIELDS, "reserved_stock")]
    demand.append(["actual_qty", "<", 0])
    codes = {m.item_code for m in minima}
    codes.update(b.item_code for b in _list("Bin", ["item_code"], places, or_filters=demand))
    if not codes:
        return {}, {}
    places["item_code"] = limits["item_code"] = ["in", list(codes)]
    check = frappe.get_hooks("has_permission", {}).get("Bin")
    bins = {(b.item_code, b.warehouse): b for b in _list("Bin", availability.BIN_FIELDS, places)
            if not check or availability.readable("Bin", b)}
    rules = {(m.item_code, m.warehouse): m for m in minima}
    # A hidden minimum or balance cannot be treated as a zero in a total.
    for dt, filters, visible in (("Bin", places, bins), (MINIMUM, limits, rules)):
        for row in frappe.get_all(dt, filters=filters, fields=["item_code", "warehouse"]):
            if (row.item_code, row.warehouse) not in visible:
                codes.discard(row.item_code)
    targets = {code: {} for code in sorted(codes)}
    for (code, place), rule in rules.items():
        if code in targets:
            targets[code][place] = rule
    return targets, bins


def _levels(rule):
    if not rule:
        return 0, 0
    minimum = rule.minimum_qty
    return minimum, rule.recommended_qty if rule.manual_target else 2 * minimum


def _balance(code, places, rules, bins, incoming, aggregate):
    shared = rules.get("")
    combined = shared and shared.minimum_scope == "Total across warehouses"
    minimum, target = _levels(shared) if combined and aggregate else (0, 0)
    actual = committed = expected = 0
    candidates = []
    for place in places:
        rule = None if combined else rules.get(place) or shared
        low, high = _levels(rule)
        minimum += low
        target += high
        stock = bins.get((code, place), frappe._dict())
        on_hand = availability.qty(stock.actual_qty)
        reserved = _commitments(stock)
        arriving = incoming[code, place]
        actual += on_hand
        committed += reserved
        expected += arriving
        # Propose the warehouse with the largest projected shortfall for a combined draft.
        candidates.append((flt(on_hand - reserved) + arriving - high, place))
    place = min(candidates)[1]
    rule = (shared if aggregate else None) if combined else rules.get(place) or shared
    if not rule and not combined:
        rule = next((rules[w] for w in places if w in rules), None)
    free = flt(actual - committed, 9)
    if not rule and free >= 0:
        return
    # Incoming goods can cover the only negative bin. The proposed destination
    # may then be an empty warehouse without a Bin of its own.
    key = rule.name if rule else "bin:" + next(bins[code, w].name for w in places if (code, w) in bins)
    if aggregate:
        key = "total:" + key + ":" + place
    elif rule and not rule.warehouse:
        key = "shared:" + key + ":" + place
    return dict(name=key, warehouse=place, aggregate=aggregate, actual=float(actual), reserved=float(committed),
                free=free, incoming=flt(expected, 9), minimum=flt(minimum, 9), recommended=flt(target, 9),
                implicit=not rule,
                need=max(0, flt(target - free - expected, 9)) if free < minimum else 0)


def _stock(filters, selected=None):
    frappe.has_permission(MINIMUM, "read", throw=True)
    frappe.has_permission("Supplier", "read", throw=True)
    _company, places = availability.scopes({"company": "", "warehouse": ""})
    warehouses = {w.name: w for w in places}
    suppliers = {s.name: s for s in _list("Supplier", ["name", "country", "supplier_group"], {"disabled": 0})}
    item_groups = _list("Item Group", ["name"], order_by="name asc")
    options = dict(warehouse=sorted(warehouses), supplier=sorted(suppliers),
                   supplier_group=sorted({s.supplier_group for s in suppliers.values() if s.supplier_group}),
                   country=sorted({s.country for s in suppliers.values() if s.country}),
                   item_group=[g.name for g in item_groups])
    for key, choices in options.items():
        if filters.get(key) and filters[key] not in choices:
            frappe.throw(_("Check your purchasing filters."))

    scope = [filters.warehouse] if filters.warehouse else list(warehouses)
    minima, bins = _targets(scope) if scope else ({}, {})
    if not minima:
        return [], options
    criteria = {"name": ["in", list(minima)], "is_purchase_item": 1,
                "disabled": 0, "is_stock_item": 1, "has_variants": 0}
    if filters.item_group:
        criteria["item_group"] = filters.item_group
    items = {row.name: row for row in _list("Item", availability.ITEM_FIELDS, criteria,
             or_filters=_search(filters.query, ("name", "item_name")))}
    if not items:
        return [], options
    links = defaultdict(set)
    for row in _list("Item", ["name", "supplier_items.supplier as vendor"], {"name": ["in", list(items)]}):
        if row.vendor in suppliers:
            links[row.name].add(row.vendor)
    for row in _list("Item", ["name", "item_defaults.default_supplier as vendor", "item_defaults.company as owner_company"],
                     {"name": ["in", list(items)]}):
        if row.vendor in suppliers:
            links[row.name, row.owner_company].add(row.vendor)

    drafts = defaultdict(list)
    for line in _list(ORDER, ["name", "owner", "items.item_code as item", "items.warehouse as place",
            "items.stock_qty as amount", "items.name as line"], {"docstatus": 0,
            "items.item_code": ["in", list(items)], "items.warehouse": ["in", scope],
            "items.delivered_by_supplier": 0}):
        if frappe.session.user == "Administrator" or availability.readable(ORDER, line):
            drafts[line.item, line.place].append(dict(order=line.name, buyer=line.owner, qty=line.amount))

    # Bin.ordered_qty also includes subcontracting and can include held orders.
    incoming_qty = defaultdict(float)
    for line in _list(ORDER, ["name", "items.name as detail", "items.item_code as item",
            "items.warehouse as warehouse", "items.qty as qty", "items.received_qty as received",
            "items.conversion_factor as factor"], {
                "docstatus": 1, "status": ["not in", ["Closed", "On Hold", "Completed", "Delivered"]],
                "items.item_code": ["in", list(items)], "items.warehouse": ["in", scope],
                "items.delivered_by_supplier": 0}):
        incoming_qty[line.item, line.warehouse] += max(0, flt(line.qty) - flt(line.received)) * flt(line.factor)
    aggregate = not filters.warehouse if not selected else all(k.startswith("total:") for k in selected)
    groups = defaultdict(list)
    for place in scope:
        groups[warehouses[place].company, "" if aggregate else place].append(place)
    rows = []
    for code, rules in minima.items():
        if code not in items:
            continue
        for (company, _group_place), places in groups.items():
            vendors = sorted(s for s in links[code] | links[code, company]
                             if (not filters.supplier or filters.supplier == s)
                             and (not filters.supplier_group or filters.supplier_group == suppliers[s].supplier_group)
                             and (not filters.country or filters.country == suppliers[s].country))
            if not vendors and (filters.supplier or filters.supplier_group or filters.country):
                continue
            row = _balance(code, places, rules, bins, incoming_qty, aggregate)
            if not row or (selected and row["name"] not in selected):
                continue
            actual, free = row["actual"], row["free"]
            if ((filters.stock == "zero" and actual != 0) or (filters.stock == "positive" and actual <= 0)
                    or (filters.available == "zero" and free != 0)
                    or (filters.available == "negative" and free >= 0)
                    or (filters.available == "below" and free >= row["minimum"])):
                continue
            rows.append(dict(**row, item_code=code, item_name=items[code].item_name,
                             company=company, uom=items[code].stock_uom, suppliers=vendors,
                             drafts=[d for w in places for d in drafts[code, w]]))
    return rows, options


@frappe.whitelist(methods=["GET"])
def replenishment(filters=None, start=0):
    filters = _filters(filters, ("warehouse", "supplier", "supplier_group", "country", "item_group", "query", "stock", "available"))
    if filters.stock not in ("", "zero", "positive") or filters.available not in ("", "below", "zero", "negative"):
        frappe.throw(_("Check your purchasing filters."))
    rows, options = _stock(filters)
    start = max(0, cint(start))
    return dict(rows=rows[start:start + PAGE_SIZE], total=len(rows), options=options,
                below=sum(r["free"] < r["minimum"] for r in rows), needed=sum(r["need"] > 0 for r in rows))


@frappe.whitelist(methods=["POST"])
def prepare_order(supplier, selections, delivery, reviewed_drafts=None):
    frappe.has_permission(ORDER, "create", throw=True)
    selections = frappe.parse_json(selections)
    if (not isinstance(supplier, str) or not isinstance(selections, dict) or not 1 <= len(selections) <= 200
            or not all(isinstance(k, str) and isinstance(v, (float, int)) for k, v in selections.items())):
        frappe.throw(_("Select items for one supplier and company."))
    vendor = frappe.get_doc("Supplier", supplier)
    vendor.check_permission("read")
    if vendor.disabled or not delivery or getdate(delivery) < getdate():
        frappe.throw(_("Choose an active supplier and a delivery date from today onwards."))
    rows, _options = _stock(frappe._dict(), list(selections))
    if (len(rows) != len(selections) or len({r["company"] for r in rows}) != 1
            or any(r["need"] <= 0 or r["need"] != selections.get(r["name"]) for r in rows)):
        frappe.throw(_("Needs changed or span multiple companies. Refresh and select the items again."))
    existing = {d["order"] for r in rows for d in r["drafts"]}
    reviewed = frappe.parse_json(reviewed_drafts or [])
    if not isinstance(reviewed, list) or any(not isinstance(v, str) for v in reviewed) or existing.difference(reviewed):
        frappe.throw(_("Another draft exists. Refresh and review orders in progress."))
    order = frappe.new_doc(ORDER)
    order.update(dict(company=rows[0]["company"], supplier=vendor.name, transaction_date=nowdate(),
                      schedule_date=delivery))
    for row in rows:
        order.append("items", dict(item_code=row["item_code"], qty=row["need"], uom=row["uom"],
                                   warehouse=row["warehouse"], schedule_date=delivery, conversion_factor=1))
    order.run_method("set_missing_values")
    order.run_method("calculate_taxes_and_totals")
    order.check_permission("create")
    return order


def order_total(doc):
    if not doc.party_account_currency or doc.party_account_currency == doc.currency:
        return doc.rounded_total or doc.grand_total
    return doc.base_rounded_total or doc.base_grand_total


def _payments(names, sales=False):
    """Summarize actual allocations once, even when an advance moves to an invoice.

    Only categorical progress is shared on readable orders. Voucher IDs and
    balances stay behind the separate accounting permission checks below.
    """
    paid = defaultdict(float)
    review = set()
    unpaid = defaultdict(list)
    invoiced = set()
    outstanding = defaultdict(float)
    invoice_due = {}
    order_type, invoice_type, link, account, paid_flag, party, direction = (
        ("Sales Order", "Sales Invoice", "sales_order", "debit_to", "is_pos", "Customer", "Receive")
        if sales else (ORDER, "Purchase Invoice", "purchase_order", "credit_to", "is_paid", "Supplier", "Pay"))
    references = {(order_type, name): name for name in names}
    invoices = frappe.get_all(invoice_type + " Item", filters={"docstatus": 1, link: ["in", names]},
                              pluck="parent", distinct=True)
    if invoices:
        linked = defaultdict(set)
        for row in frappe.get_all(invoice_type + " Item", filters={"parent": ["in", invoices]},
                                  fields=["parent", link]):
            linked[row.parent].add(row.get(link))
        for inv in frappe.get_all(invoice_type, filters={"docstatus": 1, "name": ["in", invoices]},
                fields=["name", "is_return", paid_flag, "paid_amount", "base_paid_amount", "outstanding_amount",
                        "currency", account, "due_date"], order_by="due_date asc"):
            orders = linked[inv.name]
            invoiced.update(orders)
            if len(orders) != 1 or inv.is_return or inv.outstanding_amount < 0:
                review.update(orders)
                continue
            order = next(iter(orders))
            references[invoice_type, inv.name] = order
            if inv.outstanding_amount > 0:
                unpaid[order].append(inv.name)
                if inv.due_date:
                    invoice_due.setdefault(order, inv.due_date)
                outstanding[order] += flt(inv.outstanding_amount)
            if inv.get(paid_flag):
                currency = frappe.get_cached_value("Account", inv.get(account), "account_currency")
                paid[order] += flt(inv.paid_amount if currency == inv.currency else inv.base_paid_amount)

    # Native reconciliation replaces a reference or splits it. Never add
    # advance_paid on top of these same submitted Payment Entry allocations.
    refs = frappe.get_all("Payment Entry Reference", filters={"docstatus": 1,
        "reference_doctype": ["in", [order_type, invoice_type]], "reference_name": ["in", names + invoices]},
        fields=["parent", "reference_doctype", "reference_name", "allocated_amount"])
    if refs:
        payments = {p.name: p for p in frappe.get_all("Payment Entry",
            filters={"docstatus": 1, "name": ["in", list({r.parent for r in refs})]},
            fields=["name", "payment_type", "party_type"])}
        for ref in refs:
            order = references.get((ref.reference_doctype, ref.reference_name))
            entry = payments.get(ref.parent)
            if order and entry and entry.party_type == party:
                paid[order] += flt(ref.allocated_amount) * (1 if entry.payment_type == direction else -1)
    return paid, review, unpaid, invoiced, outstanding, invoice_due


def _progress(orders):
    if not orders:
        return []
    names = [doc.name for doc in orders]
    paid, review, unpaid, invoiced, outstanding, invoice_due = _payments(names)
    parcels = incoming.shipments(names)
    pending = defaultdict(list)
    for line in frappe.get_all("Purchase Order Item", filters={"parent": ["in", names]},
            fields=["name", "parent", "item_code", "item_name", "qty", "received_qty", "uom", "warehouse", "schedule_date", "returned_qty", "delivered_by_supplier"],
            order_by="schedule_date asc, idx asc"):
        if line.returned_qty:
            review.add(line.parent)
        remaining = flt(line.qty - line.received_qty, 9)
        if remaining > 0 and not line.delivered_by_supplier:
            pending[line.parent].append(dict(line=line.name, item=line.item_code, title=line.item_name, qty=remaining, uom=line.uom,
                                              warehouse=line.warehouse, due=line.schedule_date))
    today = getdate()
    result = []
    warehouse = bool(order_workflow.WAREHOUSE.intersection(frappe.get_roles()))
    for doc in orders:
        name = doc.name
        pending_lines = pending[name]
        received = not pending_lines and doc.per_received >= 100
        receipt = "received" if received else "partial" if doc.per_received else "waiting"
        open_parcel = any(p["state"] != "received" for p in parcels[name])
        if doc.custom_receipt_issue or (open_parcel and not pending_lines):
            receipt = "issue"
        party_currency = doc.party_account_currency or doc.currency
        total = order_total(doc)
        amount = flt(paid[name], 6)
        payment = "deferred" if doc.custom_deferred else "waiting"
        if amount > 0:
            payment = "paid" if amount >= flt(total, 6) and not unpaid[name] else "partial"
        if (name in review or (name in invoiced and doc.per_billed >= 100 and not unpaid[name] and payment != "paid")
                or flt(amount + outstanding[name] - total, 6) > 0 or amount < 0):
            payment = "review"
        accounting = ("posted" if name in invoiced and doc.per_billed >= 100 else
                      "billing" if name in invoiced or doc.custom_supplier_bill else "documents")
        managed = bool(doc.custom_order_process)
        cleared = not managed or doc.custom_deferred or (doc.custom_sent_to_accounts and payment == "paid")
        eligible = receipt == "received" and payment == "paid"
        done = eligible and ((cint(doc.custom_automatic_status) or doc.custom_completed_by) if managed else accounting == "posted")
        state = ("cancelled" if doc.docstatus == 2 else "draft" if not doc.docstatus else
                 "closed" if doc.status == "Closed" else "hold" if doc.status == "On Hold" else
                 "done" if done else "open")
        delivery = pending_lines[0]["due"] if pending_lines else doc.schedule_date
        awaiting_completion = bool(state == "open" and managed and eligible)
        receiving = state == "open" and bool(pending_lines or receipt == "issue" or awaiting_completion)
        due = doc.custom_payment_due or invoice_due.get(name)
        result.append(dict(name=name, supplier=doc.supplier_name or doc.supplier, state=state,
            payment=payment, receipt=receipt, accounting=accounting, due=due, delivery=delivery,
            _balance=max(0, flt(total-amount, 6)), _currency=party_currency,
            shipments=parcels[name],
            late=bool(receiving and pending_lines and delivery and getdate(delivery) < today),
            overdue=bool(payment != "paid" and due and getdate(due) < today),
            pending=pending_lines, sent=bool(doc.custom_sent_to_accounts),
            can_complete=warehouse and awaiting_completion, awaiting_completion=awaiting_completion,
            awaiting_payment=bool(managed and not cleared and state == "open"),
            receiving=receiving, can_receive=bool(receiving and cleared and pending_lines and (not parcels[name] or open_parcel)
                and frappe.has_permission("Purchase Receipt", "create")),
            _invoiced=name in invoiced, _unpaid=unpaid[name]))
    return result


def needs_accounting(doc):
    # The file handoff is optional for a submitted liability. Keep unsent drafts out.
    return bool(doc.custom_sent_to_accounts or (doc.docstatus == 1 and (
        doc.custom_deferred or doc.per_received or doc.per_billed)))


def _public(row):
    return {key: value for key, value in row.items() if not key.startswith("_")}


@frappe.whitelist(methods=["GET"])
def progress(order):
    doc = _order(order)
    row = _progress([doc])[0]
    result = _public(row)
    if frappe.has_permission("Payment Entry", "read"):
        result.update(_account_details(doc, row))
    if result.get("can_pay"):
        if row["_unpaid"]:
            result["invoice"] = row["_unpaid"][0]
        else:
            result["advance"] = True
    return result


@frappe.whitelist(methods=["GET"])
def orders(view="orders", query="", status="", start=0):
    if view not in ("orders", "receipts", "payments") or not isinstance(query, str) or len(query) > 140:
        frappe.throw(_("Check your purchasing filters."))
    if view == "payments":
        frappe.has_permission("Payment Entry", "read", throw=True)
    criteria = {}
    if view == "receipts":
        criteria = {"docstatus": 1, "status": ["not in", ["Closed", "On Hold"]]}
    if view == "payments":
        criteria = {"docstatus": ["<", 2], "status": ["!=", "Closed"]}
    docs = _list(ORDER, ORDER_FIELDS, criteria, or_filters=_search(query.strip(), ("name", "supplier", "supplier_name")),
                 order_by="modified desc, name asc")
    if view == "payments":
        docs = [doc for doc in docs if needs_accounting(doc)]
    rows = []
    for offset in range(0, len(docs), 200):
        batch = docs[offset:offset + 200]
        # List permissions alone may omit restrictions on child warehouses.
        if frappe.session.user != "Administrator":
            batch = [doc for doc in batch if availability.readable(ORDER, doc)]
        rows.extend(_progress(batch))
    if view == "receipts":
        rows = [r for r in rows if r["receiving"]]
        rows.sort(key=lambda r: (not r["late"], str(r["delivery"] or "9999")))
    elif view == "payments":
        rows = [r for r in rows if r["payment"] != "paid"
                or (r["receipt"] == "received" and r["accounting"] != "posted")]
        rows.sort(key=lambda r: str(r["due"] or "9999"))
    states = {r["name"]: {r[{"payments": "payment", "receipts": "receipt"}.get(view, "state")],
              "billing" if r["accounting"] != "posted" and r["receipt"] == "received" else "",
              "late" if r["late"] else "", "overdue" if r["overdue"] else ""} for r in rows}
    counts = {key: sum(key in values for values in states.values()) for key in (
        "open", "late", "issue", "partial", "overdue", "deferred", "done")}
    if status:
        rows = [r for r in rows if status in states[r["name"]]]
    start = max(0, cint(start))
    page = rows[start:start + PAGE_SIZE]
    if view == "payments":
        by_name = {d.name: d for d in docs}
        for row in page:
            row.update(_account_details(by_name[row["name"]], row))
    return dict(rows=[_public(r) for r in page], total=len(rows), counts=counts)

def _account_details(doc, row):
    number = (doc.custom_invoice_number or "").strip()
    file = doc.custom_supplier_bill if _private_bill(doc) else None
    other = {"company": doc.company, "supplier": doc.supplier, "name": ["!=", doc.name], "docstatus": ["<", 2]}
    duplicate = bool(number and frappe.db.exists(ORDER, {**other, "custom_invoice_number": number}))
    if file:
        digest = frappe.db.get_value("File", {"file_url": file, "attached_to_name": doc.name}, "content_hash")
        if digest:
            matches = frappe.get_all("File", filters={"content_hash": digest, "attached_to_doctype": ORDER,
                "is_private": 1}, pluck="file_url")
            duplicate |= bool(frappe.db.exists(ORDER, {**other, "custom_supplier_bill": ["in", matches]}))
    if number:
        for inv in frappe.get_all("Purchase Invoice", filters={"company": doc.company, "supplier": doc.supplier,
                "bill_no": number, "docstatus": ["<", 2]}, pluck="name"):
            if not frappe.db.exists("Purchase Invoice Item", {"parent": inv, "purchase_order": doc.name}):
                duplicate = True
    can_pay = (row["state"] == "open" and (not doc.custom_order_process or doc.custom_deferred or row["sent"])
               and row["payment"] not in ("review", "paid")
               and frappe.has_permission("Payment Entry", "create"))
    if row["_unpaid"]:
        can_pay = can_pay and frappe.has_permission("Purchase Invoice", "read", doc=row["_unpaid"][0])
    else:
        can_pay = can_pay and not row["_invoiced"] and not doc.per_billed
    return dict(buyer=doc.owner, total=doc.rounded_total or doc.grand_total, currency=doc.currency,
        balance=row["_balance"], balance_currency=row["_currency"], terms=doc.payment_terms_template,
        deferred=doc.custom_deferred, details=doc.custom_payment_details, bill=file, number=number,
        duplicate=duplicate, can_pay=bool(can_pay), can_bill=bool(row["state"] in ("open", "done") and row["receipt"] == "received"
            and row["accounting"] != "posted" and frappe.has_permission("Purchase Invoice", "create")))


@frappe.whitelist(methods=["GET"])
def suppliers(item: str, company: str):
    """Use the buyer's visible orders and actual delivery dates, in stock units."""
    from statistics import median
    from frappe.utils import date_diff

    frappe.has_permission(ORDER, "create", throw=True)
    doc = frappe.get_doc("Item", item)
    doc.check_permission("read")
    frappe.get_doc("Company", company).check_permission("read")
    preferred = next((r.default_supplier for r in doc.item_defaults if r.company == company), None)
    vendors = {r.supplier for r in doc.supplier_items}
    if preferred:
        vendors.add(preferred)
    history, dates = {}, {}
    for line in _list(ORDER, ["name", "supplier", "currency", "transaction_date", "items.name as detail",
            "items.rate as price", "items.conversion_factor as factor"], {"company": company, "docstatus": 1,
            "items.item_code": item}, order_by="transaction_date desc, creation desc"):
        if not availability.readable(ORDER, line):
            continue
        vendors.add(line.supplier)
        dates[line.name] = (line.supplier, line.transaction_date)
        history.setdefault(line.supplier, dict(date=line.transaction_date, price=line.price/(line.factor or 1),
                                                currency=line.currency, order=line.name))
    days = defaultdict(list)
    if dates and frappe.has_permission("Purchase Receipt", "read"):
        first = {}
        for r in _list("Purchase Receipt", ["name", "posting_date", "items.purchase_order as po"],
                {"docstatus": 1, "is_return": 0, "items.item_code": item,
                 "items.purchase_order": ["in", list(dates)]}, order_by="posting_date asc"):
            if r.po not in first and availability.readable("Purchase Receipt", r):
                first[r.po] = r.posting_date
        for order, date in first.items():
            vendor, ordered = dates[order]
            days[vendor].append(date_diff(date, ordered))
    result = []
    for s in _list("Supplier", ["name", "supplier_name", "country", "supplier_primary_contact",
            "email_id", "mobile_no"], {"disabled": 0, "name": ["in", list(vendors)]}) if vendors else []:
        if not availability.readable("Supplier", s):
            continue
        contact = s.supplier_primary_contact
        if contact and frappe.has_permission("Contact", "read", doc=contact):
            person = frappe.get_doc("Contact", contact)
            s.email_id = person.email_id or s.email_id
            s.mobile_no = person.mobile_no or person.phone or s.mobile_no
        result.append(dict(name=s.name, title=s.supplier_name, country=s.country, email=s.email_id,
            phone=s.mobile_no, preferred=s.name == preferred, last=history.get(s.name),
            days=median(days[s.name]) if days[s.name] else None))
    return sorted(result, key=lambda s: (not s["preferred"], s["title"]))


@frappe.whitelist(methods=["GET"])
def stock_history(item: str, warehouse: str):
    """Optional estimate. Never overwrite the user's target or reveal restricted vouchers."""
    from math import ceil
    from statistics import median
    from frappe.utils import add_days, date_diff

    for dt in (MINIMUM, "Stock Ledger Entry", ORDER, "Purchase Receipt"):
        frappe.has_permission(dt, "read", throw=True)
    frappe.get_doc("Item", item).check_permission("read")
    _company, places = availability.scopes({"company": "", "warehouse": warehouse})
    if warehouse not in {place.name for place in places}:
        frappe.throw(_("Choose an active receiving warehouse."))
    today = nowdate()
    ledger = _list("Stock Ledger Entry", ["name", "actual_qty"], {
        "item_code": item, "warehouse": warehouse, "is_cancelled": 0,
        "posting_date": ["between", [add_days(today, -89), today]],
        "voucher_type": ["in", ["Sales Invoice", "Delivery Note", "POS Invoice"]]})
    used = -sum(flt(line.actual_qty) for line in ledger)
    if used <= 0:
        return
    first = {}
    for row in _list("Purchase Receipt", ["name", "posting_date", "items.purchase_order as po"],
            {"docstatus": 1, "is_return": 0, "items.item_code": item, "items.warehouse": warehouse,
             "posting_date": ["<=", today]}, order_by="posting_date asc"):
        if row.po and row.po not in first and availability.readable("Purchase Receipt", row):
            first[row.po] = row.posting_date
    if not first:
        return
    lead = [date_diff(first[row.name], row.transaction_date) for row in _list(ORDER,
            ["name", "transaction_date"], {"name": ["in", list(first)], "docstatus": 1})
            if availability.readable(ORDER, row) and getdate(row.transaction_date) <= getdate(first[row.name])]
    if lead:
        days = median(lead)
        return dict(used=flt(used, 9), days=days, buffer=ceil(used * days / 90))
