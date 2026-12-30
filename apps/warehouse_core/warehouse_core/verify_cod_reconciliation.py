"""Exercise COD reconciliation on demo documents and roll back all fixtures."""
import uuid
from unittest.mock import patch

import frappe
from frappe import _
from frappe.utils import nowdate
from erpnext.selling.doctype.sales_order.sales_order import make_delivery_note
from erpnext.stock.doctype.delivery_note.delivery_note import make_sales_invoice

from warehouse_core import cod_reconciliation as cod
from warehouse_core.demo import COMPANY, CUSTOMER, MAIN
from warehouse_core.verify_packing import _item
from warehouse_core.warehouse_core.report.cod_reconciliation.cod_reconciliation import execute


def run():
    if not frappe.conf.get("warehouse_demo") or not frappe.db.exists("Company", COMPANY):
        frappe.throw("Run verification only on the configured demo site")
    original_user, original_test = frappe.session.user, frappe.flags.in_test
    frappe.set_user("Administrator")
    frappe.flags.in_test = True
    prefix = uuid.uuid4().hex[:7]
    digits = str(int(prefix, 16)).zfill(10)
    waybills = [f"204{digits}{i}" for i in range(4)]
    try:
        frappe.db.set_single_value("Automation Settings", "enable_cod_reconciliation", 1)
        frappe.db.set_single_value("Automation Settings", "enable_cod_tracking_refresh", 1)
        item = _item("VERIFY-COD-" + prefix, 3)
        first, awaiting, discrepancy = [_delivery(item, number) for number in waybills[:3]]
        for order, delivery, invoice in (first, awaiting, discrepancy):
            name = cod.register(COMPANY, delivery.name, invoice.name, "100", "5")
            assert cod.register(COMPANY, delivery.name, invoice.name, "100.00", "5.00") == name
        _reject(lambda: cod.register(COMPANY, first[1].name, awaiting[2].name, "100", "5"))
        _reject(lambda: cod.register(COMPANY, first[1].name, first[2].name, "100", "4"))
        _reject(lambda: cod.import_payouts(COMPANY, "reference,waybill\ninvalid"))
        with patch.object(frappe, "get_roles", return_value=["Stock User"]):
            # only_for grants Administrator access directly, so exercise a regular session.
            frappe.set_user("Guest")
            try:
                _reject(lambda: cod.report_rows(COMPANY), frappe.PermissionError)
            finally:
                frappe.set_user("Administrator")

        frappe.db.set_value("Delivery Note", awaiting[1].name, {"custom_nova_poshta_status_code": None,
                                                               "custom_nova_poshta_status": None})
        status = {"Number": waybills[1], "StatusCode": "10", "Status": "Delivered, transfer pending"}
        with patch.object(cod.nova_poshta, "api", return_value=[status]) as api, patch.object(
                cod.nova_poshta, "settings_for", return_value=None):
            assert cod.nova_poshta.fetch_tracking(COMPANY, waybills[:2]) == {waybills[1]: status}
            api.return_value = [status, {"Number": waybills[1]}]
            assert cod.nova_poshta.fetch_tracking(COMPANY, [waybills[1]]) == {}
        assert not cod.nova_poshta.store_tracking(awaiting[1].name, waybills[0], status)
        _scheduled_tracking(awaiting[1].name, waybills[1], status)

        head = ",".join(cod.HEADER) + "\n"
        today = nowdate()
        data = (f"PAY-{prefix}-A,{waybills[0]},{today},25,1,24\n"
                f"PAY-{prefix}-B,{waybills[0]},{today},75,4,71\n"
                f"PAY-{prefix}-C,{waybills[2]},{today},100,8,92\n"
                f"PAY-{prefix}-D,{waybills[3]},{today},100,5,95\n")
        assert cod.import_payouts(COMPANY, head + data) == {"imported": 4, "duplicates": 0}
        assert cod.import_payouts(COMPANY, head + data) == {"imported": 0, "duplicates": 4}
        conflict = f"NEW-{prefix},{waybills[1]},{today},100,5,95\n" + data.replace(",25,1,24", ",25,2,23")
        _reject(lambda: cod.import_payouts(COMPANY, head + conflict))
        rows = {row.waybill: row for row in cod.report_rows(COMPANY)}
        assert rows[waybills[0]].payment_status == _("Ready for Review")
        assert rows[waybills[0]].net == 95
        assert rows[waybills[1]].payment_status == _("Awaiting Payout")
        assert rows[waybills[2]].reason == _("The payout fee differs from the expected fee.")
        assert rows[waybills[3]].reason == _("No COD delivery is registered for this waybill.")
        assert execute({"company": COMPANY, "sales_order": first[0].name})[1] == [rows[waybills[0]]]
        exceptions = {row.waybill for row in execute({"company": COMPANY, "exceptions_only": 1})[1]}
        assert set(waybills[1:]) <= exceptions and waybills[0] not in exceptions
        _reject(lambda: cod.confirm(COMPANY, discrepancy[1].name, "BANK-FEE"))
        before = first[2].outstanding_amount
        cod.confirm(COMPANY, first[1].name, "BANK-" + prefix)
        cod.confirm(COMPANY, first[1].name, "BANK-" + prefix)
        assert first[2].reload().outstanding_amount == before
        checked, = cod.report_rows(COMPANY, first[0].name)
        assert checked.payment_status == _("Reconciled") and checked.reviewed_by == "Administrator"
        settlement = cod.register(COMPANY, discrepancy[1].name, discrepancy[2].name, "100", "8",
                                  correction_reason="Tariff verified")
        assert cod.report_rows(COMPANY, discrepancy[0].name)[0].payment_status == _("Ready for Review")
        assert frappe.db.exists("Comment", {"reference_doctype": cod.SETTLEMENT, "reference_name": settlement})
        cod.correct_payout(COMPANY, head + f"PAY-{prefix}-A,{waybills[0]},2026-01-02,25,1,24\n",
                           correction_reason="Registry date corrected")
        checked, = cod.report_rows(COMPANY, first[0].name)
        assert checked.payment_status == _("Ready for Review") and not checked.bank_reference
        cod.confirm(COMPANY, first[1].name, "BANK-REVISED-" + prefix)
        cod.import_payouts(COMPANY, head + f"PAY-{prefix}-E,{waybills[0]},{today},1,0,1\n")
        checked, = cod.report_rows(COMPANY, first[0].name)
        assert checked.payment_status == _("Needs Review") and not checked.bank_reference
        return {"ok": True, "checks": ["Matching split payout, pending payout and fee discrepancy",
                                       "Order filter and orphan payout", "Duplicate and conflicting import",
                                       "Scheduled tracking and stale waybill guard",
                                       "Accounting approval leaves invoice unchanged and new evidence reopens review"]}
    finally:
        frappe.db.rollback()
        frappe.set_user(original_user)
        frappe.flags.in_test = original_test


