// Navigation editors load on demand and render raw labels in their list/preview.
// Translate only the rendered text so saving preserves labels and route identities.
(() => {
    // The account language can change while a Desk tab is open. Keep server
    // captions and validation in this tab's language without changing form data.
    $.ajaxPrefilter((options, _, xhr) => {
        if (!options.crossDomain && /^\/api\/(?:v[12]\/)?method\//.test(options.url)) {
            xhr.setRequestHeader("X-Vector-Desk-Language", frappe.boot.lang);
        }
    });

    // Reference overrides arrive verbatim, added entries already translated.
    frappe.vector_sidebar_label = (shell, row) => {
        if (shell === "Stock" || shell === "Selling") {
            if (row.type === "Section Break" && [__("More"), "More"].includes(row.label))
                return __("More", null, "Warehouse");
            if (row.link_to === "Stock Entry" && [__("Transfers"), "Transfers"].includes(row.label))
                return __("Transfers", null, "Warehouse");
        }
        return row.label ? __(row.label) : row.label;
    };
    for (const [shell, sidebar] of Object.entries(frappe.boot.module_sidebars || {})) {
        for (const row of sidebar.items) row.label = frappe.vector_sidebar_label(shell, row);
    }
    if (!["uk", "ru"].includes(frappe.boot.lang)) return;

    // Desk hardcodes the empty sidebar text outside its translation calls.
    const sidebar = frappe.ui.Sidebar.prototype;
    const createSidebar = sidebar.create_sidebar;
    sidebar.create_sidebar = function (items) {
        createSidebar.call(this, items);
        if (!items?.length) this.$items_container.children().first().text(__("Nothing on the sidebar"));
    };

    // List breadcrumbs use the DocType description as an untranslated hover title.
    const list = frappe.views.BaseList.prototype;
    const breadcrumbs = list.get_breadcrumbs;
    list.get_breadcrumbs = function (...args) {
        return breadcrumbs.apply(this, args).map(item => item.title === this.meta?.description
            ? { ...item, title: __(item.title) } : item);
    };

    function setupEditors() {
        for (const [prototype, method] of [
            [frappe.ui.ArrangementEditor?.prototype, "item"],
            [frappe.ui.ArrangementEditor?.prototype, "preview_item"],
            [frappe.ui.SidebarManager?.prototype, "preview_item"],
        ]) {
            const original = prototype?.[method];
            if (!original || original.vectorNavigationTranslation) continue;
            prototype[method] = function (...args) {
                const result = original.apply(this, args);
                result.find(".ws-item-label, .ws-preview-section")
                    .addBack(".ws-item-label, .ws-preview-section").each(function () {
                        $(this).text(__($(this).text()));
                    });
                return result;
            };
            prototype[method].vectorNavigationTranslation = true;
        }
    }

    // Install before either callback-style or promise-style callers open an editor.
    const require = frappe.require;
    frappe.require = function (items, callback) {
        const assets = Array.isArray(items) ? items : [items];
        if (!assets.some(item => /(?:^|\/)arrangement_editor\.bundle(?:\.[^/]+)?\.js(?:\?.*)?$/.test(item))) {
            return require.apply(this, arguments);
        }
        return require.call(this, items, function (...args) {
            setupEditors();
            return callback?.apply(this, args);
        });
    };
    setupEditors();
})();
