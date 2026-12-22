frappe.ui.form.on("Purchase Order", {
    refresh(frm) {
        if (frm.doc.docstatus !== 1 || !frappe.model.can_read("Customs Shipment")
            || !frappe.vector_module_link_allowed({type: "DocType", link_to: "Customs Shipment"})) return;
        const order = {purchase_order: frm.doc.name};
        if (frappe.model.can_create("Customs Shipment")) {
            frappe.vector_add_inner_button(frm, __("New customs shipment"), "package-plus",
                () => frappe.new_doc("Customs Shipment", order));
        }
        frappe.vector_add_inner_button(frm, __("Customs shipments"), "truck",
            () => frappe.set_route("List", "Customs Shipment", order), __("View"));
    },
});
