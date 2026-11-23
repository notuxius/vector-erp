(() => {
    const list = frappe.views.ListView.prototype;
    const setup = list.setup_realtime_updates;
    const setupPaging = list.setup_paging_area;
    const getCount = list.get_count_str;
    const count = new Intl.NumberFormat(frappe.boot.lang);
    const uk = frappe.boot.lang === "uk";
    const totalLabel = total => uk ? `Усього записів: ${count.format(total)}` : `Total records: ${count.format(total)}`;
    let subscribedList;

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
        const singlePage = exact && total === rows.length && total <= 20;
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
        return uk ? `Показано 1–${count.format(rows.length)} із ${count.format(total)}` : `Showing 1–${count.format(rows.length)} of ${count.format(total)}`;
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
            const shown = uk ? `Показано записів: ${count.format(loaded)}` : `Records shown: ${count.format(loaded)}`;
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
