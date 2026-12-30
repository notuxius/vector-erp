"""Issue components against work orders and standalone production requests."""
from collections import defaultdict
from html import unescape

import frappe
from frappe import _
from frappe.utils import flt
from erpnext.stock.doctype.material_request.material_request import make_stock_entry

from warehouse_core.stock_access import WAREHOUSE

PURPOSE = "Material Transfer for Manufacture"


def _access():
    if not WAREHOUSE.intersection(frappe.get_roles()):
        frappe.throw(_("Not permitted"), frappe.PermissionError)
    for action in ("create", "submit"):
        frappe.has_permission("Stock Entry", action, throw=True)


def open_for_transfers(work):
    return (work and work.docstatus == 1 and work.status not in ("Stopped", "Closed", "Completed", "Cancelled")
            and not work.skip_transfer and work.transfer_material_against != "Job Card"
            and not work.track_semi_finished_goods)


def source_stock(source, codes, *, with_reservations=False):
    """Read physical balances in stock units for one warehouse, retaining unknowns."""
    if not frappe.has_permission("Item", "read"):
        return {}
    items = frappe.get_list("Item", filters={"name": ["in", codes], "is_stock_item": 1, "disabled": 0},
                            fields=["name", "stock_uom"], limit_page_length=0)
    levels = {item.name: dict(code=item.name, unit=item.stock_uom, qty=None) for item in items}
    if not source or not levels or not frappe.has_permission("Bin", "read"):
        return levels
    warehouses = frappe.get_list("Warehouse", filters={"name": source, "disabled": 0, "is_group": 0},
                                 pluck="name")
    if not warehouses or not frappe.get_cached_doc("Warehouse", warehouses[0]).has_permission("read"):
        return levels
    fields = {"item_code", "actual_qty", "warehouse"}
    if with_reservations:
        fields.add("reserved_stock")
    meta = frappe.get_meta("Bin")
    if not fields.issubset(meta.get_permitted_fieldnames(user=frappe.session.user)) or any(
            f.fieldname in fields for f in meta.get_masked_fields()):
        return levels
    filters = {"warehouse": warehouses[0], "item_code": ["in", list(levels)]}
    for row in frappe.get_list("Bin", filters=filters, fields=sorted(fields), limit_page_length=0):
        levels[row.item_code]["qty"] = flt(row.actual_qty)
        if with_reservations:
            levels[row.item_code]["reserved"] = flt(row.reserved_stock)
    # A missing Bin means zero. Do not show a permission-filtered balance as zero.
    missing = [code for code, item in levels.items() if item["qty"] is None]
    if missing:
        hidden = set(frappe.get_all("Bin", filters={"warehouse": warehouses[0], "item_code": ["in", missing]},
                                    pluck="item_code"))
        for code in missing:
            if code not in hidden:
                levels[code]["qty"] = 0
    return levels


def request_line(item):
    issued = flt(item.ordered_qty)
    return dict(id=item.name, code=item.item_code, title=item.item_name, unit=item.stock_uom,
                source=item.from_warehouse, target=item.warehouse, requested=item.stock_qty,
                issued=issued, remaining=max(0, flt(item.stock_qty - issued, item.precision("stock_qty"))))


def _lines(request, work):
    if (request.docstatus != 1 or request.status in ("Stopped", "Cancelled", "Transferred")
            or request.material_request_type != "Material Transfer" or request.job_card
            or (work and (not open_for_transfers(work) or work.company != request.company))):
        return []
    if work:
        components = {(r.item_code, r.source_warehouse or work.source_warehouse) for r in work.required_items}
    elif not request.custom_production_issue_purpose or request.set_from_warehouse == request.set_warehouse:
        return []
    rows = []
    warehouses = set()
    for item in request.items:
        line = request_line(item)
        if not line["remaining"]:
            continue
        if not item.from_warehouse or not item.warehouse:
            return []
        if work:
            if item.warehouse != work.wip_warehouse or (item.item_code, item.from_warehouse) not in components:
                return []
        elif item.from_warehouse != request.set_from_warehouse or item.warehouse != request.set_warehouse:
            return []
        warehouses.update((item.from_warehouse, item.warehouse))
        rows.append(line)
    for warehouse in warehouses:
        frappe.get_cached_doc("Warehouse", warehouse).check_permission("read")
    return rows


