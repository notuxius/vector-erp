frappe.listview_settings["Knowledge Article"] = {
    add_fields: ["status"],
    get_indicator(doc) {
        const states = {Draft: [__("Чернетка"), "gray"], Review: [__("На перевірці"), "orange"],
            Published: [__("Опубліковано"), "green"], Archived: [__("В архіві"), "gray"]};
        const state = states[doc.status] || states.Draft;
        return [...state, `status,=,${doc.status}`];
    }
};
