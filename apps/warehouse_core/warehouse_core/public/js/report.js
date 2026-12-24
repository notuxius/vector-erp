// Frappe creates these actions according to report type and write permissions.
frappe.ui.form.on("Report", {
    refresh(frm) {
        for (const [label, icon] of [
            [__("Show Report"), "file-chart-column"],
            [__("Set Print Defaults"), "file-cog"],
            [__("Enable Report"), "toggle-right"],
            [__("Disable Report"), "toggle-left"],
        ]) {
            const button = frm.custom_buttons[label];
            if (button) frappe.vector_dress_inner_button(frm.page, button, label, icon);
        }

        // Only the read-only caption is localized. Keep the original text in the document.
        const field = frm.fields_dict.description;
        if (frm.doc.is_standard === "Yes" && frm.doc.description && !field.can_write()) {
            field.$wrapper.find(".control-value").text(__(frm.doc.description));
        }
    },
});

$(document).on("frappe.ui.Dialog:shown", () => {
    const dialog = window.cur_dialog;
    if (dialog?.title === __("Set Print Defaults") && dialog.fields_dict.print_format) {
        frappe.ui.button.dress(dialog.get_primary_btn(), {label: __("Save"), icon: "save"});
    }
});
