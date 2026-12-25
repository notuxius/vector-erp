// Use the same permitted modules for the Settings tab, navigation and quick search.
(() => {
    const boot = frappe.boot;
    if (!boot.vector_modules) return;
    const hidden = Object.fromEntries(Object.entries(boot.vector_hidden)
        .map(([kind, names]) => [kind, new Set(names)]));
    const allowed = item => !hidden[item.link_type || item.type]?.has(item.link_to);
    frappe.vector_module_link_allowed = allowed;
    const modules = boot.vector_modules.map((item, index) => ({ ...item, fieldname: "vector_module_" + index }));
    const sources = modules.filter(item => item.overview_source);
    const selected = panel => modules.filter(item => panel.get_value(item.fieldname));
    const saveButton = panel => panel.$header.find(".settings-dialog-panel-actions button").first();
    frappe.vector_module_tab = () => ({
        id: "vector_modules", label: __("Modules"), title: __("ERP Modules"), icon: "blocks",
        description: __("Choose which modules appear in your workspace. Saving reloads the page. Your access rights stay the same."),
        fields: [
            ...(sources.length ? [
                {fieldtype: "Check", fieldname: "vector_show_overview", label: __("Show Overview"),
                    default: Number(boot.vector_overview)},
                {fieldtype: "Section Break", label: __("Available modules")},
            ] : []),
            ...modules.map(({fieldname, caption, enabled}) => ({
                fieldtype: "Switch", fieldname, label: caption, default: Number(enabled),
            })),
        ],
        render(panel) {
            const overview = panel.get_field("vector_show_overview");
            const warning = $("<div>", { role: "status", class: "text-danger small",
                text: __("Keep at least one ERP module enabled.") }).prependTo(panel.body);
            let showOverview = boot.vector_overview;
            function sync(active) {
                const valid = active.some(item => item.workspace);
                saveButton(panel).prop("disabled", !valid);
                warning.toggle(!valid);
                if (!overview) return;
                const available = active.some(item => item.overview_source);
                overview.input.disabled = !available;
                overview.set_input(available && showOverview ? 1 : 0);
                overview.$wrapper.find(".help-box").toggleClass("hide", available || !valid);
            }
            if (overview) {
                overview.$input.on("change", () => { showOverview = overview.input.checked; });
                const list = new Intl.ListFormat(boot.lang.replaceAll("_", "-"), {type: "disjunction"});
                overview.$wrapper.find(".help-box").text(__("To show the overview, enable {0}.",
                    [list.format(sources.map(item => item.caption))]));
            }
            panel.body.on("change", "input[role=switch]", () => sync(selected(panel)));
            sync(modules.filter(item => item.enabled));
        },
        actions: [{
            label: __("Save"), icon: "check", variant: "solid",
            async click(panel) {
                const keys = selected(panel).map(item => item.key);
                if (panel.get_value("vector_show_overview")) keys.push("Operations Overview");
                const button = saveButton(panel);
                button.prop("disabled", true);
                try {
                    const route = await frappe.xcall("warehouse_core.module_preferences.save", {modules: keys});
                    window.location.assign(route);
                } finally {
                    button.prop("disabled", false);
                }
            },
        }],
    });

    const sidebar = frappe.ui.Sidebar.prototype;
    const landing = sidebar.app_landing_route;
    sidebar.app_landing_route = function (app) {
        return app?.app_name === "erpnext" ? boot.vector_home : landing.call(this, app);
    };
    // Bookmarked workspaces that were switched off land on the new home.
    // Linked documents remain usable when receiving or dispatching goods.
    const router = frappe.router;
    const disabled = new Set([...hidden.Workspace].map(name => router.slug(name)));
    if (!boot.vector_overview) disabled.add("operations-overview");
    const parse = router.parse;
    router.parse = function (path) {
        const parts = this.get_sub_path(path).split("/");
        if (!path && boot.vector_home !== "/desk" && (!parts[0] || disabled.has(parts[0]) && parts.length === 1
            || (parts[0] === "operations-overview" && !boot.vector_overview)
            || (parts[0] === "Workspaces" && hidden.Workspace.has(parts[1]))
            || (parts.length === 2 && disabled.has(parts[1]) && this.module_slugs.has(parts[0])))) {
            this.current_shell = null;
            frappe.route_options = null;
            history.replaceState(history.state, "", boot.vector_home);
        }
        return parse.call(this, path);
    };

    function visible(option) {
        const route = option.route || [];
        const [view, name, mode, report] = typeof route === "string" ? route.split("/") : route;
        if (option.type === "New") return !hidden.DocType.has(option.match);
        if (["List", "Tree", "Form"].includes(view)) {
            return !hidden.DocType.has(name) && !(mode === "Report" && hidden.Report.has(report));
        }
        if (view === "Workspaces") return !hidden.Workspace.has(name);
        if (view === "dashboard-view") return !hidden.Dashboard.has(name);
        if (view === "query-report") return !hidden.Report.has(name);
        return !hidden.Page.has(view);
    }
    const bar = frappe.search.AwesomeBar.prototype;
    const options = bar.get_options;
    bar.get_options = function (...args) {
        return options.apply(this, args).filter(visible);
    };
    const search = frappe.search.utils;
    const results = search.get_global_results;
    search.get_global_results = async function (...args) {
        return (await results.apply(this, args)).filter(group => !hidden.DocType.has(group.title));
    };
    const dialog = frappe.search.SearchDialog.prototype;
    const loadFilters = dialog.ensure_global_search_allowed_doctypes;
    dialog.ensure_global_search_allowed_doctypes = async function () {
        const types = await loadFilters.call(this);
        this._cached_global_search_allowed = types.filter(type => !hidden.DocType.has(type));
        return this._cached_global_search_allowed;
    };

    // Frappe fetches the workspace cards separately from the initial sidebar.
    const workspace = frappe.views.Workspace.prototype;
    const getData = workspace.get_data;
    workspace.get_data = async function (page) {
        const result = await getData.call(this, page);
        if (page.app !== "erpnext") return result;
        const {cards, shortcuts} = this.pages[page.name] || {};
        if (shortcuts) shortcuts.items = shortcuts.items.filter(allowed);
        for (const card of cards?.items || []) card.links = card.links.filter(allowed);
        return result;
    };
})();
