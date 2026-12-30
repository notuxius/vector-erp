(() => {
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
