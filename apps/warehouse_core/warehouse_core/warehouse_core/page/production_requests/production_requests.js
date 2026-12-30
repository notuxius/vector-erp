frappe.pages["production-requests"].on_page_load = function (wrapper) {
    const page = frappe.ui.make_app_page({parent: wrapper, title: __("Issue requests"), single_column: true});
    const api = "warehouse_core.production_requests.";
    const states = {
        waiting: [__("Awaiting issue"), "orange"],
        partial: [__("Partially issued"), "blue"],
        complete: [__("Fully issued"), "green"],
        stopped: [__("Stopped"), "gray"],
    };
    const root = $('<div class="vp-issues">').appendTo(page.main);
    const tools = $('<div class="vpr-tools">').appendTo(root);
    const hint = __("Search by request, order, purpose or part");
    const search = $('<input type="search" class="form-control">').attr({placeholder: hint, "aria-label": hint}).appendTo(tools);
    const filter = $('<select class="form-control">').attr("aria-label", __("Status")).appendTo(tools);
    filter.append(new Option(__("All statuses"), ""));
    for (const [key, [label]] of Object.entries(states)) filter.append(new Option(label, key));
    const list = $("<div>").appendTo(root);
    const status = $('<p role="status" class="text-muted">').appendTo(root);
    const number = new Intl.NumberFormat(frappe.boot.lang, {maximumFractionDigits: 9});
    let records = [], generation = 0;

    // Read each warehouse in one batch. A later selection supersedes any in-flight response.
    async function loadStock(source, lines) {
        const token = {};
        const codes = new Set();
        for (const {code, balance} of lines) {
            balance.data("request", token).empty();
            if (code) {
                codes.add(code);
                if (source) balance.text(__("Loading…"));
            }
        }
        if (!codes.size) return;
        const levels = new Map();
        try {
            const {message} = await frappe.call({method: api + "stock_levels", type: "POST",
                args: {source, codes: JSON.stringify([...codes])}});
            for (const item of message) levels.set(item.code, item);
        } catch {
            // Keep quantities editable even if the read-only balance lookup failed.
        }
        for (const {code, balance, unit} of lines) {
            if (!code || balance.data("request") !== token) continue;
            const level = levels.get(code);
            if (unit) unit.text(level ? __(level.unit) : "");
            if (!source) continue;
            balance.text(level?.qty == null ? __("Stock balance unavailable")
                : number.format(level.qty) + " " + __(level.unit));
        }
    }

    function partsTable(section, rows, editing) {
        const table = $("<table>").appendTo($('<div class="vp-scroll">').appendTo(section));
        const head = $("<tr>").appendTo($("<thead>").appendTo(table));
        const labels = editing ? [__("Item"), __("On hand at source"), __("Unrequested quantity"), __("Request quantity")]
            : [__("Item"), __("Requested"), __("Already issued"), __("Left to issue")];
        for (const label of labels) $('<th scope="col">').text(label).appendTo(head);
        const body = $("<tbody>").appendTo(table);
        const warehouses = new Map();
        const inputs = rows.map(row => {
            const tr = $("<tr>").appendTo(body);
            const cell = $("<td>").appendTo(tr);
            $("<strong>").text(row.code + (row.title && row.code !== row.title ? " · " + row.title : "")).appendTo(cell);
            $("<small>").text(__(row.source, null, "Warehouse") + " → " + __(row.target, null, "Warehouse")).appendTo(cell);
            if (editing) {
                const balance = $('<td class="vpr-balance" aria-live="polite">').attr("data-label", labels[1]).appendTo(tr);
                if (!warehouses.has(row.source)) warehouses.set(row.source, []);
                warehouses.get(row.source).push({code: row.code, balance});
            }
            const values = editing ? [row.qty] : [row.requested, row.issued, row.remaining];
            values.forEach((value, i) => $("<td>").attr("data-label", labels[editing ? 2 : i+1])
                .text(number.format(value) + " " + __(row.unit)).appendTo(tr));
            if (editing) return $('<input type="text" inputmode="decimal" class="form-control">')
                .attr("aria-label", labels[3] + " · " + row.code + " · " + __(row.unit)).val(row.qty)
                .appendTo($("<td>").attr("data-label", labels[3]).appendTo(tr));
        });
        for (const [source, lines] of warehouses) loadStock(source, lines);
        return inputs;
    }

    function render() {
        const query = search.val().trim().toLowerCase();
        list.empty();
        for (const record of records) {
            if (filter.val() && record.state !== filter.val()) continue;
            if (![record.name, record.work, record.product, record.purpose, ...record.rows.flatMap(row => [row.code, row.title])]
                .join(" ").toLowerCase().includes(query)) continue;
            const section = $('<section class="vp-request">').appendTo(list);
            const header = $("<header>").appendTo(section);
            $("<h4>").text(record.name).appendTo(header);
            const [label, color] = states[record.state];
            $('<span class="indicator-pill">').addClass(color).text(label).appendTo(header);
            $("<span>").text(record.work ? record.work + " · " + record.product
                : __("Without a work order") + " · " + record.purpose).appendTo(header);
            if (record.date) $('<span class="text-muted">').text(frappe.datetime.str_to_user(record.date)).appendTo(header);
            partsTable(section, record.rows, false);
        }
        status.text(list.children().length ? "" : records.length ? __("No matching requests.") : __("No issue requests yet."));
    }
    search.on("input", render);
    filter.on("change", render);

    async function load() {
        const id = ++generation;
        records = [];
        list.empty();
        status.text(__("Loading…"));
        try {
            const {message} = await frappe.call({method: api + "register", type: "GET"});
            if (generation !== id) return;
            records = message;
            render();
        } catch {
            if (generation === id) status.text(__("Could not load requests. Refresh to try again."));
        }
    }

    function manualForm(area) {
        const purpose = $('<input class="form-control" maxlength="140" type="text">')
            .appendTo($('<label class="vpr-purpose">').text(__("Purpose of issue")).appendTo(area));
        function link(parent, fieldname, label, options, filters) {
            const control = frappe.ui.form.make_control({
                parent, render_input: true, df: {fieldname, fieldtype: "Link", label, options,
                    only_select: true, get_query: () => ({filters})},
            });
            control.refresh();
            control.$input.attr("aria-label", label);
            return control;
        }
        const warehouses = $('<div class="vpr-warehouses">').appendTo(area);
        const active = {disabled: 0, is_group: 0};
        const source = link(warehouses, "source", __("Source Warehouse"), "Warehouse", active);
        const target = link(warehouses, "target", __("Target Warehouse"), "Warehouse", active);
        const parts = $('<div class="vpr-parts">').appendTo(area);
        const lines = new Map();
        source.df.onchange = () => loadStock(source.get_value() || "", [...lines.values()]);
        source.$input.on("input", () => {
            for (const line of lines.values()) line.balance.removeData("request").empty();
        });
        function add() {
            const row = $('<div class="vpr-part">').appendTo(parts);
            const item = link(row, "part", __("Item"), "Item", {disabled: 0, is_stock_item: 1, has_variants: 0});
            const label = $("<label>").text(__("Request quantity")).appendTo(row);
            const qty = $('<input class="form-control" type="text" inputmode="decimal">').appendTo(label);
            const unit = $('<small class="text-muted">').appendTo(label);
            const stock = $('<small class="vpr-stock">').appendTo(item.$wrapper);
            $("<span>").text(__("On hand at source")).appendTo(stock);
            const balance = $('<strong class="vpr-balance" aria-live="polite">').appendTo(stock);
            const line = {item, qty, unit, balance};
            item.$input.on("input", () => {
                line.code = "";
                unit.empty();
                balance.removeData("request").empty();
            });
            item.df.onchange = () => {
                line.code = item.get_value();
                unit.empty();
                loadStock(source.get_value() || "", [line]);
            };
            const remove = frappe.ui.button({icon: "trash-2", label: __("Remove part"), variant: "subtle",
                onclick: () => {
                    row.remove();
                    lines.delete(row);
                    if (lines.size === 1) lines.values().next().value.remove.prop("disabled", true);
                }}).appendTo(row);
            line.remove = remove;
            lines.set(row, line);
            if (lines.size <= 2) lines.values().next().value.remove.prop("disabled", lines.size === 1);
            return item;
        }
        add();
        frappe.ui.button({label: __("Add part"), icon: "plus", variant: "subtle",
            onclick: () => add().$input.trigger("focus")}).appendTo(area);
        return () => {
            const reason = purpose.val().trim();
            if (!reason) {
                purpose.trigger("focus");
                frappe.msgprint(__("Enter the purpose of issue in up to 140 characters."));
                return;
            }
            const from = source.get_value(), to = target.get_value();
            if (!from || !to || from === to) {
                frappe.msgprint(__("Choose different source and destination warehouses."));
                return;
            }
            const selected = [];
            for (const {item, qty} of lines.values()) {
                const code = item.get_value(), raw = qty.val().trim().replace(",", ".");
                if (!code || selected.some(part => part.code === code)) {
                    item.$input.trigger("focus");
                    frappe.msgprint(code ? __("Enter each part only once.") : __("Choose a stock item for each line."));
                    return;
                }
                if (!/^\d*\.?\d+$/.test(raw) || Number(raw) <= 0) {
                    qty.trigger("focus");
                    frappe.msgprint(__("Enter a positive quantity for each part."));
                    return;
                }
                selected.push({code, qty: Number(raw)});
            }
            return {source: from, target: to, purpose: reason, parts: JSON.stringify(selected)};
        };
    }
    async function create() {
        const {message: orders} = await frappe.call({method: api + "orders", type: "GET"});
        let rows, inputs, collect, manual, version = 0;
        function demand() {
            const quantities = [];
            for (const [i, input] of inputs.entries()) {
                const raw = input.val().trim().replace(",", ".");
                if (raw && (!/^\d*\.?\d+$/.test(raw) || Number(raw) > rows[i].qty)) {
                    input.trigger("focus");
                    frappe.msgprint(__("The requested quantity cannot exceed the outstanding demand."));
                    return;
                }
                quantities.push(Number(raw));
            }
            if (!quantities.some(Boolean)) {
                frappe.msgprint(__("Enter a quantity for at least one part."));
                return;
            }
            return {work_order: select.val(), snapshot: JSON.stringify(rows), quantities: JSON.stringify(quantities)};
        }
        const dialog = new frappe.ui.Dialog({
            title: __("New issue request"), size: "large", fields: [{fieldname: "content", fieldtype: "HTML"}],
            primary_action_label: __("Send to warehouse"),
            async primary_action() {
                if (submit.prop("disabled")) return;
                const args = manual ? collect() : demand();
                if (!args) return;
                submit.prop("disabled", true);
                area.attr("inert", "");
                try {
                    const {message: name} = await frappe.call({method: api + (manual ? "submit_manual" : "submit_request"),
                        type: "POST", args});
                    dialog.hide();
                    filter.val("");
                    search.val("");
                    frappe.show_alert({message: __("Request sent to warehouse · {0}", [frappe.utils.escape_html(name)]), indicator: "green"});
                    await load();
                } finally {
                    submit.prop("disabled", false);
                    area.removeAttr("inert");
                }
            },
        });
        const submit = dialog.get_primary_btn().prop("disabled", true).prepend(frappe.utils.icon("send", "sm"));
        const area = dialog.fields_dict.content.$wrapper;
        const modes = $('<div class="vpr-modes">').appendTo(area);
        const byOrder = frappe.ui.button({label: __("By work order"), icon: "clipboard-list",
            onclick: () => choose(false)}).appendTo(modes).prop("disabled", !orders.length);
        const standalone = frappe.ui.button({label: __("Without a work order"), icon: "package",
            onclick: () => choose(true)}).appendTo(modes);
        const ordered = $("<div>").appendTo(area);
        const custom = $('<div class="vpr-manual">').appendTo(area);
        function choose(value) {
            manual = value;
            byOrder.attr("aria-pressed", String(!manual));
            standalone.attr("aria-pressed", String(manual));
            ordered.toggle(!manual);
            custom.toggle(manual);
            if (manual && !collect) collect = manualForm(custom);
            submit.prop("disabled", !manual && !inputs);
        }
        const label = $('<label class="vpr-order">').text(__("Work Order")).appendTo(ordered);
        const select = $('<select class="form-control">').appendTo(label);
        select.append(new Option(__("Select a work order"), ""));
        for (const order of orders) select.append(new Option(order.name + " · " + order.product, order.name));
        $('<p class="text-muted">').text(__("Adjust the quantities or enter zero to skip a part. Sending submits the request to Stock.")).appendTo(ordered);
        const details = $('<div role="status">').appendTo(ordered);
        select.on("change", async () => {
            inputs = null;
            const id = ++version;
            submit.prop("disabled", true);
            details.empty();
            if (!select.val()) return;
            details.text(__("Loading…"));
            try {
                const {message} = await frappe.call({method: api + "preview", type: "GET", args: {work_order: select.val()}});
                if (version !== id) return;
                rows = message;
                inputs = partsTable($('<div class="vp-request">').appendTo(details.empty()), rows, true);
                submit.prop("disabled", false);
            } catch {
                if (version === id) details.text(__("Could not load requests. Refresh to try again."));
            }
        });
        choose(!orders.length);
        dialog.show();
    }
    const refresh = __("Refresh");
    page.set_secondary_action({label: refresh, short_label: refresh}, () => load(), "refresh-cw");
    if (frappe.model.can_create("Material Request") && frappe.model.can_submit("Material Request"))
        page.set_primary_action(__("New issue request"), create, "plus");
    wrapper.load_requests = load;
};
frappe.pages["production-requests"].on_page_show = wrapper => wrapper.load_requests();
