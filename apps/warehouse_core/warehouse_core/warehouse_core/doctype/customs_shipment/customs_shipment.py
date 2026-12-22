"""Track imports independently of stock receipts and accounting vouchers."""
from collections import Counter
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

import frappe
from erpnext.utilities.transaction_base import validate_uom_is_integer
from frappe import _
from frappe.model.document import Document
from frappe.utils import getdate, nowdate

from warehouse_core.automation import lock_document
from warehouse_core.linked_permissions import linked_document_query

SHIPMENT = "Customs Shipment"
ORDER = "Purchase Order"
CENT = Decimal("0.01")
SIX_PLACES = Decimal("0.000001")


def has_permission(doc, user=None, ptype=None):
    return not doc.purchase_order or frappe.has_permission(ORDER, "read", doc=doc.purchase_order, user=user)


def permission_query(user=None):
    return linked_document_query(ORDER, SHIPMENT, "purchase_order", user)


def check_attachment(doc, method=None):
    if doc.attached_to_doctype == SHIPMENT and (not doc.is_private or doc.is_remote_file):
        frappe.throw(_("Upload customs documents as private files."))


def before_cancel_order(doc, method=None):
    if frappe.db.get_value(SHIPMENT, {"purchase_order": doc.name, "clearance_status": ["!=", "Cancelled"]},
                           "name", for_update=True):
        frappe.throw(_("Cancel the active customs shipments before cancelling this purchase order."))


def _order(name, lock=False):
    order = lock_document(ORDER, name) if lock else frappe.get_doc(ORDER, name)
    order.check_permission("read")
    if order.docstatus != 1:
        frappe.throw(_("Select a submitted purchase order."))
    return order


def _available(order, exclude=None):
    # A locking read after locking the order also sees concurrently saved shipments.
    shipped = Counter()
    for key, qty in frappe.db.sql("""
        SELECT part.order_item, part.qty
        FROM `tabCustoms Shipment` s JOIN `tabCustoms Shipment Item` part ON part.parent = s.name
        WHERE s.purchase_order = %s AND s.clearance_status != 'Cancelled' AND s.name != %s
        """ + (" FOR UPDATE" if exclude else ""), (order.name, exclude or "")):
        shipped[key] += Decimal(str(qty))
    return {line.name: Decimal(str(line.qty)) - shipped[line.name] for line in order.items if line.item_code}


@frappe.whitelist()
def order_details(purchase_order: str):
    frappe.has_permission(SHIPMENT, "create", throw=True)
    order = _order(purchase_order)
    remaining = _available(order)
    rate = 1 if order.currency == "UAH" else (
        order.conversion_rate if frappe.get_cached_value("Company", order.company, "default_currency") == "UAH" else None)
    return dict(company=order.company, supplier=order.supplier, currency=order.currency, exchange_rate=rate,
                items=[dict(order_item=line.name, item_code=line.item_code, item_name=line.item_name,
                            uom=line.uom, qty=float(remaining[line.name]), unit_price=line.net_rate)
                       for line in order.items if remaining.get(line.name, 0) > 0])


def _number(doc, field, precision=CENT):
    try:
        value = Decimal(str(doc.get(field) or 0))
        if value.is_finite() and value >= 0:
            rounded = value.quantize(precision, ROUND_HALF_UP)
            doc.set(field, float(rounded))
            return rounded
    except InvalidOperation:
        pass
    frappe.throw(_("Enter non-negative quantities and costs."))


def _allocate(shared, values):
    # Distribute whole kopiykas first, then give the remainder to the largest fractions.
    if not shared:
        return [Decimal(0)] * len(values)
    weights = [int(value * 100) for value in values]
    total = sum(weights)
    if not total:
        frappe.throw(_("Enter an invoice value to allocate shared charges."))
    cents = int(shared * 100)
    shares, remainders = zip(*(divmod(cents * weight, total) for weight in weights))
    result = list(shares)
    for i in sorted(range(len(values)), key=remainders.__getitem__, reverse=True)[:cents - sum(shares)]:
        result[i] += 1
    return [value * CENT for value in result]


class CustomsShipment(Document):
    def validate(self):
        order = _order(self.purchase_order, lock=True)
        self.company, self.supplier, self.currency = order.company, order.supplier, order.currency
        self.local_currency = "UAH"
        if self.clearance_status in ("Customs cleared", "Delivered"):
            if not (self.declaration_number or "").strip() or not self.clearance_date:
                frappe.throw(_("Enter the declaration number and customs release date."))
        if self.clearance_date and (getdate(self.clearance_date) > getdate(nowdate()) or
                                    self.dispatch_date and getdate(self.clearance_date) < getdate(self.dispatch_date)):
            frappe.throw(_("The customs release date cannot precede dispatch or be in the future."))
        for field in ("invoice_file", "packing_file", "waybill_file", "declaration_file"):
            if self.get(field) and not frappe.db.exists("File", {
                "file_url": self.get(field), "is_private": 1, "attached_to_doctype": SHIPMENT,
                "attached_to_name": self.name,
            }):
                frappe.throw(_("Upload customs documents as private files."))

        lines = {line.name: line for line in order.items if line.item_code}
        remaining = _available(order, self.name)
        for part in self.items:
            line = lines.pop(part.order_item, None)
            if not line:
                frappe.throw(_("Each shipment row must match a different line of the purchase order."))
            part.item_code, part.item_name, part.uom = line.item_code, line.item_name, line.uom
            if self.clearance_status != "Cancelled" and _number(part, "qty", SIX_PLACES) > remaining[line.name]:
                frappe.throw(_("Row {0} exceeds the quantity left to ship on this order.").format(part.idx))
        validate_uom_is_integer(self, "uom", "qty")
        self.calculate_costs()

    @frappe.whitelist()
    def calculate_costs(self):
        if not self.items:
            frappe.throw(_("Keep at least one part in the shipment."))
        if self.currency == "UAH":
            self.exchange_rate = 1
        rate = _number(self, "exchange_rate", SIX_PLACES)
        if not rate:
            frappe.throw(_("Enter a positive exchange rate to UAH."))
        shared = sum(_number(self, field) for field in ("freight", "brokerage", "other_charges"))
        values = []
        for part in self.items:
            qty = _number(part, "qty", SIX_PLACES)
            if not qty:
                frappe.throw(_("Enter a positive quantity or remove the part from this shipment."))
            price = _number(part, "unit_price", SIX_PLACES)
            values.append((qty * price * rate).quantize(CENT, ROUND_HALF_UP))

        duties = vat = Decimal(0)
        for part, value, share in zip(self.items, values, _allocate(shared, values), strict=True):
            duty = _number(part, "duty")
            duties += duty
            vat += _number(part, "import_vat")
            landed = value + share + duty
            part.goods_value, part.shared_cost, part.landed_cost = float(value), float(share), float(landed)
            part.unit_cost = float((landed / Decimal(str(part.qty))).quantize(CENT, ROUND_HALF_UP))
        total = sum(values) + shared + duties
        self.goods_total, self.shared_total, self.duty_total = float(sum(values)), float(shared), float(duties)
        self.landed_total, self.vat_total, self.cash_total = float(total), float(vat), float(total + vat)
