// Purchasing, accounting and receiving share the same submitted vouchers.
(() => {
    const orderType = "Purchase Order";
    const number = new Intl.NumberFormat(document.documentElement.lang, {maximumFractionDigits: 9});
    const date = d => d ? frappe.datetime.str_to_user(d) : "—";
    const progress = {
        payment: {waiting: __("Awaiting payment"), partial: __("Partially paid"), paid: __("Paid"),
            deferred: __("Deferred payment"), review: __("Check settlement")},
        receipt: {waiting: __("Awaiting delivery"), partial: __("Partially received"), received: __("Received"),
            issue: __("Discrepancy reported")},
        state: {draft: __("Draft"), open: __("In progress"), done: __("Fulfilled"), hold: __("On Hold"),
            cancelled: __("Cancelled"), closed: __("Closed")},
    };
    const receive = name => frappe.model.open_mapped_doc({
        method: "erpnext.buying.doctype.purchase_order.purchase_order.make_purchase_receipt",
        source_name: name,
    });
    function receiveParcel(row, waybill) {
        const title = __("Receive parcel {0}", [waybill]);
        const label = __("Prepare receipt");
        const fields = row.pending.map((part, index) => ({
            fieldname: "quantity_" + index, fieldtype: "Float", non_negative: 1,
            label: frappe.utils.escape_html([part.item, __(part.warehouse || "", null, "Warehouse")].join(" · ")),
            description: frappe.utils.escape_html(__("Remaining on order: {0} {1}", [number.format(part.qty), __(part.uom)])),
        }));
        const dialog = new frappe.ui.Dialog({
            title, fields: [{fieldname: "instructions", fieldtype: "HTML"}, ...fields, {
                fieldname: "partial", fieldtype: "Check", label: __("More goods expected under this waybill"),
            }],
            primary_action_label: label,
            async primary_action(values) {
                const quantities = {};
                for (const [index, part] of row.pending.entries()) {
                    const qty = values["quantity_" + index] || 0;
                    if (qty < 0 || qty > part.qty) return frappe.msgprint(__("Refresh the order and check the remaining quantities."));
                    if (qty) quantities[part.line] = qty;
                }
                if (!Object.keys(quantities).length) return frappe.msgprint(__("Enter the quantities received in this parcel."));
                dialog.disable_primary_action();
                try {
                    await frappe.model.open_mapped_doc({
                        method: "warehouse_core.incoming.make_receipt", source_name: row.name,
                        args: {waybill, quantities, partial: !!values.partial},
                    });
                    dialog.hide();
                } finally {
                    dialog.enable_primary_action();
                }
            },
        });
        dialog.fields_dict.instructions.$wrapper.text(__("Enter only the quantities in this parcel. Leave other items blank."));
        frappe.ui.button.dress(dialog.get_primary_btn(), {label, icon: "package-plus"});
        dialog.show();
    }

    function shipment(row, container, frm) {
        if (row.receiving && row.shipments?.length) {
            const open = row.shipments.some(p => p.state !== "received");
            if (open && !row.pending.length) {
                $("<p>").text(__("All quantities have been received but some waybills are open. Check the receipts and waybills before making corrections.")).appendTo(container);
            } else if (!open && row.pending.length) {
                $("<p>").text(__("Goods are still expected. Add the next waybill or correct the previous receipt.")).appendTo(container);
            }
        }
        for (const parcel of row.shipments || []) {
            const {waybill, state, carrier, checked, attempted, receipts} = parcel;
            const block = $('<div class="vb-parcel">').appendTo(container);
            const heading = $("<div>").appendTo(block);
            $("<strong>").text(waybill).appendTo(heading);
            $("<span>").attr("data-state", state).text(" · " + progress.receipt[state]).appendTo(heading);
            const details = [];
            if (carrier) details.push(carrier, frappe.datetime.str_to_user(checked));
            if (state !== "received" && row.receiving && row.pending.length) {
                if (!attempted) details.push(__("Awaiting tracking check"));
                else if (attempted !== checked) details.push(__("Last tracking check failed"));
            }
            if (details.length) $("<small>").text(details.join(" · ")).appendTo(block);
            for (const receipt of receipts) {
                $("<a>").attr("href", frappe.utils.get_form_link("Purchase Receipt", receipt))
                    .text(receipt).appendTo(block);
            }
            if (state === "received" || !row.receiving || !row.pending.length) continue;
            const actions = $('<div class="vb-actions">').appendTo(block);
            const button = (label, icon, action) => frappe.ui.button({
                label, icon, variant: "subtle", onclick() {
                    if (frm?.is_dirty()) return frappe.msgprint(__("Save the document."));
                    return action();
                },
            }).attr("aria-label", label + " " + waybill).appendTo(actions);
            if (row.can_receive) button(__("Receive goods"), "package-plus", () => receiveParcel(row, waybill));
            if (frm && (row.can_receive || frm.has_perm("write"))) {
                button(__("Track incoming shipment"), "truck", async () => {
                    await frappe.call({method: "warehouse_core.incoming.track",
                        args: {order: row.name, waybill}, freeze: true});
                    await frm.reload_doc();
                });
            }
        }
    }
    const canReceiveDirectly = row => row.can_receive && !row.shipments?.length;
    frappe.vector_purchase = {progress, receive, shipment, canReceiveDirectly};

    function requestQuotes(selected) {
        const rows = Array.from(selected.values());
        if (new Set(rows.map(row => row.company)).size > 1) {
            frappe.msgprint(__("Select items from one company."));
            return;
        }
        frappe.new_doc("Request for Quotation", {}, doc => {
            if (!rows.length) return;
            doc.company = rows[0].company;
            doc.items = [];
            for (const row of rows) {
                Object.assign(frappe.model.add_child(doc, "items"), {
                    item_code: row.item_code, item_name: row.item_name, qty: row.need,
                    uom: row.uom, stock_uom: row.uom, warehouse: row.warehouse, conversion_factor: 1,
                });
            }
        });
    }

    function createOrder(selected, supplier) {
        if (!selected.size) return;
        const rows = Array.from(selected.values());
        const common = rows[0].suppliers.filter(s => rows.every(r => r.suppliers.includes(s)));
        const dialog = new frappe.ui.Dialog({
            title: __("Create Purchase Order"),
            fields: [
                {fieldtype: "Link", options: "Supplier", fieldname: "supplier", label: __("Supplier"), reqd: 1,
                    default: supplier || (common.length === 1 ? common[0] : ""),
                    get_query: () => ({filters: {disabled: 0}})},
                {fieldtype: "Date", fieldname: "delivery", label: __("Expected delivery date"), reqd: 1,
                    default: frappe.datetime.get_today()},
                {fieldtype: "HTML", fieldname: "summary"},
            ],
            primary_action_label: __("Prepare draft"),
            async primary_action(values) {
                const selections = Object.fromEntries(rows.map(r => [r.name, r.need]));
                const {message} = await frappe.call({method: "warehouse_core.purchasing.prepare_order",
                    args: {...values, selections}, freeze: true});
                dialog.hide();
                frappe.model.sync(message);
                frappe.set_route("Form", orderType, message.name);
            },
        });
        const summary = dialog.fields_dict.summary.$wrapper;
        for (const row of rows) {
            $("<div>").text(row.item_name + " · " + __(row.warehouse, null, "Warehouse") + " · " + number.format(row.need) + " " + __(row.uom))
                .appendTo(summary);
        }
        frappe.ui.button.dress(dialog.get_primary_btn(), {label: __("Prepare draft"), icon: "file-plus"});
        dialog.show();
    }

    frappe.vector_daily_workspace("Buying", __("Buying"), ({find, path}) => {
        if (!frappe.model.can_read(orderType)) return;
        const buyer = frappe.model.can_read("Stock Minimum") && frappe.model.can_read("Bin");
        const accounts = frappe.model.can_read("Payment Entry");
        const warehouse = frappe.model.can_create("Purchase Receipt");
        const tabs = {
            needs: buyer && [__("Replenishment"), "package-search"],
            orders: [__("Purchase orders"), "clipboard-list"],
            receipts: [__("Expected receipts"), "package-plus"],
            payments: accounts && [__("Payment queue"), "wallet"],
        };
        const initial = buyer ? "needs" : accounts ? "payments" : warehouse ? "receipts" : "orders";
        const fullList = find("DocType", orderType);
        return {mount(body, setupColumns) {
            const panel = $('<section class="vector-lookup vector-buying">').appendTo(body);
            const nav = $('<div class="vb-tabs" role="group">').attr("aria-label", __("Buying")).appendTo(panel);
            const heading = $('<div class="vs-heading"><div><h2></h2><div class="vb-summary"></div></div></div>').appendTo(panel);
            const actions = $('<div class="vs-actions">').appendTo(heading);
            const filters = $('<div class="vs-filters">').appendTo(panel);
            const results = $('<div class="vs-results"><table><thead><tr></tr></thead><tbody></tbody></table>' +
                '<div class="vs-status" role="status"></div></div>').appendTo(panel);
            const status = results.find(".vs-status");
            const summary = heading.find(".vb-summary");
            const summaries = {};
            const tbody = results.find("tbody");
            const selected = new Map();
            let view, timer, request = 0, fields, openingFilters, next, create, makeCells;
            const more = frappe.ui.button({label: __("Load More"), icon: "chevron-down", variant: "subtle",
                onclick: () => load(next)}).appendTo($('<div class="vs-footer">').appendTo(panel)).hide();
            for (const [key, tab] of Object.entries(tabs)) {
                if (tab) frappe.ui.button({label: tab[0], icon: tab[1], attrs: {"data-view": key},
                    variant: "ghost", onclick: () => { if (view !== key) open(key); }}).appendTo(nav);
            }
            const action = (label, icon, onclick, primary = false) => frappe.ui.button({
                label, icon, onclick, variant: primary ? "solid" : "subtle",
            }).appendTo(actions);
            function field(key, caption, icon, choices) {
                const label = $("<label>").append(frappe.utils.icon(icon, "sm")).appendTo(filters);
                const el = $(choices ? "<select>" : '<input type="search" maxlength="140" autocomplete="off">')
                    .attr({"aria-label": caption, "data-filter": key, placeholder: caption}).appendTo(label);
                fields[key] = el;
                if (choices) {
                    for (const [value, text] of choices) el.append(new Option(text, value));
                    label.append(frappe.utils.icon("chevron-down", "sm"));
                    el.on("change", () => load());
                } else {
                    el.on("input", () => {
                        clearTimeout(timer);
                        ++request;
                        more.hide();
                        create?.prop("disabled", true);
                        timer = setTimeout(() => load(), 250);
                    });
                }
            }
            const read = () => Object.fromEntries(Object.entries(fields).map(([key, el]) => [key, el.val()?.trim() || ""]));
            const defaults = () => Object.fromEntries(Object.keys(fields).map(key => [key, key === "available" ? "below" : ""]));
            function apply(values) {
                if (!values || Object.keys(fields).some(key => typeof values[key] !== "string"
                    || values[key].length > 140 || fields[key].is("select") &&
                        ![...fields[key][0].options].some(o => o.value === values[key]))) return false;
                for (const [key, el] of Object.entries(fields)) el.val(values[key]);
                load();
                return true;
            }
            function open(key) {
                clearTimeout(timer);
                view = key;
                create = null;
                fields = {};
                const needs = view === "needs";
                panel.attr({"data-view": key, "data-print-doctype": needs ? "Stock Minimum" : orderType});
                nav.find("button").each((_, btn) => btn.setAttribute("aria-pressed", String(btn.dataset.view === key)));
                heading.find("h2").text(tabs[key][0]);
                summary.text(summaries[key] ?? summaryText());
                actions.empty();
                filters.empty();
                if (needs) {
                    action(__("Stock minimums"), "sliders-horizontal", () => frappe.set_route("List", "Stock Minimum"));
                    if (frappe.model.can_create("Supplier")) {
                        action(__("Add Supplier"), "user-plus", () => frappe.new_doc("Supplier", {}, form => {
                            if (form.get_primary_btn) {
                                frappe.ui.button.dress(form.get_primary_btn(), {label: __("Save"), icon: "save"});
                            }
                        }));
                    }
                    if (frappe.model.can_create("Request for Quotation")) {
                        action(__("Request for Quotation"), "mail-plus", () => requestQuotes(selected));
                    }
                    if (frappe.model.can_create(orderType)) {
                        create = action(__("Create Purchase Order"), "shopping-cart",
                            () => createOrder(selected, fields.supplier.val()), true);
                    }
                    field("query", __("Item name or code"), "search");
                    for (const [id, title, icon] of [
                        ["warehouse", __("All Warehouses", null, "Warehouse"), "warehouse"],
                        ["supplier", __("All Suppliers"), "truck"], ["country", __("Supplier country"), "globe"],
                        ["item_group", __("Item Group"), "layers"],
                    ]) field(id, title, icon, [["", title]]);
                    field("stock", __("On Hand"), "package", [["", __("Any stock")], ["positive", __("In stock")],
                        ["zero", __("Zero stock")]]);
                    field("available", __("Available"), "list-filter", [["below", __("Below minimum")],
                        ["negative", __("Negative availability")], ["zero", __("Zero availability")],
                        ["", __("Any availability")]]);
                } else {
                    if (fullList) action(__("Full list"), "list", () => frappe.set_route(path(fullList)));
                    if (key === "payments" && frappe.model.can_read("Invoice Alert Rule")) {
                        action(__("Invoice alerts"), "bell", () => frappe.set_route("List", "Invoice Alert Rule"));
                        action(__("Alert log"), "history", () => frappe.set_route("List", "Invoice Alert"));
                    }
                    if (key === "orders" && frappe.model.can_create(orderType)) {
                        action(__("New order"), "plus", () => frappe.new_doc(orderType), true);
                    }
                    field("query", __("Order number or supplier"), "search");
                    const options = key === "receipts" ? {...progress.receipt, late: __("Late deliveries")} :
                        key === "payments" ? {...progress.payment, overdue: __("Overdue payments")} :
                        {...progress.state, late: __("Late deliveries")};
                    if (key === "payments") delete options.paid;
                    if (key === "receipts") delete options.received;
                    field("status", __("Status"), "list-filter", [["", __("All statuses")], ...Object.entries(options)]);
                }
                const presetKey = "vector-buying-" + key;
                frappe.vector_filter_presets({key: presetKey, read, apply}).appendTo(filters);
                const iconButton = (icon, text, onclick) => {
                    const btn = frappe.ui.button({icon, variant: "subtle", onclick, attrs: {"aria-label": text}}).appendTo(filters);
                    frappe.vector_tooltip(btn[0], text);
                };
                iconButton("x", __("Reset filters"), () => apply(defaults()));
                iconButton("refresh-cw", __("Refresh"), () => load());
                iconButton("chart-no-axes-column", __("Reports and charts"), () => location.assign("/desk/buying?reports=1"));
                const columns = needs ? [
                    [null, __("Item")], ["actual", __("On Hand")], ["reserved", __("Committed quantity")],
                    ["free", __("Available")], ["minimum", __("Minimum")], ["incoming", __("Incoming quantity")],
                    ["need", __("To purchase")],
                ] : [
                    [null, __("Order No")], key === "payments" ? ["due", __("Payment due date")] :
                        ["delivery", __("Expected delivery date")],
                    ["payment", __("Payment")], ["receipt", __("Receipt status")], ["state", __("Order Status")],
                ];
                if (key === "receipts") columns.push(["pending", __("Remaining items")]);
                makeCells = setupColumns(results, columns.map(([id, label]) => [id && `buy:${key}:${id}`, label]));
                load(0, presetKey);
            }
            function render(row) {
                const line = $("<tr>").appendTo(tbody);
                const [first, ...cells] = makeCells(line);
                const link = (type, name, label) => $("<a>").attr("href", frappe.utils.get_form_link(type, name))
                    .text(label).appendTo(first);
                if (view === "needs") {
                    const warehouseLabel = __(row.warehouse, null, "Warehouse");
                    if (create && row.need > 0) {
                        $('<input type="checkbox">').attr("aria-label", row.item_code + " · " + warehouseLabel)
                            .on("change", function () {
                                if (this.checked) selected.set(row.name, row);
                                else selected.delete(row.name);
                                create.prop("disabled", !selected.size);
                            }).appendTo(first);
                    }
                    link("Item", row.item_code, row.item_name);
                    $("<small>").text([row.item_code, warehouseLabel, ...row.suppliers].join(" · ")).appendTo(first);
                    ["actual", "reserved", "free", "minimum", "incoming", "need"].forEach((key, i) =>
                        cells[i].text(number.format(row[key])));
                    cells[2].toggleClass("vb-deficit", row.free < 0);
                    if (!row.implicit) {
                        cells[3].empty().append($("<a>").attr("href", frappe.utils.get_form_link("Stock Minimum", row.name))
                            .text(number.format(row.minimum)));
                    }
                    cells[5].toggleClass("vb-need", row.need > 0).append($("<small>").text(__(row.uom)));
                } else {
                    link(orderType, row.name, row.name);
                    $("<small>").text(row.supplier).appendTo(first);
                    if (row.sent && view !== "payments") $("<small>").text(__("Sent to accounting")).appendTo(first);
                    const paying = view === "payments";
                    if (paying && !row.sent) $("<small>").text(__("No invoice handoff")).appendTo(first);
                    if (view === "receipts") shipment(row, first);
                    cells[0].text(date(paying ? row.due : row.delivery)).toggleClass("vb-late", paying ? row.overdue : row.late);
                    for (const [i, group] of ["payment", "receipt", "state"].entries()) {
                        const value = row[group];
                        cells[i + 1].text(progress[group][value]).attr("data-state", value);
                    }
                    if (view === "receipts") {
                        for (const part of row.pending) $("<small>").text(part.item + " · " + number.format(part.qty) +
                            " " + __(part.uom) + " · " + __(part.warehouse || "", null, "Warehouse") + " · " + date(part.due)).appendTo(cells[4]);
                        if (canReceiveDirectly(row)) frappe.ui.button({label: __("Receive goods"), icon: "package-plus",
                            variant: "subtle", onclick: () => receive(row.name)}).appendTo(cells[4]);
                    }
                }
            }
            function summaryText({below, needed, counts = {}} = {}) {
                const pair = (a, b) => [a ?? "—", b ?? "—"];
                return view === "needs" ? __("Below minimum: {0} · To purchase: {1}", pair(below, needed)) :
                    view === "payments" ? __("Overdue: {0} · Partially paid: {1}", pair(counts.overdue, counts.partial)) :
                    view === "receipts" ? __("Late: {0} · Discrepancies: {1}", pair(counts.late, counts.issue)) :
                    __("In progress: {0} · Late deliveries: {1}", pair(counts.open, counts.late));
            }
            async function load(start = 0, presetKey) {
                clearTimeout(timer);
                const id = ++request;
                const needs = view === "needs";
                const values = read();
                if (presetKey) openingFilters = values;
                results.attr("aria-busy", "true");
                more.hide();
                status.text(__("Loading…"));
                if (!start) {
                    selected.clear();
                    create?.prop("disabled", true);
                    tbody.empty();
                }
                try {
                    const [{message: data}, preset] = await Promise.all([frappe.call({
                        method: "warehouse_core.purchasing." + (needs ? "replenishment" : "orders"), type: "GET",
                        args: needs ? {filters: values, start} : {view, ...values, start}, quiet: true,
                    }), presetKey && frappe.vector_filter_presets.getDefault(presetKey)]);
                    if (id !== request) return;
                    if (needs && !start) for (const [key, options] of Object.entries(data.options)) {
                        const el = fields[key];
                        el.find("option:not(:first)").remove();
                        for (const value of options) el.append(new Option(key === "warehouse" ? __(value, null, "Warehouse")
                            : ["country", "item_group"].includes(key) ? __(value) : value, value));
                        el.val(values[key]);
                    }
                    if (preset && apply(preset)) {
                        openingFilters = read();
                        return;
                    }
                    if (preset) frappe.ui.toast({message: __("These filters are no longer available on this page."), type: "error"});
                    const text = summaryText(data);
                    // Reopening a tab resets its filters, so only reuse its opening totals.
                    if (Object.keys(values).every(key => values[key] === openingFilters[key])) summaries[view] = text;
                    summary.text(text);
                    for (const row of data.rows) render(row);
                    status.empty();
                    if (!data.total) status.text(needs ? __("No matching items. Check the filters or set stock minimums.") :
                        __("No matching purchase orders."));
                    next = start + data.rows.length;
                    more.toggle(next < data.total);
                } catch {
                    if (id !== request) return;
                    if (!start) summary.text(summaryText());
                    status.text(__("Could not load purchasing data. Check the filters and refresh."));
                } finally {
                    if (id === request) results.attr("aria-busy", "false");
                }
            }
            return {panel, refresh() { open(view || initial); }};
        }};
    });
})();
