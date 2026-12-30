// Minimums belong to the item and warehouse together. Save them independently of Item edits.
(() => {
    const doctype = "Stock Minimum";
    const format = new Intl.NumberFormat(document.documentElement.lang, {maximumFractionDigits: 9});

    async function edit(frm, stock_uom, rows, row) {
        const item_code = frm.doc.name;
        const doc = row && await frappe.xcall("frappe.client.get", {doctype, name: row.name}, "GET");
        if (frm.doc.name !== item_code) return;
        if (doc && (doc.item_code !== item_code || doc.warehouse !== row.warehouse)) return refresh(frm);
        const filters = {disabled: 0, is_group: 0, is_rejected_warehouse: 0, warehouse_type: ["!=", "Transit"]};
        if (!doc && rows.length) filters.name = ["not in", rows.map(r => r.warehouse)];
        const dialog = new frappe.ui.Dialog({
            title: frappe.utils.escape_html(__("Stock Minimum") + " · " + item_code),
            fields: [
                {fieldname: "warehouse", fieldtype: "Link", options: "Warehouse", label: __("Warehouse"),
                    reqd: 1, read_only: !!doc, default: doc?.warehouse,
                    get_query: () => ({filters})},
                {fieldname: "minimum_qty", fieldtype: "Float", reqd: 1, non_negative: 1,
                    label: frappe.utils.escape_html(__("Minimum available quantity") + " · " + __(stock_uom)),
                    default: doc?.minimum_qty ?? 0},
            ],
            primary_action_label: __("Save"),
            async primary_action({warehouse, minimum_qty}) {
                dialog.disable_primary_action();
                try {
                    if (doc) {
                        await frappe.xcall("frappe.client.save", {doc: {...doc, minimum_qty}});
                    } else {
                        await frappe.db.insert({doctype, item_code, warehouse, minimum_qty});
                    }
                    dialog.hide();
                    if (frm.doc.name === item_code) await refresh(frm);
                } finally {
                    dialog.enable_primary_action();
                }
            },
        });
        frappe.ui.button.dress(dialog.get_primary_btn(), {label: __("Save"), icon: "save"});
        dialog.show();
    }

    async function refresh(frm) {
        const field = frm.fields_dict.custom_stock_minimums;
        if (!field) return;
        const item = frm.doc;
        const visible = !frm.is_new() && !item.disabled && item.is_stock_item && item.is_purchase_item &&
            !item.has_variants && frappe.model.can_read(doctype);
        frm.toggle_display("custom_stock_minimums_section", visible);
        const wrap = field.$wrapper.empty();
        if (!visible) return;
        const panel = $('<div class="mb-3">').text(__("Loading…")).appendTo(wrap);
        const unit = item.stock_uom;
        let rows;
        try {
            rows = await frappe.xcall("frappe.client.get_list", {
                doctype, filters: {item_code: item.name}, fields: ["name", "warehouse", "minimum_qty"],
                order_by: "warehouse asc", limit_page_length: 0,
            }, "GET");
        } catch {
            panel.text(__("Failed to load data."));
            return;
        }
        panel.empty();
        if (rows.length) {
            const table = $('<table class="table table-bordered mb-2">')
                .appendTo($('<div class="table-responsive">').appendTo(panel));
            const head = $("<tr>").appendTo($("<thead>").appendTo(table));
            $("<th>").text(__("Warehouse")).appendTo(head);
            $('<th class="text-right">').text(__("Minimum")).appendTo(head);
            const writable = frappe.model.can_write(doctype);
            if (writable) $('<th class="text-right">').text(__("Actions")).appendTo(head);
            const body = $("<tbody>").appendTo(table);
            for (const row of rows) {
                const tr = $("<tr>").appendTo(body);
                const warehouse = __(row.warehouse, null, "Warehouse");
                $('<td class="align-middle text-break">').text(warehouse).appendTo(tr);
                $('<td class="align-middle text-right">').html(frappe.vector_quantity_html(
                    row.minimum_qty, unit, format.format)).appendTo(tr);
                if (writable) frappe.ui.button({label: __("Edit"), icon: "pencil", variant: "subtle",
                    attrs: {"aria-label": __("Edit") + " · " + warehouse}, onclick: () => edit(frm, unit, rows, row)})
                    .appendTo($('<td class="align-middle text-right">').appendTo(tr))
                    .find(".es-button__label").addClass("d-none d-sm-inline");
            }
        } else {
            $('<p class="text-muted">').text(__("No records found")).appendTo(panel);
        }
        if (frappe.model.can_create(doctype)) {
            frappe.ui.button({label: __("Add"), icon: "plus", onclick: () => edit(frm, unit, rows)}).appendTo(panel);
        }
    }

    frappe.ui.form.on("Item", {refresh});
})();
