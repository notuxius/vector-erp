frappe.ui.form.on("Request for Quotation", {
    refresh(frm) {
        frm.set_df_property("html_llwp", "options",
            __("Submitting queues a separate email for each supplier marked for email. Suppliers can reply by email without a portal account."));
    },
    onload(frm) {
        if (!frm.is_new() || frm.doc.email_template || frm.doc.amended_from) return;
        if (frm.doc.subject === "Request for Quotation") frm.doc.subject = __("Request for Quotation");
        if (frm.doc.message_for_supplier === "Please supply the specified items at the best possible rates") {
            frm.doc.message_for_supplier = __("Please reply with your prices, delivery dates and payment terms for the attached items.");
            frm.doc.send_document_print = 1;
        }
    },
});
