frappe.query_reports["COD Reconciliation"] = {
    filters: [
        {fieldname: "company", label: __("Company"), fieldtype: "Link", options: "Company", reqd: 1,
            default: frappe.defaults.get_user_default("Company")},
        {fieldname: "sales_order", label: __("Sales Order"), fieldtype: "Link", options: "Sales Order",
            get_query: () => ({filters: {company: frappe.query_report.get_filter_value("company")}})},
        {fieldname: "exceptions_only", label: __("Show Exceptions Only"), fieldtype: "Check"},
    ],
    onload(report) {
        if (!frappe.boot.vector_cod_enabled) return;
        const open = (title, icon, method, fields, read, inMenu = false) => {
            const action = () => {
                const company = report.get_filter_value("company");
                if (!company) {
                    frappe.msgprint(__("Select a company first."));
                    return;
                }
                const dialog = new frappe.ui.Dialog({
                    title,
                    fields: fields(company),
                    primary_action_label: title,
                    async primary_action(values) {
                        const args = read ? await read(dialog, values) : values;
                        if (!args) return;
                        const {message} = await frappe.call({
                            method: "warehouse_core.cod_reconciliation." + method,
                            args: {company, ...args}, freeze: true,
                        });
                        dialog.hide();
                        if (method === "import_payouts") {
                            frappe.show_alert({message: __("Imported {0} payouts. Duplicates skipped: {1}.",
                                [message.imported, message.duplicates]), indicator: "green"});
                        }
                        report.refresh();
                    },
                });
                dialog.$wrapper.attr("aria-label", title);
                frappe.ui.button.dress(dialog.get_primary_btn(), {label: title, icon});
                dialog.show();
            };
            if (inMenu) {
                report.page.add_custom_menu_item(report.page.menu, title, action, false, false, icon);
            } else {
                frappe.vector_add_inner_button(report.page, title, icon, action);
            }
        };
        const delivery = company => ({fieldname: "delivery_note", label: __("Delivery Note"), fieldtype: "Link",
            options: "Delivery Note", reqd: 1, get_query: () => ({filters: {company, docstatus: 1, is_return: 0}})});
        const terms = company => [
            delivery(company),
            {fieldname: "sales_invoice", label: __("Sales Invoice"), fieldtype: "Link", options: "Sales Invoice", reqd: 1,
                get_query: () => ({filters: {company, docstatus: 1, is_return: 0, currency: "UAH"}})},
            {fieldname: "expected_gross", label: __("Expected COD Amount"), fieldtype: "Currency", options: "UAH",
                precision: "2", reqd: 1},
            {fieldname: "expected_fee", label: __("Expected Payout Fee"), fieldtype: "Currency", options: "UAH",
                precision: "2", reqd: 1, default: 0},
        ];
        open(__("Register COD Delivery"), "package-check", "register", terms);
        const upload = {
            fieldname: "payout_file", fieldtype: "HTML",
            options: `<label class="d-block">${frappe.utils.escape_html(__("NovaPay CSV File"))}
                <input class="d-block mt-2" type="file" accept=".csv,text/csv"></label>
                <div class="text-muted small">reference,waybill,paid_on,gross,fee,net</div>`,
        };
        const readCSV = async (dialog, values) => {
            const file = dialog.fields_dict.payout_file.$wrapper.find("input")[0].files[0];
            if (!file || file.size > 500000) {
                frappe.msgprint(__("Choose a NovaPay CSV of at most 500 KB."));
                return;
            }
            return {...values, content: await file.text()};
        };
        open(__("Import NovaPay CSV"), "upload", "import_payouts", () => [upload], readCSV);
        if (frappe.user.has_role(["Accounts Manager", "System Manager"])) {
            const reason = {fieldname: "correction_reason", label: __("Correction Reason"), fieldtype: "Small Text", reqd: 1};
            open(__("Correct COD Terms"), "pencil", "register", company => [...terms(company), reason], null, true);
            open(__("Correct NovaPay Payout"), "file-pen-line", "correct_payout", () => [upload, reason], readCSV, true);
            open(__("Confirm COD Reconciliation"), "clipboard-check", "confirm", company => [
                delivery(company),
                {fieldname: "bank_reference", label: __("Bank Statement Reference"), fieldtype: "Data", reqd: 1},
            ]);
        }
    },
    formatter(value, row, column, data, default_formatter) {
        if (column.fieldname === "carrier_status") return frappe.utils.escape_html(String(value ?? ""));
        return default_formatter(value, row, column, data);
    },
};
