// Save thresholds independently of Item edits.
(() => {
    const doctype = "Stock Minimum";
    const format = new Intl.NumberFormat(document.documentElement.lang, {maximumFractionDigits: 9});

    const individual = "Specific warehouse";
    const shared = "Same for each warehouse";
    const combined = "Total across warehouses";
    const labels = {[individual]: __("Specific warehouse"), [shared]: __("Same for each warehouse"),
        [combined]: __("Total across warehouses")};

    async function edit(frm, stock_uom, rows, row) {
        const item_code = frm.doc.name;
        const doc = row && await frappe.xcall("frappe.client.get", {doctype, name: row.name}, "GET");
        if (frm.doc.name !== item_code) return;
        if (doc && (doc.item_code !== item_code || doc.warehouse !== row.warehouse)) return refresh(frm);
        const filters = {disabled: 0, is_group: 0, is_rejected_warehouse: 0, warehouse_type: ["!=", "Transit"]};
        const used = rows.map(r => r.warehouse).filter(Boolean);
        if (!doc && used.length) filters.name = ["not in", used];
        const existingShared = rows.find(r => !r.warehouse);
        const choices = doc ? (doc.warehouse ? [individual] : [combined, shared]) :
            existingShared ? [individual] : [individual, shared, combined];
        const initial = doc?.minimum_scope || (rows.length ? individual : combined);
        let syncHistory = () => {};
        const update = () => {
            const manual = dialog.get_value("manual_target");
            if (!!dialog.fields_dict.recommended_qty.df.read_only !== !manual)
                dialog.set_df_property("recommended_qty", "read_only", !manual);
            if (!manual) dialog.set_value("recommended_qty", flt(2 * dialog.get_value("minimum_qty"), 9));
        };
        const dialog = new frappe.ui.Dialog({
            title: frappe.utils.escape_html(__("Stock Minimum") + " · " + item_code),
            fields: [
                {fieldname: "minimum_scope", fieldtype: "Select", label: __("Minimum scope"),
                    options: choices.map(value => ({value, label: labels[value]})),
                    default: initial, read_only: choices.length === 1,
                    onchange() {
                        const local = dialog.get_value("minimum_scope") === individual;
                        dialog.set_df_property("warehouse", "hidden", !local);
                        dialog.set_df_property("warehouse", "reqd", local);
                        syncHistory();
                    }},
                {fieldname: "warehouse", fieldtype: "Link", options: "Warehouse", label: __("Warehouse"),
                    hidden: initial !== individual, reqd: initial === individual,
                    read_only: !!doc?.warehouse, default: doc?.warehouse,
                    get_query: () => ({filters}), onchange: () => syncHistory()},
                {fieldname: "minimum_qty", fieldtype: "Float", reqd: 1, non_negative: 1,
                    label: frappe.utils.escape_html(__("Minimum available quantity") + " · " + __(stock_uom)),
                    default: doc?.minimum_qty ?? 0},
                {fieldname: "manual_target", fieldtype: "Check", label: __("Set recommended stock manually"),
                    default: doc?.manual_target || 0, onchange: update},
                {fieldname: "recommended_qty", fieldtype: "Float", non_negative: 1,
                    label: frappe.utils.escape_html(__("Recommended stock") + " · " + __(stock_uom)),
                    default: doc?.manual_target ? doc.recommended_qty : 2 * (doc?.minimum_qty || 0),
                    read_only: !doc?.manual_target},
            ],
            primary_action_label: __("Save"),
            async primary_action(values) {
                if (choices.length === 1) values.minimum_scope = choices[0];
                if (values.minimum_scope !== individual) values.warehouse = "";
                if (!values.manual_target) values.recommended_qty = flt(2 * values.minimum_qty, 9);
                dialog.disable_primary_action();
                try {
                    if (doc) {
                        await frappe.xcall("frappe.client.save", {doc: {...doc, ...values}});
                    } else {
                        await frappe.db.insert({doctype, item_code, ...values});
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
        dialog.get_input("minimum_qty").on("input", update);
        if (frappe.model.can_read("Stock Ledger Entry") && frappe.model.can_read("Purchase Receipt") &&
            frappe.model.can_read("Purchase Order")) {
            const hint = $('<p class="text-muted mt-2">');
            const button = frappe.ui.button({label: __("Estimate from history"), icon: "chart-no-axes-column", variant: "subtle",
                async onclick() {
                    const warehouse = dialog.get_value("warehouse");
                    if (!warehouse) return;
                    const result = await frappe.xcall("warehouse_core.purchasing.stock_history",
                        {item: item_code, warehouse}, "GET");
                    if (warehouse !== dialog.get_value("warehouse") || dialog.get_value("minimum_scope") !== individual) return;
                    hint.text(result ? __("90-day usage: {0} · Median delivery: {1} days · Suggested stock: {2}",
                        [format.format(result.used), format.format(result.days),
                         format.format(flt(dialog.get_value("minimum_qty")) + result.buffer)]) :
                        __("Not enough usage or delivery history."));
                }}).appendTo(dialog.body);
            hint.appendTo(dialog.body);
            syncHistory = () => {
                button.toggle(dialog.get_value("minimum_scope") === individual && !!dialog.get_value("warehouse"));
                hint.empty();
            };
            dialog.get_input("minimum_qty").on("input", () => hint.empty());
            syncHistory();
        }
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
                doctype, filters: {item_code: item.name}, fields: ["name", "warehouse", "minimum_scope", "minimum_qty", "recommended_qty", "manual_target"],
                order_by: "warehouse asc", limit_page_length: 0,
            }, "GET");
        } catch {
            panel.text(__("Failed to load data."));
            return;
        }
        panel.empty();
        const total = rows.some(r => r.minimum_scope === combined);
        if (total) $("<p>").text(__("The shared total replaces individual minimums until you change the scope.")).appendTo(panel);
        if (rows.length) {
            const table = $('<table class="table table-bordered mb-2">')
                .appendTo($('<div class="table-responsive">').appendTo(panel));
            const head = $("<tr>").appendTo($("<thead>").appendTo(table));
            $("<th>").text(__("Warehouse")).appendTo(head);
            $('<th class="text-right">').text(__("Minimum")).appendTo(head);
            $('<th class="text-right">').text(__("Recommended stock")).appendTo(head);
            const writable = frappe.model.can_write(doctype);
            if (writable) $('<th class="text-right">').text(__("Actions")).appendTo(head);
            const body = $("<tbody>").appendTo(table);
            for (const row of rows) {
                const tr = $("<tr>").appendTo(body);
                const warehouse = row.warehouse ? __(row.warehouse, null, "Warehouse") : labels[row.minimum_scope];
                if (total && row.warehouse) tr.addClass("text-muted");
                $('<td class="align-middle text-break">').text(warehouse).appendTo(tr);
                $('<td class="align-middle text-right">').html(frappe.vector_quantity_html(
                    row.minimum_qty, unit, format.format)).appendTo(tr);
                $('<td class="align-middle text-right">').html(frappe.vector_quantity_html(
                    row.manual_target ? row.recommended_qty : 2 * row.minimum_qty, unit, format.format)).appendTo(tr);
                if (writable) frappe.ui.button({label: __("Edit"), icon: "pencil", variant: "subtle",
                    attrs: {"aria-label": __("Edit") + " · " + warehouse}, onclick: () => edit(frm, unit, rows, row)})
                    .appendTo($('<td class="align-middle text-right">').appendTo(tr))
                    .find(".es-button__label").addClass("d-none d-sm-inline");
            }
        } else {
            $('<p class="text-muted">').text(__("No records found")).appendTo(panel);
        }
        if (!total && frappe.model.can_create(doctype)) {
            frappe.ui.button({label: __("Add"), icon: "plus", onclick: () => edit(frm, unit, rows)}).appendTo(panel);
        }
    }

    frappe.ui.form.on("Item", {refresh});
})();
