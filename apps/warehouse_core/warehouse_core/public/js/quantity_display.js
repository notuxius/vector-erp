// Keep Frappe's rounding, grouping and input parsing. Units belong to displayed values only.
(() => {
    function trim(text, format) {
        const separator = get_number_format_info(format).decimal_str;
        if (!separator || !text.includes(separator)) return text;
        const [whole, fraction] = text.split(separator);
        const digits = fraction.replace(/0+$/, "");
        return digits ? whole + separator + digits : whole;
    }

    // Used by quantity-only dialogs and templates without DocField metadata.
    frappe.vector_format_qty = (value, format, precision) =>
        trim(format_number(value, format, precision), format);

    frappe.vector_quantity_html = (value, uom, format = String) => {
        if (value == null || value === "") return "—";
        const label = format(value) + (uom ? "\u00a0" + __(uom) : "");
        return `<span class="vector-quantity">${frappe.utils.escape_html(label)}</span>`;
    };

    const formatters = frappe.form?.formatters;
    if (!formatters || !frappe.boot?.vector_quantity_pattern) return;
    const pattern = new RegExp(frappe.boot.vector_quantity_pattern, "i");
    const isQuantity = df => df?.fieldtype === "Float" && !df.options &&
        (df.vector_quantity || df.convertible === "qty" || pattern.test(df.fieldname || ""));

    // A list normally fetches visible fields only. Include the unit in the same query.
    const list = frappe.views.ListView.prototype;
    const getFields = list.get_fields;
    list.get_fields = function () {
        const fields = getFields.call(this);
        if (this.view !== "List" || !this.fields.some(([name]) => isQuantity(frappe.meta.get_docfield(this.doctype, name)))) {
            return fields;
        }
        if (this.doctype === "Stock Minimum" && frappe.model.can_read("Item")) {
            fields.push("item_code.stock_uom as stock_uom");
        }
        for (const name of ["uom", "stock_uom"]) {
            const df = frappe.meta.get_docfield(this.doctype, name);
            if (!df || df.is_virtual || df.permlevel || df.options !== "UOM") continue;
            const field = frappe.model.get_full_column_name(name, this.doctype);
            if (!fields.includes(field)) fields.push(field);
        }
        return fields;
    };

    // Frappe borrows the first row for formatting totals, even for mixed units.
    const columnTotal = frappe.utils.report_column_total;
    frappe.utils.report_column_total = function (values, cell, type) {
        if (cell.isTotalRow && isQuantity(cell.column)) {
            cell.column = {...cell.column, isTotalRow: true};
        }
        return columnTotal.call(this, values, cell, type);
    };

    // An order can use cases while availability, transfers and picks count pieces.
    const stockFields = new Set([
        "actual_qty", "actual_batch_qty", "projected_qty", "reserved_qty", "transfer_qty", "transferred_qty",
        "picked_qty", "ordered_qty", "planned_qty", "bin_qty", "bal_qty", "reorder_qty", "min_order_qty",
        "work_order_qty", "production_plan_qty",
    ]);
    function quantityUnit(df, row) {
        if (!row || df.isTotalRow || row.is_total_row) return;
        const name = df.fieldname || "";
        if (name === "alt_uom_bal_qty") return row.alt_uom;
        if (name.endsWith("_alt") && df.convertible === "qty") return frappe.query_report?.get_filter_value("include_uom");
        const stock = name.includes("stock") || stockFields.has(name)
            || (name === "received_qty" && row.doctype === "Material Request Item")
            || (name === "delivered_qty" && row.doctype === "Pick List Item");
        const unit = stock ? row.stock_uom : row.uom;
        if (unit || Number(row.conversion_factor || 1) !== 1) return unit;
        return row.uom || row.stock_uom;
    }

    const formatFloat = formatters.Float;
    formatters.Float = function (value, df, options, doc) {
        if (value == null || !isQuantity(df)) return formatFloat.apply(this, arguments);
        const text = trim(formatFloat.call(this, value, df, {...options, inline: true}, doc));
        const unit = !options?.only_value && !options?.for_print && quantityUnit(df, doc);
        return formatters._right(unit && text ? frappe.vector_quantity_html(text, unit) : text, options);
    };

    const control = frappe.ui.form.ControlFloat.prototype;
    const formatInput = control.format_for_input;
    control.format_for_input = function (value) {
        const text = formatInput.call(this, value);
        return isQuantity(this.df) ? trim(text, this.get_number_format()) : text;
    };
})();
