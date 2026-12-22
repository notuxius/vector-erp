frappe.vector_daily_workspace("Stock", __("Stock"), ({find, path}) => {
    const receipt = find("DocType", "Purchase Receipt");
    const transfer = find("DocType", "Stock Entry");
    const dispatch = find("Report", "Daily Dispatch List") || find("DocType", "Delivery Note");
    const balance = find("Report", "Stock Balance");
    const canReceive = receipt && frappe.model.can_create("Purchase Receipt");
    const canTransfer = transfer && frappe.model.can_create("Stock Entry");
    const all = __("All Warehouses", null, "Warehouse");
    const number = new Intl.NumberFormat(document.documentElement.lang, {maximumFractionDigits: 9});
    return {
        key: "vector-stock",
        heading: __("Stock Balance"),
        actions: [
            receipt && {
                label: canReceive ? __("Receive goods") : __("Receipts"), icon: "package-plus", variant: "subtle",
                onclick: () => canReceive ? frappe.new_doc("Purchase Receipt") : frappe.set_route(path(receipt)),
            },
            transfer && {
                label: canTransfer ? __("Transfer stock") : __("Transfers", null, "Warehouse"),
                icon: "arrow-left-right", variant: "subtle",
                onclick: () => canTransfer
                    ? frappe.new_doc("Stock Entry", {stock_entry_type: "Material Transfer", purpose: "Material Transfer"})
                    : frappe.set_route(path({...transfer, route_options: JSON.stringify({stock_entry_type: "Material Transfer"})})),
            },
            dispatch && {
                label: __("Dispatch"), icon: "truck", variant: "solid", onclick: () => frappe.set_route(path(dispatch)),
            },
        ],
        hint: __("Item name or code"),
        selects: [
            {key: "warehouse", dynamic: true, label: __("Warehouse"), symbol: "warehouse", css: "vs-warehouse", options: [[all, ""]]},
            {key: "stock_state", label: __("Stock availability"), symbol: "list-filter", css: "vs-state", options: [
                [__("Auto"), ""], [__("In stock"), "in_stock"], [__("With free stock"), "free"],
                [__("Production demand"), "production"], [__("All stock"), "all"],
            ]},
        ],
        columns: [[null, __("Item")], ["stock:warehouse", __("Warehouse")], ["stock:actual_qty", __("On Hand")],
            ["stock:reserved_stock", __("Reserved", null, "Warehouse")], ["stock:free_qty", __("Free stock")]],
        empty: __("No stock records match these filters."),
        error: __("Could not load stock. Refresh to try again."),
        async fetch(values, after, fields) {
            fields.stock_state[0].options[0].text = __("Auto") + " · " + (values.query ? __("All stock") : __("In stock"));
            const {message} = await frappe.call({
                method: "warehouse_core.availability.stock_lookup", type: "GET", quiet: true, args: {...values, after},
            });
            return message;
        },
        resetUnavailable(values, data, fields) {
            if (!values.warehouse || data.warehouses?.includes(values.warehouse)) return false;
            fields.warehouse.val("");
            return true;
        },
        results(data, {values, fields, status, tbody}) {
            const warehouse = fields.warehouse;
            if (data.denied) {
                tbody.empty();
                warehouse.empty().append(new Option(all, ""));
                status.text(__("Stock details are unavailable for this account."));
                if (balance) $("<a>").attr("href", path(balance)).text(__("Stock Balance")).appendTo(status);
                return {rows: []};
            }
            if (data.warehouses) {
                warehouse.empty().append(new Option(all, ""));
                for (const name of data.warehouses) warehouse.append(new Option(__(name, null, "Warehouse"), name));
                warehouse.val(values.warehouse);
            }
            if (data.refine_search) status.text(__("Narrow your search by item or warehouse."));
            return {rows: data.rows, nextAfter: data.next_after};
        },
        render(row, [item, warehouse, actual, reserved, free]) {
            const name = row.item_name || row.item_code;
            $("<a>").attr("href", frappe.utils.get_form_link("Item", row.item_code)).text(name).appendTo(item);
            if (name !== row.item_code) $("<small>").text(row.item_code).appendTo(item);
            warehouse.text(__(row.warehouse, null, "Warehouse"));
            actual.text(number.format(row.actual_qty));
            reserved.text(number.format(row.reserved_stock));
            free.text(number.format(row.free_qty));
            if (!row.free_qty) free.attr("data-empty", "");
            $("<span>").text(" " + __(row.stock_uom)).appendTo(free);
        },
    };
});
