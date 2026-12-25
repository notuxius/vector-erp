// Personal shortcuts for Desk's page menu. Only the live menu supplies executable actions.
(() => {
    const icons = {
        Print: "printer", "Print Format": "file-cog", "Estimate completion": "timer",
        "Show Totals": "sigma", "Toggle Chart": "chart-column", "Pick Columns": "columns-3", "Save As": "save",
        "Update Items": "square-pen", "Order Profitability": "chart-no-axes-combined", "Order Direct Costs": "receipt",
        "Return Intake Queue": "package-open", "COD Reconciliation": "list-checks", "Receive Return": "package-open",
        Export: "download", Edit: "square-pen", Save: "save", "Add Column": "columns-3",
        "Setup Auto Email": "mail-plus", "User Permissions": "user-cog", "Role Permissions Manager": "shield-check",
        "Toggle Sidebar": "panel-left", "Jump to field": "search", "Copy to Clipboard": "clipboard-copy",
        "Show Links": "link", "Remind Me": "bell", "View Audit Trail": "file-clock", "Edit DocType": "file-pen",
        "List Settings": "list-checks", "Customize Quick Filters": "list-filter", "Request via Web Form": "send",
        "Set Chart": "chart-column", "Create Card": "square-plus", "New {0}": "file-plus", "Settings - {0}": "settings",
        Refresh: "refresh-cw", Reload: "refresh-cw", Email: "mail", Rename: "pencil", Duplicate: "copy",
        Delete: "trash-2", Discard: "file-x", Follow: "bell-plus", Unfollow: "bell-off", Repeat: "repeat",
        Undo: "undo-2", Redo: "redo-2", Customize: "sliders-horizontal", Settings: "settings", Documentation: "book-open",
    };
    // Desk localizes menu labels before handing them to the page. Keep standard pins across languages.
    const names = new Map(Object.keys(icons).map(name => [__(name), name]));
    names.set(__("Customize Quick Filters", null, "Customize qucik filters of List View"), "Customize Quick Filters");
    function actionName(label) {
        if (names.has(label)) return names.get(label);
        const [type, doctype] = frappe.get_route();
        if (type === "Form" && label === __("New {0}", [__(doctype)])) return "New {0}";
        if (type === "List" && label === __("Settings - {0}", [__(doctype)])) return "Settings - {0}";
        return "label:" + label;
    }
    const id = (label, parent = "") => {
        const name = actionName(label);
        return parent ? JSON.stringify([parent, name]) : name;
    };
    const key = () => {
        const route = frappe.get_route();
        const scope = route.slice(0, route[0] === "List" ? 3 : 2);
        return "vector-menu-pins:" + JSON.stringify([frappe.session.user, ...scope]);
    };

    let page;
    function read() {
        try {
            const saved = JSON.parse(localStorage.getItem(key()));
            if (Array.isArray(saved)) {
                // Earlier versions saved only positive pins. Print already supported opting out.
                const prefs = new Map(saved.map(pin => [pin, true]));
                const [view, , mode] = frappe.get_route();
                if (view === "Form" || view === "query-report" || (view === "List" && mode === "Report")) {
                    prefs.set("Print", saved.includes("Print"));
                }
                return prefs;
            }
            if (saved && typeof saved === "object") return new Map(Object.entries(saved));
        } catch { /* Keep the default toolbar if storage is unavailable. */ }
        return new Map();
    }

    const refreshButton = owner => owner.icon_group.find('button:has(use[href="#icon-refresh-cw"])')[0];

    // Match Desk's standalone buttons to the same commands it puts in the mobile menu.
    // Leave grouped menus, navigation and the primary action in their original locations.
    function toolbar(owner) {
        const buttons = new Map();
        const refresh = refreshButton(owner);
        if (refresh) buttons.set("Refresh", refresh);
        for (const button of owner.custom_actions.children("button[data-label]")) {
            buttons.set(id(decodeURIComponent(button.dataset.label)), button);
        }
        return buttons;
    }

    // Only the current workspace's own commands and individually hidden Button fields.
    // Never copy row actions, layout controls or buttons hidden by the document itself.
    function layoutButtons(owner) {
        const root = owner.wrapper[0];
        const buttons = root.frm ? (root.frm.layout?.fields_list || [])
            .filter(field => field.df.fieldtype === "Button" && field.disp_status === "Write" &&
                field.wrapper?.hasAttribute("data-vector-layout-hidden") &&
                !field.wrapper.closest(".hide-control, .empty-section, .tab-pane.hide"))
            .map(field => field.input)
            : [...root.querySelectorAll(".vs-active .vector-lookup:not([hidden]) " +
                ":is(.vs-actions, .vs-filters)[data-vector-layout-hidden] > button")];
        return buttons.filter(button => button?.isConnected && !button.matches("[hidden], .hide") &&
            button.style.display !== "none");
    }

    function menuOptions(owner, items) {
        const printer = owner.vector_print?.[0];
        const groups = items.flatMap(item => item.options || item);
        const print = groups.find(item => item.label === __("Print"));
        const append = item => (items[0]?.options || items).push(item);
        if (printer && print && owner.vector_print_format()) {
            // Keep the native format chooser available independently of quick printing.
            const group = items.find(item => item.options?.includes(print))?.options || items;
            group.splice(group.indexOf(print) + 1, 0, {...print, label: __("Print Format"), icon: "file-cog"});
            print.onclick = () => printer.click();
        } else if (printer && !print && frappe.get_route()[0] === "List") {
            append({label: __("Print"), onclick: () => printer.click(), disabled: printer.disabled});
        }
        const refresh = refreshButton(owner);
        if (refresh && !groups.some(item => item.label === __("Refresh"))) {
            append({label: __("Refresh"), onclick: () => refresh.click(), disabled: refresh.disabled});
        }
        for (const button of layoutButtons(owner)) {
            const label = button.getAttribute("aria-label") || button.textContent.trim();
            if (!label || groups.some(item => item.label === label)) continue;
            const icon = button.querySelector("use")?.getAttribute("href")?.replace(/^#icon-/, "");
            // Workspace commands have distinct Lucide icons within each page, across languages.
            append({
                label, icon: icon || "mouse-pointer-click", disabled: button.matches(":disabled"),
                layoutKey: "layout:" + (button.dataset.fieldname || icon),
                onclick: () => {
                    if (owner === frappe.container.page?.page && layoutButtons(owner).includes(button)) button.click();
                },
            });
        }
        return items;
    }

    function pinned(prefs, pin, buttons) {
        if (prefs.has(pin)) return prefs.get(pin);
        if (pin === "Print") return !!page.vector_print?.length && !page.vector_print_format();
        return !!buttons.get(pin)?.getClientRects().length;
    }

    const observer = new MutationObserver(render);

    function actions() {
        const available = new Map();
        function collect(items, parent = "") {
            for (const item of items) {
                if (item.options) collect(item.options);
                else if (Array.isArray(item.submenu)) collect(item.submenu, item.label);
                else if (item.onclick && !/(^|\s)(hide|hidden|d-none)(\s|$)/.test(item.css_class || "")) {
                    available.set(item.layoutKey || id(item.label, parent), item);
                }
            }
        }
        collect(page.menu_dropdown.options());
        return available;
    }

    function render() {
        if (!page || page !== frappe.container.page?.page) return;
        const buttons = toolbar(page);
        for (const label of page.menu.find(":is(.hidden-xl, .visible-xs) .menu-item-label")) {
            if (label.textContent === __("Print") || buttons.has(id(label.textContent))) {
                $(label).parentsUntil(page.menu, "li, a").removeClass("hidden-xl visible-xs");
            }
        }
        const pins = read();
        const bar = page.vectorPinBar;
        const printer = page.vector_print?.[0];
        // Daily workspaces normally have no page menu. Leave Desk's own menus intact.
        if (page.menu_btn_group.hasClass("hide") && layoutButtons(page).length) {
            page.vectorLayoutMenu = true;
            page.show_menu();
        } else if (page.vectorLayoutMenu && !layoutButtons(page).length) {
            page.vectorLayoutMenu = false;
            if (!page.menu.children().length) page.hide_menu();
        }
        const hasMenu = !page.menu_btn_group.hasClass("hide");
        const available = hasMenu ? actions() : new Map();
        if (printer) {
            // Reuse the existing printer, including its permission, loading and empty states.
            const managed = available.has("Print") || (hasMenu && pins.has("Print"));
            printer.classList.toggle("vector-menu-unpinned", managed && !pinned(pins, "Print", buttons));
            if (managed && printer.nextElementSibling !== bar) bar.before(printer);
        }
        // Keep Desk's original nodes for refreshes and teardown. Explicit pins render beside ⋯.
        for (const [pin, button] of buttons) {
            button.classList.toggle("vector-menu-unpinned", pins.has(pin) && available.has(pin));
        }
        bar.replaceChildren();
        if (!hasMenu) return;
        for (const [pin, enabled] of pins) {
            const item = available.get(pin);
            if (!enabled || !item || item.disabled || (pin === "Print" && printer)) continue;
            const label = item.label;
            const icon = item.icon || icons[actionName(label)] || "pin";
            const button = frappe.ui.button({
                icon, css_class: "vector-pinned-action", attrs: { "aria-label": label },
                label: icon === "pin" ? item.label : undefined,
                onclick(event) {
                    // Cached pages can change records, permissions and callbacks without changing the label.
                    if (page?.vectorPinBar === bar && page === frappe.container.page?.page && read().get(pin)) {
                        const action = actions().get(pin);
                        if (action && !action.disabled) return action.onclick(event);
                    }
                },
            })[0];
            frappe.vector_tooltip(button, label);
            bar.append(button);
        }
    }

    function decorate(tree, entry) {
        const parent = entry.parent_row?.querySelector(".es-menu__label")?.textContent;
        const pins = read();
        const buttons = toolbar(page);
        for (const {el, item} of entry.rows) {
            if (!item.onclick || item.submenu || item.disabled) continue;
            const pin = item.layoutKey || id(item.label, parent);
            // Siblings keep the action and its pin independently operable, including by keyboard.
            const row = document.createElement("div");
            row.className = "vector-menu-row";
            row.setAttribute("role", "none");
            el.before(row);
            const button = document.createElement("button");
            button.type = "button";
            button.className = "vector-menu-pin";
            button.tabIndex = -1;
            row.append(el, button);
            function update(pinned) {
                const label = pinned ? __("Unpin {0} from toolbar", [item.label]) : __("Pin {0} to toolbar", [item.label]);
                button.setAttribute("aria-label", label);
                button.setAttribute("aria-pressed", String(pinned));
                button.innerHTML = frappe.utils.icon(pinned ? "pin-off" : "pin", "sm", "", "", "", true);
                frappe.vector_tooltip(button, label);
            }
            update(pinned(pins, pin, buttons));
            button.onclick = () => {
                const next = read();
                next.set(pin, !pinned(next, pin, buttons));
                try { localStorage.setItem(key(), JSON.stringify(Object.fromEntries(next))); }
                catch {
                    frappe.ui.toast({message: __("Could not save toolbar buttons in this browser."), type: "error"});
                    return;
                }
                update(next.get(pin));
                render();
                tree.reposition();
            };
            el.addEventListener("keydown", event => {
                if (event.key !== "ArrowRight") return;
                event.stopPropagation();
                event.preventDefault();
                button.focus();
            });
            button.onkeydown = event => {
                if (event.key === "ArrowLeft") {
                    event.stopPropagation();
                    event.preventDefault();
                    el.focus();
                } else if (event.key === "ArrowUp" || event.key === "ArrowDown") el.focus();
            };
        }
    }

    const layoutObserver = new MutationObserver(records => {
        if (records.some(({target}) => target.matches(
            ".vector-lookup, .vs-actions, .vs-filters, :is(.vs-actions, .vs-filters) > button, .frappe-control[data-fieldtype=Button]"
        ))) render();
    });

    function activate() {
        observer.disconnect();
        layoutObserver.disconnect();
        page = frappe.container?.page?.page;
        if (!page?.menu_dropdown?.trigger_el || !page.icon_group.length) {
            page = null;
            return;
        }
        if (!page.vectorPinBar) {
            const bar = page.vectorPinBar = document.createElement("div");
            bar.className = "vector-pinned-actions";
            page.menu_btn_group[0].before(bar);
            const owner = page;
            const dropdown = owner.menu_dropdown;
            const options = dropdown.options;
            dropdown.set_options(() => menuOptions(owner, options()));
            const open = dropdown.opts.on_open;
            dropdown.opts.on_open = () => {
                open?.call(dropdown.opts);
                const tree = dropdown.menu;
                decorate(tree, tree.panels[0]);
                tree.reposition();
                // Only this menu's submenus use the same pin controls.
                const bind = tree.bind_rows.bind(tree);
                tree.bind_rows = entry => {
                    bind(entry);
                    decorate(tree, entry);
                };
            };
        }
        for (const node of [page.custom_actions[0], page.icon_group[0]]) {
            observer.observe(node, {childList: true, subtree: true});
        }
        observer.observe(page.menu_btn_group[0], {childList: true, subtree: true, characterData: true,
            attributes: true, attributeFilter: ["class", "style"]});
        const view = frappe.get_route()[0];
        if (view === "Workspaces" || view === "Form") {
            layoutObserver.observe(page.wrapper[0], {subtree: true, attributeFilter: view === "Workspaces"
                ? ["data-vector-layout-hidden", "hidden", "data-view", "disabled", "style"]
                : ["data-vector-layout-hidden", "class"]});
        }
        render();
    }

    // Forms create their page only during the first refresh, after page-change.
    $(document).on("app_ready.vectorMenuPins page-change.vectorMenuPins form-refresh.vectorMenuPins", activate);
    for (const width of [576, 768, 992]) matchMedia(`(min-width: ${width}px)`).addEventListener("change", render);
    window.addEventListener("storage", event => {
        if (page && event.key === key()) {
            page.menu_dropdown.close("owner");
            render();
        }
    });
    activate();
})();
