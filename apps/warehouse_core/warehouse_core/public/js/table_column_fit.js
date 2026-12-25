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
