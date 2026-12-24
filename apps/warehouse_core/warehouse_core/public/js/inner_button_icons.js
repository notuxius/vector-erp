(() => {
    const dropdownIcons = new WeakMap();

    function registerIcon(dropdown, key, icon) {
        if (!dropdownIcons.has(dropdown)) {
            const icons = new Map();
            const options = dropdown.options;
            const decorate = (rows, prefix = "") => {
                for (const row of rows) {
                    if (row.options) decorate(row.options, prefix);
                    else if (row.submenu) decorate(row.submenu, row.label + " > ");
                    else if (icons.has(prefix + row.label)) row.icon = icons.get(prefix + row.label);
                }
                return rows;
            };
            dropdown.set_options(() => decorate(options()));
            dropdownIcons.set(dropdown, icons);
        }
        dropdownIcons.get(dropdown).set(key, icon);
    }

    // Frappe mirrors toolbar actions into its page menu at smaller widths.
    frappe.vector_add_inner_button = (owner, label, icon, action, group) => {
        const page = owner.page || owner;
        const button = owner.add_custom_button
            ? owner.add_custom_button(label, action, group)
            : page.add_inner_button(label, action, group);
        return frappe.vector_dress_inner_button(page, button, label, icon, group);
    };

    frappe.vector_dress_inner_button = (page, button, label, icon, group) => {
        registerIcon(page.menu_dropdown, group ? `${group} > ${label}` : label, icon);
        if (group) {
            registerIcon(page.get_inner_group_button(group).data("es_dropdown"), label, icon);
        } else {
            frappe.ui.button.dress(button, {label: __(label), icon});
        }
        return button;
    };
})();