def issue_requests(pending_only=False):
    excluded = ["Stopped", "Transferred", "Cancelled"] if pending_only else ["Cancelled"]
    return frappe.get_list("Material Request", filters={
        "docstatus": 1, "material_request_type": "Material Transfer",
        "job_card": ["is", "not set"], "status": ["not in", excluded],
    }, or_filters={"work_order": ["is", "set"], "custom_production_issue_purpose": ["is", "set"]},
        fields=["name", "work_order"], order_by="schedule_date, name" if pending_only else "modified desc",
        limit_page_length=0)


@frappe.whitelist(methods=["GET"])
def pending():
    _access()
    requests = issue_requests(pending_only=True)
    result = []
    for record in requests:
        try:
            request = frappe.get_doc("Material Request", record.name, check_permission="read")
            work = frappe.get_cached_doc("Work Order", request.work_order) if request.work_order else None
            rows = _lines(request, work)
        except frappe.PermissionError:
            continue
        if rows:
            result.append(dict(name=request.name, work=request.work_order,
                               purpose=request.custom_production_issue_purpose, date=request.schedule_date, rows=rows))
    if result:
        purchases = defaultdict(list)
        for row in frappe.get_list("Material Request", filters={
            "custom_source_issue_request": ["in", [r["name"] for r in result]],
            "material_request_type": "Purchase", "docstatus": 1, "status": ["!=", "Stopped"],
        }, fields=["name", "custom_source_issue_request"], order_by="creation desc", limit_page_length=0):
            purchases[row.custom_source_issue_request].append(row.name)
        for request in result:
            request["purchases"] = purchases[request["name"]]
    _load_balances(row for request in result for row in request["rows"])
    return result


def _load_balances(rows, *, fill=False, work=None):
    by_source = defaultdict(list)
    for row in rows:
        by_source[row["source"]].append(row)
    owned = defaultdict(float)
    if fill and work and work.reserve_stock:
        for item in work.required_items:
            owned[item.source_warehouse or work.source_warehouse, item.item_code] += flt(item.stock_reserved_qty)
    for source, lines in by_source.items():
        stock = source_stock(source, list({row["code"] for row in lines}), with_reservations=fill)
        used = defaultdict(float)
        for row in lines:
            on_hand = stock.get(row["code"], {}).get("qty")
            row["on_hand"] = on_hand
            row["shortfall"] = (None if on_hand is None else
                                max(0, flt(row["remaining"] - max(0, on_hand), 9)))
            if fill:
                row["available"] = None
                if on_hand is not None:
                    code = row["code"]
                    other = max(0, stock[code].get("reserved", 0) - owned[source, code])
                    free = max(0, flt(on_hand - other - used[code], 9))
                    row["available"] = min(row["remaining"], free)
                    used[code] += row["available"]


def _current_request(request_name, snapshot, *, lock=False):
    request = frappe.get_doc("Material Request", request_name, for_update=lock)
    request.check_permission("read")
    work = frappe.get_doc("Work Order", request.work_order, for_update=lock) if request.work_order else None
    rows = _lines(request, work)
    if not rows or snapshot != {row["id"]: row["remaining"] for row in rows}:
        frappe.throw(_("This request has changed. Refresh the list before issuing parts."))
    return request, work, rows


@frappe.whitelist(methods=["POST"])
def available_quantities(request_name: str, snapshot: dict | str):
    """Suggest quantities for one request without posting or reserving stock."""
    _access()
    _request, work, rows = _current_request(request_name, frappe.parse_json(snapshot))
    _load_balances(rows, fill=True, work=work)
    return {r["id"]: {k: r[k] for k in ("on_hand", "shortfall", "available")} for r in rows}


def _purchase_plan(request_name, snapshot, *, lock=False):
    _access()
    for action in ("create", "submit"):
        frappe.has_permission("Material Request", action, throw=True)
    source, work, rows = _current_request(request_name, frappe.parse_json(snapshot), lock=lock)
    _load_balances(rows, fill=True, work=work)

    # Reuse open supply for this issue. A receipt has already increased physical stock.
    covered = defaultdict(float)
    mr = frappe.qb.DocType("Material Request")
    linked = mr.custom_source_issue_request == source.name
    if work:
        linked |= mr.custom_automation_work_order == work.name
    query = frappe.qb.from_(mr).select(mr.name).where(
        (mr.docstatus == 1) & (mr.material_request_type == "Purchase") & (mr.company == source.company)
        & mr.status.notin(["Stopped", "Cancelled", "Received"]) & linked
    )
    if lock:
        query = query.for_update()
    for name in query.run(pluck=True):
        purchase = frappe.get_doc("Material Request", name, for_update=lock)
        purchase.check_permission("read")
        for line in purchase.items:
            covered[line.item_code, line.warehouse] += max(0, flt(line.stock_qty) - flt(line.received_qty))

    needed = {}
    skipped = []
    for row in rows:
        code, warehouse = row["code"], row["source"]
        if row["available"] is None:
            frappe.throw(_("Stock balance unavailable"))
        shortage = flt(row["remaining"] - row["available"], 9)
        if shortage <= 0:
            continue
        key = code, warehouse
        if not frappe.get_cached_value("Item", code, "is_purchase_item"):
            skipped.append(code)
            continue
        part = needed.setdefault(key, dict(code=code, title=row["title"], unit=row["unit"],
                                           warehouse=warehouse, qty=0))
        part["qty"] += shortage
    for key, part in needed.items():
        part["qty"] = flt(part["qty"] - covered[key], 9)
    return source, dict(parts=[r for r in needed.values() if r["qty"] > 0], skipped=skipped)


