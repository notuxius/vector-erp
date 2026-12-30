const return_call = (method, args, type = "POST") =>
    frappe.call({method: "warehouse_core.returns." + method, args, type}).then(result => result.message);

frappe.ui.form.on("Return Intake", {
    async refresh(frm) {
        const name = frm.doc.name;
        if (!frappe.boot.vector_returns_enabled) return;
        const state = await return_call("progress", {name}, "GET");
        if (frm.doc.name !== name) return;
        const escape = value => frappe.utils.escape_html(String(value ?? ""));
        const count = state.lines.some(row => row.received);
        frm.fields_dict.return_progress.$wrapper.html(`
            <div class="table-responsive">
                <table class="table table-bordered" data-layout-table="returns" aria-label="${escape(__("Return Progress"))}">
                    <thead><tr><th>${escape(__("Item"))}</th><th>${escape(__("Available to Return"))}</th>
                    <th>${escape(__("Received Quantity"))}</th></tr></thead>
                    <tbody>${state.lines.map(row => `<tr><th scope="row">${escape(row.item)}</th>
                        <td>${frappe.vector_quantity_html(row.available, row.uom)}</td>
                        <td>${frappe.vector_quantity_html(row.received, row.uom)}</td></tr>`).join("")}</tbody>
                </table>
            </div>${state.invoice_state ? `<p>${escape(state.invoice_state)}</p>` : ""}
            ${state.credit_settlement ? `<p>${escape(state.credit_settlement)}</p>` : ""}`);
        if (state.return_delivery) {
            frappe.vector_add_inner_button(frm, __("Open Stock Return"), "truck",
                () => frappe.set_route("Form", "Delivery Note", state.return_delivery));
            if (state.return_status === 0 && frappe.model.can_delete("Delivery Note")
                && frappe.user.has_role(["Stock User", "Stock Manager", "System Manager"])) {
                frappe.vector_add_inner_button(frm, __("Reopen Scans"), "undo-2", () => {
                    frappe.confirm(__("Discard the draft and reopen scans? The scan history will be kept."), async () => {
                        await return_call("reopen", {name});
                        await frm.reload_doc();
                    });
                });
            }
        } else if (frappe.model.can_create("Delivery Note") &&
                frappe.user.has_role(["Stock User", "Stock Manager", "System Manager"])) {
            frappe.vector_add_inner_button(frm, __("Scan Returned Items"), "scan-line", () => scan_return_items(frm));
            if (count) {
                frappe.vector_add_inner_button(frm, __("Undo Last Scan"), "undo-2", async () => {
                    await return_call("undo", {name});
                    await frm.reload_doc();
                });
                frappe.vector_add_inner_button(frm, __("Prepare Stock Return"), "file-plus", () => prepare_return(frm));
            }
        }
        if (state.invoice && !state.credit_note) {
            frappe.vector_add_inner_button(frm, __("Open Linked Invoice"), "receipt",
                () => frappe.set_route("Form", "Sales Invoice", state.invoice));
        }
        if (state.credit_note && state.credit_status !== 2) {
            frappe.vector_add_inner_button(frm, __("Open Credit Note"), "receipt",
                () => frappe.set_route("Form", "Sales Invoice", state.credit_note));
        } else if (state.ready_for_credit && frappe.model.can_create("Sales Invoice")) {
            frappe.vector_add_inner_button(frm, __("Prepare Credit Note"), "file-plus", async () => {
                const credit = await return_call("prepare_credit", {name});
                frappe.set_route("Form", "Sales Invoice", credit);
            });
        }
    },
});

function scan_return_items(frm) {
    const name = frm.doc.name;
    const title = __("Scan Returned Items");
    let busy = false;
    let changed = false;
    const dialog = new frappe.ui.Dialog({
        title,
        fields: [{fieldname: "code", label: __("Barcode or Serial Number"), fieldtype: "Data", reqd: 1},
            {fieldname: "feedback", fieldtype: "HTML"}],
        primary_action_label: __("Record Scan"),
        primary_action({code}) { return record(code); },
        onhide() { if (changed && frm.doc.name === name) frm.reload_doc(); },
    });
    const input = dialog.fields_dict.code.$input.attr("aria-label", __("Barcode or Serial Number"));
    const feedback = $("<div role='status' aria-live='polite'></div>").appendTo(dialog.fields_dict.feedback.$wrapper);
    const primary = dialog.get_primary_btn();
    dialog.$wrapper.attr("aria-label", title);
    frappe.ui.button.dress(primary, {label: __("Record Scan"), icon: "scan-line"});
    async function record(code) {
        if (busy || !code) return;
        busy = true;
        primary.prop("disabled", true);
        feedback.empty();
        try {
            const result = await return_call("scan", {name, code});
            changed = true;
            feedback.text(__("Total received for {0} is {1} {2}.", [result.item, result.received, __(result.uom)]));
            await dialog.set_value("code", "");
        } finally {
            busy = false;
            primary.prop("disabled", false);
            input.focus().select();
        }
    }
    input.on("keydown", event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.stopPropagation();
        record(input.val()).catch(() => {});
    });
    dialog.show();
}

function prepare_return(frm) {
    const title = __("Prepare Stock Return");
    const dialog = new frappe.ui.Dialog({
        title,
        fields: [
            {fieldname: "disposition", label: __("Return Disposition"), fieldtype: "Select", reqd: 1,
                options: ["Restock", "Inspection"].map(value => ({value, label: __(value)}))},
            {fieldname: "warehouse", label: __("Receiving Warehouse"), fieldtype: "Link", options: "Warehouse", reqd: 1,
                get_query: () => ({filters: {company: frm.doc.company, is_group: 0, disabled: 0}})},
        ],
        primary_action_label: title,
        async primary_action(values) {
            const delivery = await return_call("prepare_stock", {name: frm.doc.name, ...values});
            dialog.hide();
            frappe.set_route("Form", "Delivery Note", delivery);
        },
    });
    dialog.$wrapper.attr("aria-label", title);
    frappe.ui.button.dress(dialog.get_primary_btn(), {label: title, icon: "file-plus"});
    dialog.show();
}
