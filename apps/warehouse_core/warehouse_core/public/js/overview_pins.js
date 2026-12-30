// Personal shortcuts reuse the current user's permitted sidebar destinations.
(() => {
    if (!frappe.boot.vector_overview) return;
    const shell = "Operations Overview";
    const storageKey = () => `vector-overview-pins:${frappe.session.user || frappe.boot.user?.name}`;
    let state = { pins: [], order: [] };
    let sortables = [];
    function read() {
        try {
            const saved = JSON.parse(localStorage.getItem(storageKey()));
            state = Object.fromEntries(["pins", "order"].map(key => [key,
                [...new Set(Array.isArray(saved?.[key]) ? saved[key].filter(value => typeof value === "string") : [])]]));
        } catch (_) { /* Keep the last usable state if storage is unavailable. */ }
    }
    function save(next) {
        try { localStorage.setItem(storageKey(), JSON.stringify(next)); }
        catch (_) {
            frappe.ui.toast({ message: __("Could not save overview shortcuts in this browser."), type: "error" });
            return false;
        }
        state = next;
        return true;
    }
    const route = item => frappe.ui.sidebar_item.get_route(item);
    // Section keys can repeat across modules (for example, Stock and Selling both have More).
    const groupPrefix = module => "group:" + encodeURIComponent(module) + ":";
    function overviewURL(path) {
        const url = new URL(path, location.origin);
        if (url.origin !== location.origin || !url.pathname.startsWith("/desk/")) return null;
        const parts = url.pathname.slice(6).split("/");
        if (frappe.router.begins_with_shell(parts.map(decodeURIComponent))) parts.shift();
        return `/desk/operations-overview/${parts.join("/")}${url.search}${url.hash}`;
    }
    function catalog() {
        const entries = new Map();
        // App assets run before Desk initializes workspace routes; mount retries.
        if (!frappe.workspaces || !state.pins.length) return entries;
        for (const [name, sidebar] of Object.entries(frappe.boot.module_sidebars)) {
            if (name === shell) continue;
            let group;
            const prefix = groupPrefix(name);
            let rows = sidebar.items || [];
            if (frappe.vector_layout && state.pins.some(key => key.startsWith(prefix))) {
                rows = frappe.vector_layout.sidebarRows(name, rows);
            }
            for (const item of rows) {
                if (item.type === "Section Break") {
                    const key = prefix + item.key;
                    group = null;
                    if (!item.key || !state.pins.includes(key)) continue;
                    group = { type: "Section Break", icon: item.icon || "folder",
                        label: [__(sidebar.title || sidebar.label || name), item.label].join(" · "),
                        collapsible: 1, indent: 1, keep_closed: 1, overview_key: key, overview_group: key,
                        overview_pin: key, members: [] };
                    entries.set(key, group);
                    continue;
                }
                if (item.type !== "Link") continue;
                const key = route(item);
                if (!key || (!group && !state.pins.includes(key))) continue;
                const href = overviewURL(key);
                // A pinned Home needs its module name outside its own sidebar.
                const label = item.vectorHome ? __(sidebar.title || sidebar.label || name) : item.label;
                const link = { type: "Link", link_type: item.link_type, link_to: item.link_to, label,
                    icon: item.icon || "list", url: key,
                    overview_href: href || key,
                    overview_key: key, overview_pin: key, overview_external: !href };
                if (!entries.has(key)) entries.set(key, link);
                if (group && item.child) group.members.push({ ...link, child: 1, overview_parent: group.overview_key,
                    overview_key: JSON.stringify([group.overview_key, key]) });
            }
        }
        return entries;
    }
    function updateButton(button) {
        const pinned = state.pins.includes(button.dataset.pinKey);
        const name = button.closest(".sidebar-item-container").dataset.id;
        const label = pinned ? __("Unpin {0} from Overview", [name]) : __("Pin {0} to Overview", [name]);
        button.setAttribute("aria-label", label);
        button.setAttribute("aria-pressed", String(pinned));
        button.innerHTML = frappe.utils.icon(pinned ? "pin-off" : "pin", "sm", "", "", "current-color", true);
        frappe.vector_tooltip(button, label);
    }
    function refresh() {
        // Rebuilding Overview resets a mobile drawer or a temporarily expanded icon strip.
        const sidebar = frappe.app?.sidebar;
        const open = sidebar?.current_module === shell && sidebar.sidebar_expanded;
        frappe.vector_overview_navigation?.refresh();
        if (open && !sidebar.sidebar_expanded) sidebar.open();
        document.querySelectorAll(".vector-overview-pin").forEach(updateButton);
    }
    const link = frappe.ui.sidebar_item.TypeLink.prototype;
    const getPath = link.get_path;
    link.get_path = function () {
        return this.item.overview_href || getPath.call(this);
    };
    const make = link.make;
    link.make = function (...args) {
        const result = make.apply(this, args);
        const item = this.item;
        const overview = this.current_module === shell;
        let key = item.overview_pin;
        if (!overview && item.type === "Link" && this.path) key = route(item);
        if (!overview && item.type === "Section Break" && item.key && (item.collapsible || item.show_arrow)) {
            key = groupPrefix(this.current_module) + item.key;
        }
        if (!key || !this.wrapper) return result;
        read();
        const row = this.wrapper.find(".standard-sidebar-item").first();
        const button = $("<button>", { type: "button", class: "btn-reset vector-overview-pin",
            "data-pin-key": key }).appendTo(row)[0];
        row.addClass("vector-pinnable-row");
        updateButton(button);
        button.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            read();
            const pinned = state.pins.includes(key);
            const restoreFocus = overview && button.matches(":focus-visible");
            const focusKey = (this.wrapper[0].nextElementSibling || this.wrapper[0].previousElementSibling)?.dataset.overviewKey;
            if (save({ pins: pinned ? state.pins.filter(value => value !== key) : [...state.pins, key],
                order: state.order.filter(value => value !== key) })) {
                refresh();
                if (restoreFocus) {
                    const container = frappe.app.sidebar.$items_container[0];
                    const rows = [...container.querySelectorAll("[data-overview-key]")];
                    const current = rows.find(row => row.dataset.overviewKey === item.overview_key);
                    const next = rows.find(row => row.dataset.overviewKey === focusKey);
                    (current?.querySelector(".vector-overview-pin") || next?.querySelector("a.item-anchor[href], .drop-icon")
                        || container.querySelector("a.item-anchor[href], .drop-icon"))?.focus();
                }
            }
        });
        return result;
    };
    frappe.vector_overview_pins = {
        matches(route) {
            const navigation = frappe.app?.sidebar;
            if (!navigation) return false;
            const kind = route[0] === "Workspaces" ? "Workspace" : navigation.link_type_from_route(route);
            const entity = navigation.entity_from_route(route);
            return this.arrange([]).some(item => item.type === "Link" && !item.overview_external && (
                (item.link_type === kind && item.link_to === entity)
                || (item.link_type === "URL"
                    && new URL(item.overview_href, location.origin).pathname
                        === overviewURL(frappe.router.path_on_screen())?.split(/[?#]/)[0])));
        },
        arrange(items) {
            read();
            const available = catalog();
            const saved = state.pins.map(key => available.get(key)).filter(Boolean);
            const pins = saved.filter(item => item.type === "Link")
                .map(item => ({ ...item, child: 1, overview_parent: "group:pinned" }));
            const all = [...items.map(item => ({ ...item, overview_key: `section:${item.section_key}` })),
                ...(pins.length ? [{ type: "Section Break", label: __("Pinned", null, "Overview navigation"), icon: "pin",
                    collapsible: 1, indent: 1, overview_group: "pinned", overview_key: "group:pinned" }] : []), ...pins];
            for (const group of saved) {
                if (group.members?.length) all.push(group, ...group.members);
            }
            const byKey = new Map(all.map(item => [item.overview_key, item]));
            const ordered = [...state.order.map(key => byKey.get(key)).filter(Boolean),
                ...all.filter(item => !state.order.includes(item.overview_key))];
            return ordered.filter(item => !item.overview_parent).flatMap(item => item.overview_group
                ? [item, ...ordered.filter(child => child.overview_parent === item.overview_key)] : [item]);
        },
        decorate(navigation, items) {
            sortables.forEach(sortable => sortable.destroy());
            sortables = [];
            if (navigation.current_module !== shell) return;
            const container = navigation.$items_container[0];
            const rows = [...container.querySelectorAll(".sidebar-item-container")];
            rows.forEach((row, index) => {
                if (!items[index].overview_key) return;
                row.dataset.overviewKey = items[index].overview_key;
                if (items[index].overview_group) {
                    row.dataset.overviewGroup = items[index].overview_group;
                    const group = navigation.items.find(entry => entry.item === items[index]);
                    group.$drop_icon.attr({ "aria-label": items[index].label, "aria-expanded": String(!group.collapsed) });
                    const toggle = group.toggle;
                    group.toggle = function () {
                        toggle.call(this);
                        this.$drop_icon.attr("aria-expanded", String(!this.collapsed));
                    };
                }
                const anchor = row.querySelector(".drop-icon, a.item-anchor[href]");
                anchor.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
                anchor.addEventListener("keydown", event => {
                    if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
                    event.preventDefault();
                    const sibling = event.key === "ArrowUp" ? row.previousElementSibling : row.nextElementSibling;
                    if (!sibling?.dataset.overviewKey) return;
                    if (event.key === "ArrowUp") sibling.before(row);
                    else sibling.after(row);
                    persistOrder();
                    event.target.focus();
                });
            });
            function persistOrder() {
                read();
                const order = [...container.querySelectorAll("[data-overview-key]")].map(row => row.dataset.overviewKey);
                if (save({ ...state, order })) {
                    const byKey = new Map(items.map(item => [item.overview_key, item]));
                    items.splice(0, items.length, ...order.map(key => byKey.get(key)));
                } else refresh();
            }
            sortables = [container, ...container.querySelectorAll("[data-overview-group] > .nested-container")]
                .map(list => new Sortable(list, {
                draggable: ">[data-overview-key]", animation: 150,
                filter: ".vector-overview-pin, .vector-sidebar-pin", preventOnFilter: false,
                delay: 200, delayOnTouchOnly: true, touchStartThreshold: 5,
                ghostClass: "vector-overview-dragging", onEnd: persistOrder,
            }));
        },
    };
    read();
    window.addEventListener("storage", event => {
        if (event.key === storageKey() || event.key === null) { read(); refresh(); }
    });
})();
