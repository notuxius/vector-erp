// DataTable's built-in auto-fit measures one unformatted string in the document font.
(() => {
    function fitColumn(table, header) {
        const index = Number(header.dataset.colIndex);
        const column = table.getColumn(index);
        // Include rows outside the virtual viewport. Measure repeated formatted values only once.
        const cells = new Set();
        for (const row of table.getRows()) cells.add(table.cellmanager.getCellContent(row[index]));

        // Use the table's typography and box model without its per-instance fixed widths.
        const probe = document.createElement("div");
        probe.className = "datatable";
        probe.style.cssText = "position:absolute; visibility:hidden; width:max-content; height:0; overflow:hidden";
        probe.innerHTML = `<div class="dt-header"><div class="dt-cell--header">${table.cellmanager.getCellContent(column)}</div></div>
            <div class="dt-scrollable" style="overflow:hidden">${[...cells].join("")}</div>`;
        // The layout editor can add a drag handle before the label.
        const label = header.querySelector(".dt-cell__content");
        probe.querySelector(".dt-cell__content").style.paddingInlineStart = getComputedStyle(label).paddingInlineStart;
        const total = table.footer.querySelector(`.dt-cell--col-${index}`);
        if (total) {
            const row = total.parentElement.cloneNode(false);
            row.append(total.cloneNode(true));
            probe.append(row);
        }
        table.wrapper.append(probe);
        const width = Math.max(table.options.minimumColumnWidth, Math.ceil(probe.getBoundingClientRect().width));
        probe.remove();

        table.datamanager.updateColumn(index, {width});
        table.resizedColumnWidths.set(column.id, width);
        table.columnmanager.setColumnHeaderWidth(index);
        table.columnmanager.setColumnWidth(index);
        table.style.refreshStickyColumns();
        table.style.setBodyStyle();

        const body = table.bodyScrollable;
        const overflow = header.getBoundingClientRect().right - body.getBoundingClientRect().left - body.clientWidth;
        if (overflow > 0 && width < body.clientWidth) body.scrollLeft += Math.ceil(overflow);
    }

    function fillTable(table) {
        const {header, footer, bodyScrollable, style} = table;
        table.datatableWrapper.classList.add("vector-table");
        // A vertical scrollbar reduces the space available to rows, including the filter row.
        const observer = new ResizeObserver(([entry]) => {
            header.style.width = footer.style.width = entry.contentRect.width + "px";
        });
        observer.observe(bodyScrollable);
        table.on("onDestroy", () => observer.disconnect());

        let previous = "";
        let active;
        header.addEventListener("mousedown", event => {
            if (!event.target.matches(".dt-cell__resize-handle")) return;
            active = Number(event.target.closest(".dt-cell").dataset.colIndex);
        });
        const setBodyStyle = style.setBodyStyle.bind(style);
        style.setBodyStyle = () => {
            // Let untouched columns share spare space. Keep the last resize exact even after fitting every column.
            const columns = table.datamanager.getColumns(true).filter(c =>
                c.resizable && !c.sticky && !table.vectorHiddenColumns?.has(c.id));
            let flexible = columns.filter(c => !table.resizedColumnWidths.has(c.id));
            if (!flexible.length) flexible = columns.filter(c => c.colIndex !== active);
            const selector = (flexible.length ? flexible : columns)
                .map(c => ".dt-row > .dt-cell--col-" + c.colIndex).join(",");
            if (selector !== previous) {
                if (previous) style.removeStyle(previous);
                if (selector) style.setStyle(selector, {flexGrow: 1});
                previous = selector;
            }
            setBodyStyle();
            // Keep the measured height for short tables over Desk's fixed mobile height.
            if (bodyScrollable.style.height) {
                bodyScrollable.style.setProperty("height", bodyScrollable.style.height, "important");
            }
        };
    }

    // Use the same icon button in report, list and workspace headers.
    frappe.vector_column_button = label => {
        const name = __("Column menu for {0}", [label]);
        return frappe.ui.button({icon: "ellipsis", variant: "ghost", css_class: "vector-column-button",
            attrs: {"aria-label": name, "data-vector-tooltip": name}})[0];
    };

    function columnMenus(table) {
        const manager = table.columnmanager;
        const icons = {
            [__("Sort Ascending")]: "arrow-up", [__("Sort Descending")]: "arrow-down",
            [__("Reset sorting")]: "rotate-ccw", [__("Remove column")]: "minus",
            [__("Add Column")]: "plus", [__("Save Sorting")]: "save",
            [__("Freeze column")]: "pin", [__("Unfreeze column")]: "pin-off",
        };

        // Keep DataTable's actions and per-column visibility, including Report View's extra actions.
        function options(column) {
            manager.updateStickyDropdownItems(column);
            return table.options.headerDropdown.flatMap((item, i) => {
                if (manager.$dropdownList.children[i]?.classList.contains("dt-hidden")) return [];
                const label = item.stickyAction === "stick" ? __("Freeze column")
                    : item.stickyAction === "unstick" ? __("Unfreeze column") : __(item.label);
                return [{label, icon: item.icon || icons[label], onclick: () => item.action?.call(table, column)}];
            });
        }

        // Sort, freeze and refresh all replace the header nodes. Leave cells without a menu alone.
        const refresh = manager.refreshHeader;
        manager.getDropdownHTML = () => '<div class="dt-dropdown"></div>';
        manager.refreshHeader = function () {
            refresh.call(this);
            for (const slot of table.header.querySelectorAll(".dt-dropdown")) {
                const cell = slot.closest(".dt-cell--header");
                const column = table.getColumn(Number(cell.dataset.colIndex));
                const button = frappe.vector_column_button(column.name || cell.textContent.trim());
                slot.append(button);
                // DataTable binds Enter and the arrow keys to editing and navigating body cells.
                button.addEventListener("keydown", event => event.stopPropagation());
                new frappe.ui.Dropdown({trigger: button, align: "end", options: () => options(column)});
            }
            for (const input of table.header.querySelectorAll(".dt-filter[data-name]:enabled")) {
                const label = __("Filter by {0}", [input.dataset.name]);
                input.setAttribute("aria-label", label);
                frappe.vector_tooltip(input, label);
            }
        };
    }

    // Desk and Reports bundle separate DataTable constructors.
    for (const Table of new Set([window.DataTable, frappe.DataTable])) {
        if (!Table) continue;
        const initialize = Table.prototype.initializeComponents;
        Table.prototype.initializeComponents = function (...args) {
            // Only the layout editor owns column dragging, even after a header redraw.
            this.vectorReorderable = !this.options.disableReorderColumn;
            this.options.disableReorderColumn = true;
            initialize.apply(this, args);
            columnMenus(this);
            if (this.vectorReorderable) this.datatableWrapper.vectorTable = this;
            if (this.options.layout === "fixed") fillTable(this);
            this.header.addEventListener("dblclick", event => {
                if (!event.target.matches(".dt-cell__resize-handle")) return;
                event.stopPropagation();
                fitColumn(this, event.target.closest(".dt-cell"));
            }, true);
        };
    }
})();
