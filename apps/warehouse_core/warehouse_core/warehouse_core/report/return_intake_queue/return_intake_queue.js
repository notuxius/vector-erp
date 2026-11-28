frappe.query_reports["Return Intake Queue"] = {
    filters: [
        {fieldname: "company", label: __("Company"), fieldtype: "Link", options: "Company", reqd: 1,
            default: frappe.defaults.get_user_default("Company")},
        {fieldname: "sales_order", label: __("Sales Order"), fieldtype: "Link", options: "Sales Order",
            get_query: () => ({filters: {company: frappe.query_report.get_filter_value("company")}})},
    ],
    onload(report) {
        if (!frappe.boot.vector_returns_enabled || !frappe.user.has_role(["Stock User", "Stock Manager", "System Manager"])
            || !frappe.model.can_create("Delivery Note")) return;
        const title = __("Scan Return Waybill");
        const scan = $("<button type='button' class='btn btn-primary btn-sm vector-return-scan'></button>");
        const filters = report.page.main.find(".page-form");
        filters.find(".vector-return-scan").remove();
        scan.appendTo(filters);
        frappe.ui.button.dress(scan, {label: title, icon: "scan-line"});
        scan.on("click", () => {
            const company = report.get_filter_value("company");
            if (!company) {
                frappe.msgprint(__("Select a company first."));
                return;
            }
            const dialog = new frappe.ui.Dialog({
                title,
                fields: [{fieldname: "waybill", label: __("Waybill"), fieldtype: "Data", reqd: 1}],
                primary_action_label: __("Receive Return"),
                async primary_action({waybill}) {
                    const {message} = await frappe.call("warehouse_core.returns.start", {company, waybill});
                    dialog.hide();
                    frappe.set_route("Form", "Return Intake", message);
                },
            });
            dialog.$wrapper.attr("aria-label", title);
            dialog.fields_dict.waybill.$input.attr("aria-label", __("Waybill"));
            frappe.ui.button.dress(dialog.get_primary_btn(), {label: __("Receive Return"), icon: "package-open"});
            dialog.show();
        });
    },
    formatter(value, row, column, data, default_formatter) {
        if (column.fieldname === "carrier_status") return frappe.utils.escape_html(String(value ?? ""));
        return default_formatter(value, row, column, data);
    },
};
