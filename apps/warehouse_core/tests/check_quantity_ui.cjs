// Exercise a real report, editable quantity controls and the formatter used by grids.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort, adminLogin, setDeskLanguage } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const page = await browser.newPage({viewport: {width: 1600, height: 900}});
        assert.equal((await page.request.post(base + "/api/method/login", {form: adminLogin})).status(), 200);
        const stock = base + "/desk/stock";
        await page.goto(stock);
        await page.locator(".vector-stock .vs-actions button").last().waitFor();
        try {
            for (const [lang, label] of [["uk", "До відправлення"], ["ru", "К отправке"], ["en", "Qty to Dispatch"]]) {
                await setDeskLanguage(page, lang);
                await page.goto(stock);
                const amounts = page.locator(".vector-stock tbody tr").first().locator(".vector-quantity");
                await amounts.first().waitFor();
                assert.equal(await amounts.count(), 3);
                const units = (await amounts.allTextContents()).map(text => text.split("\u00a0").at(-1));
                assert.equal(new Set(units).size, 1);
                assert(units[0]);
                await page.locator(".vector-stock .vs-actions button").last().click();
                await page.locator("button[data-packing-order]").first().waitFor();
                const report = await page.evaluate(() => {
                    const column = frappe.query_report.datatable.datamanager.columns.find(c => c.id === "qty");
                    return [frappe.boot.lang, frappe.query_report.report_name, column.name,
                        document.querySelector(".dt-scrollable .dt-row .dt-cell--col-" + column.colIndex).innerText.trim(),
                        frappe.query_report.data[0].qty, frappe.query_report.data[0].uom];
                });
                const [locale, name, heading, text, qty, uom] = report;
                assert.equal(typeof qty, "number");
                assert.deepEqual([locale, name, heading, text], [lang, "Daily Dispatch List", label, qty + "\u00a0" + uom]);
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
                    const row = {uom: "Case <12>", stock_uom: "Unit & part", conversion_factor: 12};
                    const cell = {isTotalRow: 1, column: df};
                    const total = frappe.utils.report_column_total([2, 3], cell);
                    const rendered = column => $("<div>").html(frappe.format(total, column, null, row)).text();
                    const display = (fieldname, value, precision) => frappe.format(value,
                        {...df, fieldname, precision}, {always_show_decimals: true, inline: true});
                    return {inputs, units: [rendered(df), rendered({...df, fieldname: "stock_qty"}),
                        rendered({...df, fieldname: "picked_qty"}), rendered({...df, fieldname: "delivered_qty"}),
                        rendered(cell.column), frappe.vector_quantity_html(null, row.uom)],
                        grid: [display("actual_qty", 1000), display("reserved_stock", 2.5),
                        display("quantity_0", 0.01234, 6), display("conversion_factor", 2.5),
                        display("mr_qty_allowance", 5), frappe.vector_format_qty(1000.5, "#.###,##", 3)]};
                });
                assert.deepEqual(results, {
                    units: ["5\u00a0Case <12>", "5\u00a0Unit & part", "5\u00a0Unit & part", "5\u00a0Case <12>", "5", "—"],
                    inputs: [["10", 10], ["2.5", 2.5], ["0.125", 0.125], ["0", 0], ["-1,000.01", -1000.01]],
                    grid: ["1,000", "2.5", "0.01234", "2.500", "5.000", "1.000,5"],
                });
                await page.goto(base + "/desk/buying");
                await page.locator('.vector-buying .vs-actions button').first().click();
                const minimum = page.locator('.list-row [data-fieldname="minimum_qty"] .vector-quantity').first();
                await minimum.waitFor();
                const stockUnit = await page.evaluate(() => __(cur_list.data[0].stock_uom));
                assert(stockUnit && (await minimum.innerText()).endsWith("\u00a0" + stockUnit));
            }
        } finally {
            await setDeskLanguage(page);
        }
        console.log("PASS: quantity display, report navigation and unchanged numeric inputs in UK/RU/EN.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
