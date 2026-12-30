// Daily workspaces share one Desk page. Keep the original editable pages under More.
(() => {
    const pages = new Map();
    const reports = () => new URLSearchParams(location.search).get("reports") === "1";

    frappe.vector_daily_workspace = (name, title, setup) => {
        const sidebar = frappe.boot.module_sidebars?.[name];
        if (!sidebar) return;
        const links = sidebar.items.filter(row => row.type === "Link");
        const find = (type, target) => links.find(row => row.link_type === type && row.link_to === target
            && !row.filters && !row.route_options);
        // The native sidebar owns the arrangement, including the filtered shortcuts.
        const path = row => frappe.ui.sidebar_item.get_route(row, false, name);
        const page = setup({find, path});
        if (!page) return;
        const url = "/desk/" + frappe.router.slug(name);
        pages.set(name, {title, url, ...page});
    };

    // The Accounts and Setup sidebars land on Accounting and Home respectively.
    const modules = {
        Stock: ["Purchase Receipt", "Stock Entry", "Delivery Note"],
        Selling: ["Customer", "Quotation", "Delivery Note", "Sales Invoice"],
        Buying: ["Supplier", "Material Request", "Purchase Receipt", "Purchase Invoice"],
        Accounts: ["Sales Invoice", "Purchase Invoice", "Payment Entry", "Journal Entry"],
        Manufacturing: ["Production Plan", "Work Order", "Job Card", "BOM"],
        CRM: ["Lead", "Opportunity", "Customer"],
        Projects: ["Project", "Task", "Timesheet"],
        Quality: ["Quality Inspection", "Quality Goal", "Quality Procedure", "Non Conformance"],
        Assets: ["Asset", "Asset Movement", "Asset Repair"],
        Support: ["Issue", "Maintenance Visit", "Warranty Claim"],
        Setup: ["Company", "User", "Role", "User Permission"],
    };
    // Only submittable documents have a meaningful Draft/Submitted/Cancelled state.
    const transactions = {
        "Purchase Receipt": "supplier_name", "Stock Entry": null, "Delivery Note": "customer_name",
        "Purchase Invoice": "supplier_name", "Sales Invoice": "customer_name", Quotation: "customer_name",
        "Payment Entry": "party_name", "Material Request": "title", "Journal Entry": "title",
        "Production Plan": null, "Work Order": "production_item", "Job Card": "operation", BOM: "item",
        Timesheet: "employee_name", "Quality Inspection": "item_code", Asset: "asset_name",
        "Asset Movement": null, "Asset Repair": "asset_name", "Maintenance Visit": "customer_name",
    };
    const titles = {
        Lead: "title", Opportunity: "title", Customer: "customer_name", Supplier: "supplier_name",
        Project: "project_name", Task: "subject", "Non Conformance": "subject", Issue: "subject",
        "Warranty Claim": "customer_name", User: "full_name", "User Permission": "user",
    };
    const transfer = {stock_entry_type: "Material Transfer", purpose: "Material Transfer"};

    function recentRecords(grid, module, row) {
        const type = row.link_to;
        const moving = type === "Stock Entry";
        const title = moving ? __("Transfers", null, "Warehouse")
            : module === "Stock" && type === "Delivery Note" ? __("Dispatch") : __(row.label || type);
        const filters = moving ? {stock_entry_type: transfer.stock_entry_type} : {};
        const link = moving ? {...row, route_options: JSON.stringify(filters)} : row;
        const path = frappe.ui.sidebar_item.get_route(link, false, module);
        const block = $('<section class="vm-recent">').attr("data-home-key", type).appendTo(grid);
        const head = $('<div class="vm-heading">').appendTo(block);
        const heading = $("<h3>").appendTo(head);
        $("<a>").attr("href", path).append(frappe.utils.icon(row.icon || "list", "sm"),
            $("<span>").text(title), frappe.utils.icon("chevron-right", "xs")).appendTo(heading);
        if (frappe.model.can_create(type)) {
            const label = moving ? __("Transfer stock") : __("New {0}", [__(type)]);
            const add = frappe.ui.button({icon: "plus", variant: "ghost", attrs: {"aria-label": label},
                onclick: () => frappe.new_doc(type, moving ? {...transfer} : {}),
            }).appendTo(head);
            frappe.vector_tooltip(add[0], label);
        }
        const list = $('<div class="vm-records" role="status">').appendTo(block);
        const transaction = Object.hasOwn(transactions, type);
        const field = transaction ? transactions[type] : titles[type];
        let request = 0;
        async function load() {
            const id = ++request;
            list.attr("aria-busy", "true").text(__("Loading…"));
            try {
                const {message} = await frappe.call({
                    method: "frappe.desk.reportview.get_list", type: "GET", quiet: true,
                    args: {doctype: type, fields: ["name", "modified", "docstatus", field].filter(Boolean),
                        filters, order_by: "modified desc, name desc", page_length: 3, save_user_settings: false},
                });
                if (request !== id) return;
                list.empty();
                if (!message.length) list.text(__("No records found."));
                for (const doc of message) {
                    const record = $("<a>").attr("href", frappe.utils.get_form_link(type, doc.name)).appendTo(list);
                    const info = $("<span>").appendTo(record);
                    $("<strong>").text(doc.name).appendTo(info);
                    const date = frappe.datetime.str_to_user(doc.modified.slice(0, 10));
                    const description = field && doc[field] !== doc.name && doc[field];
                    if (description || transaction) $("<small>").text(description || date).appendTo(info);
                    const state = $("<small>").appendTo(record);
                    if (transaction) state.attr("data-state", doc.docstatus)
                        .text([__("Draft"), __("Submitted"), __("Cancelled")][doc.docstatus]);
                    else state.text(date);
                }
            } catch {
                if (request !== id) return;
                list.text(__("Failed to load data."));
                frappe.ui.button({label: __("Retry"), icon: "refresh-cw", variant: "ghost", onclick: load}).appendTo(list);
            } finally {
                if (request === id) list.attr("aria-busy", "false");
            }
        }
        return load;
    }

    function makeHome(body, module) {
        const items = frappe.boot.module_sidebars?.[module]?.items;
        if (!items || !modules[module]) return;
        const grid = $('<div class="vm-home">').attr("data-module", module);
        const loaders = [];
        for (const type of modules[module]) {
            const row = items.find(item => item.link_type === "DocType" && item.link_to === type
                && !item.filters && !item.route_options);
            if (row && frappe.model.can_read(type)) loaders.push(recentRecords(grid, module, row));
        }
        if (!loaders.length) return;
        grid.prependTo(body);
        let timer;
        return {grid, refresh() {
            clearTimeout(timer);
            timer = setTimeout(() => loaders.forEach(load => load()), 0);
        }};
    }


    // Build rows from the original definitions even after the user moves the headings.
    function setupColumns(results, columns) {
        const header = results.find("thead tr").empty();
        for (const [key, label] of columns) {
            $('<th scope="col">').attr("data-column", key)
                .append($('<span class="vs-column-title">').text(label)).appendTo(header);
        }
        frappe.vector_layout.addColumnMenus(header[0].closest("thead"));
        return line => columns.map(([key, label]) =>
            $("<td>").attr({"data-column": key, "data-label": label}).appendTo(line));
    }

    function makeLookup(body, page) {
        const icon = name => frappe.utils.icon(name, "sm");
        const panel = $('<section class="vector-lookup"></section>').addClass(page.key).appendTo(body);
        panel.html(
            '<div class="vs-heading"><h2></h2><div class="vs-actions"></div></div>' +
            '<div class="vs-filters"><label>' + icon("search") +
            '<input type="search" maxlength="140" autocomplete="off"></label></div>' +
            '<div class="vs-results"><table><thead><tr></tr></thead><tbody></tbody></table>' +
            '<div class="vs-status" role="status"></div></div><div class="vs-footer"></div>');
        panel.find("h2").text(page.heading);
        for (const action of page.actions) {
            if (action) frappe.ui.button(action).appendTo(panel.find(".vs-actions"));
        }
        const filters = panel.find(".vs-filters");
        const input = filters.find("input").attr({placeholder: page.hint, "aria-label": page.hint});
        const fields = {query: input};
        for (const {key, label, symbol, css, options} of page.selects) {
            const wrapper = $("<label>").append(icon(symbol)).appendTo(filters);
            fields[key] = $("<select>").addClass(css).attr("aria-label", label).appendTo(wrapper);
            for (const [text, value] of options) fields[key].append(new Option(text, value));
            wrapper.append(icon("chevron-down"));
        }
        const conditions = () => Object.fromEntries(Object.entries(fields).map(([key, field]) =>
            [key, key === "query" ? field.val().trim() : field.val()]));
        const setConditions = (values, opening = false) => {
            if (typeof values.query !== "string" || values.query.length > 140 || page.selects.some(({key, dynamic}) =>
                typeof values[key] !== "string" || !(opening && dynamic) &&
                ![...fields[key][0].options].some(o => o.value === values[key]))) return false;
            for (const [key, field] of Object.entries(fields)) field.val(values[key]);
            return true;
        };
        const apply = values => setConditions(values) && load();
        const clear = frappe.ui.button({
            icon: "x", tooltip: __("Clear all filters"), css_class: "vs-clear",
            onclick: () => apply(Object.fromEntries(Object.keys(fields).map(key => [key, ""]))),
        }).appendTo(filters).hide();
        frappe.vector_filter_presets({
            key: page.key,
            read: () => Object.values(conditions()).some(Boolean) ? conditions() : null,
            apply,
        }).appendTo(filters);
        const refresh = frappe.ui.button({
            icon: "refresh-cw", variant: "subtle", css_class: "vs-refresh", attrs: {"aria-label": __("Refresh")},
            onclick: () => load(),
        }).appendTo(filters);
        frappe.vector_tooltip(refresh[0], __("Refresh"));
        const results = panel.find(".vs-results");
        const status = panel.find(".vs-status");
        const makeCells = setupColumns(results, page.columns);
        const tbody = panel.find("tbody");
        const more = frappe.ui.button({label: __("Load More"), icon: "chevron-down", variant: "subtle",
            onclick: () => load(next)}).appendTo(panel.find(".vs-footer")).hide();
        let next, request = 0, timer;
        async function load(after, opening = false) {
            clearTimeout(timer);
            const id = ++request;
            const preset = opening && await frappe.vector_filter_presets.getDefault(page.key);
            if (id !== request) return;
            const initial = preset && setConditions(preset, true);
            const values = initial ? preset : conditions();
            clear.toggle(Object.values(values).some(Boolean));
            more.hide();
            refresh.prop("disabled", true);
            results.attr("aria-busy", "true");
            status.text(__("Loading…"));
            if (!after) tbody.empty();
            try {
                const data = await page.fetch(values, after, fields);
                if (id !== request) return;
                // The first Stock response supplies the permitted warehouse options.
                if (initial && page.resetUnavailable?.(values, data, fields)) {
                    frappe.ui.toast({message: __("These filters are no longer available on this page."), type: "error"});
                    return load();
                }
                status.empty();
                const {rows, nextAfter} = page.results(data, {values, fields, status, tbody, after});
                for (const row of rows) {
                    const line = $("<tr>");
                    page.render(row, makeCells(line));
                    tbody.append(line);
                }
                if (!tbody.children().length && !status.text()) status.text(page.empty);
                next = nextAfter;
                more.toggle(!!next);
            } catch {
                if (id === request) status.text(page.error);
            } finally {
                if (id === request) {
                    refresh.prop("disabled", false);
                    results.attr("aria-busy", "false");
                }
            }
        }
        input.on("input", () => {
            ++request;
            results.attr("aria-busy", "true");
            clearTimeout(timer);
            more.hide();
            timer = setTimeout(load, 250);
        }).on("keydown", event => { if (event.key === "Enter") load(); });
        filters.find("select").on("change", () => load());
        return {panel, refresh() {
            // Frappe shows a workspace twice on initial creation.
            clearTimeout(timer);
            timer = setTimeout(() => load(undefined, true), 0);
        }};
    }

    // Desk otherwise keeps the current query when both links share a pathname.
    document.addEventListener("click", event => {
        const page = pages.get(frappe.get_route()?.[1]);
        if (page && location.pathname === page.url && reports()
            && event.target.closest('a[href="' + page.url + '"]')) event.stopPropagation();
    }, true);
    // CRM opens a dashboard. Its page-content is rebuilt on every visit.
    let crm;
    $(document).on("page-change.vectorHome", () => {
        const [view, name] = frappe.get_route();
        if (view !== "dashboard-view") return;
        crm?.grid.prop("hidden", name !== "CRM");
        if (name !== "CRM") return;
        const content = $(frappe.container.page).find(".page-content");
        crm ||= makeHome(content.parent(), "CRM");
        crm?.grid.insertBefore(content);
        crm?.refresh();
    });

    const homes = new Map();
    const workspace = frappe.views.Workspace.prototype;
    const show = workspace.show;
    workspace.show = function () {
        const [view, name] = frappe.get_route();
        const page = view === "Workspaces" && !reports() && pages.get(name);
        const module = {Accounting: "Accounts", Home: "Setup"}[name] || name;
        this.moduleHome?.grid.prop("hidden", true);
        this.moduleHome = null;
        if (view === "Workspaces" && !reports() && Object.hasOwn(modules, module)) {
            if (!homes.has(module)) homes.set(module, makeHome(this.body, module));
            this.moduleHome = homes.get(module);
            this.moduleHome?.grid.prop("hidden", false);
            this.moduleHome?.refresh();
        }
        if (!page && !this.dailyLookup) return show.call(this);
        this.body.toggleClass("vs-active", !!page);
        this.$page.toggle(!page);
        this.dailyLookup?.panel.prop("hidden", true);
        if (this.workspace_actions_button) $(this.workspace_actions_button).toggle(!page);
        if (!page) {
            // Frappe still reads _page when an earlier request finishes behind the lookup.
            // Invalidate it only when returning to the editor, so its title is restored.
            this.dailyLookup = null;
            this._page = null;
            return show.call(this);
        }
        this.page.set_title(page.title);
        this.page.set_breadcrumbs([{label: page.title}]);
        page.lookup ||= page.mount ? page.mount(this.body, setupColumns) : makeLookup(this.body, page);
        this.dailyLookup = page.lookup;
        if (this.moduleHome && !page.lookup.panel.parent().is(this.moduleHome.grid)) {
            page.lookup.panel.attr("data-home-key", "lookup").appendTo(this.moduleHome.grid);
        }
        this.dailyLookup.panel.prop("hidden", false);
        this.dailyLookup.refresh();
    };
})();
