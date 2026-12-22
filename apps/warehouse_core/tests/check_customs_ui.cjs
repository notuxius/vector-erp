// Keep the shipment unsaved. Persisted records and permissions are covered by verify_customs.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {resolve} = require("node:path");
const {chromium} = require("playwright");
const env = readFileSync(resolve(__dirname, "../../../.env"), "utf8");
const base = "http://localhost:" + (env.match(/^HTTP_PORT=(.*)$/m)?.[1].trim() || 8080);

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1440, height: 900}});
        const login = await context.request.post(base + "/api/method/login", {
            form: {usr: "Administrator", pwd: env.match(/^ADMIN_PASSWORD=(.*)$/m)[1].trim()},
        });
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(18000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        const language = lang => page.evaluate(value =>
            frappe.db.set_value("User", "Administrator", "language", value), lang);
        await page.goto(base + "/desk/buying/customs-shipment");
        await page.waitForFunction(() => window.frappe?.db?.set_value);
        const original = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        try {
            for (const lang of ["uk", "en"]) {
                const uk = lang === "uk";
                await language(lang);
                await page.goto(base + "/desk/buying/customs-shipment");
                await page.waitForFunction(() => window.cur_list?.doctype === "Customs Shipment");
                assert.equal(await page.locator("html").getAttribute("lang"), lang);
                const sidebar = page.locator(".body-sidebar");
                await sidebar.getByText(uk ? "Митниця" : "Customs", {exact: true}).first().waitFor({state: "attached"});
                await sidebar.getByText(uk ? "Імпортні поставки" : "Customs shipments", {exact: true})
                    .first().waitFor({state: "attached"});
                await page.getByRole("button", {name: uk ? "Нова імпортна поставка" : "New customs shipment", exact: true})
                    .first().waitFor();
                await page.goto(base + "/desk/buying/purchase-order/TRAIN-PO-SPINDLES");
                const create = page.getByRole("button", {name: uk ? "Нова імпортна поставка" : "New customs shipment", exact: true});
                await create.waitFor();
                assert.equal(await create.locator("svg").count(), 1);
                const details = page.waitForResponse(response => response.url().includes("customs_shipment.order_details"));
                await create.click();
                const {message} = await (await details).json();
                if (!message.items.length) {
                    // The owner may already have assigned both training spindles. Preview one in memory only.
                    await page.getByText(uk ? "Усі деталі із цього замовлення вже розподілено між імпортними поставками."
                        : "All parts on this order are already assigned to customs shipments.", {exact: true}).first().waitFor();
                    const notice = page.locator(".modal:visible").filter({has: page.locator(".msgprint")});
                    await notice.locator(".btn-modal-close").click();
                    await notice.waitFor({state: "hidden"});
                    await page.evaluate(() => {
                        cur_frm.add_child("items", {item_code: "TRAIN-SPINDLE", qty: 1});
                        cur_frm.refresh_field("items");
                    });
                }
                await page.waitForFunction(() => window.cur_frm?.doctype === "Customs Shipment"
                    && cur_frm.doc.items?.[0]?.item_code === "TRAIN-SPINDLE");
                assert.equal(await page.evaluate(() => cur_frm.doc.dispatch_country), "China");
                const status = page.locator('[data-fieldname="clearance_status"] select:visible');
                await status.selectOption("Customs cleared");
                await page.waitForFunction(() => cur_frm.fields_dict.declaration_number.df.reqd
                    && cur_frm.fields_dict.clearance_date.df.reqd);
                await status.selectOption("Customs hold");
                assert.equal(await status.locator("option:checked").innerText(), uk ? "Затримано на митниці" : "Customs hold");
                await page.getByText(uk ? "Деталі й витрати" : "Parts and costs", {exact: true}).first().click();
                await page.evaluate(async () => {
                    const row = cur_frm.doc.items[0];
                    await frappe.model.set_value(row.doctype, row.name, {qty: 1, unit_price: 100, duty: 10, import_vat: 22});
                    await cur_frm.set_value({freight: 8, brokerage: 2});
                });
                const calculate = page.getByRole("button", {name: uk ? "Перерахувати витрати" : "Recalculate costs", exact: true});
                assert.equal(await calculate.locator("svg").count(), 1);
                await calculate.click();
                await page.waitForFunction(() => cur_frm.doc.items[0].unit_cost === 120 && cur_frm.doc.cash_total === 142);
                assert(await page.evaluate(() => cur_frm.is_new() && cur_frm.is_dirty()));
                await page.getByText(uk ? "Разом з імпортним ПДВ" : "Total including import VAT", {exact: true}).first().waitFor();
                await page.setViewportSize({width: 390, height: 844});
                await page.locator(".grid-row:visible").first().waitFor();
                assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
                await page.setViewportSize({width: 1440, height: 900});
            }
            assert.deepEqual(errors, []);
            console.log("PASS: Buying, spindle shipment, clearance and per-part costs in UK and EN.");
        } finally {
            await language(original);
        }
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
