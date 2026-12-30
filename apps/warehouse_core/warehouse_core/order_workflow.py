"""Role handoffs on orders created after installation. Native voucher status stays intact."""
import frappe
from frappe import _
from frappe.utils import cint, flt

from warehouse_core.automation import lock_document
from warehouse_core.stock_access import ACCOUNTING, WAREHOUSE

SALE = "Sales Order"
BUY = "Purchase Order"
BUYERS = {"Purchase User", "Purchase Manager"}


def install():
    from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

    fields = {}
    for dt in (SALE, BUY):
        fields[dt] = [
            dict(fieldname="custom_order_process", label="Order workflow", fieldtype="Data"),
            dict(fieldname="custom_completed_by", label="Completed By", fieldtype="Data"),
        ]
        if dt == SALE:
            fields[dt].append(dict(fieldname="custom_pickup", label="Customer pickup", fieldtype="Check"))
        for field in fields[dt]:
            field.update(read_only=1, hidden=1, print_hide=1, no_copy=1)
    create_custom_fields(fields)


def validate(doc, method=None):
    previous = doc.get_doc_before_save()
    if doc.is_new():
        doc.custom_order_process = "Pending" if doc.doctype == SALE else "Purchase"
        doc.custom_completed_by = None
        if doc.doctype == SALE:
            doc.custom_pickup = 0
    elif previous:
        for key in ("custom_order_process", "custom_completed_by", "custom_pickup"):
            if (doc.get(key) or None) != (previous.get(key) or None):
                frappe.throw(_("Use the order actions to change payment terms or completion."))
        if doc.doctype == BUY and previous.custom_order_process and previous.docstatus == 1:
            if cint(doc.custom_deferred) != cint(previous.custom_deferred):
                frappe.throw(_("Choose deferred payment before submitting the order."))


def active(order):
    return order.custom_order_process and order.docstatus == 1 and order.status not in ("On Hold", "Closed")


def require_role(roles):
    if not roles.intersection(frappe.get_roles()):
        frappe.throw(_("Your role cannot perform this order action."), frappe.PermissionError)


def _order(doctype, name, roles):
    require_role(roles)
    if not isinstance(name, str) or not name:
        raise frappe.PermissionError
    doc = lock_document(doctype, name)
    doc.check_permission("read")
    frappe.get_doc("Company", doc.company).check_permission("read")
    if not active(doc):
        frappe.throw(_("Select an active order."))
    return doc


def terms():
    return {"Prepayment": _("Prepayment"), "Cash on delivery": _("Cash on delivery"),
            "Deferred payment": _("Deferred payment")}


@frappe.whitelist(methods=["POST"])
def issue_request(order: str, payment: str, pickup: int = 0):
    doc = _order(SALE, order, ACCOUNTING)
    doc.check_permission("print")
    if payment not in terms() or flt(doc.per_delivered) or doc.custom_completed_by:
        frappe.throw(_("Check payment terms before dispatch."))
    doc.db_set({"custom_order_process": payment, "custom_pickup": cint(bool(cint(pickup)))})
    doc.add_comment("Comment", _("Payment request issued") + " · " + terms()[payment] + " · " +
                    (_("Customer pickup") if doc.custom_pickup else _("Delivery with waybill")))


def sales_paid(doc):
    from warehouse_core.purchasing import _payments, order_total
    paid, review, unpaid, *_ = _payments([doc.name], sales=True)
    total = order_total(doc)
    return (total > 0 and doc.name not in review and not unpaid[doc.name]
            and flt(paid[doc.name] - total, 6) >= 0)


def sales_state(doc, returns):
    if not active(doc):
        return {}
    issued = doc.custom_order_process in terms()
    paid = issued and sales_paid(doc)
    ready = issued and (paid or doc.custom_order_process != "Prepayment")
    shipped = flt(doc.per_delivered) >= 100
    eligible = paid and shipped and returns == "Пов’язаних документів повернення не знайдено"
    accountant = bool(ACCOUNTING.intersection(frappe.get_roles()))
    # A warehouse user may see a confirmed handoff without permission to read invoices.
    done = bool(paid and shipped and doc.custom_completed_by
                and returns != "Є повернення — перевірте товар і кошти")
    return dict(terms=terms().get(doc.custom_order_process), pickup=doc.custom_pickup,
                settled=bool(paid),
                can_issue=accountant and not doc.per_delivered and doc.has_permission("print"),
                can_complete=accountant and eligible and not done, done=done,
                stage=(_("Fulfilled") if done else _("Awaiting payment request") if not issued else
                       _("Awaiting payment") if not ready or (shipped and not paid) else
                       _("Ready for pickup") if not shipped and doc.custom_pickup else
                       _("Ready for dispatch") if not shipped else _("Awaiting accountant confirmation")
                       if eligible else _("Review returns before completion.")))


