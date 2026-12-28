// Keep Frappe's rounding, grouping and input parsing. Only remove padding after formatting.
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

    const formatters = frappe.form?.formatters;
    if (!formatters || !frappe.boot?.vector_quantity_pattern) return;
    const pattern = new RegExp(frappe.boot.vector_quantity_pattern, "i");
    const isQuantity = df => df.fieldtype === "Float" && !df.options &&
        (df.vector_quantity || df.convertible === "qty" || pattern.test(df.fieldname || ""));

    const formatFloat = formatters.Float;
    formatters.Float = function (value, df, options, doc) {
        if (value == null || !isQuantity(df)) return formatFloat.apply(this, arguments);
        const text = formatFloat.call(this, value, df, {...options, inline: true}, doc);
        return formatters._right(trim(text), options);
    };

    const control = frappe.ui.form.ControlFloat.prototype;
    const formatInput = control.format_for_input;
    control.format_for_input = function (value) {
        const text = formatInput.call(this, value);
        return isQuantity(this.df) ? trim(text, this.get_number_format()) : text;
    };
})();
