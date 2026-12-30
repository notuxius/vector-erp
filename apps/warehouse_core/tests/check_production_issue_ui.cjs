// Check navigation and the confirmation step without posting stock from the browser.
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {httpPort, adminLogin} = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;
const labels = {
    uk: ["Видача у виробництво", "Залишилось видати", "Заповнити залишок", "Видати запчастини", "Підтвердьте видачу", "Відкритих заявок немає."],
    en: ["Issue to production", "Left to issue", "Fill remaining quantities", "Issue parts", "Confirm issue", "No open requests."],
    ru: ["Выдача в производство", "Осталось выдать", "Заполнить остаток", "Выдать запчасти", "Подтвердите выдачу", "Открытых заявок нет."],
};

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1440, height: 900}});
        assert.equal((await context.request.post(base + "/api/method/login", {form: adminLogin})).status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        for (const [lang, [title, remaining, fill, issue, confirm, empty]] of Object.entries(labels)) {
            await page.goto(base + "/desk/stock?_lang=" + lang);
            const link = page.locator('.body-sidebar a[href$="/production-issue"]:visible');
            assert.equal(await link.getAttribute("aria-label"), title);
            assert.equal(await link.locator("use").first().getAttribute("href"), "#icon-package-check");
            const loaded = page.waitForResponse(r => r.url().includes("warehouse_core.production_issues.pending"));
            await link.click();
            const response = await loaded;
            assert.equal(response.status(), 200);
            const data = (await response.json()).message;
            const root = page.locator(".vp-issues:visible");
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            if (!data.length) {
                await root.getByText(empty, {exact: false}).waitFor();
                continue;
            }
            const request = root.locator(".vp-request").first();
            await request.getByText(remaining, {exact: true}).waitFor();
            const [stock, shortfall] = {
                uk: ["На складі", "Не вистачає"], en: ["On hand at source", "Shortfall"],
                ru: ["На складе", "Не хватает"],
            }[lang];
            for (const label of [stock, shortfall]) await request.getByText(label, {exact: true}).waitFor();
            const format = new Intl.NumberFormat(lang, {maximumFractionDigits: 9});
            for (const [i, row] of data[0].rows.entries()) {
                const cells = request.locator("tbody tr").nth(i).locator("td");
                assert.equal(typeof row.on_hand, "number");
                const missing = Math.max(0, row.remaining - Math.max(0, row.on_hand));
                assert.equal(format.format(row.shortfall), format.format(missing));
                assert((await cells.nth(4).textContent()).startsWith(format.format(row.on_hand) + " "));
                assert((await cells.nth(5).textContent()).startsWith(format.format(missing) + " "));
                assert.equal(await cells.nth(5).locator(".indicator-pill").count(), Number(missing > 0));
            }
            const [buy, send, noNeed] = {
                uk: ["Створити заявку на закупівлю", "Надіслати в закупівлі", "За цією заявкою додаткова закупівля не потрібна."],
                en: ["Create purchase request", "Send to purchasing", "No additional purchase is needed for this request."],
                ru: ["Создать заявку на закупку", "Отправить в отдел закупок", "По этой заявке дополнительная закупка не требуется."],
            }[lang];
            const purchase = request.getByRole("button", {name: buy, exact: true});
            assert.equal(await purchase.locator("use").getAttribute("href"), "#icon-shopping-cart");
            const preview = page.waitForResponse(r => r.url().includes("production_issues.purchase_preview"));
            await purchase.click();
            const plan = (await (await preview).json()).message;
            const dialog = page.locator(".modal.show").filter({has: page.locator(".vp-purchase-preview")});
            await dialog.getByText(buy, {exact: true}).waitFor();
            if (plan.parts.length) {
                assert.equal(await dialog.locator("tbody tr").count(), plan.parts.length);
                assert.equal(await dialog.getByRole("button", {name: send}).locator("use").getAttribute("href"), "#icon-send");
            } else if (!plan.skipped.length) {
                await dialog.getByText(noNeed, {exact: true}).waitFor();
                assert.equal(await dialog.getByRole("button", {name: send}).count(), 0);
            }
            await dialog.locator(".btn-modal-close").click();
            await dialog.waitFor({state: "hidden"});
            const inputs = request.locator("td input");
            const fillAll = request.getByRole("button", {name: fill});
            const fillLabel = {uk: "Заповнити за наявністю", en: "Fill from available stock", ru: "Заполнить по наличию"}[lang];
            const fillAvailable = request.getByRole("button", {name: fillLabel, exact: true});
            assert.equal(await fillAvailable.locator("use").getAttribute("href"), "#icon-package-open");
            const submit = request.getByRole("button", {name: issue});
            for (const button of [fillAll, submit]) assert.equal(await button.locator("svg use").count(), 1);
            await fillAll.click();
            assert.deepEqual(await inputs.evaluateAll(all => all.map(i => Number(i.value))), data[0].rows.map(r => r.remaining));
            const read = page.waitForResponse(r => r.url().includes("production_issues.available_quantities"));
            await fillAvailable.click();
            const suggested = (await (await read).json()).message;
            await page.waitForFunction(() => !document.querySelector('.vp-request[aria-busy="true"]'));
            assert.deepEqual(await inputs.evaluateAll(all => all.map(i => Number(i.value))),
                data[0].rows.map(r => suggested[r.id].available || 0));
            assert.equal(await page.locator(".modal.show").count(), 0);
            await inputs.first().fill(String(Math.min(1, data[0].rows[0].remaining)));
            await submit.click();
            await page.locator(".modal:visible").getByText(confirm, {exact: true}).waitFor();
            await page.locator(".modal.show .btn-modal-close").click();
            await page.locator(".modal:visible").waitFor({state: "hidden"});
            await page.setViewportSize({width: 820, height: 950});
            assert(await request.evaluate(el => el.querySelector(".vp-scroll").scrollWidth <= el.clientWidth + 1));
            await page.setViewportSize({width: 390, height: 844});
            assert(await request.evaluate(el => el.querySelector(".vp-scroll").scrollWidth <= el.clientWidth + 1));
            assert(await fillAvailable.isVisible());
            assert(await purchase.evaluate(button => button.getBoundingClientRect().right <= window.innerWidth));
            assert(await fillAvailable.evaluate(button => button.getBoundingClientRect().right <= window.innerWidth));
            for (const label of [stock, shortfall])
                await request.locator('td[data-label="' + label + '"]').first().waitFor();
            await page.setViewportSize({width: 1440, height: 900});
        }
        assert.deepEqual(errors, []);
        console.log("Production issue navigation, stock, shortfalls, availability fill, purchase request and confirmation checked in uk, en, ru");
    } finally {
        await browser.close();
    }
})().catch(error => {console.error(error); process.exitCode = 1;});