@frappe.whitelist(methods=["POST"])
def purchase_preview(request_name: str, snapshot: dict | str):
    return _purchase_plan(request_name, snapshot)[1]


@frappe.whitelist(methods=["POST"])
def create_purchase_request(request_name: str, snapshot: dict | str, preview: dict | str):
    from frappe.utils import getdate, nowdate

    # Serialize confirmations for this issue and never trust browser-supplied quantities.
    source, plan = _purchase_plan(request_name, snapshot, lock=True)
    if not plan["parts"] or plan != frappe.parse_json(preview):
        frappe.throw(_("Purchase needs have changed. Review the shortages again."))
    due = max(getdate(nowdate()), getdate(source.schedule_date or nowdate()))
    purchase = frappe.get_doc(dict(doctype="Material Request", material_request_type="Purchase",
        custom_source_issue_request=source.name, company=source.company, schedule_date=due))
    for part in plan["parts"]:
        purchase.append("items", dict(item_code=part["code"], warehouse=part["warehouse"],
            qty=part["qty"], uom=part["unit"], stock_uom=part["unit"], conversion_factor=1, schedule_date=due))
    purchase.insert().submit()
    return purchase.name


@frappe.whitelist(methods=["POST"])
def issue(request_name: str, quantities: dict | str, snapshot: dict | str):
    _access()
    quantities, snapshot = frappe.parse_json(quantities), frappe.parse_json(snapshot)
    if not isinstance(quantities, dict) or not isinstance(snapshot, dict):
        frappe.throw(_("Enter a quantity for at least one part."))
    request, work, rows = _current_request(request_name, snapshot, lock=True)
    remaining = {row["id"]: row["remaining"] for row in rows}
    if not quantities or not quantities.keys() <= remaining.keys():
        frappe.throw(_("Enter a quantity for at least one part."))
    for key, qty in quantities.items():
        if type(qty) not in (int, float) or not 0 < qty <= remaining[key]:
            frappe.throw(_("Issue a positive quantity up to the remaining amount."))

    entry = make_stock_entry(request.name)
    if entry.purpose != (PURPOSE if work else "Material Transfer") or (entry.work_order or "") != (request.work_order or ""):
        frappe.throw(_("Not permitted"), frappe.PermissionError)
    selected = []
    for line in entry.items:
        key = line.material_request_item
        if key in quantities:
            line.qty = flt(quantities[key] / line.conversion_factor, line.precision("qty"))
            if flt(line.qty * line.conversion_factor, line.precision("transfer_qty")) != quantities[key]:
                frappe.throw(_("Check the quantity and unit of measure."))
            selected.append(line)
    if len(selected) != len(quantities):
        frappe.throw(_("This request has changed. Refresh the list before issuing parts."))
    for idx, line in enumerate(selected, 1):
        line.idx = idx
    entry.set("items", selected)
    entry.set_transfer_qty()
    entry.insert()
    messages_before = len(frappe.get_message_log())
    # Only the server-mapped work order entry needs the manufacturing posting check.
    if work:
        frappe.flags.production_issue = entry
    try:
        entry.submit()
    finally:
        if work:
            frappe.flags.production_issue = None
    # ERPNext catches notification failures but leaves a blocking error after a successful transfer.
    for message in frappe.get_message_log()[messages_before:]:
        if unescape(str(message.get("message"))) == _("Please setup default outgoing Email Account from Tools > Email Account"):
            message.pop("raise_exception", None)
            message.update(alert=1, indicator="orange", message=_(
                "Parts issued. The email notification was not sent because outgoing email is not configured."))
    return entry.name
