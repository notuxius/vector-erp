(() => {
    // Desk checks write access even for empty fields in Quick Entry and the full form.
    // Only the unsaved item gets a writable copy of the level-zero permissions.
    const getPerm = frappe.perm.get_perm;
    frappe.perm.get_perm = function (doctype, doc) {
        const rows = getPerm.apply(this, arguments);
        if (doctype !== "Item" || !doc?.__islocal || !rows[0]?.create || rows[0].write) return rows;
        return [{ ...rows[0], write: 1 }, ...rows.slice(1)];
    };

    function refresh(frm) {
        const rules = frappe.boot.vector_posting;
        if (!rules || frm.doc.docstatus === 2) return;
        const adjustment = frm.doctype === "Stock Reconciliation" || frm.doc.purpose === "Material Issue";
        const production = rules.production_purposes.includes(frm.doc.purpose);
        const allowed = adjustment ? rules.accounting : production ? rules.production : rules.warehouse;
        if (allowed) return;

        // Work on a copy. The next entry in the same form can have a different purpose.
        frm.perm = frm.perm.map((row) => ({ ...row, submit: 0, cancel: 0 }));
        frm.toolbar.set_primary_action();
        const notice = adjustment
            ? __("Only an accountant can submit or cancel write-offs and inventory adjustments.")
            : production
              ? __("Only production staff can submit or cancel this operation.")
              : __("Your role cannot submit or cancel this document.");
        frm.set_intro(notice, "blue");
    }

    for (const doctype of ["Stock Entry", "Stock Reconciliation"]) {
        frappe.ui.form.on(doctype, { refresh });
    }
})();
