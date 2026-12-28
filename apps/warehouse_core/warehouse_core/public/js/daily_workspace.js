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

    // The first column stays fixed when users rearrange the other columns.
    document.addEventListener("click", event => {
        const row = event.target.closest('.vs-results tbody tr, [data-layout-table="assemblies"] tbody tr');
        if (!row || event.defaultPrevented || event.button !== 0 || !window.getSelection().isCollapsed ||
            event.target.closest("a, button, input, label, select, textarea, [contenteditable], [role=button]")) return;
        const link = row.cells[0]?.querySelector("a[href]");
        link?.dispatchEvent(new MouseEvent("click", event));
    });

    // Desk otherwise keeps the current query when both links share a pathname.
    document.addEventListener("click", event => {
        const page = pages.get(frappe.get_route()?.[1]);
        if (page && location.pathname === page.url && reports()
            && event.target.closest('a[href="' + page.url + '"]')) event.stopPropagation();
    }, true);
    const workspace = frappe.views.Workspace.prototype;
    const show = workspace.show;
    workspace.show = function () {
        const [view, name] = frappe.get_route();
        const page = view === "Workspaces" && !reports() && pages.get(name);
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
        this.dailyLookup.panel.prop("hidden", false);
        this.dailyLookup.refresh();
    };
})();
