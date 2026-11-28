frappe.ui.form.on("Automation Settings", {
    refresh(frm) {
        if (!frm.is_dirty()) {
            frappe.boot.vector_cod_enabled = Boolean(frm.doc.enable_cod_reconciliation);
            frappe.boot.vector_returns_enabled = Boolean(frm.doc.enable_return_intake);
        }
        if (frm.doc.enable_commerce && !frm.is_dirty()) {
            frappe.vector_add_inner_button(frm, __("Commerce Channels"), "store", () => {
                frappe.set_route("List", "Commerce Channel");
            });
        }
        if (frm.doc.enable_messaging && !frm.is_dirty()) {
            frappe.vector_add_inner_button(frm, __("Messaging Channels"), "messages-square", () => {
                frappe.set_route("List", "Messaging Channel");
            });
        }
        if (frm.doc.enable_payment_checks && !frm.is_dirty()) {
            frappe.vector_add_inner_button(frm, __("Monobank Accounts"), "landmark", () => {
                frappe.set_route("List", "Monobank Account");
            });
        }
        if (frm.doc.enable_cod_reconciliation && !frm.is_dirty()) {
            frappe.vector_add_inner_button(frm, __("COD Reconciliation"), "list-checks", () => {
                frappe.set_route("query-report", "COD Reconciliation");
            });
        }
        if (frm.doc.enable_return_intake && !frm.is_dirty()) {
            frappe.vector_add_inner_button(frm, __("Return Intake Queue"), "package-open", () => {
                frappe.set_route("query-report", "Return Intake Queue");
            });
        }
    },
});
