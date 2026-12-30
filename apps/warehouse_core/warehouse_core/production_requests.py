"""Production's view of native transfer requests and warehouse fulfilment."""
import frappe
from frappe import _
from frappe.utils import flt
from erpnext.manufacturing.doctype.work_order.work_order import _allocate_material_demand, make_material_request

from warehouse_core.production_issues import issue_requests, open_for_transfers, request_line, source_stock
from warehouse_core.stock_access import PRODUCTION


def _access(create=False):
    if not PRODUCTION.intersection(frappe.get_roles()):
        frappe.throw(_("Not permitted"), frappe.PermissionError)
    frappe.has_permission("Material Request", "read", throw=True)
    if create:
        for action in ("create", "submit"):
            frappe.has_permission("Material Request", action, throw=True)


def _warehouses_visible(names):
    return all(name and frappe.get_cached_doc("Warehouse", name).has_permission("read") for name in set(names))


@frappe.whitelist(methods=["POST"])
def stock_levels(source: str, codes: list | str):
    """Read physical stock separately so changing balances never invalidate the demand snapshot."""
    _access(create=True)
    codes = frappe.parse_json(codes)
    if not isinstance(codes, list) or not codes or not all(isinstance(c, str) and c for c in codes):
        return []
    return list(source_stock(source, codes).values())


@frappe.whitelist(methods=["GET"])
def register():
    _access()
    records = issue_requests()
    result = []
    for record in records:
        work = frappe.get_cached_doc("Work Order", record.work_order) if record.work_order else None
        request = frappe.get_doc("Material Request", record.name)
        if (work and not work.has_permission("read")) or not request.has_permission("read"):
            continue
        if not _warehouses_visible(name for r in request.items for name in (r.from_warehouse, r.warehouse)):
            continue
        rows = [request_line(r) for r in request.items]
        if all(not row["remaining"] for row in rows):
            state = "complete"
        elif request.status == "Stopped" or (work and not open_for_transfers(work)):
            state = "stopped"
        else:
            state = "partial" if any(row["issued"] for row in rows) else "waiting"
        result.append(dict(name=request.name, work=request.work_order, product=work.production_item if work else None,
                           purpose=request.custom_production_issue_purpose,
                           date=request.schedule_date, rows=rows, state=state))
    return result


@frappe.whitelist(methods=["GET"])
def orders():
    _access(create=True)
    if not frappe.has_permission("Work Order", "read"):
        return []
    matches = frappe.get_list("Work Order", filters={
        "docstatus": 1, "skip_transfer": 0, "track_semi_finished_goods": 0,
        "status": ["not in", ["Stopped", "Closed", "Completed", "Cancelled"]],
    }, fields=["name"], order_by="planned_start_date, name", limit_page_length=0)
    result = []
    for match in matches:
        work = frappe.get_doc("Work Order", match.name)
        if (work.has_permission("read") and open_for_transfers(work)
                and _warehouses_visible([work.wip_warehouse, *(r.source_warehouse for r in work.required_items)])
                and _allocate_material_demand(work, 1)):
            result.append(dict(name=work.name, product=work.production_item))
    return result


def _prepare(work):
    work.check_permission("read")
    if not open_for_transfers(work):
        frappe.throw(_("Choose an open submitted work order."))
    request = make_material_request(work.name, for_qty=work.qty)
    if not _warehouses_visible(name for r in request.items for name in (r.from_warehouse, r.warehouse)):
        frappe.throw(_("Not permitted"), frappe.PermissionError)
    lines = [dict(code=r.item_code, title=r.item_name, unit=r.uom, qty=r.qty,
                  source=r.from_warehouse, target=r.warehouse) for r in request.items]
    return request, lines


@frappe.whitelist(methods=["GET"])
def preview(work_order: str):
    _access(create=True)
    return _prepare(frappe.get_doc("Work Order", work_order))[1]


@frappe.whitelist(methods=["POST"])
def submit_request(work_order: str, snapshot: list | str, quantities: list | str):
    _access(create=True)
    # Rebuild under the same work-order lock used by ERPNext to validate open demand.
    work = frappe.get_doc("Work Order", work_order, for_update=True)
    request, lines = _prepare(work)
    quantities = frappe.parse_json(quantities)
    if (lines != frappe.parse_json(snapshot) or not isinstance(quantities, list)
            or len(quantities) != len(lines)):
        frappe.throw(_("Material demand has changed. Select the work order again."))
    selected = []
    for item, qty in zip(request.items, quantities):
        if type(qty) not in (int, float) or not 0 <= qty <= item.qty or flt(qty, item.precision("qty")) != qty:
            frappe.throw(_("The requested quantity cannot exceed the outstanding demand."))
        if qty:
            item.qty = qty
            item.idx = len(selected) + 1
            selected.append(item)
    if not selected:
        frappe.throw(_("Enter a quantity for at least one part."))
    request.set("items", selected)
    request.insert().submit()
    return request.name


def validate_manual(doc, method=None):
    if doc.custom_production_issue_purpose and frappe.flags.manual_issue_request is not doc:
        frappe.throw(_("Create requests without a work order in Manufacturing → Issue requests."))


@frappe.whitelist(methods=["POST"])
def submit_manual(source: str, target: str, purpose: str, parts: list | str):
    from frappe.utils import nowdate

    _access(create=True)
    purpose = (purpose or "").strip()
    if not purpose or len(purpose) > 140:
        frappe.throw(_("Enter the purpose of issue in up to 140 characters."))
    if not source or not target or source == target:
        frappe.throw(_("Choose different source and destination warehouses."))
    origin, destination = [frappe.get_doc("Warehouse", name, check_permission="read") for name in (source, target)]
    if (origin.name == destination.name or origin.company != destination.company or not origin.company
            or any(wh.disabled or wh.is_group for wh in (origin, destination))):
        frappe.throw(_("Choose two active warehouses in the same company."))
    source, target = origin.name, destination.name
    parts = frappe.parse_json(parts)
    if not isinstance(parts, list) or not parts:
        frappe.throw(_("Enter a quantity for at least one part."))
    request = frappe.get_doc(dict(doctype="Material Request", company=origin.company,
        material_request_type="Material Transfer", custom_production_issue_purpose=purpose,
        set_from_warehouse=source, set_warehouse=target, schedule_date=nowdate()))
    seen = set()
    for part in parts:
        if not isinstance(part, dict) or not isinstance(part.get("code"), str) or not part["code"]:
            frappe.throw(_("Choose a stock item for each line."))
        code, qty = part["code"], part.get("qty")
        item = frappe.get_doc("Item", code, check_permission="read")
        if item.name in seen:
            frappe.throw(_("Enter each part only once."))
        seen.add(item.name)
        if item.disabled or not item.is_stock_item or item.has_variants:
            frappe.throw(_("Choose a stock item for each line."))
        row = request.append("items", dict(item_code=item.name, uom=item.stock_uom, from_warehouse=source,
                                            warehouse=target, schedule_date=request.schedule_date))
        if type(qty) not in (float, int) or not 0 < qty < float("inf") or flt(qty, row.precision("qty")) != qty:
            frappe.throw(_("Enter a positive quantity for each part."))
        row.qty = qty
    request.insert()
    frappe.flags.manual_issue_request = request
    try:
        request.submit()
    finally:
        frappe.flags.manual_issue_request = None
    return request.name
