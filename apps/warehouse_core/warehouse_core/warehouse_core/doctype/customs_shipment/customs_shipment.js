frappe.ui.form.on("Customs Shipment", {
    setup(frm) {
        frm.fields_dict.items.grid.cannot_add_rows = true;
        frm.set_query("purchase_order", () => ({filters: {docstatus: 1}}));
    },
    onload(frm) {
        if (frm.is_new() && frm.doc.purchase_order && !frm.doc.items?.some(row => row.order_item)) {
            return frm.trigger("purchase_order");
        }
    },
    async purchase_order(frm) {
        const {purchase_order, name} = frm.doc;
        if (!frm.is_new() || (frm.customs_source?.name === name && frm.customs_source.purchase_order === purchase_order)) return;
        frm.customs_source = {name, purchase_order};
        frm.clear_table("items");
        await frm.set_value({supplier: "", company: "", currency: "", exchange_rate: 0});
        frm.refresh_field("items");
        if (!purchase_order) return;
        const {message} = await frappe.call({
            method: "warehouse_core.warehouse_core.doctype.customs_shipment.customs_shipment.order_details",
            args: {purchase_order}, freeze: true,
        });
        if (frm.doc.name !== name || frm.doc.purchase_order !== purchase_order) return;
        const {items, ...details} = message;
        await frm.set_value(details);
        for (const row of items) frm.add_child("items", row);
        frm.refresh_field("items");
        if (!items.length) {
            frappe.msgprint(__("All parts on this order are already assigned to customs shipments."));
        }
    },
    refresh(frm) {
        if (frm.is_new() || frm.perm[0].write) {
            frappe.vector_add_inner_button(frm, __("Recalculate costs"), "calculator", () =>
                frm.call({method: "calculate_costs", doc: frm.doc, freeze: true}));
        }
        for (const key of ["invoice_file", "packing_file", "waybill_file", "declaration_file"]) {
            const wrapper = frm.fields_dict[key].$wrapper;
            for (const [selector, icon] of [[".btn-attach", "paperclip"], ["[data-action=clear_attachment]", "x"]]) {
                const button = wrapper.find(selector);
                if (button.length && !button.find("svg").length) button.prepend(frappe.utils.icon(icon, "sm"));
            }
        }
    },
});
