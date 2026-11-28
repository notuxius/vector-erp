const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");

const env = readFileSync(resolve(__dirname, "../../../.env"), "utf8");
const base = "http://localhost:" + (env.match(/^HTTP_PORT=(.*)$/m)?.[1].trim() || 8080);
const code = "VC-" + "A".repeat(32);

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        for (const [language, scan, cardCode, lookup, apply, remove, balance, tier] of [
            ["en", "Scan Loyalty Card", "Loyalty Card Code", "Look Up Card", "Apply Loyalty Card",
                "Remove Loyalty Card", "Available Bonuses", "Loyalty Tier"],
            ["uk", "Сканувати картку лояльності", "Код картки лояльності", "Знайти картку", "Додати картку лояльності",
                "Від’єднати картку лояльності", "Доступні бонуси", "Рівень лояльності"],
        ]) {
            const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
            const response = await context.request.post(base + "/api/method/login", {
                form: { usr: "Administrator", pwd: env.match(/^ADMIN_PASSWORD=(.*)$/m)[1].trim() },
            });
            assert.equal(response.status(), 200);
            const page = await context.newPage();
            await page.goto(base + "/desk/operations-overview");
            await page.waitForFunction(() => window.frappe?.db?.set_value);
            const originalLanguage = await page.evaluate(async () =>
                (await frappe.db.get_value("User", "Administrator", "language")).message.language);
            const setLanguage = value => page.evaluate(lang =>
                frappe.db.set_value("User", "Administrator", "language", lang), value);
            try {
                await setLanguage(language);
                await page.route("**/api/method/erpnext.selling.page.point_of_sale.point_of_sale.check_opening_entry",
                    route => route.fulfill({ json: { message: [] } }));
                await page.route("**/api/method/warehouse_core.loyalty.lookup", route => {
                    const input = new URLSearchParams(route.request().postData());
                    assert.equal(input.get("code"), code);
                    assert.equal(input.get("pos_profile"), "UI test profile");
                    assert.equal(input.get("customer"), "UI test customer");
                    return route.fulfill({ json: { message: {
                        code, customer_name: "Pilot cardholder", balance: 25, tier: "Pilot", rate: 5,
                    } } });
                });
                await page.goto(base + "/desk/point-of-sale");
                await page.waitForFunction(() => window.cur_pos?.page && window.cur_dialog?.is_visible);
                await page.evaluate(() => {
                    cur_dialog.hide();
                    cur_pos.settings = { custom_vector_loyalty_pilot: 1 };
                    cur_pos.frm = {
                        doc: { customer: "UI test customer", pos_profile: "UI test profile", docstatus: 0 },
                        async set_value(key, value) { this.doc[key] = value; },
                    };
                    cur_pos.$components_wrapper = $("<div>").appendTo(cur_pos.wrapper);
                });
                assert.equal(await page.locator("html").getAttribute("lang"), language);
                const open = page.getByRole("button", { name: scan, exact: true });
                await open.waitFor();
                assert.equal(await open.locator('use[href="#icon-qr-code"]').count(), 1);
                assert.equal(await page.locator('symbol[id="icon-qr-code"]').count(), 1);
                await open.click();
                const dialog = page.locator(".modal.show").filter({ hasText: scan });
                const field = dialog.locator('[data-fieldname="code"]');
                await field.getByText(cardCode, { exact: true }).waitFor();
                await field.locator("input").fill(code);
                await dialog.getByRole("button", { name: lookup, exact: true }).click();
                await dialog.getByText("Pilot cardholder", { exact: true }).waitFor();
                await dialog.getByText(balance + " · ", { exact: false }).waitFor();
                await dialog.getByText(tier + " · Pilot · 5%", { exact: true }).waitFor();
                await dialog.getByRole("button", { name: apply, exact: true }).click();
                assert.equal(await page.evaluate(() => cur_pos.frm.doc.custom_vector_loyalty_card), code);
                await dialog.waitFor({ state: "hidden" });
                await open.click();
                await dialog.getByRole("button", { name: remove, exact: true }).click();
                assert.equal(await page.evaluate(() => cur_pos.frm.doc.custom_vector_loyalty_card), null);
                await dialog.waitFor({ state: "hidden" });
                await page.evaluate(() => { cur_pos.frm.doc.customer = null; });
                await open.click();
                await page.getByText(language === "en"
                    ? "Select a customer on an open POS sale to scan a card."
                    : "Виберіть покупця у відкритому касовому продажі, щоб сканувати картку.", { exact: true }).waitFor();

                const fieldLabel = (fieldname, label) => page.locator(
                    `.page-container:visible [data-fieldname="${fieldname}"]`
                ).getByText(label, { exact: true }).waitFor();
                await page.evaluate(() => { frappe.new_doc("POS Profile"); });
                await fieldLabel("custom_vector_loyalty_pilot", language === "en"
                    ? "Enable Loyalty Pilot" : "Увімкнути пілот лояльності");
                await page.evaluate(() => { frappe.new_doc("Loyalty Card"); });
                await fieldLabel("tier", tier);
                await fieldLabel("earn_rate", language === "en" ? "Earning Rate" : "Відсоток нарахування");
                await page.evaluate(() => { frappe.set_route("List", "Loyalty Transaction"); });
                await page.waitForFunction(() => window.cur_list?.doctype === "Loyalty Transaction");
                await page.locator(".page-container:visible").getByText(
                    language === "en" ? /Loyalty Transaction/ : /операція лояльності/i).first().waitFor();
            } finally {
                await setLanguage(originalLanguage);
                await context.close();
            }
        }
        console.log("PASS: POS scan and validation, profile settings, card form and ledger in English and Ukrainian.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
