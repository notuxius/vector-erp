frappe.ui.form.on("Sales Invoice", {
    refresh(frm) {
        if (!frappe.boot.vector_payment_checks || frm.doc.docstatus !== 1 || frm.doc.is_return ||
            frm.doc.currency !== "UAH" || !frappe.model.can_read("Payment Evidence")) return;
        frappe.vector_add_inner_button(frm, __("Verify Monobank Payment"), "landmark", () => {
            const dialog = frappe.prompt([{
                fieldname: "invoice_id", label: __("Monobank Invoice ID"), fieldtype: "Data", reqd: 1,
            }], ({invoice_id}) => frappe.call({
                method: "warehouse_core.payment_evidence.verify_monobank",
                args: {sales_invoice: frm.doc.name, invoice_id}, freeze: true,
            }).then(({message}) => frappe.set_route("Form", "Payment Evidence", message.name)),
            __("Verify Monobank Payment"), __("Verify"));
            frappe.ui.button.dress(dialog.get_primary_btn(), {label: __("Verify"), icon: "check"});
        });
    },
});
