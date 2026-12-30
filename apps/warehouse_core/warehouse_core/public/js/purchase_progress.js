// Keep the framework's billing and fulfilment status intact.
frappe.ui.form.on("Purchase Order", {
    async refresh(frm) {
        const field = frm.fields_dict.custom_purchase_progress;
        if (!field) return;
        const grid = frm.fields_dict.custom_inbound_waybills?.grid?.wrapper;
        for (const [selector, icon] of [[".grid-add-row", "plus"], [".grid-remove-rows", "trash-2"],
            [".grid-remove-all-rows", "trash-2"], [".grid-duplicate-rows", "copy"],
            [".grid-edit-rows", "pencil"], [".grid-add-multiple-rows", "list-plus"]]) {
            const control = grid?.find(selector);
            if (control?.length && !control.find("svg").length) {
                control.prepend(frappe.utils.icon(icon, "sm"), " ");
            }
        }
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
            ["receipt", __("Receipt status")], ["accounting", __("Accounting")]]) {
            const block = $("<div>").appendTo(info);
            $("<dt>").text(label).appendTo(block);
            $("<dd>").text(progress[group][row[group]]).attr("data-state", row[group]).appendTo(block);
        }
        if (row.awaiting_payment) $("<p>").text(__("Send the supplier invoice to accounting and pay in full before receipt.")).appendTo(panel);
        if (row.awaiting_completion) $("<p>").text(__("Awaiting warehouse confirmation")).appendTo(panel);
        if (row.state === "done") frm.page.set_indicator(__("Fulfilled"), "green");
        else if (frm.doc.docstatus === 1 && frm.doc.custom_order_process && frm.doc.status === "Completed") {
            frm.page.set_indicator(progress.state[row.state], "blue");
        }
        if (frm.doc.custom_receipt_issue) $("<p>").text(frm.doc.custom_receipt_issue).appendTo(panel);
        frappe.vector_purchase.shipment(row, panel, frm);
        const buttons = $('<div class="vb-actions">').appendTo(panel);
        const button = (label, icon, action) => frappe.ui.button({label, icon, variant: "subtle", onclick() {
            if (frm.is_dirty()) return frappe.msgprint(__("Save the document."));
            return action();
        }}).appendTo(buttons);
        const run = async (method, args = {}) => {
            await frappe.call({method: "warehouse_core.purchasing." + method, args: {order, ...args}, freeze: true});
            await frm.reload_doc();
        };
        if (["draft", "open"].includes(row.state) && frm.has_perm("write")) {
            button(__("Invoice from email"), "mail", async () => {
                if (frm.is_dirty()) return frappe.msgprint(__("Save the document."));
                const modified = frm.doc.modified;
                const {message} = await frappe.call({method: "warehouse_core.purchase_mail.invoice_emails",
                    args: {order}, type: "GET", freeze: true});
                if (frm.doc.name !== order || frm.doc.modified !== modified || frm.is_dirty()) return;
                if (message.notice) return frappe.msgprint(message.notice);
                const dialog = new frappe.ui.Dialog({
                    title: __("Invoice from email"),
                    fields: [{fieldtype: "HTML", fieldname: "invoices"}],
                });
                const list = dialog.fields_dict.invoices.$wrapper;
                $("<p>").text(__("Check the sender, order and amount before attaching a file. Everyone who can read this order can open it.")).appendTo(list);
                if (frm.doc.custom_supplier_bill) {
                    $("<p>").addClass("text-warning").text(__("Selecting a file will replace the current invoice.")).appendTo(list);
                }
                for (const mail of message.rows) {
                    const item = $('<div class="border-top py-3 text-break">').appendTo(list);
                    $("<strong>").text(mail.subject).appendTo(item);
                    $('<div class="text-muted mb-2">').text(mail.sender + " · " +
                        frappe.datetime.str_to_user(mail.date)).appendTo(item);
                    $('<a target="_blank" rel="noopener noreferrer" class="mr-2">')
                        .attr("href", mail.url).text(mail.filename).appendTo(item);
                    frappe.ui.button({label: __("Attach invoice"), icon: "paperclip", variant: "subtle",
                        onclick: async () => {
                            if (frm.doc.name !== order || frm.is_dirty()) return frappe.msgprint(__("Save the document."));
                            await frappe.call({method: "warehouse_core.purchase_mail.attach_invoice",
                                args: {order, file: mail.file, modified}, freeze: true});
                            dialog.hide();
                            await frm.reload_doc();
                        }}).appendTo(item);
                }
                dialog.show();
            });
        }
        if (["draft", "open"].includes(row.state) && !row.sent && (row.payment !== "paid" || row.awaiting_payment) && frm.has_perm("write")
            && (!frm.doc.custom_order_process || frappe.user.has_role(["Purchase User", "Purchase Manager"]))) {
            button(__("Send for payment"), "send", () => run("send_to_accounts"));
        }
        if (row.sent && row.state === "draft") {
            $("<p>").text(__("Accounting can review this draft. Submit the order before payment.")).appendTo(panel);
        }
        if (row.can_complete) button(__("Complete purchase"), "package-check", async () => {
            await frappe.call({method: "warehouse_core.order_workflow.complete",
                args: {doctype: "Purchase Order", order}, freeze: true});
            await frm.reload_doc();
        });
        if (frappe.vector_purchase.canReceiveDirectly(row)) button(__("Receive goods"), "package-plus", () => receive(order));
        if (row.advance || row.invoice) {
            button(row.invoice ? __("Pay supplier invoice") : __("Record advance"), "wallet",
                () => frappe.vector_purchase.pay(order));
        }
        if (row.can_bill) button(__("Prepare supplier invoice"), "file-plus", () => frappe.vector_purchase.bill(row));
        if (row.duplicate) $("<p>").attr("data-state", "review").text(frappe.vector_purchase.duplicateWarning).appendTo(panel);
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
