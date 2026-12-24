// The browser only prepares drafts. Posted vouchers are exercised by verify_purchasing.
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {httpPort, adminLogin} = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1440, height: 920}});
        const login = await context.request.post(base + "/api/method/login", {form: adminLogin});
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        page.setDefaultTimeout(18000);
        const go = route => page.goto(base + "/desk/buying" + route);
        await go("");
        await page.waitForFunction(() => window.frappe?.db?.set_value);
        const original = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        const language = lang => page.evaluate(value =>
            frappe.db.set_value("User", "Administrator", "language", value), lang);
        const panel = page.locator(".vector-buying:visible");
        const ready = () => panel.locator('.vs-results[aria-busy="false"]').waitFor();
        const tab = async view => {
            await panel.locator('.vb-tabs button[data-view="' + view + '"]').click();
            await ready();
        };
        try {
            for (const lang of ["uk", "en"]) {
                const uk = lang === "uk";
                await language(lang);
                await go("");
                await ready();
                assert.equal(await panel.locator("h2").innerText(), uk ? "Потреба в закупівлі" : "Replenishment");
                assert.equal(await panel.locator(".vb-tabs button svg").count(), 4);
                assert.equal(await panel.locator(".vector-filter-presets").count(), 1);
                const country = panel.locator('[data-filter="country"]');
                await country.selectOption("Ukraine");
                await ready();
                assert.equal(await country.locator("option:checked").innerText(), uk ? "Україна" : "Ukraine");
                await panel.locator("input[type=search]").fill("no-buying-results-998");
                await panel.getByText(uk ? "Товарів не знайдено. Перевірте фільтри або задайте мінімальні залишки."
                    : "No matching items. Check the filters or set stock minimums.", {exact: true}).waitFor();
                await panel.locator("input[type=search]").fill("TRAIN-BUY-BEARING");
                const sample = panel.locator("tr").filter({hasText: "TRAIN-BUY-BEARING"});
                const stock = await page.evaluate(async () => (await frappe.db.get_list("Stock Minimum",
                    {filters: {item_code: "TRAIN-BUY-BEARING"}})).length);
                if (stock) {
                    await sample.waitFor();
                    const checkbox = sample.locator("input[type=checkbox]");
                    if (await checkbox.count()) {
                        await checkbox.check();
                        await panel.locator(".vs-actions button").last().click();
                        const dialog = page.locator(".modal:visible").filter({hasText: uk ? "Підготувати чернетку" : "Prepare draft"});
                        await dialog.locator("button.btn-modal-primary").click();
                        await page.waitForFunction(() => window.cur_frm?.doctype === "Purchase Order" && cur_frm.is_new()
                            && cur_frm.doc.items[0]?.item_code === "TRAIN-BUY-BEARING");
                        assert(await page.evaluate(() => cur_frm.doc.items[0].qty > 0 && !!cur_frm.doc.supplier));
                    }
                }
                await go("");
                await ready();
                await tab("orders");
                await panel.locator("a").filter({hasText: "PO-001"}).first().waitFor();
                await panel.locator('a').filter({hasText: /^PO-001$/}).click();
                const progress = page.locator(".vb-progress:visible");
                await progress.waitFor();
                assert.equal(await progress.locator("dd").count(), 3);
                assert.equal(await progress.locator("dd").first().innerText(), uk ? "Чернетка" : "Draft");
                assert.equal(await progress.getByRole("button", {name: uk ? "Передати на оплату" : "Send for payment"})
                    .locator("svg").count(), 1);
                await go("/purchase-order/TRAIN-PO-SPINDLES");
                await progress.waitFor();
                const issue = progress.getByRole("button", {name: uk ? "Зафіксувати розбіжність" : "Report discrepancy"});
                if (await issue.count()) {
                    await issue.click();
                    const modal = page.locator(".modal:visible").filter({has: page.locator('[data-fieldname="note"]')});
                    await modal.waitFor();
                    assert.equal(await modal.locator("button.btn-modal-primary svg").count(), 1);
                    await modal.locator(".btn-modal-close").click();
                    await modal.waitFor({state: "hidden"});
                }
                const receive = progress.getByRole("button", {name: uk ? "Прийняти" : "Receive goods", exact: true});
                if (await receive.count()) {
                    await receive.click();
                    await page.waitForFunction(() => window.cur_frm?.doctype === "Purchase Receipt" && cur_frm.is_new()
                        && cur_frm.doc.items.some(line => line.purchase_order === "TRAIN-PO-SPINDLES" && line.qty > 0));
                }
                await go("");
                await ready();
                await tab("payments");
                assert.equal(await panel.locator("h2").innerText(), uk ? "Черга на оплату" : "Payment queue");
                await tab("receipts");
                assert.equal(await panel.locator("h2").innerText(), uk ? "Очікувані надходження" : "Expected receipts");
                await page.setViewportSize({width: 390, height: 845});
                for (const view of ["receipts", "orders", "needs", "payments"]) {
                    await tab(view);
                    assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), view);
                }
                await page.setViewportSize({width: 1440, height: 920});
            }
            assert.deepEqual(errors, []);
        } finally {
            await language(original);
        }
        console.log("PASS: UK/EN buying workspace, filters, order progress, payment queue and mobile views.");
    } finally {
        await browser.close();
    }
})().catch(error => {console.error(error); process.exitCode = 1;});
