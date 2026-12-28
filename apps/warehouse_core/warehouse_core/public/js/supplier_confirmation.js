frappe.ui.form.on("Payment Entry", {
    refresh(frm) {
        const doc = frm.doc;
        if (doc.docstatus !== 1 || doc.party_type !== "Supplier" || doc.payment_type !== "Pay" ||
            doc.custom_supplier_proof_queued || !frm.has_perm("submit") || !frm.has_perm("email")) return;
        frappe.vector_add_inner_button(frm, __("Send payment confirmation"), "mail", async () => {
            const payment = doc.name;
            const {message: options} = await frappe.call({
                method: "warehouse_core.purchase_mail.confirmation_options", type: "GET", args: {payment},
            });
            if (frm.doc.name !== payment) return;
            const {sender, recipient, files, subject, body} = options;
            const label = __("Queue email to supplier");
            const dialog = new frappe.ui.Dialog({
                title: __("Send payment confirmation"),
                fields: [
                    {fieldname: "preview", fieldtype: "HTML"},
                    {fieldname: "file", label: __("Bank confirmation"), fieldtype: "Select", reqd: 1,
                        options: files.map(f => ({label: f.file_name, value: f.name})), default: files[0].name},
                    {fieldname: "link", fieldtype: "HTML"},
                    {fieldname: "checked", fieldtype: "Check", reqd: 1,
                        label: __("I checked the recipient and the selected bank confirmation.")},
                ],
                primary_action_label: label,
                async primary_action({file, checked}) {
                    if (!checked || frm.doc.name !== payment) return;
                    const content_hash = files.find(f => f.name === file).content_hash;
                    dialog.disable_primary_action();
                    try {
                        await frappe.call({method: "warehouse_core.purchase_mail.send_confirmation",
                            args: {payment, file, recipient, sender, content_hash}, freeze: true});
                        dialog.hide();
                        frappe.show_alert({message: __("Payment confirmation queued"), indicator: "green"});
                        await frm.reload_doc();
                    } finally {
                        dialog.enable_primary_action();
                    }
                },
            });
            const preview = () => {
                const file = files.find(f => f.name === dialog.get_value("file"));
                dialog.set_value("checked", 0);
                const link = dialog.fields_dict.link.$wrapper.empty();
                if (file) $("<a>", {href: file.file_url, target: "_blank", rel: "noopener noreferrer"})
                    .text(file.file_name).appendTo(link);
            };
            for (const line of [__("From"), sender, __("To"), recipient, subject, body]) {
                $("<div>").text(line).appendTo(dialog.fields_dict.preview.$wrapper);
            }
            frappe.ui.button.dress(dialog.get_primary_btn(), {label, icon: "send"});
            dialog.fields_dict.file.df.onchange = preview;
            dialog.show();
            preview();
        });
    },
});
