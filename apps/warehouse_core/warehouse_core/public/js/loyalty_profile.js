frappe.ui.form.on("POS Profile", {
    refresh(frm) {
        if (frm.is_new() || !frm.doc.custom_vector_loyalty_pilot
            || !frappe.user.has_role(["Sales Manager", "System Manager"])) return;
        frappe.vector_add_inner_button(frm, __("Loyalty Cards"), "credit-card", () => {
            frappe.set_route("List", "Loyalty Card", { company: frm.doc.company });
        });
        frappe.vector_add_inner_button(frm, __("Loyalty Transactions"), "list-checks", () => {
            frappe.set_route("List", "Loyalty Transaction", { company: frm.doc.company });
        });
    },
});
