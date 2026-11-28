frappe.ui.form.on("Delivery Note", {
    refresh(frm) {
        if (!frappe.boot.vector_returns_enabled || frm.doc.docstatus !== 1 || frm.doc.is_return
            || !frappe.user.has_role(["Stock User", "Stock Manager", "System Manager"])
            || !frappe.model.can_create("Delivery Note")) return;
        frappe.vector_add_inner_button(frm, __("Receive Return"), "package-open", async () => {
            const {message} = await frappe.call("warehouse_core.returns.start", {delivery_note: frm.doc.name});
            frappe.set_route("Form", "Return Intake", message);
        });
    },
});
