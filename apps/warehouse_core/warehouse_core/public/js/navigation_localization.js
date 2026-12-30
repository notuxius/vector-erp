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

    // Match the existing landing route, never a translated caption or a filtered shortcut.
    frappe.vector_home_key = shell => {
        if (frappe.boot.module_sidebars?.[shell]?.app !== "erpnext") return;
        if (shell === "CRM") return "Link|Dashboard|CRM||";
        const workspace = {Accounts: "Accounting", Setup: "Home"}[shell] || shell;
        return `Link|Workspace|${workspace}||`;
    };
    // Some standard links have shorter singular captions than their DocType.
    const aliases = {
        "Sales Taxes and Charges Template": "Sales Tax Template",
        "Purchase Taxes and Charges Template": "Purchase Tax Template",
        "Asset Depreciation Schedule": "Depreciation Schedule",
        Translation: "Custom Translation",
        "UTM Source": "Lead Source",
        "Quality Feedback Template": "Feedback Template",
        Batch: "Batch No",
        UOM: "Unit of Measure (UOM)",
        "User Permission": "User Permissions",
        "Nova Poshta Settings": "Налаштування Нової пошти",
        "Nova Poshta Shipment": "Відправлення Нової пошти",
        "Machine Assembly Installation": "Встановлення серійних вузлів",
        "Warehouse Operation Log": "Журнал операцій",
    };
    // Reference overrides arrive verbatim, added entries already translated.
    frappe.vector_sidebar_label = (shell, row) => {
        if (row.key && row.key === frappe.vector_home_key(shell)) return __("Home");
        const type = row.link_to;
        if (row.link_type === "DocType" && type && !row.filters && !row.route_options
            && [type, aliases[type]].some(name => name && (row.label === name || row.label === __(name))))
            return __(type, null, "List name");
        if (shell === "Stock" || shell === "Selling") {
            if (row.type === "Section Break" && [__("More"), "More"].includes(row.label))
                return __("More", null, "Warehouse");
            if (row.link_to === "Stock Entry" && [__("Transfers"), "Transfers"].includes(row.label))
                return __("Transfers", null, "Warehouse");
        }
        return row.label ? __(row.label) : row.label;
    };
    frappe.vector_prepare_sidebar = (shell, rows) => {
        const key = frappe.vector_home_key(shell);
        const home = key && rows.find(row => row.key === key);
        if (home) {
            Object.assign(home, {icon: "house", child: 0, vectorHome: true});
            rows.splice(rows.indexOf(home), 1);
            rows.unshift(home);
        }
        for (const row of rows) row.label = frappe.vector_sidebar_label(shell, row);
    };
    for (const [shell, sidebar] of Object.entries(frappe.boot.module_sidebars || {}))
        frappe.vector_prepare_sidebar(shell, sidebar.items);
    // Keep named layouts, reports and other views in charge of their own titles.
    const defaults = frappe.views.ListView.prototype.setup_defaults;
    frappe.views.ListView.prototype.setup_defaults = function () {
        const result = defaults.call(this);
        if (this.view_name === "List" && !frappe.router.doctype_layout && this.page_title === __(this.doctype))
            this.page_title = __(this.doctype, null, "List name");
        return result;
    };

    // Only the type caption changes. Keep the document title, link and permission checks.
    const formCrumbs = frappe.ui.form.get_breadcrumbs;
    frappe.ui.form.get_breadcrumbs = function (frm) {
        const items = formCrumbs(frm);
        if (items[0]?.href) items[0].label = __(frm.doctype, null, "Record name");
        return items;
    };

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
