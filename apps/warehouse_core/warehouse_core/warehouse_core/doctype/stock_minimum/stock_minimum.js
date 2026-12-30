// Mirror the automatic target while editing the standalone form. Validation recalculates it on save.
function updateRecommendedStock(frm) {
    if (!frm.doc.manual_target) return frm.set_value("recommended_qty", flt(2 * frm.doc.minimum_qty, 9));
}

frappe.ui.form.on("Stock Minimum", {
    minimum_qty: updateRecommendedStock,
    manual_target: updateRecommendedStock,
});
