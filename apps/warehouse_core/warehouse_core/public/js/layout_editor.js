// Personal layout stays in the browser. Form requirements come only from the site.
(() => {
    const storageKey = "vector-layout:" + (frappe.session.user || frappe.boot.user.name);
    const hiddenAttr = "data-vector-layout-hidden";
    const dock = () => frappe.app?.sidebar?.dock;
    const dockKey = owner => "dock:" + (owner.app?.app_name || "desk");
    const sidebarKey = owner => "sidebar:" + owner.current_module;
    const sectionKey = row => "section:" + row.dataset.fieldname;
    let draft, page, scope, toolbar, statusBadge, frame, columnMenu;
    const sortables = new Map();

    const rules = frappe.boot.vector_field_rules || {};
    const isField = key => typeof key === "string" && /^(field|picker):/.test(key);
    let editableFields, originalFields, saving = false;

    function read() {
        let saved;
        try { saved = JSON.parse(localStorage.getItem(storageKey)); }
        catch (error) { if (!(error instanceof SyntaxError)) throw error; }
        return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    }
    function layoutOptions(value, key) {
        // Ignore legacy personal field requirements. Never promote them to site rules.
        const required = new Set(Array.isArray(value?.required) ? value.required.filter(k => !isField(k)) : []);
        if (key?.startsWith('["Form",')) {
            for (const name of rules[JSON.parse(key)[1]] || []) required.add("field:" + name);
        }
        const hidden = new Set(Array.isArray(value?.hidden) ? value.hidden : []);
        for (const key of required) hidden.delete(key);
        return {
            hidden, required,
            order: Array.isArray(value?.order) ? value.order : [],
        };
    }
    function preferences(key) {
        let saved;
        try { saved = read()[key]; } catch (_) { /* Browser storage may be disabled. */ }
        return layoutOptions(saved, key);
    }
    const currentLayout = () => draft?.[scope] || preferences(scope);
    function ordered(items, prefs, key) {
        const rank = item => {
            const index = prefs.order.indexOf(key(item));
            return index < 0 ? Infinity : index;
        };
        return [...items].sort((a, b) => rank(a) - rank(b));
    }

    function updateButton(button, action, icon, disabled = false) {
        if (button.dataset.layoutIcon === icon && button.getAttribute("aria-label") === action &&
            button.getAttribute("aria-disabled") === String(disabled)) return;
        button.dataset.layoutIcon = icon;
        button.setAttribute("aria-disabled", String(disabled));
        button.setAttribute("aria-label", action);
        button.querySelector("use").setAttribute("href", "#icon-" + icon);
        frappe.vector_tooltip(button, action);
    }

    function decorate(element, key, label, prefs, locked = "", title = null, fixed = false) {
        const required = prefs.required.has(key);
        const shared = isField(key);
        if (required && shared) locked = __("Required fields must stay visible");
        else if (required && draft && !fixed) locked = __("Make {0} optional before hiding it", [label]);
        element.toggleAttribute("data-vector-layout-required", required);
        const hidden = !locked && prefs.hidden.has(key);
        element.toggleAttribute(hiddenAttr, hidden && !draft);
        if (!draft) return;
        element.classList.toggle("vector-layout-muted", hidden);
        // Keep the button outside the native label so clicking it never toggles the input.
        const beside = title?.matches("label");
        const host = beside ? title.parentElement : title || element;
        let tools = host.querySelector(":scope > .vector-layout-tools");
        if (!tools) {
            tools = document.createElement("span");
            tools.className = "vector-layout-tools";
            for (const [name, icon] of [["toggle", "pin"], ["require", "asterisk"]]) {
                frappe.ui.button({ icon, variant: "ghost", css_class: "vector-layout-" + name }).appendTo(tools);
            }
            tools.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                const button = event.target.closest("button");
                if (saving || !button || button.getAttribute("aria-disabled") === "true") return;
                const setting = button === tools.firstElementChild ? "hidden" : "required";
                if (!prefs[setting].delete(key)) prefs[setting].add(key);
                if (prefs.required.has(key)) prefs.hidden.delete(key);
                if (!prefs.hidden.has(key)) {
                    const section = element.closest(".form-section");
                    if (section) prefs.hidden.delete(sectionKey(section));
                    const tab = page.frm?.layout?.tabs.find(tab => tab.wrapper[0].contains(element));
                    if (tab) prefs.hidden.delete("tab:" + tab.df.fieldname);
                }
                if (tools.closest(".dock-items")) {
                    const owner = dock();
                    owner.render_entries();
                    [...owner.$items[0].children].find(row => row.dataset.layoutTab === key)
                        ?.querySelector(setting === "hidden" ? ".vector-layout-toggle" : ".vector-layout-require")?.focus();
                } else render();
            });
            if (title) tools.classList.add("vector-layout-inline");
            // Frappe binds enterKey to keypress on the whole section heading.
            tools.addEventListener("keypress", event => event.stopPropagation());
            if (beside) title.after(tools);
            else host.append(tools);
        }
        const [pin, requirement] = tools.children;
        updateButton(pin, locked || (hidden ? __("Pin and show {0}", [label]) : __("Unpin and hide {0}", [label])),
            locked ? "lock-keyhole" : hidden ? "pin" : "pin-off", !!locked);
        requirement.hidden = fixed;
        if (shared) {
            updateButton(requirement, required ? __("Make {0} optional for everyone", [label])
                : __("Make {0} required for everyone", [label]), required ? "circle-minus" : "asterisk", fixed);
            return;
        }
        updateButton(requirement, required ? __("Make {0} optional", [label]) : __("Make {0} required", [label]),
            required ? "circle-minus" : "asterisk", fixed);
    }

    // Use Desk's Sortable and the same keyboard gesture as Overview shortcuts.
    function arrange(list, prefs, kind = "tab") {
        if (sortables.has(list)) return;
        const sections = kind === "section";
        const columns = kind === "column";
        const attr = "data-layout-" + kind;
        const handle = kind === "tab" ? null : sections ? ".form-section > .vector-layout-grip"
            : kind === "block" ? ":is(.vm-heading, .vm-edit) > .vector-layout-grip" : ".vector-layout-grip";
        const remember = () => {
            // Include empty and conditional sections so a redraw doesn't move the focused grip again.
            const keys = sections ? [...list.querySelectorAll(":scope > .form-section")].map(sectionKey)
                : [...list.children].map(row => row.getAttribute(attr)).filter(Boolean);
            // A form shares one preference across its tab strip and each tab's sections.
            prefs.order = prefs.order.filter(key => !keys.includes(key)).concat(keys);
            if (columns) render();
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
            // A report redraw replaces the header nodes.
            const target = row.isConnected ? event.target : page.querySelector(
                `[data-layout-column="${CSS.escape(row.getAttribute(attr))}"] .vector-layout-grip`);
            target?.focus({preventScroll: true});
            (handle ? target : row)?.scrollIntoView({ block: "nearest", inline: "nearest" });
        };
        list.addEventListener("keydown", move);
        const sortable = new Sortable(list, {
            draggable: `>[${attr}]`, handle, filter: columns ? null : ".vector-layout-tools", preventOnFilter: false,
            delay: handle ? 0 : 150, delayOnTouchOnly: true, touchStartThreshold: 5,
            ghostClass: "vector-layout-ghost", onEnd: remember,
        });
        sortables.set(list, () => {
            sortable.destroy();
            list.removeEventListener("keydown", move);
            sortables.delete(list);
        });
    }

    function addGrip(row, label, column = false) {
        const grip = document.createElement("span");
        grip.className = "vector-layout-grip";
        grip.innerHTML = frappe.utils.icon("grip-vertical", "sm");
        const hint = __("Drag to reorder or use Alt + arrow keys");
        frappe.vector_tooltip(grip, hint);
        if (label) {
            grip.tabIndex = 0;
            grip.setAttribute("role", "group");
            grip.setAttribute("aria-label", __("Move {0}", [label]));
            grip.setAttribute("aria-description", hint);
            grip.setAttribute("aria-keyshortcuts", column ? "Alt+ArrowLeft Alt+ArrowRight" : "Alt+ArrowUp Alt+ArrowDown");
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

    // Keep the server's permitted links and their routes intact. Only change where Desk nests them.
    const sidebar = frappe.ui.Sidebar.prototype;
    const linkKey = row => row.key || row.overview_key;
    const moreLabel = () => __("More", null, "Warehouse");
    const isMore = row => row?.type === "Section Break" && [moreLabel(), __("More"), "More"].includes(row.label);
    function sidebarRows(rows, prefs) {
        if (!prefs.hidden.size && !prefs.order.length) return rows;
        const main = [], pinned = [], more = [];
        for (const source of rows) {
            const row = { ...source, parent: null };
            if (row.vectorHome) main.unshift(row);
            else if (row.type === "Link" && prefs.hidden.has(linkKey(row))) {
                row.child = 1;
                more.push(row);
            } else if (row.type === "Link" && prefs.order.includes(linkKey(row))) {
                row.child = 0;
                pinned.push(row);
            } else main.push(row);
        }
        let index = main.findIndex(isMore);
        if (index < 0) {
            index = main.length;
            if (more.length) main.push({ type: "Section Break", key: "layout:more", label: moreLabel(), icon: "ellipsis",
                collapsible: 1, keep_closed: 1, indent: 1 });
        }
        main.splice(index + 1, 0, ...more);
        main.splice(index, 0, ...ordered(pinned, prefs, linkKey));
        return main;
    }
    const nest = sidebar.nest_section_items;
    sidebar.nest_section_items = function () {
        // The separate sidebar settings dialog also calls this method on its own preview.
        if (this.current_module) {
            const key = sidebarKey(this);
            this.vectorSidebarRows = this.sidebar_items = sidebarRows(this.sidebar_items, draft?.[key] || preferences(key));
        }
        return nest.call(this);
    };

    function refreshSidebar(focusKey) {
        const owner = frappe.app.sidebar;
        if (!owner?.sidebar_data) return;
        const drawer = owner.panel_can_close() && owner.sidebar_expanded;
        owner.load_sidebar_data();
        owner.make_sidebar();
        if (drawer) owner.open();
        if (!focusKey) return;
        const button = [...owner.$items_container[0].querySelectorAll(".vector-sidebar-pin")]
            .find(node => node.dataset.layoutLink === focusKey);
        const group = button?.closest(".nested-container")?.closest(".section-item");
        if (group) owner.get_item(group.dataset.id)?.open();
        button?.focus();
    }
    const makeSidebar = sidebar.make_sidebar;
    sidebar.make_sidebar = function (...args) {
        const result = makeSidebar.apply(this, args);
        const editing = draft?.[sidebarKey(this)];
        const prefs = editing || preferences(sidebarKey(this));
        if (!editing && !prefs.hidden.size) return result;
        for (const { item, wrapper } of this.items.flatMap(row => [row, ...(row.items || [])])) {
            const key = linkKey(item);
            const group = item.type === "Section Break" && (item.collapsible || item.show_arrow);
            if (!wrapper || !key || item.vectorHome || (!group && item.type !== "Link")) continue;
            // Keep the dropdown intact, including More itself. The editor always shows it for restoration.
            const pinned = group ? !prefs.hidden.has(key) : !isMore(item.parent);
            if (group && !pinned) wrapper.addClass(editing ? "vector-layout-muted" : "hidden");
            if (!editing) continue;
            const label = group
                ? (pinned ? __("Unpin and hide {0}", [item.label]) : __("Pin and show {0}", [item.label]))
                : (pinned ? __("Unpin {0} and move it to More", [item.label]) : __("Pin {0} in the sidebar", [item.label]));
            const row = wrapper.find(".standard-sidebar-item").first().addClass("vector-pinnable-row");
            const button = $("<button>", { type: "button", class: "btn-reset vector-sidebar-pin",
                "data-layout-link": key, "aria-pressed": String(pinned), "aria-label": label })
                .html(frappe.utils.icon(pinned ? "pin-off" : "pin", "sm", "", "", "current-color", true)).appendTo(row)[0];
            frappe.vector_tooltip(button, label);
            button.onclick = event => {
                event.stopPropagation();
                // Undoing a move restores the original position, including any original group.
                if (pinned) {
                    if (prefs.order.includes(key)) prefs.order = prefs.order.filter(id => id !== key);
                    else prefs.hidden.add(key);
                } else if (!prefs.hidden.delete(key)) prefs.order.push(key);
                refreshSidebar(key);
            };
        }
        return result;
    };

    // Frappe's keyboard traversal checks metadata, even for fields in inactive tabs.
    const layout = frappe.ui.form.Layout.prototype;
    const isVisible = layout.is_visible;
    layout.is_visible = function (field) {
        return isVisible.call(this, field) && !field.wrapper?.closest?.("[" + hiddenAttr + "]");
    };

    function canRequireValue(field) {
        const { fieldtype, reqd, mandatory_depends_on } = field.df;
        if (reqd || mandatory_depends_on || field.disp_status !== "Write" ||
            field.wrapper.closest(".hide-control, .empty-section, .tab-pane.hide")) return false;
        if (field.grid) return field.grid.is_editable() && !field.grid.cannot_add_rows && !field.df.cannot_add_rows;
        return !frappe.model.no_value_type.includes(fieldtype);
    }

    function empty(field) {
        const { frm, df } = field;
        if (df.fieldtype === "Check") return !cint(frm.doc[df.fieldname]);
        return !frappe.model.has_value(frm.doctype, frm.doc.name, df.fieldname);
    }

    // Mirror Desk's label and validation styles without making the shared DocField mandatory.
    function markField(field, label, active) {
        const el = field.wrapper;
        if (!active && !el.hasAttribute("data-vector-layout-mandatory")) return;
        el.toggleAttribute("data-vector-layout-mandatory", active);
        label?.classList.toggle("reqd", active || !!field.df.reqd);
        field.$input?.toggleClass("bold", active || !!field.df.bold || !!field.df.reqd);
        if (active) field.$input?.attr("aria-required", "true");
        else field.$input?.removeAttr("aria-required");
        const missing = (active || field.df.reqd) && empty(field);
        el.classList.toggle("has-error-mandatory", !!missing);
        el.classList.toggle("has-error", !!missing || el.classList.contains("has-error-invalid"));
        field.grid?.form_grid?.toggleClass("error", !!missing);
    }

    // Both the toolbar and keyboard save use this check. A draft must never change validation.
    const checkMandatory = frappe.ui.form.check_mandatory;
    frappe.ui.form.check_mandatory = function (frm) {
        if (!checkMandatory.call(this, frm)) return false;
        if (frm.doc.docstatus == 2 || !frm.layout) return true;
        const fields = rules[frm.doctype];
        if (!fields?.length) return true;
        const missing = frm.layout.fields_list.filter(field => {
            const name = field.df.fieldname;
            return fields.includes(name) &&
                field.wrapper?.matches?.(".frappe-control") && canRequireValue(field) && empty(field);
        });
        if (!missing.length) return true;
        frm.scroll_to_field(missing[0].df.fieldname, false);
        const errors = missing.map(({ df }) => __("{0} is required.", [
            "<b>" + frappe.utils.escape_html(__(df.label, null, frm.doctype)) + "</b>",
        ]));
        frappe.msgprint({
            title: __("Missing Fields"), indicator: "red",
            message: __("Please fill the following mandatory fields before saving:") +
                "<br><br><ul><li>" + errors.join("</li><li>") + "</li></ul>",
        });
        return false;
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
            if (visible.length > 1) arrange(list, prefs, "section");
        }
    }

    $(document).on("form-refresh.vectorFooter", (_, frm) => {
        for (const heading of frm.footer?.wrapper.find(".comment-title, .activity-title h4") || []) {
            setupFooterToggle(heading, frm.docname);
        }
    });

    function setupFooterToggle(heading, docname) {
        let button = heading.querySelector(".vector-footer-toggle");
        if (!button) {
            button = document.createElement("button");
            button.type = "button";
            button.className = "vector-footer-toggle";
            button.innerHTML = frappe.utils.icon("chevron-right", "sm");
            button.append(heading.firstChild);
            heading.prepend(button);
            button.addEventListener("click", () => expand(button.getAttribute("aria-expanded") !== "true"));
        }
        function expand(open) {
            button.setAttribute("aria-expanded", String(open));
            button.querySelector("use").setAttribute("href", open ? "#icon-chevron-down" : "#icon-chevron-right");
        }
        // Desk reuses the same form when switching records.
        if (button.dataset.docname !== docname) {
            button.dataset.docname = docname;
            expand(false);
        }
    }

    function formLayout(frm, prefs) {
        const required = new Set();
        const reason = __("Required fields must stay visible");
        for (const field of frm.layout.fields_list) {
            const el = field.wrapper;
            const df = field.df;
            if (!el?.matches?.(".frappe-control") || !df.fieldname) continue;
            const locked = !!(df.reqd || df.mandatory_depends_on);
            const key = "field:" + df.fieldname;
            const pickerKey = "picker:" + df.fieldname;
            const shared = prefs.required.has(key);
            if ((locked || shared) && !el.closest(".hide-control")) {
                required.add(el.closest(".tab-pane"));
                required.add(el.closest(".form-section"));
            }
            if (field.grid?.header_row) gridLayout(field.grid, prefs);
            if (!df.label) continue;
            const picker = el.querySelector(":scope > .vector-item-suppliers");
            if (picker) {
                const title = picker.querySelector(".control-label");
                title.classList.toggle("reqd", shared && canRequireValue(field));
                decorate(picker, pickerKey, title.textContent, prefs, locked || shared ? reason : "", title, true);
            }
            const grid = el.querySelector(":scope > .grid-field");
            const title = field.label_area?.closest?.("label") || grid?.querySelector(".control-label") ||
                el.querySelector(":scope > label.control-label");
            markField(field, field.label_area || title, prefs.required.has(key) && canRequireValue(field));
            // Button fields hide the separate label. Keep the pin next to the button itself.
            decorate(picker && grid ? grid : el, key, draft && __(df.label, null, frm.doctype),
                prefs, locked ? reason : "", df.fieldtype === "Button" ? null : title,
                locked || !editableFields || (!shared && (!editableFields.has(df.fieldname) || !canRequireValue(field))));
        }
        orderSections(frm.layout, prefs, !!draft);
        for (const section of frm.layout.sections) {
            const el = section.wrapper[0];
            if (!section.df.label || !section.df.fieldname) continue;
            if (prefs.required.has(sectionKey(el)) && !el.matches(".hide-control, .empty-section")) {
                required.add(el.closest(".tab-pane"));
            }
            decorate(el, sectionKey(el), __(section.df.label, null, frm.doctype),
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
        const visible = available.filter(tab => required.has(tab.wrapper[0]) || !prefs.hidden.has(key(tab)));
        if (!visible.length && available.length) visible.push(available[0]);
        for (const [index, tab] of tabs.entries()) {
            const row = tab.tab_link[0];
            const list = row.parentElement;
            if (list.children[index] !== row) list.insertBefore(row, list.children[index]);
            const locked = required.has(tab.wrapper[0]) ? reason :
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

    function columnTitle(header) {
        let title = header.querySelector(".vs-column-title");
        if (draft && header.matches("th") && !title) {
            title = document.createElement("span");
            title.className = "vs-column-title";
            title.append(...header.childNodes);
            header.append(title);
        }
        return title;
    }

    function columnTools(items, prefs, {mandatory = new Set(), keepOne = false, identity} = {}) {
        if (draft && identity) {
            decorate(identity, null, "", prefs, __("Required fields must stay visible"), columnTitle(identity), true);
        }
        const visible = items.filter(([, key]) => mandatory.has(key) || !prefs.hidden.has(key));
        if (keepOne && !visible.length && items.length) {
            // A permission or column change can leave only previously hidden columns.
            prefs.hidden.delete(items[0][1]);
            visible.push(items[0]);
        }
        for (const [header, key, label = header.textContent.trim()] of items) {
            const fixed = mandatory.has(key);
            const locked = fixed ? __("Required fields must stay visible")
                : keepOne && visible.length === 1 && key === visible[0][1]
                    ? __("At least one column is required to show in the grid.") : "";
            const title = columnTitle(header);
            decorate(header, key, label, prefs, locked, title, fixed);
            if (!draft || items.length < 2 || header.dataset.layoutColumn) continue;
            header.dataset.layoutColumn = key;
            addGrip(title || header, label, true);
        }
        if (draft && items.length > 1) arrange(items[0][0].parentElement, prefs, "column");
    }

    // DataTable recycles rows and can reorder columns. Scope the visibility rules to
    // this grid so scrolling, sorting and inline filtering keep their existing state.
    function reportColumns(table) {
        return table.datamanager.getColumns(true).filter(col => col.id && (col.name || col.content) && !col.hidden);
    }

    function reportHeaders(table, prefix = "column:", fields = reportColumns(table)) {
        return fields.map(col => [
            table.header.querySelector(".dt-cell--header-" + col.colIndex), prefix + col.id, col.name || col.content,
        ]);
    }

    // Like DataTable's column swap, move the prepared cells with their columns.
    // Reinitializing the table would discard sorting, frozen columns, filters and collapsed tree rows.
    const originalOrder = new WeakMap();
    function orderReport(table, prefs, list, prefix) {
        const current = table.getColumns();
        if (!prefs.order.length && !originalOrder.has(current)) return;
        const fixed = table.datamanager.getStandardColumnCount() + (table.options.treeView ? 1 : 0);
        if (!originalOrder.has(current)) {
            const columns = current.slice(fixed);
            // A totals refresh can rebuild Report View from the draft order.
            if (list) {
                const ids = Object.keys(list.columns_map);
                columns.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
            }
            originalOrder.set(current, columns);
        }
        const next = ordered(originalOrder.get(current), prefs, col => prefix + col.id);
        const indices = next.map(col => col.colIndex);
        if (indices.every((index, i) => index === fixed + i)) return;
        const filters = table.columnmanager.getAppliedFilters();
        const move = row => {
            const cells = indices.map(index => row[index]);
            cells.forEach((cell, i) => {
                cell.colIndex = fixed + i;
                row[cell.colIndex] = cell;
            });
        };
        move(current);
        table.getRows().forEach(move);
        // Report View builds live row updates and totals from its own column list.
        if (list) list.columns = table.options.columns = next.map(col => list.columns_map[col.id]);
        table.renderHeader();
        for (const input of table.header.querySelectorAll(".dt-filter")) {
            const index = Number(input.dataset.colIndex);
            input.value = filters[index < fixed ? index : indices[index - fixed]] || "";
        }
        table.rowmanager.showRows(table.bodyRenderer.visibleRowIndices);
        table.setDimensions();
    }

    function dataTableLayout(table, prefs, prefix, list) {
        if (!table.header?.querySelector(".dt-row-header")) return;
        if (table.vectorReorderable) orderReport(table, prefs, list, prefix);
        const fixed = table.options.treeView ? 1 : 0;
        const fields = reportColumns(table);
        const editable = fields.slice(fixed);
        if (table.vectorReorderable) {
            const headers = reportHeaders(table, prefix, editable);
            if (draft) columnTools(headers, prefs, {keepOne: !fixed,
                identity: fixed && fields.length && table.header.querySelector(".dt-cell--header-" + fields[0].colIndex)});
            else for (const [cell, key] of headers) cell.toggleAttribute("data-vector-layout-required", prefs.required.has(key));
        }
        // Apply the same minimum width to headings, filters, totals and virtual rows.
        const editor = draft && table.vectorReorderable ? editable
            .map(col => `.dt-row .dt-cell.dt-cell--col-${col.colIndex}`).join(",") : "";
        const resized = editor !== (table.vectorEditorSelector || "");
        if (resized) {
            if (table.vectorEditorSelector) table.style.removeStyle(table.vectorEditorSelector);
            if (editor) table.style.setStyle(editor, {minWidth: "168px", flexShrink: 0});
            table.vectorEditorSelector = editor;
        }
        const hidden = editor ? [] : editable.filter(col => prefs.hidden.has(prefix + col.id));
        if (hidden.length === fields.length) hidden.shift();
        table.vectorHiddenColumns = new Set(hidden.map(col => col.id));
        const selector = hidden.map(col => `.dt-cell.dt-cell--col-${col.colIndex}`).join(",");
        if (!resized && selector === (table.vectorHiddenSelector || "")) return;
        if (table.vectorHiddenSelector) table.style.removeStyle(table.vectorHiddenSelector);
        if (selector) table.style.setStyle(selector, { display: "none" });
        table.vectorHiddenSelector = selector;
        table.style.refreshStickyColumns();
        table.style.setBodyStyle();
    }

    // The standard print grid and Save As ask the report for its visible fields.
    const reports = frappe.views.QueryReport.prototype;
    const visibleColumns = reports.get_visible_columns;
    reports.get_visible_columns = function () {
        const fields = visibleColumns.call(this);
        const hidden = this.datatable.vectorHiddenColumns;
        return hidden?.size ? fields.filter(col => !hidden.has(col.id)) : fields;
    };

    // Both the editor and the quick menu keep the subject or item link available.
    function columns(head) {
        if (head.matches("thead")) {
            return [...head.querySelectorAll("th[data-column]")].map(cell => [cell, cell.dataset.column]);
        }
        return [...head.querySelectorAll(".list-row-col[data-fieldname]:not(.list-subject, .tag-col)")]
            .filter(col => col.dataset.fieldname && col.dataset.fieldname !== "undefined")
            .map(col => [col, "column:" + col.dataset.fieldname]);
    }

    function addColumnMenus(head) {
        if (!head || !columns(head).length) return;
        for (const cell of head.querySelectorAll("th, .list-row-col[data-fieldname]:not(.tag-col)")) {
            if (cell.querySelector(".vector-column-button") || !cell.textContent.trim()) continue;
            const label = cell.textContent.trim();
            const title = cell.querySelector(".vs-column-title");
            if (title) frappe.vector_tooltip(title, label);
            const button = frappe.vector_column_button(label);
            button.setAttribute("aria-haspopup", "dialog");
            button.setAttribute("aria-expanded", "false");
            button.addEventListener("click", openColumns);
            cell.append(button);
        }
    }

    const list = frappe.views.ListView.prototype;
    const renderHeader = list.render_header;
    list.render_header = function (...args) {
        renderHeader.apply(this, args);
        addColumnMenus(this.$result[0].querySelector(".list-row-head"));
    };

    // Use the existing column chooser for both right-click and the visible menu button.
    document.addEventListener("contextmenu", openColumns);
    function openColumns(event) {
        const button = event.type === "click" && event.currentTarget;
        if (button && columnMenu?.trigger_el === button) return; // Popover toggles its own trigger.
        if (event.defaultPrevented || !page?.contains(event.target)) return;
        const cell = event.target.closest(
            ".list-row-head .list-row-col, .vs-active .vs-results th, .report-wrapper .dt-row-header .dt-cell");
        if (!cell) return;
        const head = cell.closest(".list-row-head, thead");
        const table = !head && frappe.query_report?.datatable;
        if (!head && !table?.header.contains(cell)) return;
        const items = head ? columns(head) : reportHeaders(table);
        if (!items.length) return;
        event.preventDefault();
        columnMenu?.close();

        const title = __("Columns");
        const content = $('<div class="es-menu__group">');
        $('<div class="es-menu__group-label">').text(title).appendTo(content);
        const { hidden, required } = currentLayout();
        let focus;
        function syncReportOptions() {
            if (!table) return;
            const visible = items.map(([header, key]) => draft ? !hidden.has(key) : !!header.offsetWidth);
            const single = visible.filter(Boolean).length === 1;
            content.find("input").each((i, box) => {
                box.checked = visible[i];
                box.disabled = required.has(items[i][1]) || (box.checked && (single || (table.options.treeView && i === 0)));
            });
        }
        for (const [header, key, label = header.textContent.trim()] of items) {
            const box = document.createElement("input");
            box.type = "checkbox";
            box.checked = !hidden.has(key);
            box.disabled = required.has(key);
            if (header === cell && !box.disabled) focus = box;
            const option = $('<label class="es-menu__item">').text(label).prepend(box).appendTo(content);
            if (box.disabled) frappe.vector_tooltip(option[0], __("Make {0} optional before hiding it", [label]));
            box.addEventListener("change", () => {
                const prefs = currentLayout();
                if (box.checked) prefs.hidden.delete(key);
                else prefs.hidden.add(key);
                if (!draft && !persist({ [scope]: prefs })) {
                    box.checked = !box.checked;
                    return;
                }
                render(true);
                syncReportOptions();
            });
        }
        syncReportOptions();

        // Anchor at the pointer so hiding the clicked column doesn't move the open checklist.
        const anchor = button || $("<span>").css({ position: "fixed", left: event.clientX, top: event.clientY })
            .appendTo(document.body);
        columnMenu = new frappe.ui.Popover({
            trigger: anchor, content, align: button ? "end" : "start", css_class: "vector-column-menu",
            on_open({ panel }) {
                panel.setAttribute("aria-label", title);
                (focus && !focus.disabled ? focus : panel.querySelector("input:enabled") || panel).focus();
            },
            on_close() {
                columnMenu.destroy();
                if (!button) anchor.remove();
                columnMenu = null;
            },
        });
        columnMenu.open();
    }

    // Native lists and lookup tables can append new rows in their original order.
    function orderCells(items, prefs) {
        if (items.length < 2 || (!draft && !prefs.order.length && !items[0][0].hasAttribute("data-vector-column-index"))) return;
        const list = items[0][0].parentElement;
        const children = [...list.children];
        for (const [cell] of items) cell.dataset.vectorColumnIndex ??= children.indexOf(cell);
        const initial = [...items].sort(([a], [b]) => a.dataset.vectorColumnIndex - b.dataset.vectorColumnIndex);
        const positions = initial.map(([cell]) => Number(cell.dataset.vectorColumnIndex));
        ordered(initial, prefs, item => item[1]).forEach(([cell], i) => { children[positions[i]] = cell; });
        children.forEach((cell, i) => {
            if (list.children[i] !== cell) list.insertBefore(cell, list.children[i]);
        });
    }

    function lookupLayout(panel, prefs) {
        const prefix = panel.classList.contains("vector-stock") ? "stock:" : "sales:";
        const actions = panel.querySelector(".vs-actions");
        if (actions.querySelector(":scope > button")) {
            decorate(actions, prefix + "actions", __("Actions"), prefs);
        }
        decorate(panel.querySelector(".vs-filters"), prefix + "filters", __("Filters"), prefs);
        const table = panel.querySelector("table");
        const items = columns(table.tHead);
        orderCells(items, prefs);
        columnTools(items, prefs, {identity: table.tHead.querySelector("th:first-child:not([data-column])")});
        for (const row of table.tBodies[0].rows) {
            const cells = [...row.cells].filter(cell => cell.dataset.column).map(cell => [cell, cell.dataset.column]);
            orderCells(cells, prefs);
            for (const [cell, key] of cells) cell.toggleAttribute(hiddenAttr, !draft && prefs.hidden.has(key));
        }
    }

    // Keep native controls, selection, sticky columns and row actions in place.
    function gridLayout(grid, prefs) {
        const prefix = "grid:" + grid.df.fieldname + ":";
        const head = grid.header_row.row[0];
        const mandatory = new Set();
        for (const [df] of grid.visible_columns || []) {
            if (df.reqd || df.mandatory_depends_on) mandatory.add(prefix + df.fieldname);
        }
        for (const row of [grid.header_row, grid.header_search, ...(grid.grid_rows || [])]) {
            const line = row?.row?.[0];
            if (!line) continue;
            const cells = [...line.children].filter(cell => cell.matches(".grid-static-col[data-fieldname]"));
            const items = cells.filter(cell => !cell.classList.contains("sticky-grid-col"))
                .map(cell => [cell, prefix + cell.dataset.fieldname]);
            if (!items.length) continue;
            orderCells(items, prefs);
            if (line === head) columnTools(items, prefs, {mandatory, keepOne: true});
            else for (const [cell, key] of items) {
                cell.toggleAttribute(hiddenAttr, !draft && !mandatory.has(key) && prefs.hidden.has(key));
            }
            // Tab and Shift+Tab use the grid's first/last field, including already mounted inputs.
            const sorted = [...line.children].filter(cell => cell.dataset.fieldname && !cell.hasAttribute(hiddenAttr));
            for (const cell of cells) cell.classList.toggle("grid-data-last", cell === sorted.at(-1));
            if (!row.columns_list.length || (sorted.length === row.columns_list.length &&
                sorted.every((cell, i) => row.columns_list[i]?.[0] === cell))) continue;
            row.columns_list = sorted.map(cell => row.columns[cell.dataset.fieldname]);
            row.columns_list.forEach((column, index) => {
                column.column_index = index;
                column.field?.$input?.attr({"data-col-idx": index, "data-first-input": index === 0 ? 1 : null,
                    "data-last-input": index === sorted.length - 1 ? 1 : null});
            });
        }
    }

    // The first column identifies each record. Keep its link or row heading fixed.
    function detailTableLayout(table, prefs) {
        const header = table.tHead?.rows[0];
        if (!header || header.cells.length < 2 || table.tHead.rows.length !== 1) return;
        const width = header.cells.length;
        const rows = [...table.rows];
        if (rows.some(row => row.cells.length !== width || [...row.cells].some(c => c.rowSpan !== 1 || c.colSpan !== 1))) return;
        const prefix = "table:" + table.dataset.layoutTable + ":" + width + ":";
        for (const row of rows) {
            const items = [...row.cells].slice(1).map(cell =>
                [cell, prefix + (cell.dataset.vectorColumnIndex ?? cell.cellIndex)]);
            orderCells(items, prefs);
            if (row === header) columnTools(items, prefs, {identity: row.cells[0]});
            else for (const [cell, key] of items) cell.toggleAttribute(hiddenAttr, !draft && prefs.hidden.has(key));
        }
    }

    function homeLayout(grid, prefs) {
        const blocks = [...grid.children].map(block => [block, "home:" + block.dataset.homeKey]);
        orderCells(blocks, prefs);
        const visible = blocks.filter(([, key]) => !prefs.hidden.has(key));
        if (!visible.length) {
            prefs.hidden.delete(blocks[0][1]);
            visible.push(blocks[0]);
        }
        for (const [block, key] of blocks) {
            const label = block.classList.contains("vector-buying") ? __("Buying")
                : block.querySelector("h3 a span, h2").textContent;
            let head = block.querySelector(":scope > .vm-heading, :scope > .vm-edit");
            if (draft && !head) {
                head = document.createElement("div");
                head.className = "vm-edit";
                head.textContent = label;
                block.prepend(head);
            }
            const locked = visible.length === 1 && visible[0][0] === block ? __("Keep at least one section visible.") : "";
            decorate(block, key, label, prefs, locked, head);
            if (!draft || blocks.length < 2 || block.dataset.layoutBlock) continue;
            block.dataset.layoutBlock = key;
            addGrip(head, label, true);
        }
        if (draft && blocks.length > 1) arrange(grid, prefs, "block");
    }

    function pageElements(prefs) {
        const [view, name, mode] = frappe.get_route();
        const home = page.querySelector(".vm-home:not([hidden])");
        if (home) homeLayout(home, prefs);
        const lookup = page.querySelector(".vs-active .vector-lookup:not([hidden])");
        if (lookup) return lookupLayout(lookup, prefs);
        if (view === "Form" && page.frm?.doctype === name && page.contains(page.frm?.layout?.wrapper?.[0])) {
            formLayout(page.frm, prefs);
        }
        for (const table of page.querySelectorAll("table[data-layout-table]")) detailTableLayout(table, prefs);
        if (view !== "query-report" && !(view === "List" && mode === "Report")) {
            for (const [index, wrapper] of page.querySelectorAll(".datatable").entries()) {
                const table = wrapper.vectorTable;
                if (!table?.header.querySelector(".dt-row-header")) continue;
                const id = wrapper.closest("[data-fieldname]")?.dataset.fieldname || table.wrapper.id || index;
                dataTableLayout(table, prefs, "datatable:" + id + ":");
            }
        }
        for (const field of page.querySelectorAll(":is(.standard-filter-section, .mobile-id-filter, .page-form) > .frappe-control")) {
            const id = field.dataset.fieldname;
            const label = field.getAttribute("data-original-title") || field.querySelector("[placeholder]")?.placeholder;
            if (!id || !label) continue;
            const required = view === "query-report" && frappe.query_report?.filters?.some(f =>
                f.wrapper === field && (f.df.reqd || f.df.mandatory));
            decorate(field, "filter:" + id, label, prefs, required ? __("Required fields must stay visible") : "", null, required);
        }
        for (const head of page.querySelectorAll(".list-row-head")) {
            const items = columns(head);
            orderCells(items, prefs);
            columnTools(items, prefs, {identity: head.querySelector(".list-subject")});
        }
        for (const row of page.querySelectorAll(".list-row .level-left")) {
            const items = columns(row);
            orderCells(items.filter(([cell]) => cell.parentElement === row), prefs);
            for (const [cell, key] of items) cell.toggleAttribute(hiddenAttr, !draft && prefs.hidden.has(key));
            const mobile = items.filter(([cell]) => cell.parentElement.matches(".mobile-layout"))
                .map(([cell, key]) => [cell.parentElement, key]);
            orderCells(mobile, prefs);
            for (const [wrapper] of mobile) {
                wrapper.classList.toggle("mobile-layout-seperator", !wrapper.previousElementSibling);
            }
        }
        for (const block of page.querySelectorAll(".ce-block[data-id]")) {
            const title = block.querySelector(".widget-title")?.textContent.trim();
            if (title) decorate(block, "widget:" + block.dataset.id, title, prefs, "", block.querySelector(".widget-head"));
        }
        for (const panel of page.querySelectorAll(".vo-tables .vo-panel, .vo-chart[data-chart]")) {
            const id = panel.dataset.chart || panel.id || panel.querySelector(".vo-panel-heading a")?.pathname;
            const title = panel.querySelector("h3, figcaption strong");
            if (id && title) decorate(panel, "overview:" + id, title.textContent.trim(), prefs, "", title);
        }
    }

    const observer = new MutationObserver(changes => {
        if (Sortable.active) return;
        // Apply the saved column layout before freshly fetched rows can paint under the wrong headers.
        if (changes.some(change => change.type === "childList" &&
            change.target.closest(".vs-results tbody, .form-grid, .frappe-list .result"))) render();
        else if (!frame) frame = requestAnimationFrame(() => render());
    });
    function render(restore = false) {
        cancelAnimationFrame(frame);
        frame = null;
        observer.disconnect();
        if (!page?.isConnected || page !== frappe.container.page) return;
        const prefs = currentLayout();
        const report = frappe.query_report;
        const [view, name, mode] = frappe.get_route();
        if (view === "query-report" && report?.report_name === name && report.datatable) {
            dataTableLayout(report.datatable, prefs, "column:");
        } else if (view === "List" && mode === "Report" && page.contains(window.cur_list?.datatable?.wrapper)) {
            dataTableLayout(cur_list.datatable, prefs, "column:", cur_list);
        }
        if (!draft && !prefs.order.length && !prefs.hidden.size && !prefs.required.size) {
            if (restore || page.querySelector("[" + hiddenAttr + "], [data-vector-layout-required], [data-vector-column-index]")) pageElements(prefs);
            return;
        }
        pageElements(prefs);
        // Only forms need attribute changes for dynamic requirements and active tabs.
        observer.observe(page, { childList: true, subtree: true,
            ...(view === "Form" ? { attributeFilter: ["class"] } : {}) });
    }

    function clean() {
        observer.disconnect();
        for (const destroy of sortables.values()) destroy();
        page.querySelectorAll(".vector-layout-tools, .vector-layout-grip").forEach(node => node.remove());
        page.querySelectorAll(".vm-edit").forEach(node => node.remove());
        page.querySelectorAll("[data-layout-block]").forEach(row => delete row.dataset.layoutBlock);
        page.querySelectorAll("[data-layout-section]").forEach(row => delete row.dataset.layoutSection);
        page.querySelectorAll("[data-layout-column]").forEach(cell => delete cell.dataset.layoutColumn);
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
        statusBadge.remove();
        draft = null;
        dock()?.render_entries();
        refreshSidebar();
        // Restore native order even when cancelling the very first edit.
        render(true);
        if (page === frappe.container.page) page.querySelector(".vector-appearance-button")?.focus({ preventScroll: true });
    }
    function persist(changes) {
        try {
            const next = read();
            for (const [key, {hidden, required, order}] of Object.entries(changes)) {
                const personal = [...required].filter(k => !isField(k));
                if (hidden.size || personal.length || order.length) next[key] = { hidden: [...hidden], required: personal, order };
                else delete next[key];
            }
            localStorage.setItem(storageKey, JSON.stringify(next));
            return true;
        } catch (_) {
            frappe.ui.toast({ message: __("Could not save the layout in this browser."), type: "error" });
            return false;
        }
    }
    async function save() {
        if (saving) return;
        const changes = draft;
        const fields = [...draft[scope].required].filter(isField).map(key => key.slice(6)).sort();
        const changed = editableFields && JSON.stringify(fields) !== JSON.stringify(originalFields);
        if (changed) {
            const doctype = page.frm.doctype;
            saving = true;
            toolbar.inert = true;
            try {
                rules[doctype] = await frappe.xcall("warehouse_core.field_rules.save",
                    { doctype, previous: originalFields, fields });
            } catch (_) {
                // Frappe displays the server error. Leave the draft open for correction.
                return;
            } finally {
                saving = false;
                if (changes === draft) toolbar.inert = false;
            }
            if (changes !== draft) return;
            originalFields = rules[doctype];
            frappe.ui.toast({ message: __("Field requirements saved for everyone."), type: "success" });
        }
        if (!persist(changes)) return;
        finish();
        if (!changed) frappe.ui.toast({ message: __("Layout saved in this browser."), type: "success" });
    }
    function reset() {
        clean();
        for (const key of Object.keys(draft)) draft[key] = layoutOptions(null, key);
        if (editableFields) originalFields = rules[page.frm.doctype] || [];
        dock()?.render_entries();
        refreshSidebar();
        render();
    }
    function activate() {
        columnMenu?.close();
        if (draft) finish();
        page = frappe.container?.page;
        if (!page) return;
        const route = frappe.get_route();
        const key = route.slice(0, route[0] === "List" ? 3 : 2);
        if (key[2] === "Report" && route[3]) key.push(route[3]);
        if (key[0] === "Workspaces" && new URLSearchParams(location.search).get("reports") !== "1") {
            if (key[1] === "Stock") key.push("on-hand");
            if (key[1] === "Selling") key.push("orders");
        }
        scope = JSON.stringify(key);
        render();
    }
    frappe.vector_layout = {
        addColumnMenus,
        editingSidebar(owner) {
            return !!draft?.[sidebarKey(owner)];
        },
        sidebarRows(module, rows) {
            return sidebarRows(rows, preferences("sidebar:" + module));
        },
        available() {
            const owner = dock();
            const current = frappe.container?.page;
            return frappe.get_route()?.[0] !== "desktop" && current?.querySelector(".page-head .standard-items-section") &&
                (current.querySelector(".vm-home:not([hidden]), .std-form-layout, .ce-block .widget, .page-form > .frappe-control, .list-row-head, .dt-row-header, table[data-layout-table], .vo-panel, .vs-active .vector-lookup:not([hidden])") ||
                    frappe.app.sidebar?.$items_container?.find("a.item-anchor[href]").length ||
                    (owner?.enabled && owner.sidebar.collect_dock_entries(owner.app).length > 1));
        },
        async edit() {
            if (saving) return;
            activate();
            editableFields = null;
            if (frappe.get_route()[0] === "Form" && page.frm && frappe.user.has_role("System Manager")) {
                const current = page;
                const doctype = page.frm.doctype;
                const names = await frappe.xcall("warehouse_core.field_rules.options", { doctype });
                if (current !== page || page !== frappe.container.page || draft) return;
                editableFields = new Set(names);
                originalFields = rules[doctype] || [];
            }
            const owner = dock();
            draft = { [scope]: preferences(scope) };
            if (owner?.enabled) draft[dockKey(owner)] = preferences(dockKey(owner));
            const navigation = frappe.app.sidebar;
            if (navigation?.current_module) draft[sidebarKey(navigation)] = preferences(sidebarKey(navigation));
            toolbar = document.createElement("div");
            toolbar.className = "vector-layout-toolbar";
            toolbar.setAttribute("role", "group");
            toolbar.setAttribute("aria-label", __("Edit page layout"));
            statusBadge = frappe.ui.badge({
                label: __("Editing page layout"), theme: "blue",
                css_class: "vector-layout-status", attrs: { role: "status" },
            }).appendTo(page.querySelector(".page-head .title-area"));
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
            refreshSidebar();
            render();
            requestAnimationFrame(() => toolbar.querySelector("button")?.focus({ preventScroll: true }));
        },
    };
    $(document).on("app_ready.vectorLayout", () => {
        frappe.realtime.on("vector_field_rules", ({ doctype, fields }) => {
            rules[doctype] = fields;
            if (!draft && page?.frm?.doctype === doctype) render(true);
        });
    });
    $(document).on("app_ready.vectorLayout page-change.vectorLayout", activate);
    if (dock()?.$items) dock().render_entries();
    if (frappe.container?.page) activate();
})();
