frappe.ui.form.on("Commerce Channel", {
    refresh(frm) {
        if (frm.is_new()) return;
        if (frm.doc.sync_issue) frm.set_intro(__(frm.doc.sync_issue), "orange");
        frm.set_query("sync_user", () => ({filters: {enabled: 1, user_type: "System User"}}));
        frappe.vector_add_inner_button(frm, __("Commerce Order Inbox"), "inbox", () => {
            frappe.set_route("List", "Commerce Order", {channel: frm.doc.name});
        });
        if (!frappe.boot.vector_commerce_enabled || frm.doc.mode === "Off" || !frm.perm[0]?.write) return;
        if (frm.doc.provider === "Prom.ua") {
            frappe.vector_add_inner_button(frm, __("Fetch Prom.ua Orders"), "download", () => {
                frappe.call({method: "warehouse_core.commerce.fetch_prom_orders",
                    args: {channel: frm.doc.name}, freeze: true}).then(({message}) => {
                    frappe.show_alert(__("Orders in the inbox: {0}", [message.orders.length]));
                    frappe.set_route("List", "Commerce Order", {channel: frm.doc.name});
                });
            });
            return;
        }
        frappe.vector_add_inner_button(frm, __("Import Orders from CSV"), "upload", () => {
            const dialog = new frappe.ui.Dialog({
                title: __("Import Orders from CSV"),
                fields: [{
                    fieldname: "content",
                    fieldtype: "Long Text",
                    label: __("CSV Order Data"),
                    description: __("Use the Vector CSV template and paste up to 500 item rows."),
                    reqd: 1,
                }],
                primary_action_label: __("Import Orders"),
                primary_action(values) {
                    return frappe.call({
                        method: "warehouse_core.commerce.import_orders",
                        args: {channel: frm.doc.name, content: values.content},
                        freeze: true,
                    }).then(({message}) => {
                        dialog.hide();
                        frappe.show_alert(__("Orders in the inbox: {0}", [message.orders.length]));
                        frappe.set_route("List", "Commerce Order", {channel: frm.doc.name});
                    });
                },
            });
            frappe.ui.button.dress(dialog.get_primary_btn(), {label: __("Import Orders"), icon: "upload"});
            dialog.show();
        });
    },
});
