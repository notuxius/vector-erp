frappe.ui.form.on("Work Order", {
    refresh(frm) {
        if (!frappe.boot.vector_material_planning || frm.doc.docstatus !== 1 ||
            ["Completed", "Stopped", "Closed"].includes(frm.doc.status) ||
            !frappe.model.can_create("Material Request")) return;
        frappe.vector_add_inner_button(frm, __("Prepare Material Request"), "clipboard-list", () => {
            frappe.call({
                method: "warehouse_core.material_planning.prepare_request",
                args: {work_order: frm.doc.name},
                freeze: true,
            }).then(({message}) => {
                if (message.name) {
                    frappe.set_route("Form", "Material Request", message.name);
                } else {
                    frappe.msgprint(__("No purchase shortage is due for this work order."));
                }
            });
        });
    },
});
