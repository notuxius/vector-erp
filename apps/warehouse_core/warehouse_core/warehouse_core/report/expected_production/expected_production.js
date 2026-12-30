frappe.query_reports["Expected Production"] = {
    filters: [
        { fieldname: "company", label: __("Компанія"), fieldtype: "Link", options: "Company", reqd: 1,
            default: frappe.defaults.get_user_default("Company") },
        { fieldname: "warehouse", label: __("Склад готової продукції"), fieldtype: "Link", options: "Warehouse",
            get_query: () => ({ filters: { company: frappe.query_report.get_filter_value("company"), is_group: 0 } }) },
        { fieldname: "item_code", label: __("Товар"), fieldtype: "Link", options: "Item" },
        { fieldname: "view", label: __("Подання"), fieldtype: "Select",
            options: "Товари та склади\nВиробничі замовлення", default: "Товари та склади", reqd: 1 },
    ],
    onload(report) {
        frappe.vector_add_inner_button(report.page, __("Виробничі замовлення"), "factory", () => frappe.set_route("List", "Work Order"));
    },
    formatter(value, row, column, data, default_formatter) {
        if (column.fieldname === "stock_uom" && value) return frappe.utils.escape_html(__(value));
        return default_formatter(value, row, column, data);
    },
};
