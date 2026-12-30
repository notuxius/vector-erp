// Purchasing, accounting and receiving share the same submitted vouchers.
(() => {
    const orderType = "Purchase Order";
    const number = new Intl.NumberFormat(document.documentElement.lang, {maximumFractionDigits: 9});
    const quantity = (value, uom) => frappe.vector_quantity_html(value, uom, number.format);
    const date = d => d ? frappe.datetime.str_to_user(d) : "—";
    const progress = {
        payment: {waiting: __("Awaiting payment"), partial: __("Partially paid"), paid: __("Paid"),
            deferred: __("Deferred payment"), review: __("Check settlement")},
        receipt: {waiting: __("Awaiting delivery"), partial: __("Partially received"), received: __("Received"),
            issue: __("Discrepancy reported")},
        accounting: {documents: __("Awaiting documents"), billing: __("Awaiting posting"), posted: __("Posted")},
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
    const duplicateWarning = __("Possible duplicate invoice. Check the supplier, number and file before paying.");
    async function pay(order) {
        const {message: row} = await frappe.call({method: "warehouse_core.purchasing.progress",
            type: "GET", args: {order}, freeze: true});
        if (!row.advance && !row.invoice) return frappe.msgprint(__("Refresh the order and check the payment status."));
        const open = async () => {
            const {message} = await frappe.call({
                method: "erpnext.accounts.doctype.payment_entry.payment_entry.get_payment_entry",
                args: {dt: row.invoice ? "Purchase Invoice" : orderType, dn: row.invoice || order}, freeze: true,
            });
            frappe.model.sync(message);
            frappe.set_route("Form", message.doctype, message.name);
        };
        if (!row.duplicate) return open();
        const warning = frappe.confirm(duplicateWarning, open);
        frappe.ui.button.dress(warning.get_primary_btn(), {label: __("Continue"), icon: "wallet"});
    }

    async function bill(row) {
        const {message} = await frappe.call({
            method: "erpnext.buying.doctype.purchase_order.purchase_order.make_purchase_invoice",
            args: {source_name: row.name}, freeze: true,
        });
        if (row.number) message.bill_no = row.number;
        if (row.due) message.due_date = row.due;
        // The accountant reviews allocations in the native invoice before posting.
        message.allocate_advances_automatically = 1;
        message.only_include_allocated_payments = 1;
        frappe.model.sync(message);
        frappe.set_route("Form", message.doctype, message.name);
    }

    function paymentActions(row, container) {
        const info = text => $("<small>").text(text).appendTo(container);
        if (row.number) info(row.number);
        if (row.details) info(row.details);
        if (row.duplicate) info(duplicateWarning).attr("data-state", "review");
        if (row.bill) {
            $("<a target='_blank' rel='noopener noreferrer'>").attr("href", row.bill)
                .text(__("View supplier invoice")).appendTo(container);
        }
        const actions = $('<div class="vb-actions">').appendTo(container);
        if (row.can_bill) frappe.ui.button({label: __("Prepare supplier invoice"), icon: "file-plus",
            variant: "subtle", onclick: () => bill(row)}).appendTo(actions);
        if (row.can_pay) {
            frappe.ui.button({label: __("Record payment"), icon: "wallet", variant: "subtle",
                onclick: () => pay(row.name)}).appendTo(actions);
        }
    }
    frappe.vector_purchase = {progress, receive, shipment, canReceiveDirectly, pay, bill, duplicateWarning};

    async function compare(row) {
        const {message: vendors} = await frappe.call({method: "warehouse_core.purchasing.suppliers",
            type: "GET", args: {item: row.item_code, company: row.company}, freeze: true});
        const dialog = new frappe.ui.Dialog({title: __("Compare suppliers"),
            fields: [{fieldtype: "HTML", fieldname: "vendors"}]});
        const wrap = dialog.fields_dict.vendors.$wrapper;
        $("<strong>").text(row.item_code + " · " + row.item_name).appendTo(wrap);
        if (row.region) $("<p>").text(__("Sourcing region") + " · " + row.region).appendTo(wrap);
        if (!vendors.length) $("<p>").text(__("No supplier history. Select the actual supplier on the order.")).appendTo(wrap);
        for (const v of vendors) {
            const block = $('<div class="border-top py-3 text-break">').appendTo(wrap);
            $("<a>").attr("href", frappe.utils.get_form_link("Supplier", v.name)).text(v.title).appendTo(block);
            if (v.preferred) $("<strong>").text(" · " + __("Preferred supplier")).appendTo(block);
            $("<div>").text([__(v.country || ""), v.email, v.phone].filter(Boolean).join(" · ")).appendTo(block);
            if (v.last) $("<a>").attr("href", frappe.utils.get_form_link(orderType, v.last.order))
                .text([__("Last purchase"), date(v.last.date), number.format(v.last.price) + " " +
                    v.last.currency + " / " + __(row.uom)].join(" · ")).appendTo(block);
            if (v.days != null) $("<div>").text(__("Median days to first delivery") + " · " + number.format(v.days)).appendTo(block);
            frappe.ui.button({label: __("Choose supplier"), icon: "shopping-cart", variant: "subtle",
                onclick: () => { dialog.hide(); createOrder(new Map([[row.name, row]]), v.name); }}).appendTo(block);
        }
        dialog.show();
    }

    function supplierQuery(rows) {
        const regions = rows.map(r => r.region).filter(Boolean);
        return {filters: {disabled: 0, ...(regions.length ? {name: ["not in", regions]} : {})}};
    }

    function fromInvoice(rows, drafts) {
        const picker = $('<input type="file" accept=".pdf,.xlsx,.png,.jpg,.jpeg">');
        picker.on("change", async () => {
            const file = picker[0].files[0];
            if (!file) return;
            if (file.size > 5242880) return frappe.msgprint(__("Choose a PDF, XLSX, PNG or JPEG up to 5 MB."));
            const content = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result.split(",")[1]);
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
            const read = async use_ai => (await frappe.call({method: "warehouse_core.purchase_invoice_input.read_invoice",
                args: {content, use_ai}, freeze: true})).message;
            const data = await read(0);
            const label = __("Save draft with invoice");
            const fields = [
                {fieldtype: "HTML", fieldname: "notice"},
                {fieldtype: "Link", options: "Supplier", fieldname: "supplier", label: __("Supplier"), reqd: 1,
                    get_query: () => supplierQuery(rows)},
                {fieldtype: "Data", fieldname: "number", label: __("Supplier invoice number"), reqd: 1},
                {fieldtype: "Link", options: "Currency", fieldname: "currency", label: __("Currency"), reqd: 1},
                {fieldtype: "Column Break"},
                {fieldtype: "Date", fieldname: "delivery", label: __("Expected delivery date"), reqd: 1,
                    default: frappe.datetime.get_today()},
                {fieldtype: "Date", fieldname: "due", label: __("Payment due date")},
                {fieldtype: "Small Text", fieldname: "details", label: __("Invoice payment details")},
            ];
            for (const [i, row] of rows.entries()) fields.push(
                {fieldtype: "Section Break", label: frappe.utils.escape_html([row.item_code, row.item_name,
                    __(row.warehouse, null, "Warehouse")].join(" · "))},
                {fieldtype: "Float", fieldname: "qty_" + i, label: __("Quantity") + " · " + __(row.uom), reqd: 1},
                {fieldtype: "Column Break"},
                {fieldtype: "Float", fieldname: "rate_" + i, label: __("Rate"), reqd: 1});
            const dialog = new frappe.ui.Dialog({title: __("Review supplier invoice"), fields, size: "large",
                primary_action_label: label, async primary_action(values) {
                    const lines = rows.map((r, i) => ({code: r.item_code, warehouse: r.warehouse,
                        qty: values["qty_" + i], rate: values["rate_" + i]}));
                    dialog.disable_primary_action();
                    try {
                        const {message} = await frappe.call({method: "warehouse_core.purchase_invoice_input.save_draft",
                            args: {content, supplier: values.supplier, delivery: values.delivery, number: values.number,
                                currency: values.currency, due: values.due || "", details: values.details || "", lines,
                                selections: Object.fromEntries(rows.map(r => [r.name, r.need])), reviewed_drafts: drafts},
                            freeze: true});
                        dialog.hide();
                        frappe.set_route("Form", orderType, message);
                    } finally { dialog.enable_primary_action(); }
                }});
            const notice = dialog.fields_dict.notice.$wrapper;
            $("<strong>").text(file.name).appendTo(notice);
            $("<p>").text(__("Verify all values against the original. Only selected items are included. Enter missing values manually.")).appendTo(notice);
            const source = $("<p>").appendTo(notice);
            const fill = async values => {
                source.text([values.supplier, values.items.map(r => r.code).join(", ")].filter(Boolean).join(" · "));
                for (const key of ["number", "due", "details", "currency"]) await dialog.set_value(key, values[key] || "");
                const match = rows[0].suppliers.find(s => s === values.supplier && !rows.some(r => r.region === s));
                await dialog.set_value("supplier", match || "");
                for (const [i, r] of rows.entries()) {
                    const found = values.items.filter(item => item.code === r.item_code);
                    const item = found.length === 1 && rows.filter(other => other.item_code === r.item_code).length === 1 ? found[0] : null;
                    await dialog.set_value("qty_" + i, item?.qty || r.need);
                    await dialog.set_value("rate_" + i, item?.rate || "");
                }
            };
            if (frappe.boot.vector_ai_chat && /\.(pdf|xlsx)$/i.test(file.name)) {
                frappe.ui.button({label: __("Read with Vectoria"), icon: "sparkles", variant: "subtle",
                    onclick: () => {
                        const confirm = frappe.confirm(__("Send invoice text to the AI provider and replace suggestions?"),
                            async () => fill(await read(1)));
                        frappe.ui.button.dress(confirm.get_primary_btn(), {label: __("Read with Vectoria"), icon: "sparkles"});
                    }}).appendTo(notice);
            }
            frappe.ui.button.dress(dialog.get_primary_btn(), {label, icon: "save"});
            dialog.show();
            await fill(data);
        });
        picker[0].click();
    }

    function reviewDrafts(selected, action) {
        const rows = Array.from(selected.values());
        if (!rows.length) return frappe.msgprint(__("Select the items to order first."));
        const drafts = [...new Set(rows.flatMap(r => r.drafts.map(d => d.order)))];
        if (!drafts.length) return action(rows, drafts);
        const dialog = frappe.confirm(__("These items are already in draft orders. Prepare another order?") +
            "<br>" + frappe.utils.escape_html(drafts.join(", ")), () => action(rows, drafts));
        frappe.ui.button.dress(dialog.get_primary_btn(), {label: __("Continue"), icon: "arrow-right"});
    }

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
        reviewDrafts(selected, (rows, reviewed_drafts) => orderDialog(rows, supplier, reviewed_drafts));
    }

    function orderDialog(rows, supplier, reviewed_drafts) {
        const common = rows[0].suppliers.filter(s => rows.every(r => r.suppliers.includes(s) && r.region !== s));
        if (rows.some(r => r.region === supplier)) supplier = "";
        const dialog = new frappe.ui.Dialog({
            title: __("Create Purchase Order"),
            fields: [
                {fieldtype: "Link", options: "Supplier", fieldname: "supplier", label: __("Supplier"), reqd: 1,
                    default: supplier || (common.length === 1 ? common[0] : ""),
                    get_query: () => supplierQuery(rows)},
                {fieldtype: "Date", fieldname: "delivery", label: __("Expected delivery date"), reqd: 1,
                    default: frappe.datetime.get_today()},
                {fieldtype: "HTML", fieldname: "summary"},
            ],
            primary_action_label: __("Prepare draft"),
            async primary_action(values) {
                const selections = Object.fromEntries(rows.map(r => [r.name, r.need]));
                const {message} = await frappe.call({method: "warehouse_core.purchasing.prepare_order",
                    args: {...values, selections, reviewed_drafts}, freeze: true});
                dialog.hide();
                frappe.model.sync(message);
                frappe.set_route("Form", orderType, message.name);
            },
        });
        const summary = dialog.fields_dict.summary.$wrapper;
        for (const row of rows) {
            $("<div>").text(row.item_name + " · " + __(row.warehouse, null, "Warehouse") + " · ")
                .append(quantity(row.need, row.uom)).appendTo(summary);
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
            orders: [__("Order status"), "clipboard-list"],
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
                        action(__("Upload invoice"), "upload", () => reviewDrafts(selected, fromInvoice));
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
                    if (key === "payments") {
                        delete options.paid;
                        options.billing = __("Awaiting posting");
                    }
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
                    ["need", __("To purchase")], ["drafts", __("In preparation")],
                ] : [
                    [null, __("Order No")], key === "payments" ? ["due", __("Payment due date")] :
                        ["delivery", __("Expected delivery date")],
                    ["payment", __("Payment")], ["receipt", __("Receipt status")], ["state", __("Order Status")], ["accounting", __("Accounting")],
                ];
                if (key === "payments") columns.push(["balance", __("Amount due")]);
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
                    $("<small>").text([row.item_code, warehouseLabel, ...row.suppliers.filter(s => s !== row.region)].join(" · ")).appendTo(first);
                    if (row.region) $("<small>").text(__("Sourcing region") + " · " + row.region).appendTo(first);
                    if (create && row.need > 0) frappe.ui.button({label: __("Compare suppliers"), icon: "users",
                        variant: "ghost", onclick: () => compare(row)}).appendTo(first);
                    if (!row.drafts.length) cells[6].text("—");
                    for (const draft of row.drafts) {
                        $("<a>").attr("href", frappe.utils.get_form_link(orderType, draft.order))
                            .text(draft.order).appendTo(cells[6]);
                        $("<small>").html(quantity(draft.qty, row.uom))
                            .append(document.createTextNode(" · " + draft.buyer)).appendTo(cells[6]);
                    }
                    ["actual", "reserved", "free", "minimum", "incoming", "need"].forEach((key, i) => {
                        cells[i].html(quantity(row[key], row.uom));
                    });
                    cells[2].toggleClass("vb-deficit", row.free < 0);
                    cells[5].toggleClass("vb-need", row.need > 0);
                } else {
                    link(orderType, row.name, row.name);
                    $("<small>").text(row.supplier).appendTo(first);
                    if (row.sent && view !== "payments") $("<small>").text(__("Sent to accounting")).appendTo(first);
                    const paying = view === "payments";
                    if (paying && !row.sent) $("<small>").text(__("No invoice handoff")).appendTo(first);
                    if (row.awaiting_completion) $("<small>").text(__("Awaiting warehouse confirmation")).appendTo(first);
                    if (view === "receipts") shipment(row, first);
                    cells[0].text(date(paying ? row.due : row.delivery)).toggleClass("vb-late", paying ? row.overdue : row.late);
                    for (const [i, group] of ["payment", "receipt", "state", "accounting"].entries()) {
                        const value = row[group];
                        cells[i + 1].text(progress[group][value]).attr("data-state", value);
                    }
                    if (paying) {
                        $("<small>").text([row.buyer, row.terms, row.deferred ? __("Deferred payment") : ""].filter(Boolean).join(" · ")).appendTo(first);
                        paymentActions(row, first);
                        cells[5].text(number.format(row.balance) + " " + row.balance_currency);
                        $("<small>").text(__("Total") + " · " + number.format(row.total) + " " + row.currency).appendTo(cells[5]);
                    }
                    if (view === "receipts") {
                        for (const part of row.pending) $("<small>").text(part.item + " · " + part.title + " · ")
                            .append(quantity(part.qty, part.uom), document.createTextNode(" · " +
                                __(part.warehouse || "", null, "Warehouse") + " · " + date(part.due))).appendTo(cells[5]);
                        if (row.can_complete) frappe.ui.button({label: __("Complete purchase"), icon: "package-check",
                            variant: "subtle", onclick: async () => {
                                await frappe.call({method: "warehouse_core.order_workflow.complete", freeze: true,
                                    args: {doctype: orderType, order: row.name}});
                                await load();
                            }}).appendTo(cells[5]);
                        if (canReceiveDirectly(row)) frappe.ui.button({label: __("Receive goods"), icon: "package-plus",
                            variant: "subtle", onclick: () => receive(row.name)}).appendTo(cells[5]);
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
