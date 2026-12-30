frappe.pages["production-issue"].on_page_load = function (wrapper) {
    const page = frappe.ui.make_app_page({parent: wrapper, title: __("Issue to production"), single_column: true});
    const api = "warehouse_core.production_issues.";
    const root = $('<div class="vp-issues">').appendTo(page.main);
    const hint = __("Search by request, order, purpose or part");
    const search = $('<input type="search" class="form-control">').attr({"aria-label": hint, placeholder: hint}).appendTo(root);
    const list = $("<div>").appendTo(root);
    const status = $('<p role="status" class="text-muted">').appendTo(root);
    const number = new Intl.NumberFormat(frappe.boot.lang, {maximumFractionDigits: 9});
    const refresh = __("Refresh");
    page.set_secondary_action({label: refresh, short_label: refresh}, () => load(), "refresh-cw");
    let generation = 0;
    function filter() {
        const query = search.val().trim().toLowerCase();
        const requests = list.children();
        if (!requests.length) return;
        let found = 0;
        requests.each(function () {
            const match = $(this).data("query").includes(query);
            $(this).toggle(match);
            if (match) found++;
        });
        status.text(found ? "" : __("No matching requests."));
    }
    search.on("input", filter);

    async function purchase(request, snapshot, addLink, button) {
        const args = {request_name: request.name, snapshot: JSON.stringify(snapshot)};
        const {message: plan} = await frappe.call({method: api + "purchase_preview", type: "POST", args, btn: button});
        const title = __("Create purchase request");
        const dialog = new frappe.ui.Dialog({
            title, fields: [{fieldtype: "HTML", fieldname: "summary"}],
            primary_action_label: plan.parts.length ? __("Send to purchasing") : undefined,
            primary_action: plan.parts.length ? async () => {
                const submit = dialog.get_primary_btn().prop("disabled", true);
                try {
                    const {message: name} = await frappe.call({method: api + "create_purchase_request", type: "POST",
                        args: {...args, preview: JSON.stringify(plan)}});
                    dialog.hide();
                    addLink(name);
                    frappe.show_alert({message: __("Purchase request sent · {0}", [frappe.utils.escape_html(name)]), indicator: "green"});
                } finally {
                    submit.prop("disabled", false);
                }
            } : undefined,
        });
        const area = dialog.fields_dict.summary.$wrapper.addClass("vp-purchase-preview");
        $("<p>").text(__("Source issue request") + " · " + request.name).appendTo(area);
        if (plan.parts.length) {
            dialog.get_primary_btn().prepend(frappe.utils.icon("send", "sm"));
            $("<p>").addClass("text-muted").text(__("Quantities account for available stock and outstanding linked purchase requests.")).appendTo(area);
            const table = $("<table>").addClass("table").appendTo(area);
            const head = $("<tr>").appendTo($("<thead>").appendTo(table));
            for (const label of [__("Item"), __("Receiving warehouse"), __("To purchase")])
                $('<th scope="col">').text(label).appendTo(head);
            const body = $("<tbody>").appendTo(table);
            for (const part of plan.parts) {
                const row = $("<tr>").appendTo(body);
                const cell = $("<td>").appendTo(row);
                $("<strong>").text(part.code).appendTo(cell);
                if (part.title && part.title !== part.code)
                    $("<div>").addClass("text-muted").text(part.title).appendTo(cell);
                $("<td>").text(__(part.warehouse, null, "Warehouse")).appendTo(row);
                $("<td>").text(number.format(part.qty) + " " + __(part.unit)).appendTo(row);
            }
            $("<p>").text(__("Sending submits the request for review by the purchasing team.")).appendTo(area);
        } else if (!plan.skipped.length) {
            $("<p>").text(__("No additional purchase is needed for this request.")).appendTo(area);
        }
        if (plan.skipped.length)
            $("<p>").text(__("Excluded because purchasing is disabled for these items") + " · " + plan.skipped.join(", ")).appendTo(area);
        dialog.show();
    }

    function render(request) {
        const {name, work, rows} = request;
        const reference = work ? __("Work Order") + " · " + work : __("Without a work order") + " · " + request.purpose;
        const section = $('<section class="vp-request">').data("query",
            [name, reference, ...rows.flatMap(r => [r.code, r.title])].join(" ").toLowerCase()).appendTo(list);
        const header = $("<header>").appendTo(section);
        $("<h4>").text(name).appendTo(header);
        $("<span>").text(reference).appendTo(header);
        if (request.date) $('<span class="text-muted">').text(frappe.datetime.str_to_user(request.date)).appendTo(header);
        const links = $('<div class="vp-purchases">').appendTo(section);
        function addLink(id) {
            $("<a>").attr("href", frappe.utils.get_form_link("Material Request", id))
                .text(__("Purchase request") + " · " + id).appendTo(links);
        }
        request.purchases.forEach(addLink);
        const table = $("<table>").attr("aria-label", name).appendTo($('<div class="vp-scroll">').appendTo(section));
        const head = $("<tr>").appendTo($("<thead>").appendTo(table));
        const labels = [__("Item"), __("Requested"), __("Already issued"), __("Left to issue"),
            __("On hand at source"), __("Shortfall"), __("Issue now")];
        for (const label of labels)
            $('<th scope="col">').text(label).appendTo(head);
        const body = $("<tbody>").appendTo(table);
        const snapshot = {};
        const inputs = rows.map(row => {
            snapshot[row.id] = row.remaining;
            const tr = $("<tr>").appendTo(body);
            const part = $("<td>").appendTo(tr);
            $("<strong>").text(row.code + (row.title && row.title !== row.code ? " · " + row.title : "")).appendTo(part);
            $("<small>").text(__(row.source, null, "Warehouse") + " → " + __(row.target, null, "Warehouse")).appendTo(part);
            [row.requested, row.issued, row.remaining].forEach((value, i) => {
                $("<td>").attr("data-label", labels[i + 1]).text(number.format(value) + " " + __(row.unit)).appendTo(tr);
            });
            const stock = $("<td>").attr("data-label", labels[4]).appendTo(tr);
            const gap = $("<td>").attr("data-label", labels[5]).appendTo(tr);
            function showStock(level) {
                for (const [cell, value] of [[stock, level.on_hand], [gap, level.shortfall]]) {
                    cell.empty().toggleClass("text-muted vp-unknown", value == null);
                    if (value == null) cell.text(__("Stock balance unavailable"));
                    else {
                        const amount = number.format(value) + " " + __(row.unit);
                        if (cell === gap && value > 0)
                            $('<span class="indicator-pill orange">').text(amount).appendTo(cell);
                        else cell.text(amount);
                    }
                }
            }
            showStock(row);
            const input = $('<input class="form-control" type="text" inputmode="decimal" placeholder="0">')
                .attr("data-remaining", row.remaining).attr("aria-label", __("Issue now") + " · " + row.code + " · " + __(row.unit))
                .appendTo($("<td>").attr("data-label", labels[6]).appendTo(tr));
            return {input, showStock};
        });
        const actions = $("<footer>").appendTo(section);
        if (frappe.model.can_create("Material Request") && frappe.model.can_submit("Material Request")) {
            const buy = frappe.ui.button({label: __("Create purchase request"), icon: "shopping-cart", variant: "subtle",
                onclick: () => purchase(request, snapshot, addLink, buy),
            }).addClass("vp-buy").appendTo(actions);
        }
        frappe.ui.button({label: __("Fill remaining quantities"), icon: "list-checks", variant: "subtle",
            onclick: () => inputs.forEach(({input}, i) => input.val(rows[i].remaining)),
        }).appendTo(actions);
        frappe.ui.button({label: __("Fill from available stock"), icon: "package-open", variant: "subtle",
            async onclick() {
                section.attr("aria-busy", "true");
                const controls = section.find("input, button").prop("disabled", true);
                try {
                    const {message} = await frappe.call({method: api + "available_quantities", type: "POST",
                        args: {request_name: name, snapshot: JSON.stringify(snapshot)}});
                    if (!section[0].isConnected) return;
                    const levels = rows.map(row => message[row.id]);
                    inputs.forEach(({input, showStock}, i) => {
                        showStock(levels[i]);
                        input.val(levels[i].available || "");
                    });
                    if (levels.some(level => level.available == null))
                        frappe.show_alert({message: __("Some stock balances are unavailable. Check the blank lines before issuing parts."), indicator: "orange"});
                    else if (!levels.some(level => level.available > 0))
                        frappe.show_alert({message: __("No stock is available for this request."), indicator: "orange"});
                } finally {
                    controls.prop("disabled", false);
                    section.removeAttr("aria-busy");
                }
            },
        }).appendTo(actions);
        frappe.ui.button({label: __("Issue parts"), icon: "package-check", variant: "solid", onclick: () => {
            const quantities = {};
            const summary = $("<ul>");
            for (const [i, {input}] of inputs.entries()) {
                const raw = input.val().trim().replace(",", ".");
                const qty = Number(raw);
                const row = rows[i];
                if (raw && (!/^\d*\.?\d+$/.test(raw) || qty > row.remaining)) {
                    input.trigger("focus");
                    return frappe.msgprint(__("Issue a positive quantity up to the remaining amount."));
                }
                if (!qty) continue;
                quantities[row.id] = qty;
                $("<li>").text(row.code + " · " + number.format(qty) + " " + __(row.unit)).appendTo(summary);
            }
            if (!Object.keys(quantities).length) return frappe.msgprint(__("Enter a quantity for at least one part."));
            const dialog = new frappe.ui.Dialog({
                title: __("Confirm issue"), fields: [{fieldname: "parts", fieldtype: "HTML"}],
                primary_action_label: __("Issue parts"),
                async primary_action() {
                    dialog.get_primary_btn().prop("disabled", true);
                    try {
                        const {message} = await frappe.call({method: api + "issue", type: "POST",
                            args: {request_name: name, quantities: JSON.stringify(quantities), snapshot: JSON.stringify(snapshot)}});
                        dialog.hide();
                        frappe.show_alert({message: __("Parts issued · {0}", [frappe.utils.escape_html(message)]), indicator: "green"});
                        await load();
                    } finally {
                        dialog.get_primary_btn().prop("disabled", false);
                    }
                },
            });
            dialog.fields_dict.parts.$wrapper.append($("<p>").text(name + " · " + reference), summary);
            dialog.get_primary_btn().prepend(frappe.utils.icon("package-check", "sm"));
            dialog.show();
        }}).appendTo(actions);
    }

    async function load() {
        const id = ++generation;
        list.empty();
        status.text(__("Loading…"));
        try {
            const {message} = await frappe.call({method: api + "pending", type: "GET"});
            if (generation !== id) return;
            if (!message.length) {
                status.text(__("No open requests. Create one in Manufacturing → Issue requests."));
                return;
            }
            message.forEach(render);
            filter();
        } catch {
            if (generation === id) status.text(__("Could not load requests. Refresh to try again."));
        }
    }
    wrapper.load_issues = load;
};
frappe.pages["production-issue"].on_page_show = wrapper => wrapper.load_issues();
