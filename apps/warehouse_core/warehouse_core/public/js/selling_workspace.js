// Keep the native order list for advanced filters, exports and bulk actions.
frappe.vector_daily_workspace("Selling", __("Selling"), ({find, path}) => {
    const orders = find("DocType", "Sales Order");
    if (!orders || !frappe.model.can_read("Sales Order")) return;

    const limit = 30;
    const states = ["Draft", "On Hold", "To Pay", "To Deliver and Bill", "To Deliver", "To Bill",
        "Completed", "Closed", "Cancelled"];
    return {
        key: "vector-selling",
        heading: __("Orders"),
        actions: [
            {label: __("Full list"), icon: "list", variant: "subtle", onclick: () => frappe.set_route(path(orders))},
            frappe.model.can_create("Sales Order") && {
                label: __("New order"), icon: "plus", variant: "solid", onclick: () => frappe.new_doc("Sales Order"),
            },
        ],
        hint: __("Order number or customer"),
        selects: [{key: "status", label: __("Order Status"), symbol: "list-filter", css: "vs-state",
            options: [[__("All statuses"), ""], [__("Fulfilled"), "Fulfilled"], ...states.map(state => [state === "Completed" ? __("Відвантажено та виставлено рахунки") : __(state), state])]}],
        columns: [[null, __("Order No")], ["sales:customer", __("Customer")], ["sales:status", __("Status")],
            ["sales:delivery_date", __("Delivery Date")], ["sales:total", __("Grand Total")]],
        empty: __("No orders found."),
        error: __("Could not load orders. Refresh to try again."),
        async fetch({query, status}, start = 0) {
            const pattern = "%" + query.replace(/[\\%_]/g, "\\$&") + "%";
            const {message} = await frappe.call({
                method: "frappe.desk.reportview.get_list", type: "GET", quiet: true,
                args: {
                    doctype: "Sales Order", fields: ["name", "customer_name", "customer", "status",
                        "delivery_date", "grand_total", "currency", "custom_order_process", "custom_completed_by"],
                    filters: status === "Fulfilled" ? [["docstatus", "=", 1], ["custom_completed_by", "is", "set"],
                        ["status", "not in", ["Closed", "On Hold"]]] : status ? [["status", "=", status]] : [],
                    or_filters: query ? ["name", "customer_name", "customer"].map(field => [field, "like", pattern]) : [],
                    order_by: "modified desc, name desc", start, page_length: limit + 1, save_user_settings: false,
                },
            });
            return message;
        },
        results(rows, {after = 0}) {
            return {rows: rows.slice(0, limit), nextAfter: rows.length > limit ? after + limit : null};
        },
        render(row, [order, customer, status, date, total]) {
            $("<a>").attr("href", frappe.utils.get_form_link("Sales Order", row.name)).text(row.name).appendTo(order);
            customer.text(row.customer_name || row.customer);
            if (["Draft", "Closed", "Cancelled", "On Hold"].includes(row.status)) status.text(__(row.status));
            else if (row.custom_completed_by) status.text(__("Fulfilled"));
            else if (row.custom_order_process === "Pending") status.text(__("Awaiting payment request"));
            else if (row.status === "Completed") status.text(__("Відвантажено та виставлено рахунки"));
            else status.text(__(row.status));
            date.text(row.delivery_date ? frappe.datetime.str_to_user(row.delivery_date) : "—");
            total.text(row.grand_total == null ? "—" : format_currency(row.grand_total, row.currency));
        },
    };
});