def _delivery(item, waybill):
    order = frappe.get_doc({"doctype": "Sales Order", "company": COMPANY, "customer": CUSTOMER,
                            "delivery_date": nowdate(),
                            "items": [{"item_code": item, "qty": 1, "warehouse": MAIN, "rate": 100}]})
    order.insert().submit()
    from warehouse_core.order_workflow import issue_request
    issue_request(order.name, "Cash on delivery", pickup=0)
    delivery = make_delivery_note(order.name)
    delivery.custom_nova_poshta_ttn = waybill
    delivery.insert().submit()
    delivery.db_set({"custom_nova_poshta_status_code": "9", "custom_nova_poshta_status": "Delivered"})
    invoice = make_sales_invoice(delivery.name).insert().submit()
    return order, delivery, invoice


def _scheduled_tracking(delivery, waybill, status):
    with patch.object(cod.nova_poshta, "fetch_tracking", return_value={waybill: status}) as tracking:
        settings = "Nova Poshta Settings"
        if frappe.db.exists(settings, COMPANY):
            frappe.db.set_value(settings, COMPANY, "enabled", 1)
        else:
            frappe.db.sql("""insert into `tabNova Poshta Settings` (name, company, enabled)
                             values (%s, %s, 1)""", (COMPANY, COMPANY))
        cod.refresh_tracking()
        assert any(waybill in call.args[1] for call in tracking.call_args_list)
    assert frappe.db.get_value("Delivery Note", delivery, "custom_nova_poshta_status_code") == "10"


def _reject(action, error=frappe.ValidationError):
    try:
        action()
    except error:
        return
    raise AssertionError("Invalid COD operation was accepted")
