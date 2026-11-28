from frappe import _

from warehouse_core.automation import returns_enabled
from warehouse_core.returns import queue


def execute(filters=None):
    filters = filters or {}
    columns = [{"fieldname": name, "label": _(label), "fieldtype": fieldtype,
                "options": options, "width": width}
               for name, label, fieldtype, options, width in (
        ("delivery_note", "Original Delivery Note", "Link", "Delivery Note", 180),
        ("waybill", "Waybill", "Data", None, 135),
        ("carrier_status", "Nova Poshta Status", "Data", None, 225),
        ("intake", "Return Intake", "Link", "Return Intake", 145),
        ("state", "Stock Return Status", "Data", None, 180),
        ("accounting", "Accounting Status", "Data", None, 190),
        ("credit_settlement", "Credit Settlement", "Data", None, 190),
    )]
    if not returns_enabled():
        return columns, [], _("Enable Return Intake in Automation Settings.")
    return columns, queue(filters["company"], filters.get("sales_order")) if filters.get("company") else []
