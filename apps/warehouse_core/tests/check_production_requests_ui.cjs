// Follow the real sidebar and inspect the form. The transaction suite posts and rolls back.
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {httpPort, adminLogin} = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1440, height: 900}});
        assert.equal((await context.request.post(base + "/api/method/login", {form: adminLogin})).status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(20000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.addLocatorHandler(page.locator(".modal.show").filter({hasText: /Frappe.*v\d+\./}),
            () => page.keyboard.press("Escape"));
        const api = name => page.waitForResponse(r => r.url().includes("warehouse_core.production_requests." + name));
        for (const [lang, title, create, issued, remaining, qty, send, none] of [
            ["uk", "Заявки на видачу", "Нова заявка на видачу", "Видано", "Залишилось видати", "До заявки", "Надіслати на склад", "За цим запитом заявок не знайдено."],
            ["en", "Issue requests", "New issue request", "Already issued", "Left to issue", "Request quantity", "Send to warehouse", "No matching requests."],
            ["ru", "Заявки на выдачу", "Новая заявка на выдачу", "Выдано", "Осталось выдать", "В заявку", "Отправить на склад", "По этому запросу заявок не найдено."],
        ]) {
            await page.goto(base + "/desk/manufacturing?_lang=" + lang);
            const link = page.locator('.body-sidebar a[href="/desk/manufacturing/production-requests"]:visible');
            assert.equal(await link.getAttribute("aria-label"), title);
            assert.equal(await link.locator("use").first().getAttribute("href"), "#icon-clipboard-list");
            const loaded = api("register");
            await link.click();
            const records = (await (await loaded).json()).message;
            const root = page.locator(".vp-issues:visible");
            await root.waitFor();
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            if (records.length) {
                const record = root.locator(".vp-request").first();
                for (const label of [issued, remaining]) await record.getByText(label, {exact:true}).first().waitFor();
                await root.locator("select").selectOption(records[0].state);
                const search = root.getByRole("searchbox");
                await search.fill("NO-SUCH-REQUEST-12345");
                await root.getByText(none, {exact:true}).waitFor();
                await search.fill(records[0].name);
                assert.equal(await root.locator(".vp-request").count(), 1);
            }
            const button = page.locator(".page-head:visible").getByRole("button", {name: create, exact: true});
            assert.equal(await button.locator("use").first().getAttribute("href"), "#icon-plus");
            const options = api("orders");
            await button.click();
            const orders = (await (await options).json()).message;
            const dialog = page.locator(".modal.show").filter({has: page.locator(".vpr-order")});
            const [manual, reason, add, remove] = {
                uk: ["Без замовлення", "Мета видачі", "Додати запчастину", "Видалити запчастину"],
                en: ["Without a work order", "Purpose of issue", "Add part", "Remove part"],
                ru: ["Без заказа", "Цель выдачи", "Добавить запчасть", "Удалить запчасть"],
            }[lang];
            const onHand = {uk: "На складі", en: "On hand at source", ru: "На складе"}[lang];
            const toggle = dialog.getByRole("button", {name: manual, exact: true});
            assert.equal(await toggle.locator("use").first().getAttribute("href"), "#icon-package");
            if (orders.length) await toggle.click();
            assert.equal(await toggle.getAttribute("aria-pressed"), "true");
            await dialog.getByLabel(reason).fill("TEST");
            assert.equal(await dialog.locator(".vpr-warehouses input:visible").count(), 2);
            await dialog.getByRole("button", {name: add, exact: true}).click();
            assert.equal(await dialog.locator(".vpr-part").count(), 2);
            await dialog.locator(".vpr-part input[inputmode=decimal]").last().focus();
            const example = records.find(r => r.rows.length >= 2 && r.rows[0].source && r.rows[0].target);
            if (example) {
                async function choose(field, value, n = 0) {
                    const input = dialog.locator('input[data-fieldname="' + field + '"]').nth(n);
                    await input.fill(value);
                    await input.press("Tab");
                    await page.waitForFunction(() => !frappe.request.ajax_count);
                }
                await choose("source", example.rows[0].source);
                await choose("part", example.rows[0].code);
                await choose("part", example.rows[1].code, 1);
                const levels = dialog.locator(".vpr-stock .vpr-balance");
                for (const level of await levels.all()) await level.filter({hasText: /^\d/}).waitFor();
                assert.equal(await dialog.getByText(onHand, {exact:true}).count(), 2);
                const updated = api("stock_levels");
                await choose("source", example.rows[0].target);
                const result = (await (await updated).json()).message;
                for (const [i, part] of example.rows.slice(0, 2).entries()) {
                    const level = result.find(r => r.code === part.code);
                    assert.equal(typeof level.qty, "number");
                    const amount = new Intl.NumberFormat(lang, {maximumFractionDigits: 9}).format(level.qty);
                    assert((await levels.nth(i).textContent()).startsWith(amount + " "));
                }
                await dialog.locator('input[data-fieldname="source"]').fill("");
                assert.deepEqual(await levels.allTextContents(), ["", ""]);
            } else assert(!process.env.CI, "Missing two-part training request");
            await page.setViewportSize({width:390, height:844});
            assert(await dialog.locator(".vpr-manual").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
            await dialog.getByRole("button", {name: remove, exact: true}).last().click();
            assert.equal(await dialog.locator(".vpr-part").count(), 1);
            assert(await dialog.getByRole("button", {name: send, exact: true}).isEnabled());
            await page.setViewportSize({width:1440, height:900});
            if (!orders.length) {
                assert(!process.env.CI, "The CI training order must have demand");
                await dialog.locator(".btn-modal-close").click();
                console.log("No outstanding demand on this demo. Preview unavailable for " + lang);
                continue;
            }
            await dialog.locator(".vpr-modes button").first().click();
            const preview = api("preview");
            await dialog.locator("select").selectOption(orders[0].name);
            const parts = (await (await preview).json()).message;
            await dialog.getByText(qty, {exact:true}).first().waitFor();
            await dialog.locator("th").filter({hasText: onHand}).first().waitFor();
            for (const cell of await dialog.locator("td.vpr-balance").all())
                await cell.filter({hasText: /^\d/}).waitFor();
            assert.deepEqual(await dialog.locator("td input").evaluateAll(rows => rows.map(r => Number(r.value))), parts.map(r => r.qty));
            const submit = dialog.getByRole("button", {name: send, exact: true});
            assert.equal(await submit.locator("use").first().getAttribute("href"), "#icon-send");
            await page.setViewportSize({width:390, height:844});
            assert(await dialog.locator(".vp-scroll").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
            await dialog.locator(".btn-modal-close").click();
            await dialog.waitFor({state: "hidden"});
            await page.setViewportSize({width:1440, height:900});
        }
        assert.deepEqual(errors, []);
        console.log("PASS: Manufacturing issue requests, source stock, quantities and localized form in UK/EN/RU.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
