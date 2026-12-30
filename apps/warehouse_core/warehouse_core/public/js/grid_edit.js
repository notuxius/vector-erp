// Finish single-line grid edits before Desk handles row and dialog shortcuts.
(() => {
    const types = new Set(["Data", "Int", "Long Int", "Float", "Currency", "Percent"]);
    const plain = event => !event.defaultPrevented && !event.isComposing &&
        !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;

    document.addEventListener("keydown", event => {
        if ((event.key !== "Enter" && event.key !== "Escape") || !plain(event)) return;
        const row = frappe.ui.form.editable_row;
        const input = event.target;
        if (!row || !input.matches?.("input[data-col-idx]:enabled:not([readonly])")) return;
        const column = row.columns[input.dataset.fieldname];
        const field = column?.field;
        if (field?.$input?.[0] !== input || !types.has(field.df.fieldtype) || field.autocomplete_open) return;

        event.preventDefault();
        event.stopPropagation();
        const previous = field.get_model_value();
        // Blur runs the same validation and recalculation as clicking outside the row.
        if (event.key === "Escape") field.set_input(previous);
        input.blur();
        row.toggle_editable_row(false);
        if (event.key !== "Enter") return;

        // Only the just-committed cell owns Escape, and only until focus leaves it.
        const cell = column[0];
        cell.tabIndex = -1;
        cell.focus({preventScroll: true});
        if (document.activeElement !== cell) {
            cell.removeAttribute("tabindex");
            return;
        }
        const undo = key => {
            if (key.key !== "Escape" || !plain(key)) return;
            key.preventDefault();
            key.stopPropagation();
            cell.blur();
            field.set_value(previous);
        };
        cell.addEventListener("keydown", undo);
        cell.addEventListener("blur", () => {
            cell.removeEventListener("keydown", undo);
            cell.removeAttribute("tabindex");
        }, {once: true});
    }, true);
})();
