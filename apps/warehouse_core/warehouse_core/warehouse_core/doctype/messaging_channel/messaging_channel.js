frappe.ui.form.on("Messaging Channel", {
    refresh(frm) {
        if (!frm.is_new()) {
            frappe.vector_add_inner_button(frm, __("Customer Messages"), "messages-square", () => {
                frappe.set_route("List", "Vector Message", {channel: frm.doc.name});
            });
        }
    },
});
