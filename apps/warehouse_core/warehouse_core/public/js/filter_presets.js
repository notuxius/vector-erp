// Save only the user's conditions. Frappe's saved list layouts also change columns and sorting.
(() => {
    const title = __("Saved Filters");
    const unavailable = () => frappe.ui.toast({
        message: __("These filters are no longer available on this page."), type: "error",
    });

    async function getDefault(key) {
        try {
            const settings = await frappe.model.user_settings.get("List Filter");
            const rows = settings[key];
            return Array.isArray(rows) && rows.find(row => row?.is_default)?.filters;
        } catch {
            unavailable();
        }
    }

    async function applyDefault(options, refresh = false) {
        if (!options) return;
        const route = frappe.get_route_str();
        try {
            const filters = await getDefault(options.key);
            if (!filters || frappe.get_route_str() !== route) return;
            if (await options.apply(filters, refresh) === false) unavailable();
        } catch {
            // A stale preset or unavailable settings must not block the page.
            unavailable();
        }
    }

    async function open(button, {key, read, apply}) {
        const settings = await frappe.model.user_settings.get("List Filter");
        // A hidden filter bar can still open this dialog from the page menu.
        const owner = button.closest(".vs-filters[data-vector-layout-hidden]")?.parentElement || button;
        if (!owner.getClientRects().length) return;
        const presets = settings[key] || [];
        if (!Array.isArray(presets) || presets.some(row => typeof row?.name !== "string")) return unavailable();
        const dialog = new frappe.ui.Dialog({
            title,
            fields: [
                {fieldtype: "HTML", fieldname: "presets"},
                {fieldtype: "Data", fieldname: "filter_name", label: __("Filter Name"), length: 80,
                    description: __("Set the conditions on the page, then save them here. Select a name to apply its filters.")},
            ],
            primary_action_label: __("Save filters"),
            primary_action() {
                const name = (input.val() || "").trim();
                if (!name) return warn(__("Enter a filter name."));
                if (presets.some(row => row.name.toLowerCase() === name.toLowerCase())) {
                    return warn(__("This name is taken. Use the update button beside it or choose another name."));
                }
                return save(name);
            },
        });
        dialog.$wrapper.addClass("vector-presets-dialog");
        dialog.get_primary_btn().prepend(frappe.utils.icon("save", "sm"));
        const input = dialog.fields_dict.filter_name.$input.attr("maxlength", 80);
        const list = dialog.fields_dict.presets.$wrapper;
        const warn = message => {
            dialog.set_alert(message, "warning");
            input.trigger("focus");
        };
        input.on("input", () => dialog.clear_alert());

        async function write(rows, message) {
            // Send just this page's key. The server merges it into the signed-in user's settings.
            await frappe.xcall("frappe.model.utils.user_settings.save", {
                doctype: "List Filter", user_settings: {[key]: rows},
            });
            dialog.hide();
            frappe.ui.toast({message, type: "success"});
        }
        function save(name, current) {
            const filters = read();
            if (!filters) return warn(__("Set the filter conditions before saving."));
            const next = {...current, name, filters};
            return write(current ? presets.map(row => row === current ? next : row) : [...presets, next],
                __("Filters saved."));
        }
        function confirm(message, label, icon, action) {
            const prompt = frappe.confirm(message, action, null, label, __("Cancel"));
            prompt.get_primary_btn().prepend(frappe.utils.icon(icon, "sm"));
            prompt.get_secondary_btn().prepend(frappe.utils.icon("x", "sm"));
        }

        $("<div class='text-muted'>").text(presets.length
            ? __("Pin a preset to apply it each time you open this page.")
            : __("No saved filters yet.")).appendTo(list);
        for (const row of presets) {
            const line = $("<div class='vector-preset-row'>").appendTo(list);
            const name = frappe.utils.escape_html(row.name);
            const pinned = !!row.is_default;
            const applyButton = frappe.ui.button({
                label: row.name, icon: "list-filter", variant: "ghost", css_class: "vector-preset-apply",
                async onclick() {
                    if (!row.filters || await apply(row.filters) === false) return unavailable();
                    dialog.hide();
                },
            }).appendTo(line);
            if (pinned) $("<small>").text(__("Default")).appendTo(applyButton.find(".es-button__label"));
            frappe.ui.button({
                icon: pinned ? "pin-off" : "pin", variant: pinned ? "subtle" : "ghost",
                css_class: "vector-preset-default", attrs: {"aria-pressed": String(pinned)},
                tooltip: pinned ? __("Remove {0} as default", [row.name]) : __("Set {0} as default", [row.name]),
                onclick: () => write(presets.map(item => ({...item, is_default: item === row && !pinned})),
                    pinned ? __("Default filters removed.") : __("Default filters saved for this page.")),
            }).appendTo(line);
            frappe.ui.button({
                icon: "save", variant: "ghost", css_class: "vector-preset-update",
                tooltip: __("Update {0} with current filters", [row.name]),
                onclick: () => confirm(__("Replace the conditions in “{0}” with the current filters?", [name]),
                    __("Update"), "save", () => save(row.name, row)),
            }).appendTo(line);
            frappe.ui.button({
                icon: "trash-2", variant: "ghost", theme: "red", css_class: "vector-preset-delete",
                tooltip: __("Delete {0}", [row.name]),
                onclick: () => confirm(__("Delete the saved filters “{0}”?", [name]), __("Delete"), "trash-2",
                    () => write(presets.filter(item => item !== row), __("Saved filters deleted."))),
            }).appendTo(line);
        }
        dialog.show();
    }

    frappe.vector_filter_presets = options => {
        const button = frappe.ui.button({
            label: title, icon: "bookmark", css_class: "vector-filter-presets",
            attrs: {"aria-label": title}, onclick: () => open(button[0], options),
        });
        frappe.vector_tooltip(button[0], title);
        return button;
    };
    frappe.vector_filter_presets.getDefault = getDefault;

    // "Like" is also a reaction. Only relabel the search operators.
    $(document).on("show.bs.dropdown", ".input-group-btn", function () {
        $(this).find('.match-type-dropdown-menu [data-match-type="like"]').text(__("Contains"));
    });

    const filterLabels = {
        like: __("Contains"),
        "not like": __("Does not contain"),
        in: __("Is one of"),
        "not in": __("Is not one of"),
        is: __("Field status"),
    };
    const setConditions = frappe.ui.Filter.prototype.set_conditions;
    frappe.ui.Filter.prototype.set_conditions = function () {
        setConditions.call(this);
        for (const condition of this.conditions) {
            if (Object.hasOwn(filterLabels, condition[0])) condition[1] = filterLabels[condition[0]];
        }
    };

    const list = frappe.views.ListView.prototype;
    const setup = list.setup_filter_area;
    list.setup_filter_area = function (...args) {
        const result = setup.apply(this, args);
        const area = this.filter_area;
        if (area && !this.hide_page_form) {
            this.vectorPresets = {
                key: "vector-list:" + this.doctype,
                read: () => {
                    // Keep quick inputs separate so a second condition on the same field
                    // stays in the editor and a typed substring stays free of added wildcards.
                    const quick = area.get_standard_filters().map(([dt, field, op]) =>
                        [dt, field, op, area.get_standard_field(field).get_value()]);
                    const rules = area.filter_list.get_filters().map(filter => filter.slice(0, 4));
                    return quick.length || rules.length ? {quick, rules} : null;
                },
                apply: async ({quick, rules}, refresh = true) => {
                    if (!Array.isArray(quick) || !Array.isArray(rules) || [...quick, ...rules].some(filter =>
                        !Array.isArray(filter) || filter.length !== 4 || !this.validate_filters([filter]).length)) return false;
                    try {
                        await area.clear(false);
                        await area.set(quick);
                        await area.filter_list.add_filters(rules);
                    } finally {
                        area.trigger_refresh = true;
                    }
                    for (const [, id] of quick) {
                        const field = area.get_standard_field(id);
                        if (!field) continue;
                        const icon = field.df.match_type === "=" ? "equal" : "equal-approximately";
                        field.$wrapper.find(".match-type-dropdown-btn use").attr("href", "#icon-" + icon);
                    }
                    this.start = 0;
                    if (refresh) area.refresh_list_view();
                    else area.filter_list.update_filter_button();
                },
            };
            frappe.vector_filter_presets(this.vectorPresets).appendTo(this.$filter_section.find(".filter-selector"));
        }
        return result;
    };

    // Desk runs before_refresh once per list visit, after setup and before fetching rows.
    const beforeRefresh = list.before_refresh;
    list.before_refresh = async function (...args) {
        const explicit = frappe.has_route_options() || location.search || this.report_name;
        await beforeRefresh.apply(this, args);
        if (!explicit && frappe.get_route_str() === this.page_name) await applyDefault(this.vectorPresets);
    };

    // Reports rebuild their filters on each visit, reusing the same Desk page.
    const reports = frappe.views.QueryReport.prototype;
    const setupFilters = reports.setup_filters;
    reports.setup_filters = function (...args) {
        setupFilters.apply(this, args);
        this.vectorPresets = null;
        const fields = this.filters.filter(f => f.get_value && f.df.fieldname && !f.df.hidden && !f.df.read_only &&
            !["Button", "Password"].includes(f.df.fieldtype));
        if (!fields.length) return;
        const valid = values => values && Object.keys(values).length === fields.length &&
            fields.every(f => Object.hasOwn(values, f.df.fieldname) &&
                (!(f.df.reqd || f.df.mandatory) || values[f.df.fieldname]));
        this.vectorPresets = {
            key: "vector-report:" + this.report_name,
            read: () => {
                // get_filter_values() drops unchecked boxes and adds wildcards to text.
                const values = Object.fromEntries(fields.map(f => [f.df.fieldname, f.get_value() ?? null]));
                return valid(values) ? values : null;
            },
            apply: async (values, refresh = true) => {
                if (!valid(values)) return false;
                const previous = this._no_refresh;
                this._no_refresh = true;
                try {
                    for (const field of fields) await field.set_value(values[field.df.fieldname]);
                } finally {
                    this._no_refresh = previous;
                }
                this.prepared_report_name = null;
                this.refresh_filters_dependency();
                if (refresh) this.refresh(true);
            },
        };
        frappe.vector_filter_presets(this.vectorPresets).appendTo(this.page.page_form);
    };

    const setRouteFilters = reports.set_route_filters;
    reports.set_route_filters = async function (options) {
        const explicit = Object.keys(options || frappe.route_options || {}).length;
        await setRouteFilters.call(this, options);
        if (!explicit) await applyDefault(this.vectorPresets);
    };

    // Returning to the same cached report skips setup_filters and set_route_filters.
    const load = reports.load;
    reports.load = function (...args) {
        if (this.report_name === frappe.get_route()[1] && !frappe.has_route_options()) {
            applyDefault(this.vectorPresets, true);
        }
        return load.apply(this, args);
    };
})();
