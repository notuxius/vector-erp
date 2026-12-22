// Personal presentation only. Never change DocFields, document values or permissions.
(() => {
    const storageKey = "vector-layout:" + (frappe.session.user || frappe.boot.user.name);
    const hiddenAttr = "data-vector-layout-hidden";
    const dock = () => frappe.app?.sidebar?.dock;
    const dockKey = owner => "dock:" + (owner.app?.app_name || "desk");
    const sectionKey = row => "section:" + row.dataset.fieldname;
    let draft, page, scope, toolbar, frame, columnMenu;
    const sortables = new Map();

    function read() {
        let saved;
        try { saved = JSON.parse(localStorage.getItem(storageKey)); }
        catch (error) { if (!(error instanceof SyntaxError)) throw error; }
        return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    }
    function preferences(key) {
        let value;
        try { value = read()[key]; } catch (_) { /* No saved layout. */ }
        return {
            hidden: new Set(Array.isArray(value?.hidden) ? value.hidden : []),
            order: Array.isArray(value?.order) ? value.order : [],
        };
    }
    const currentLayout = () => draft?.[scope] || preferences(scope);
    function ordered(items, prefs, key) {
        const rank = item => {
            const index = prefs.order.indexOf(key(item));
            return index < 0 ? Infinity : index;
        };
        return [...items].sort((a, b) => rank(a) - rank(b));
    }

    function decorate(element, key, label, prefs, locked = "", title = null) {
        const hidden = !locked && prefs.hidden.has(key);
        element.toggleAttribute(hiddenAttr, hidden && !draft);
        if (!draft) return;
        element.classList.toggle("vector-layout-muted", hidden);
        // Keep the button outside the native label so clicking it never toggles the input.
        const beside = title?.matches("label");
        const host = beside ? title.parentElement : title || element;
        let button = host.querySelector(":scope > .vector-layout-toggle");
        const action = locked || (hidden ? __("Show {0}", [label]) : __("Hide {0}", [label]));
        const icon = locked ? "lock-keyhole" : hidden ? "eye" : "eye-off";
        if (!button) {
            button = frappe.ui.button({ icon, variant: "ghost", css_class: "vector-layout-toggle",
                attrs: { "aria-label": action } })[0];
            button.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                if (button.getAttribute("aria-disabled") === "true") return;
                if (!prefs.hidden.delete(key)) prefs.hidden.add(key);
                if (button.closest(".dock-items")) {
                    const owner = dock();
                    owner.render_entries();
                    [...owner.$items[0].children].find(row => row.dataset.layoutTab === key)
                        ?.querySelector(".vector-layout-toggle")?.focus();
                } else render();
            });
            if (title) button.classList.add("vector-layout-inline");
            if (title?.matches(".collapsible")) {
                // Frappe binds enterKey to keypress on the whole section heading.
                button.addEventListener("keypress", event => event.stopPropagation());
            }
            if (beside) title.after(button);
            else host.append(button);
        }
        if (button.dataset.layoutIcon === icon && button.getAttribute("aria-label") === action) return;
        button.dataset.layoutIcon = icon;
        button.setAttribute("aria-disabled", String(!!locked));
        button.setAttribute("aria-label", action);
        button.querySelector("use").setAttribute("href", "#icon-" + icon);
        frappe.vector_tooltip(button, action);
    }

    // Use Desk's Sortable and the same keyboard gesture as Overview shortcuts.
    function arrange(list, prefs, sections = false) {
        if (sortables.has(list)) return;
        const attr = sections ? "data-layout-section" : "data-layout-tab";
        const handle = sections ? ".vector-layout-grip" : null;
        const remember = () => {
            // Include empty and conditional sections so a redraw doesn't move the focused grip again.
            const keys = sections ? [...list.querySelectorAll(":scope > .form-section")].map(sectionKey)
                : [...list.children].map(row => row.dataset.layoutTab).filter(Boolean);
            // A form shares one preference across its tab strip and each tab's sections.
            prefs.order = prefs.order.filter(key => !keys.includes(key)).concat(keys);
        };
        const move = event => {
            if (!event.altKey || (handle && !event.target.matches(handle))) return;
            const row = event.target.closest(`[${attr}]`);
            const arrows = sections ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
            if (!row || !arrows.includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            const previous = ["ArrowLeft", "ArrowUp"].includes(event.key);
            let other = previous ? row.previousElementSibling : row.nextElementSibling;
            while (other && !other.getClientRects().length) {
                other = previous ? other.previousElementSibling : other.nextElementSibling;
            }
            if (!other?.hasAttribute(attr)) return;
            if (previous) other.before(row);
            else other.after(row);
            remember();
            event.target.focus();
            (sections ? event.target : row).scrollIntoView({ block: "nearest", inline: "nearest" });
        };
        list.addEventListener("keydown", move);
        const sortable = new Sortable(list, {
            draggable: `>[${attr}]`, handle, filter: ".vector-layout-toggle", preventOnFilter: false,
            delay: sections ? 0 : 150, delayOnTouchOnly: true, touchStartThreshold: 5,
            ghostClass: "vector-layout-ghost", onEnd: remember,
        });
        sortables.set(list, () => {
            sortable.destroy();
            list.removeEventListener("keydown", move);
            sortables.delete(list);
        });
    }

    function addGrip(row, sectionLabel) {
        const grip = document.createElement("span");
        grip.className = "vector-layout-grip";
        grip.innerHTML = frappe.utils.icon("grip-vertical", "sm");
        const hint = __("Drag to reorder or use Alt + arrow keys");
        frappe.vector_tooltip(grip, hint);
        if (sectionLabel) {
            grip.tabIndex = 0;
            grip.setAttribute("role", "group");
            grip.setAttribute("aria-label", __("Move {0}", [sectionLabel]));
            grip.setAttribute("aria-description", hint);
            grip.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
        }
        row.prepend(grip);
    }

    function tabTools(row, key, label, prefs, locked) {
        if (!row.dataset.layoutTab) {
            row.dataset.layoutTab = key;
            addGrip(row);
            row.querySelector("button").setAttribute("aria-keyshortcuts",
                "Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown");
        }
        decorate(row, key, label, prefs, locked);
    }

    // Apply the preference only to entries the current app already supplies.
    const prototype = frappe.ui.Dock.prototype;
    const makeItem = prototype.make_dock_item;
    prototype.make_dock_item = function (entry) {
        const button = makeItem.call(this, entry);
        if (button) button[0].dataset.layoutModule = this.sidebar.dock_entry_key(entry);
        return button;
    };
    const renderEntries = prototype.render_entries;
    prototype.render_entries = function (...args) {
        const list = this.$items[0];
        sortables.get(list)?.();
        renderEntries.apply(this, args);
        const editing = draft?.[dockKey(this)];
        const prefs = editing || preferences(dockKey(this));
        if (list.children.length < 2 || (!editing && !prefs.hidden.size && !prefs.order.length)) return;
        const items = ordered(list.children, prefs, button => button.dataset.layoutModule);
        const visible = items.filter(button => !prefs.hidden.has(button.dataset.layoutModule));
        if (!editing) {
            list.replaceChildren(...(visible.length ? visible : items.slice(0, 1)));
            return;
        }
        list.replaceChildren(...items.map(button => {
            const id = button.dataset.layoutModule;
            const row = document.createElement("div");
            row.className = "vector-layout-module";
            row.append(button);
            button.addEventListener("click", event => event.stopImmediatePropagation(), true);
            tabTools(row, id, button.textContent.trim(), prefs,
                visible.length <= 1 && !prefs.hidden.has(id) ? __("Keep at least one tab visible") : "");
            return row;
        }));
        arrange(list, prefs);
    };

    // Frappe's keyboard traversal checks metadata, even for fields in inactive tabs.
    const layout = frappe.ui.form.Layout.prototype;
    const isVisible = layout.is_visible;
    layout.is_visible = function (field) {
        return isVisible.call(this, field) && !field.wrapper?.closest?.("[" + hiddenAttr + "]");
    };

    function orderSections(layout, prefs, editing = false) {
        // Frappe keeps the original order even when a form is cached between visits.
        const groups = new Map();
        for (const section of layout.sections) {
            const row = section.wrapper[0];
            const list = row.parentElement;
            if (!list || !row.matches(".form-section")) continue;
            if (!groups.has(list)) groups.set(list, []);
            groups.get(list).push(row);
        }
        for (const [list, rows] of groups) {
            if (rows.length < 2) continue;
            let next = list.querySelector(":scope > .form-section");
            for (const row of ordered(rows, prefs, sectionKey)) {
                if (row !== next) list.insertBefore(row, next);
                next = row.nextElementSibling;
            }
            if (!editing) continue;
            const visible = rows.filter(row => !row.matches(".hide-control, .empty-section"));
            for (const row of rows) {
                const index = visible.indexOf(row);
                if (visible.length < 2 || index < 0) {
                    row.querySelector(":scope > .vector-layout-grip")?.remove();
                    delete row.dataset.layoutSection;
                } else if (!row.dataset.layoutSection) {
                    row.dataset.layoutSection = sectionKey(row);
                    const label = row.querySelector(":scope > .section-head")?.textContent.trim();
                    addGrip(row, label || __("Section") + " " + (index + 1));
                }
            }
            if (visible.length > 1) arrange(list, prefs, true);
        }
    }

    function formLayout(frm, prefs) {
        const required = new Set();
        const reason = __("Required fields must stay visible");
        for (const field of frm.layout.fields_list) {
            const el = field.wrapper;
            const df = field.df;
            if (!el?.matches?.(".frappe-control") || !df.fieldname) continue;
            const locked = df.reqd || df.mandatory_depends_on;
            if (locked && !el.closest(".hide-control")) {
                required.add(field.tab);
                required.add(el.closest(".form-section"));
            }
            if (!df.label) continue;
            const picker = el.querySelector(":scope > .vector-item-suppliers");
            if (picker) {
                const title = picker.querySelector(".control-label");
                decorate(picker, "picker:" + df.fieldname, title.textContent, prefs, "", title);
            }
            const grid = el.querySelector(":scope > .grid-field");
            const title = field.label_area?.closest?.("label") || grid?.querySelector(".control-label") ||
                el.querySelector(":scope > label.control-label");
            decorate(picker && grid ? grid : el, "field:" + df.fieldname, draft && __(df.label, null, frm.doctype),
                prefs, locked ? reason : "", title);
        }
        orderSections(frm.layout, prefs, !!draft);
        for (const section of frm.layout.sections) {
            const el = section.wrapper[0];
            if (!section.df.label || !section.df.fieldname) continue;
            decorate(el, "section:" + section.df.fieldname, __(section.df.label, null, frm.doctype),
                prefs, required.has(el) ? reason : "", el.querySelector(":scope > .section-head"));
        }
        for (const [selector, title] of [["comment-box", ".comment-title"], ["new-timeline", ".activity-title h4"]]) {
            const panel = page.querySelector(".form-footer ." + selector);
            const heading = panel?.querySelector(title);
            if (heading) decorate(panel, "footer:" + selector, heading.textContent.trim(), prefs, "", heading);
        }
        const key = tab => "tab:" + tab.df.fieldname;
        const tabs = ordered(frm.layout.tabs, prefs, key);
        const available = tabs.filter(tab => !tab.is_hidden());
        const visible = available.filter(tab => required.has(tab) || !prefs.hidden.has(key(tab)));
        if (!visible.length && available.length) visible.push(available[0]);
        for (const [index, tab] of tabs.entries()) {
            const row = tab.tab_link[0];
            const list = row.parentElement;
            if (list.children[index] !== row) list.insertBefore(row, list.children[index]);
            const locked = required.has(tab) ? reason :
                visible.length === 1 && visible.includes(tab) ? __("Keep at least one tab visible") : "";
            if (draft) {
                tabTools(row, key(tab), row.querySelector(".nav-link").textContent.trim(), prefs, locked);
                arrange(list, prefs);
            } else decorate(row, key(tab), tab.label, prefs, locked);
            tab.wrapper[0].toggleAttribute(hiddenAttr, row.hasAttribute(hiddenAttr));
        }
        if (!draft && visible.length && available.some(tab => tab.is_active() && !visible.includes(tab))) {
            visible[0].set_active();
        }
    }

    // Both the editor and the quick menu keep the subject or item link available.
    function columns(head) {
        if (head.matches("thead")) {
            return [...head.querySelectorAll("th[data-column]")].map(cell => [cell, cell.dataset.column]);
        }
        return [...head.querySelectorAll(".list-row-col[data-fieldname]:not(.list-subject, .tag-col)")]
            .filter(col => col.dataset.fieldname && col.dataset.fieldname !== "undefined")
            .map(col => [col, "column:" + col.dataset.fieldname]);
    }

    document.addEventListener("contextmenu", event => {
        if (event.defaultPrevented || !page?.contains(event.target)) return;
        const cell = event.target.closest(".list-row-head .list-row-col, .vs-active .vs-results th");
        if (!cell) return;
        const items = columns(cell.closest(".list-row-head, thead"));
        if (!items.length) return;
        event.preventDefault();
        columnMenu?.close();

        const title = __("Columns");
        const content = $('<div class="es-menu__group">');
        $('<div class="es-menu__group-label">').text(title).appendTo(content);
        const { hidden } = currentLayout();
        let focus;
        for (const [header, key] of items) {
            const box = document.createElement("input");
            box.type = "checkbox";
            box.checked = !hidden.has(key);
            if (header === cell) focus = box;
            $('<label class="es-menu__item">').text(header.textContent.trim()).prepend(box).appendTo(content);
            box.addEventListener("change", () => {
                const prefs = currentLayout();
                if (box.checked) prefs.hidden.delete(key);
                else prefs.hidden.add(key);
                if (!draft && !persist({ [scope]: prefs })) {
                    box.checked = !box.checked;
                    return;
                }
                render(true);
            });
        }

        // Anchor at the pointer so hiding the clicked column doesn't move the open checklist.
        const anchor = $("<span>").css({ position: "fixed", left: event.clientX, top: event.clientY })
            .appendTo(document.body);
        columnMenu = new frappe.ui.Popover({
            trigger: anchor, content, align: "start", css_class: "vector-column-menu",
            on_open({ panel }) {
                panel.setAttribute("aria-label", title);
                (focus || panel.querySelector("input")).focus();
            },
            on_close() {
                anchor.remove();
                columnMenu = null;
            },
        });
        columnMenu.open();
    });

    function lookupLayout(panel, prefs) {
        const prefix = panel.classList.contains("vector-stock") ? "stock:" : "sales:";
        const actions = panel.querySelector(".vs-actions");
        if (actions.querySelector("button:not(.vector-layout-toggle)")) {
            decorate(actions, prefix + "actions", __("Actions"), prefs);
        }
        decorate(panel.querySelector(".vs-filters"), prefix + "filters", __("Filters"), prefs);
        const table = panel.querySelector("table");
        for (const [header, key] of columns(table.tHead)) {
            decorate(header, key, header.textContent.trim(), prefs);
            for (const row of table.tBodies[0].rows) {
                row.cells[header.cellIndex].toggleAttribute(hiddenAttr, !draft && prefs.hidden.has(key));
            }
        }
    }

    function pageElements(prefs) {
        const [view, name] = frappe.get_route();
        const lookup = page.querySelector(".vs-active .vector-lookup:not([hidden])");
        if (lookup) return lookupLayout(lookup, prefs);
        if (view === "Form" && page.frm?.doctype === name && page.contains(page.frm?.layout?.wrapper?.[0])) {
            formLayout(page.frm, prefs);
        }
        for (const field of page.querySelectorAll(":is(.standard-filter-section, .mobile-id-filter, .page-form) > .frappe-control")) {
            const id = field.dataset.fieldname;
            const label = field.getAttribute("data-original-title") || field.querySelector("[placeholder]")?.placeholder;
            if (!id || !label) continue;
            const required = view === "query-report" && frappe.query_report?.filters?.some(f => f.wrapper === field && f.df.reqd);
            decorate(field, "filter:" + id, label, prefs, required ? __("Required fields must stay visible") : "");
        }
        for (const head of page.querySelectorAll(".list-row-head")) {
            for (const [col, key] of columns(head)) decorate(col, key, col.textContent.trim(), prefs);
        }
        for (const cell of page.querySelectorAll(".list-row .list-row-col[data-fieldname]:not(.list-subject)")) {
            cell.toggleAttribute(hiddenAttr, !draft && prefs.hidden.has("column:" + cell.dataset.fieldname));
        }
        for (const block of page.querySelectorAll(".ce-block[data-id]")) {
            const title = block.querySelector(".widget-title")?.textContent.trim();
            if (title) decorate(block, "widget:" + block.dataset.id, title, prefs);
        }
        for (const panel of page.querySelectorAll(".vo-tables .vo-panel, .vo-chart[data-chart]")) {
            const id = panel.dataset.chart || panel.id || panel.querySelector(".vo-panel-heading a")?.pathname;
            const label = panel.querySelector("h3, figcaption strong")?.textContent.trim();
            if (id && label) decorate(panel, "overview:" + id, label, prefs);
        }
    }

    const observer = new MutationObserver(() => {
        if (!frame && !Sortable.active) frame = requestAnimationFrame(() => render());
    });
    function render(restore = false) {
        cancelAnimationFrame(frame);
        frame = null;
        observer.disconnect();
        if (!page?.isConnected || page !== frappe.container.page) return;
        const prefs = currentLayout();
        if (!draft && !prefs.order.length && !prefs.hidden.size) {
            if (restore || page.querySelector("[" + hiddenAttr + "]")) pageElements(prefs);
            return;
        }
        pageElements(prefs);
        // Only forms need attribute changes for dynamic requirements and active tabs.
        observer.observe(page, { childList: true, subtree: true,
            ...(frappe.get_route()[0] === "Form" ? { attributeFilter: ["class"] } : {}) });
    }

    function clean() {
        observer.disconnect();
        for (const destroy of sortables.values()) destroy();
        page.querySelectorAll(".vector-layout-toggle, .vector-layout-grip").forEach(node => node.remove());
        page.querySelectorAll("[data-layout-section]").forEach(row => delete row.dataset.layoutSection);
        page.querySelectorAll(".vector-layout-muted").forEach(node => node.classList.remove("vector-layout-muted"));
        // Cached forms can be revisited without another layout render.
        if (page !== frappe.container.page && page.frm?.layout) {
            const { tabs, tab_link_container } = page.frm.layout;
            if (tabs.length) tab_link_container[0].append(...tabs.map(tab => tab.tab_link[0]));
            orderSections(page.frm.layout, preferences(scope));
        }
        page.querySelectorAll("[data-layout-tab]").forEach(row => {
            delete row.dataset.layoutTab;
            row.querySelector(".nav-link").removeAttribute("aria-keyshortcuts");
        });
    }
    function finish() {
        clean();
        toolbar.remove();
        draft = null;
        dock()?.render_entries();
        // Restore native order even when cancelling the very first edit.
        render(true);
        if (page === frappe.container.page) page.querySelector(".vector-appearance-button")?.focus({ preventScroll: true });
    }
    function persist(changes) {
        try {
            const next = read();
            for (const [key, {hidden, order}] of Object.entries(changes)) {
                if (hidden.size || order.length) next[key] = { hidden: [...hidden], order };
                else delete next[key];
            }
            localStorage.setItem(storageKey, JSON.stringify(next));
            return true;
        } catch (_) {
            frappe.ui.toast({ message: __("Could not save the layout in this browser."), type: "error" });
            return false;
        }
    }
    function save() {
        if (!persist(draft)) return;
        finish();
        frappe.ui.toast({ message: __("Layout saved in this browser."), type: "success" });
    }
    function reset() {
        clean();
        for (const key of Object.keys(draft)) draft[key] = { hidden: new Set(), order: [] };
        dock()?.render_entries();
        render();
    }
    function activate() {
        columnMenu?.close();
        if (draft) finish();
        page = frappe.container?.page;
        if (!page) return;
        const route = frappe.get_route();
        const key = route.slice(0, route[0] === "List" ? 3 : 2);
        if (key[0] === "Workspaces" && new URLSearchParams(location.search).get("reports") !== "1") {
            if (key[1] === "Stock") key.push("on-hand");
            if (key[1] === "Selling") key.push("orders");
        }
        scope = JSON.stringify(key);
        render();
    }
    frappe.vector_layout = {
        available() {
            const owner = dock();
            const current = frappe.container?.page;
            return frappe.get_route()?.[0] !== "desktop" && current?.querySelector(".page-head .standard-items-section") &&
                (current.querySelector(".std-form-layout, .ce-block .widget, .page-form > .frappe-control, .list-row-head, .vo-panel, .vs-active .vector-lookup:not([hidden])") ||
                    (owner?.enabled && owner.sidebar.collect_dock_entries(owner.app).length > 1));
        },
        edit() {
            activate();
            const owner = dock();
            draft = { [scope]: preferences(scope) };
            if (owner?.enabled) draft[dockKey(owner)] = preferences(dockKey(owner));
            toolbar = document.createElement("div");
            toolbar.className = "vector-layout-toolbar";
            toolbar.setAttribute("role", "group");
            toolbar.setAttribute("aria-label", __("Edit page layout"));
            const heading = document.createElement("strong");
            heading.innerHTML = frappe.utils.icon("square-pen", "sm");
            heading.append(__("Edit page layout"));
            toolbar.append(heading);
            for (const [label, icon, action, variant] of [
                [__("Reset"), "rotate-ccw", reset, "ghost"],
                [__("Cancel"), "x", finish, "subtle"],
                [__("Save layout"), "check", save, "solid"],
            ]) {
                const button = frappe.ui.button({ label, icon, onclick: action, variant, attrs: { "aria-label": label } });
                button.appendTo(toolbar);
                frappe.vector_tooltip(button[0], label);
            }
            page.querySelector(".page-head .standard-items-section").append(toolbar);
            owner?.render_entries();
            render();
            requestAnimationFrame(() => toolbar.querySelector("button")?.focus({ preventScroll: true }));
        },
    };
    $(document).on("app_ready.vectorLayout page-change.vectorLayout", activate);
    if (dock()?.$items) dock().render_entries();
    if (frappe.container?.page) activate();
})();
