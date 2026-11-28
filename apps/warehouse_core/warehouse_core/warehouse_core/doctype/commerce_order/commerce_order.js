frappe.ui.form.on("Commerce Order", {
    async refresh(frm) {
        if (frm.doc.review_reason) {
            frm.set_intro(__(frm.doc.review_reason), "orange");
        }
        if (frm.doc.sales_order) {
            frappe.vector_order_profitability_actions(frm, frm.doc.sales_order);
            if (frm.doc.status === "Needs Review" && frappe.user.has_role(["Sales Manager", "System Manager"])) {
                const snapshot = {name: frm.doc.name, revision: frm.doc.modified};
                const {message} = await frappe.db.get_value("Sales Order", frm.doc.sales_order, "docstatus");
                if (frm.doc.name !== snapshot.name || !message) return;
                const resolve = (discard, prompt) => frappe.confirm(prompt, async () => {
                    await frappe.call("warehouse_core.commerce.resolve_source_change", {...snapshot, discard});
                    await frm.reload_doc();
                });
                frappe.vector_add_inner_button(frm, __("Mark Source Change Reviewed"), "clipboard-check", () => {
                    resolve(0, __("Confirm that you compared the latest source data with the linked Sales Order."));
                });
                if (message.docstatus === 0 && frappe.model.can_delete("Sales Order")) {
                    frappe.vector_add_inner_button(frm, __("Discard Commerce Draft"), "trash-2", () => {
                        resolve(1, __("Discard this unsubmitted Sales Order so you can process the latest source data?"));
                    });
                }
            }
            return;
        }
        if (frm.doc.status === "Source Cancelled" ||
            !frappe.boot.vector_commerce_enabled || !frappe.model.can_create("Sales Order")) return;
        const act = (method, args = {}) => {
            frappe.call({method: "warehouse_core.commerce." + method,
                args: {name: frm.doc.name, ...args}, freeze: true})
                .then(({message}) => {
                    if (message.sales_order) {
                        frappe.set_route("Form", "Sales Order", message.sales_order);
                    } else {
                        frm.reload_doc();
                    }
                });
        };
        const marketOrder = JSON.parse(frm.doc.source_data || "{}").source === "Prom.ua";
        frappe.vector_add_inner_button(frm, __("Prepare Draft Order"), "file-plus", () => {
            if (!marketOrder) return act("prepare_draft");
            const dialog = frappe.prompt([
                {fieldname: "customer", label: __("Customer"), fieldtype: "Link", options: "Customer", reqd: 1},
                {fieldname: "delivery_date", label: __("Delivery Date"), fieldtype: "Date", reqd: 1},
            ], (values) => act("prepare_draft", values), __("Prepare Draft Order"), __("Prepare Draft Order"));
            frappe.ui.button.dress(dialog.get_primary_btn(), {label: __("Prepare Draft Order"), icon: "file-plus"});
        });
        if (!marketOrder) {
            const name = frm.doc.name;
            const {message} = await frappe.call({method: "warehouse_core.commerce.rule_available", type: "GET", args: {name}});
            if (message && frm.doc.name === name) {
                frappe.vector_add_inner_button(frm, __("Run Automatic Order Rule"), "play", () => act("run_rule"));
            }
        }
    },
});

