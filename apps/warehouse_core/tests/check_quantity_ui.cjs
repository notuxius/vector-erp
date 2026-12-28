// Exercise a real report, editable quantity controls and the formatter used by grids.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort, adminLogin } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const page = await browser.newPage({viewport: {width: 1600, height: 900}});
        assert.equal((await page.request.post(base + "/api/method/login", {form: adminLogin})).status(), 200);
        const stock = base + "/desk/stock";
        await page.goto(stock);
        await page.locator(".vector-stock .vs-actions button").last().waitFor();
        const original = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        const language = lang => page.evaluate(code => frappe.db.set_value("User", "Administrator", "language", code), lang);
        try {
            for (const [lang, label] of [["uk", "До відправлення"], ["ru", "До отправки"], ["en", "Qty to Dispatch"]]) {
                await language(lang);
                await page.goto(stock);
                await page.locator(".vector-stock .vs-actions button").last().click();
                await page.locator("button[data-packing-order]").first().waitFor();
                const report = await page.evaluate(() => {
                    const column = frappe.query_report.datatable.datamanager.columns.find(c => c.id === "qty");
                    return [frappe.boot.lang, frappe.query_report.report_name, column.name,
                        document.querySelector(".dt-scrollable .dt-row .dt-cell--col-" + column.colIndex).innerText.trim(),
                        frappe.query_report.data[0].qty];
                });
                const [locale, name, heading, text, qty] = report;
                assert.equal(typeof qty, "number");
                assert.deepEqual([locale, name, heading, text], [lang, "Daily Dispatch List", label, String(qty)]);
                const results = await page.evaluate(async () => {
                    const parent = $("<div>").appendTo(document.body);
                    const df = {fieldname: "qty", fieldtype: "Float"};
                    const field = frappe.ui.form.make_control({parent, df, render_input: true});
                    const inputs = [];
                    for (const value of [10, 2.5, 0.125, 0, -1000.01]) {
                        await field.set_value(value);
                        inputs.push([field.$input.val(), field.get_value()]);
                    }
                    parent.remove();
                    const display = (fieldname, value, precision) => frappe.format(value,
                        {...df, fieldname, precision}, {always_show_decimals: true, inline: true});
                    return {inputs, grid: [display("actual_qty", 1000), display("reserved_stock", 2.5),
                        display("quantity_0", 0.01234, 6), display("conversion_factor", 2.5),
                        display("mr_qty_allowance", 5), frappe.vector_format_qty(1000.5, "#.###,##", 3)]};
                });
                assert.deepEqual(results, {
                    inputs: [["10", 10], ["2.5", 2.5], ["0.125", 0.125], ["0", 0], ["-1,000.01", -1000.01]],
                    grid: ["1,000", "2.5", "0.01234", "2.500", "5.000", "1.000,5"],
                });
            }
        } finally {
            await language(original);
        }
        console.log("PASS: quantity display, report navigation and unchanged numeric inputs in UK/RU/EN.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
