// The child table remains the source of truth, including supplier-specific part numbers.
(() => {
    function sync(frm) {
        const grid = frm.fields_dict.supplier_items?.grid;
        const picker = grid?.supplier_picker;
        if (!picker) return;
        const editable = grid.is_editable() && !grid.cannot_add_rows
            && !grid.df.cannot_add_rows && !grid.df.cannot_delete_rows;
        picker.$trigger.parent().toggle(editable);
        picker.set_disabled(!editable);
        picker.set_value((frm.doc.supplier_items || []).map(row => row.supplier));
        for (const supplier of picker.get_value()) grid.removed_parts.delete(supplier);
        picker.$trigger.find(".es-combobox__pill").removeAttr("title");
    }

    function make_picker(frm, field) {
        const grid = field.grid;
        const page_size = cint(frappe.boot.sysdefaults.link_field_results_limit) || 10;
        const picker = new frappe.ui.MultiCombobox({
            placeholder: __("Add Suppliers"),
            page_size,
            filterable: false,
            async options(txt, {start}) {
                const rows = await frappe.xcall("frappe.desk.search.search_link", {
                    doctype: "Supplier", reference_doctype: "Item Supplier", link_fieldname: "supplier",
                    txt, start, page_length: page_size, keep_order: 1,
                });
                for (const row of rows) {
                    if (row.description === row.label) row.description = "";
                    else if (row.description?.startsWith(row.label + ", ")) {
                        row.description = row.description.slice(row.label.length + 2);
                    }
                }
                return rows;
            },
            on_open() {
                // Frappe creates the multi-select footer after its open callback.
                queueMicrotask(() => {
                    if (picker.status_clear) {
                        frappe.ui.button.dress(picker.status_clear, {label: __("Clear All"), icon: "x"});
                    }
                });
            },
            on_change(values, option, {added}) {
                if (added) {
                    const supplier = option.value;
                    for (const supplier_part_no of grid.removed_parts.get(supplier) || [""]) {
                        frm.add_child("supplier_items", {supplier, supplier_part_no});
                    }
                } else {
                    // Keep each part number if the user reselects a supplier before saving.
                    const selected = new Set(values);
                    for (const row of frm.doc.supplier_items || []) {
                        if (!row.supplier || selected.has(row.supplier)) continue;
                        if (!grid.removed_parts.has(row.supplier)) grid.removed_parts.set(row.supplier, []);
                        grid.removed_parts.get(row.supplier).push(row.supplier_part_no);
                        frappe.model.clear_doc(row.doctype, row.name);
                    }
                }
                frm.dirty();
                frm.refresh_field("supplier_items");
            },
        });
        const wrapper = $('<div class="form-group vector-item-suppliers">').prependTo(field.$wrapper);
        picker.input_el.id = picker.id + "-suppliers";
        $('<label class="control-label">').attr("for", picker.input_el.id).text(__("Suppliers")).appendTo(wrapper);
        picker.$trigger.appendTo(wrapper);
        grid.supplier_picker = picker;
        grid.wrapper.on("change", () => sync(frm));
    }

    frappe.ui.form.on("Item", {
        refresh(frm) {
            const field = frm.fields_dict.supplier_items;
            if (!field?.grid?.wrapper) return;
            if (!field.grid.supplier_picker) make_picker(frm, field);
            field.grid.removed_parts = new Map();
            sync(frm);
        },
    });
    frappe.ui.form.on("Item Supplier", {supplier: sync});
})();
