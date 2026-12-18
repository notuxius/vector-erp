"""ERPNext requires handing a demo machine out of stock before a service visit."""

import frappe


def issue_example(visit, method=None):
    if not frappe.conf.get("warehouse_demo") or not visit.is_new():
        return
    for row in visit.purposes:
        if not row.serial_no:
            continue
        serial = frappe.get_doc("Serial No", row.serial_no)
        if serial.item_code != row.item_code or not serial.warehouse:
            continue
        issue = frappe.get_doc({
            "doctype": "Stock Entry",
            "stock_entry_type": "Material Issue",
            "company": visit.company,
            "items": [{
                "item_code": serial.item_code,
                "qty": 1,
                "s_warehouse": serial.warehouse,
                "use_serial_batch_fields": 1,
                "serial_no": serial.name,
            }],
        })
        issue.insert()
        issue.submit()
