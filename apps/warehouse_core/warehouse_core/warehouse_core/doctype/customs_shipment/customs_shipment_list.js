frappe.listview_settings["Customs Shipment"] = {
    onload(list) {
        const create = () => list.make_new_doc();
        if (list.can_create && !frappe.boot.read_only) {
            list.set_primary_action = () => list.page.set_primary_action({
                label: __("New customs shipment"), short_label: __("Add"), options: list.get_create_options(create),
            }, create, "plus");
        }
        list.get_no_result_message = () => {
            const filtered = list.filter_area?.get()?.length;
            return frappe.ui.empty_state.html({
                icon: "truck",
                title: filtered ? __("No matching customs shipments.") : __("No customs shipments yet."),
                description: filtered ? __("Clear the filters to see all records.")
                    : __("Start with a submitted purchase order to load its parts."),
                actions: list.can_create && !frappe.boot.read_only
                    ? [{label: __("New customs shipment"), icon: "plus", css_class: "btn-new-doc"}] : [],
            });
        };
    },
    add_fields: ["clearance_status"],
    get_indicator(doc) {
        const color = {
            "In Transit": "blue", "At customs": "orange", "Customs hold": "red",
            "Customs cleared": "green", "Delivered": "green",
        }[doc.clearance_status] || "gray";
        return [__(doc.clearance_status), color, "clearance_status,=," + doc.clearance_status];
    },
};
