frappe.query_reports["Daily Dispatch List"] = {
    filters: [
        {fieldname: "company", label: __("Компанія"), fieldtype: "Link", options: "Company", reqd: 1,
            default: frappe.defaults.get_user_default("Company")},
        {fieldname: "date", label: __("Дата відправлення"), fieldtype: "Date", reqd: 1, default: frappe.datetime.get_today()},
        {fieldname: "warehouse", label: __("Склад"), fieldtype: "Link", options: "Warehouse"},
        {fieldname: "include_overdue", label: __("Включити прострочені"), fieldtype: "Check", default: 1}
    ],
    onload(report) {
        $(report.page.wrapper).off("click.vector-packing").on("click.vector-packing", "button[data-packing-order]", function () {
            frappe.call({method: "warehouse_core.packing.start", freeze: true,
                args: {sales_order: decodeURIComponent(this.dataset.packingOrder),
                    warehouse: decodeURIComponent(this.dataset.packingWarehouse)}})
                .then(({message}) => frappe.set_route("Form", "Packing Session", message));
        });
    },
    formatter(value, row, column, data, default_formatter) {
        if (column.fieldname !== "packing" || !data?.packing) return default_formatter(value, row, column, data);
        const escape = frappe.utils.escape_html;
        const label = data.packing === "Pack" ? __("Pack Order") : __("Resume Packing");
        return `<button type="button" class="btn btn-default btn-xs"
            data-packing-order="${encodeURIComponent(data.sales_order)}" data-packing-warehouse="${encodeURIComponent(data.warehouse)}">
            ${frappe.utils.icon(data.packing === "Pack" ? "package-open" : "package-check", "xs", "", "", "mr-1", true)}${escape(label)}</button>`;
    }
};
