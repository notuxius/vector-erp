frappe.vector_order_profitability_actions = (frm, sales_order) => {
    if (!frappe.boot.module_sidebars.Accounts || !frappe.user.has_role("Accounts Manager")) return;
    const title = __("Order Profitability");
    frappe.vector_add_inner_button(frm, title, "chart-no-axes-combined", async () => {
        const {message: data} = await frappe.call({method: "warehouse_core.order_profitability.summarize",
            type: "GET", args: {sales_order}, freeze: true});
        const escape = frappe.utils.escape_html;
        if (data.issue) {
            frappe.msgprint({title, message: escape(data.issue), indicator: "orange"});
            return;
        }
        const money = value => escape(format_currency(value, data.currency));
        const rows = [
            [__("Net Invoiced Revenue"), data.revenue],
            [__("Cost of Goods Sold"), data.cogs],
            [__("Gross Profit"), data.gross_profit],
            [__("Recorded Direct Costs"), data.direct_cost],
            ...Object.entries(data.costs).map(([key, value]) => [__(key), value]),
            [__("Contribution After Recorded Costs"), data.contribution],
        ];
        const percentage = data.contribution_percent === null ? "" :
            `<p>${escape(__("Contribution Margin"))}: ${escape(String(data.contribution_percent))}%</p>`;
        frappe.msgprint({title, wide: true, message: `
            <dl>${rows.map(([label, amount]) => `<dt>${escape(label)}</dt><dd>${money(amount)}</dd>`).join("")}</dl>
            ${percentage}<p>${escape(__("Direct costs are included when submitted for this order."))}</p>
        `});
    });
    frappe.vector_add_inner_button(frm, __("Order Direct Costs"), "receipt", () => {
        frappe.set_route("List", "Order Direct Cost", {sales_order});
    });
};
