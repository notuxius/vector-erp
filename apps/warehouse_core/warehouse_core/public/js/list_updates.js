(() => {
    const list = frappe.views.ListView.prototype;
    const setupListClick = list.setup_list_click;
    const setup = list.setup_realtime_updates;
    const setupPaging = list.setup_paging_area;
    const getCount = list.get_count_str;
    const count = new Intl.NumberFormat(frappe.boot.lang);
    const totalLabel = total => __("Total records: {0}", [count.format(total)]);
    const fitsOnePage = view => view.total_count === view.data.length && view.total_count <= 20
        && view.total_count !== view.count_upper_bound;
    let subscribedList;

    // Links and controls handle their own clicks. Keep Ctrl/Command row selection.
    list.setup_list_click = function () {
        if (this.view_name !== "List") return setupListClick.apply(this, arguments);
        this.$result.on("click", ".list-row", event => {
            if (!(event.ctrlKey || event.metaKey) || event.target.closest("a, button, input, select, textarea, label")) return;
            const checkbox = $(event.currentTarget).find(".list-row-checkbox");
            if (!checkbox.length) return;
            event.preventDefault();
            checkbox.prop("checked", !checkbox.prop("checked"));
            this.sync_checked_docname(checkbox);
            this.on_row_checked();
        });
    };

    // Phone cards change at 576px, but the row renderer moves fields into mobile
    // groups below 768px. Redraw once even when a resize crosses both thresholds.
    list.setup_phone_card_change = function () {
        const phone = matchMedia("(max-width: 576px)");
        const mobile = matchMedia("(max-width: 767.98px)");
        this.phone_card = phone.matches;
        let grouped = mobile.matches;
        const redraw = () => {
            if (this.phone_card === phone.matches && grouped === mobile.matches) return;
            this.phone_card = phone.matches;
            grouped = mobile.matches;
            if (frappe.get_route_str() !== this.page_name || !this.data?.length) return;
            // Keep the count and its click handler when Frappe rebuilds the header.
            const count = this.get_count_element().detach();
            this.render_list();
            this.get_count_element().replaceWith(count);
            this.sync_right_width();
            if (this.load_on_scroll) {
                this.$paging_area.toggle(!grouped && !fitsOnePage(this));
                // Returning to desktop can wrap the filters onto another line.
                // Move the ID filter before measuring the space below the toolbar.
                this.filter_area?.place_id_filter();
                this.set_result_height();
                if (grouped) this.observe_list_end();
            }
        };
        phone.addEventListener("change", redraw);
        mobile.addEventListener("change", redraw);
    };

    list.setup_paging_area = function () {
        setupPaging.apply(this, arguments);
        this.$paging_area.find(".btn-more").prepend(frappe.utils.icon("plus", "sm", "", "", "mr-1", true));
    };

    list.get_count_str = async function () {
        const rows = this.data;
        const nativeCount = await getCount.apply(this, arguments);
        const total = this.total_count;
        if (this.data !== rows || !this.$paging_area) return nativeCount;
        const exact = Number.isInteger(total) && (!this.count_upper_bound || total !== this.count_upper_bound) && total >= rows.length;
        const singlePage = fitsOnePage(this);
        this.paging_button_group?.$el.toggle(!singlePage);
        if (!exact) return nativeCount;
        this.$paging_area.find(".btn-more").toggle(rows.length > 0 && rows.length < total);
        if (singlePage && !this.$paging_area.find(".list-count").length) {
            this.$paging_area.hide();
            this.set_result_height();
        }
        if (!rows.length) return "";
        if (this.count_without_children) return nativeCount;
        if (rows.length === total) return totalLabel(total);
        return __("Showing 1–{0} of {1}", [count.format(rows.length), count.format(total)]);
    };

    function setupStockCounts() {
        const dashboard = window.erpnext?.stock?.ItemDashboard?.prototype;
        const render = dashboard?.render;
        if (!render || render.vectorRowCount) return;
        dashboard.render = function (rows) {
            render.call(this, rows);
            const loaded = this.start + (rows?.length || 0);
            const more = this.content.find(".more");
            let summary = this.content.find(".vector-stock-row-count");
            if (!summary.length) {
                summary = $('<p class="vector-stock-row-count text-muted px-3 mb-0" role="status">').insertBefore(more);
            }
            const shown = __("Records shown: {0}", [count.format(loaded)]);
            summary.text(loaded ? (more.hasClass("hidden") ? totalLabel(loaded) : shown) : "").toggle(loaded > 0);
        };
        dashboard.render.vectorRowCount = true;
    }

    // The stock dashboards and Item form load this bundle on demand.
    const require = frappe.require;
    frappe.require = function (items, callback) {
        if (![items].flat().includes("item-dashboard.bundle.js")) return require.apply(this, arguments);
        return require.call(this, items, function (...args) {
            setupStockCounts();
            return callback?.apply(this, args);
        });
    };
    setupStockCounts();

    // Frappe installs one list_update listener for the whole Desk, but caches
    // the "already subscribed" flag on each list when navigating between them.
    list.setup_realtime_updates = function () {
        if (this !== window.cur_list || frappe.get_route()[0] !== "List") return;
        if (subscribedList !== this) {
            if (subscribedList?.realtime_events_setup) subscribedList.disable_realtime_updates();
            subscribedList = this;
        }
        // Re-running setup on every render also clears pending document updates.
        if (!this.realtime_events_setup) return setup.apply(this, arguments);
    };

    const quickEntry = frappe.ui.form.QuickEntryForm.prototype;
    const openForm = quickEntry.open_form_if_not_list;
    quickEntry.open_form_if_not_list = function () {
        const [page, doctype] = frappe.get_route();
        const current = window.cur_list;
        if (page === "List" && doctype === this.doctype && current?.doctype === doctype) {
            // A committed save invalidates even an identical, very recent list query.
            // Use the existing list's filters, sorting and pagination.
            current.last_args = null;
            current.refresh();
        }
        return openForm.apply(this, arguments);
    };
})();
