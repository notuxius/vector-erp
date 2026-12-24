// Keep the framework's billing and fulfilment status intact.
frappe.ui.form.on("Purchase Order", {
    async refresh(frm) {
        const field = frm.fields_dict.custom_purchase_progress;
        if (!field) return;
        const wrap = field.$wrapper.empty();
        if (frm.is_new() || frm.is_dirty()) {
            wrap.text(__("Save the order to attach an invoice and check progress."));
            return;
        }
        const order = frm.doc.name;
        const token = frm.purchase_progress_token = Symbol();
        const {message: row} = await frappe.call({
            method: "warehouse_core.purchasing.progress", type: "GET", args: {order},
        });
        if (frm.doc.name !== order || frm.purchase_progress_token !== token || frm.is_dirty()) return;
        const upload = frm.fields_dict.custom_supplier_bill.$wrapper;
        for (const [selector, icon] of [[".btn-attach", "paperclip"], ["[data-action=clear_attachment]", "x"]]) {
            const control = upload.find(selector);
            if (!control.find("svg").length) control.prepend(frappe.utils.icon(icon, "sm"), " ");
        }
        const {progress, receive} = frappe.vector_purchase;
        const panel = $('<section class="vb-progress">').appendTo(wrap.empty());
        const info = $("<dl>").appendTo(panel);
        for (const [group, label] of [["state", __("Order Status")], ["payment", __("Payment")],
            ["receipt", __("Receipt status")]]) {
            const block = $("<div>").appendTo(info);
            $("<dt>").text(label).appendTo(block);
            $("<dd>").text(progress[group][row[group]]).attr("data-state", row[group]).appendTo(block);
        }
        if (frm.doc.custom_receipt_issue) $("<p>").text(frm.doc.custom_receipt_issue).appendTo(panel);
        const buttons = $('<div class="vb-actions">').appendTo(panel);
        const button = (label, icon, action) => frappe.ui.button({label, icon, variant: "subtle", onclick() {
            if (frm.is_dirty()) return frappe.msgprint(__("Save the document."));
            return action();
        }}).appendTo(buttons);
        const run = async (method, args = {}) => {
            await frappe.call({method: "warehouse_core.purchasing." + method, args: {order, ...args}, freeze: true});
            await frm.reload_doc();
        };
        if (["draft", "open"].includes(row.state) && !row.sent && row.payment !== "paid" && frm.has_perm("write")) {
            button(__("Send for payment"), "send", () => run("send_to_accounts"));
        }
        if (row.sent && row.state === "draft") {
            $("<p>").text(__("Accounting can review this draft. Submit the order before payment.")).appendTo(panel);
        }
        if (row.can_receive) button(__("Receive goods"), "package-plus", () => receive(order));
        if (row.advance || row.invoice) {
            button(row.invoice ? __("Pay supplier invoice") : __("Record advance"), "wallet", async () => {
                const {message} = await frappe.call({
                    method: "erpnext.accounts.doctype.payment_entry.payment_entry.get_payment_entry",
                    args: {dt: row.invoice ? "Purchase Invoice" : "Purchase Order", dn: row.invoice || order},
                    freeze: true,
                });
                frappe.model.sync(message);
                frappe.set_route("Form", message.doctype, message.name);
            });
        }
        if (row.state === "open" && (frappe.model.can_create("Purchase Receipt") || frm.has_perm("write"))) {
            const resolve = Boolean(frm.doc.custom_receipt_issue);
            const label = resolve ? __("Resolve discrepancy") : __("Report discrepancy");
            const icon = resolve ? "check" : "triangle-alert";
            button(label, icon, () => {
                const dialog = frappe.prompt([{fieldname: "note", fieldtype: "Small Text", reqd: 1,
                    label: resolve ? __("Resolution") : __("Receiving discrepancy")}],
                    ({note}) => run("record_issue", {note, resolve: Number(resolve)}), label, label);
                frappe.ui.button.dress(dialog.get_primary_btn(), {label, icon});
            });
        }
        button(__("Refresh"), "refresh-cw", () => frm.reload_doc());
    },
});
