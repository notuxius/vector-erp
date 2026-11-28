frappe.ui.form.on("Machine Assembly Installation", {
    setup(frm) {
        for (const field of ["machine_serial", "assembly_serial"]) {
            frm.set_query(field, () => ({
                query: "warehouse_core.assemblies.serial_query",
                filters: {company: frm.doc.company, kind: field === "machine_serial" ? "machine" : "assembly"},
            }));
        }
    },
    refresh(frm) {
        if (frm.is_new() && !frm.doc.installed_at) frm.set_value("installed_at", frappe.datetime.now_datetime());
        if (frm.doc.docstatus === 1 && !frm.doc.removed_at && frm.perm[0]?.write) {
            frappe.vector_add_inner_button(frm, __("Зняти вузол"), "package-minus", () => {
                const dialog = frappe.prompt([{fieldname: "reason", label: __("Причина зняття"), fieldtype: "Small Text", reqd: 1}],
                    async ({reason}) => {
                        await frappe.call({
                            method: "warehouse_core.warehouse_core.doctype.machine_assembly_installation.machine_assembly_installation.remove_assembly",
                            args: {name: frm.doc.name, reason}, freeze: true,
                        });
                        await frm.reload_doc();
                    }, __("Зняття вузла"), __("Зафіксувати зняття"));
                dialog.get_primary_btn().find(".es-button__label")
                    .before(frappe.utils.icon("package-minus", "sm", "", "", "", true));
            });
        }
        frm.set_intro(__("Запис пов’язує серійні номери. Витрату комплектуючих і випуск верстата оформлюйте складськими документами."), "blue");
    },
});