@frappe.whitelist(methods=["POST"])
def complete(doctype: str, order: str):
    from warehouse_core import purchasing, sales_completion
    if doctype == SALE:
        doc = _order(SALE, order, ACCOUNTING)
        allowed = sales_completion.get_completion_check(order).get("can_complete")
    elif doctype == BUY:
        doc = _order(BUY, order, WAREHOUSE)
        allowed = purchasing._progress([doc])[0]["can_complete"]
    else:
        raise frappe.PermissionError
    if not allowed:
        frappe.throw(_("Refresh the order and check payment, goods and returns."))
    doc.db_set("custom_completed_by", frappe.session.user)
    doc.add_comment("Comment", _("Payment confirmed and sale completed") if doctype == SALE
                    else _("Receipt confirmed and purchase completed"))


def check_movement(doc, method=None):
    if doc.is_return:
        return
    sales = doc.doctype in ("Delivery Note", "Sales Invoice")
    invoice = doc.doctype in ("Sales Invoice", "Purchase Invoice")
    if invoice and not doc.update_stock:
        return
    field = "against_sales_order" if doc.doctype == "Delivery Note" else "sales_order" if sales else "purchase_order"
    for name in sorted({row.get(field) for row in doc.items if row.get(field)}):
        order = lock_document(SALE if sales else BUY, name)
        if not order.custom_order_process:
            continue
        if invoice:
            frappe.throw(_("Post stock through a delivery note or purchase receipt for this order."))
        if method != "before_update_after_submit" and not active(order):
            frappe.throw(_("Select an active order."))
        if sales:
            if method == "prepare_waybill" and order.custom_order_process == "Cash on delivery":
                frappe.throw(_("Create a COD waybill in the carrier portal and enter its number here."))
            if method != "before_update_after_submit":
                if order.custom_order_process not in terms():
                    frappe.throw(_("Ask accounting to issue the payment request first."))
                if order.custom_order_process == "Prepayment" and not sales_paid(order):
                    frappe.throw(_("Full prepayment is required before dispatch."))
            if method != "prepare_waybill" and not order.custom_pickup and not doc.custom_nova_poshta_ttn:
                frappe.throw(_("Enter the waybill number before dispatch."))
        elif not order.custom_deferred:
            from warehouse_core.purchasing import _progress
            if not order.custom_sent_to_accounts or _progress([order])[0]["payment"] != "paid":
                frappe.throw(_("Send the supplier invoice to accounting and pay in full before receipt."))


def payment_orders(doc):
    for ref in doc.references:
        if ref.reference_doctype in (BUY, SALE):
            yield ref.reference_doctype, ref.reference_name
        elif ref.reference_doctype in ("Purchase Invoice", "Sales Invoice"):
            purchase = ref.reference_doctype == "Purchase Invoice"
            for name in frappe.get_all(ref.reference_doctype + " Item", {"parent": ref.reference_name},
                                       pluck="purchase_order" if purchase else "sales_order"):
                if name:
                    yield BUY if purchase else SALE, name


def check_payment(doc, method=None):
    for dt, name in sorted(set(payment_orders(doc))):
        order = lock_document(dt, name)
        if not order.custom_order_process:
            continue
        require_role(ACCOUNTING)
        if dt == BUY and doc.payment_type == "Pay" and not order.custom_deferred and not order.custom_sent_to_accounts:
            frappe.throw(_("Send the supplier invoice to accounting before payment."))


def reopen(doc, method=None):
    if method == "on_submit" and not doc.is_return:
        return
    if doc.doctype == "Payment Entry":
        orders = payment_orders(doc)
    elif doc.doctype in ("Delivery Note", "Purchase Receipt"):
        sales = doc.doctype == "Delivery Note"
        field = "against_sales_order" if sales else "purchase_order"
        names = {row.get(field) for row in doc.items}
        if doc.is_return and doc.return_against:
            names.update(frappe.get_all(doc.doctype + " Item", {"parent": doc.return_against}, pluck=field))
        orders = ((SALE if sales else BUY, name) for name in names)
    else:
        orders = ((SALE, row.sales_order) for row in doc.items)
    for dt, name in sorted({(dt, name) for dt, name in orders if name}):
        if frappe.db.get_value(dt, name, "custom_completed_by", for_update=True):
            frappe.db.set_value(dt, name, "custom_completed_by", None)
