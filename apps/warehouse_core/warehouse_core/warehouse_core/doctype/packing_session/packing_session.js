const packing_method = "warehouse_core.packing.";

frappe.ui.form.on("Packing Session", {
    async refresh(frm) {
        const name = frm.doc.name;
        const rows = await packing_call("progress", {name}, "GET");
        if (frm.doc.name !== name) return;
        show_packing_progress(frm, rows);
        if (frm.doc.delivery_note) {
            frappe.vector_add_inner_button(frm, __("Open Delivery Note"), "truck",
                () => frappe.set_route("Form", "Delivery Note", frm.doc.delivery_note));
            if (frm.doc.status === "Delivery Draft" && frappe.model.can_delete("Delivery Note")) {
                frappe.vector_add_inner_button(frm, __("Reopen Scans"), "undo-2", () => {
                    frappe.confirm(__("Discard the draft and reopen scans? The scan history will be kept."), async () => {
                        await packing_call("reopen", {name});
                        await frm.reload_doc();
                    });
                });
            }
            if (["Delivery Draft", "Dispatched"].includes(frm.doc.status) && frappe.model.can_create("Nova Poshta Shipment")) {
                frappe.vector_add_inner_button(frm, __("Prepare Nova Poshta Draft"), "file-plus", async () => {
                    const result = await packing_call("prepare_waybill", {name}, "GET");
                    if (result.name) return frappe.set_route("Form", "Nova Poshta Shipment", result.name);
                    frappe.new_doc("Nova Poshta Shipment", result.values);
                });
            }
            return;
        }
        if (!frappe.model.can_create("Delivery Note")) return;
        frappe.vector_add_inner_button(frm, __("Scan Package Items"), "scan-line", () => scan_package(frm));
        frappe.vector_add_inner_button(frm, __("Change Packing Quantity"), "list-filter", () => edit_packing_quantity(frm, rows));
        if (rows.some(row => row.packed_qty > 0)) {
            frappe.vector_add_inner_button(frm, __("Undo Last Scan"), "undo-2", async () => {
                await packing_call("undo_scan", {name});
                await frm.reload_doc();
            });
        }
        if (frm.doc.status === "Ready to Dispatch") {
            frappe.vector_add_inner_button(frm, __("Prepare Delivery Draft"), "file-plus", async () => {
                const delivery = await packing_call("prepare_delivery", {name});
                frappe.set_route("Form", "Delivery Note", delivery);
            });
        }
    },
});

async function packing_call(action, args, type = "POST", freeze = true) {
    return (await frappe.call({method: packing_method + action, args, type, freeze})).message;
}

function show_packing_progress(frm, rows) {
    const escape = value => frappe.utils.escape_html(String(value ?? ""));
    const qty = (value, uom) => frappe.vector_quantity_html(value, uom, frappe.vector_format_qty);
    const headings = ["Item", "Stock UOM", "Planned Quantity", "Packed Quantity", "Quantity Left to Pack"];
    frm.fields_dict.packing_progress.$wrapper.html(`
        <div class="table-responsive">
            <table class="table table-bordered" data-layout-table="packing" aria-label="${escape(__("Packing Progress"))}">
                <thead><tr>${headings.map(label => `<th scope="col">${escape(__(label))}</th>`).join("")}</tr></thead>
                <tbody>${rows.map(row => `<tr>
                    <th scope="row">${escape(row.item_code)}${row.serialized ? ` <span class="text-muted">· ${escape(__("Scan Serial Number"))}</span>` : ""}</th>
                    <td>${escape(__(row.uom))}</td><td>${qty(row.stock_qty, row.uom)}</td>
                    <td>${qty(row.packed_qty, row.uom)}</td><td>${qty(row.stock_qty - row.packed_qty, row.uom)}</td>
                </tr>`).join("")}</tbody>
            </table>
        </div>`);
}

function scan_package(frm) {
    let waiting = false;
    let changed = false;
    const name = frm.doc.name;
    const dialog = new frappe.ui.Dialog({
        title: __("Scan Package Items"),
        fields: [
            {fieldname: "code", fieldtype: "Data", label: __("Barcode or Serial Number"), reqd: 1},
            {fieldname: "feedback", fieldtype: "HTML"},
        ],
        primary_action_label: __("Record Scan"),
        primary_action(values) { return record(values.code); },
        onhide() { if (changed && frm.doc.name === name) frm.reload_doc(); },
    });
    const input = dialog.fields_dict.code.$input;
    dialog.$wrapper.attr({role: "dialog", "aria-label": __("Scan Package Items")});
    input.attr("aria-label", __("Barcode or Serial Number"));
    const feedback = $("<div role='status' aria-live='polite'></div>").appendTo(dialog.fields_dict.feedback.$wrapper);
    const primary = dialog.get_primary_btn();
    frappe.ui.button.dress(primary, {label: __("Record Scan"), icon: "scan-line"});

    async function record(code) {
        if (waiting || !code) return;
        waiting = true;
        primary.prop("disabled", true);
        try {
            const result = await packing_call("pack_scan", {name, code}, "POST", false);
            changed = true;
            feedback.text(__("Packed {0} × {1} {2}.", [result.item, result.qty, __(result.uom)]));
            await dialog.set_value("code", "");
            show_packing_progress(frm, await packing_call("progress", {name}, "GET", false));
        } finally {
            waiting = false;
            primary.prop("disabled", false);
            input.focus().select();
        }
    }
    input.on("keydown", event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.stopPropagation();
        record(input.val()).catch(() => {}); // frappe.call displays the server validation message.
    });
    dialog.show();
    input.focus();
}

function edit_packing_quantity(frm, rows) {
    const dialog = new frappe.ui.Dialog({
        title: __("Change Packing Quantity"),
        fields: [
            {fieldname: "line", fieldtype: "Select", label: __("Order Item"), reqd: 1,
                options: rows.map(row => ({value: row.line, label: `${row.idx} · ${row.item_code} · ${__(row.uom)}`}))},
            {fieldname: "quantity", fieldtype: "Float", label: __("Quantity in Stock Units"), reqd: 1},
        ],
        primary_action_label: __("Apply Quantity"),
        async primary_action({line, quantity}) {
            await packing_call("set_quantity", {name: frm.doc.name, line, quantity: String(quantity)});
            dialog.hide();
            await frm.reload_doc();
        },
    });
    frappe.ui.button.dress(dialog.get_primary_btn(), {label: __("Apply Quantity"), icon: "check"});
    dialog.show();
}
