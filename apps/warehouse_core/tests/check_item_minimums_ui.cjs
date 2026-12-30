// Load real demo data and intercept only the writes. verify_purchasing exercises persisted changes with rollback.
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {httpPort, adminLogin, setDeskLanguage} = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort, item = "TRAIN-BUY-BEARING";

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1440, height: 900}});
        assert.equal((await context.request.post(base + "/api/method/login", {form: adminLogin})).status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(18000);
        const writes = [], errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route(/\/api\/method\/frappe\.client\.(save|insert)\b/, route => {
            const data = new URLSearchParams(route.request().postData());
            const doc = JSON.parse(data.get("doc"));
            writes.push(doc);
            return route.fulfill({json: {message: doc}});
        });
        const field = page.locator('[data-fieldname="custom_stock_minimums"]:visible');
        const dialog = page.locator(".modal:visible");
        const input = dialog.locator("input[data-fieldname=minimum_qty]");
        const save = dialog.locator(".btn-modal-primary");
        for (const [lang, title, edit, add, unit] of [
            ["uk", "Мінімальні залишки", "Редагувати", "Додати", "шт."],
            ["ru", "Минимальные остатки", "Редактировать", "Добавить", "шт."],
            ["en", "Stock minimums", "Edit", "Add", "Nos"],
        ]) {
            await setDeskLanguage(page, lang);
            await page.goto(base + "/desk/buying");
            const buying = page.locator(".vector-buying:visible");
            await buying.locator("input[type=search]").fill(item);
            const row = buying.locator("tbody tr").filter({hasText: item}).first();
            const minimum = row.locator('[data-column="buy:needs:minimum"]');
            const amount = await minimum.innerText();
            assert.equal(await minimum.locator("a").count(), 0);
            const recommended = {uk: "Рекомендований залишок", ru: "Рекомендуемый остаток", en: "Recommended stock"}[lang];
            const target = row.locator('[data-column="buy:needs:recommended"]');
            assert.equal(await target.getAttribute("data-label"), recommended);
            assert.equal(await target.innerText(), "40\u00a0" + unit);
            await row.locator("td:first-child a").click();
            await page.locator("#item-purchasing_tab-tab").click();
            const first = field.locator("tbody tr").first();
            assert.equal(await first.locator(".vector-quantity").first().innerText(), amount);
            assert(amount.endsWith("\u00a0" + unit));
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            await page.locator(".form-section:visible").getByText(title, {exact: true}).first().waitFor();
            const warehouse = await first.locator("td").first().innerText();
            await page.evaluate(() => cur_frm.dirty());
            await first.getByRole("button", {name: edit}).click();
            assert.equal(await input.inputValue(), amount.split("\u00a0")[0]);
            assert((await dialog.innerText()).includes(unit));
            assert(await save.locator("svg").count());
            const [estimate, empty] = {
                uk: ["Оцінити за історією", "Недостатньо даних про відвантаження або поставки."],
                ru: ["Оценить по истории", "Недостаточно данных об отгрузках или поставках."],
                en: ["Estimate from history", "Not enough usage or delivery history."],
            }[lang];
            const history = dialog.getByRole("button", {name: estimate});
            await history.locator("svg").waitFor();
            await history.click();
            await dialog.getByText(empty, {exact: true}).waitFor();
            await input.fill("0");
            await save.click();
            await dialog.waitFor({state: "hidden"});
            const changed = writes.shift();
            assert(changed.name && changed.modified && changed.item_code === item);
            assert.equal(changed.warehouse, warehouse);
            assert.equal(changed.minimum_qty, 0);
            assert.equal(changed.recommended_qty, 0);
            assert(await page.evaluate(() => cur_frm.is_dirty()));
            await field.getByRole("button", {name: add}).click();
            await dialog.locator("input[data-fieldname=warehouse]").click();
            await dialog.getByText("Додатковий склад - MTech", {exact: true}).first().click();
            await input.fill("2.5");
            await dialog.locator("input[data-fieldname=manual_target]").check();
            await dialog.locator("input[data-fieldname=recommended_qty]:visible").fill("6");
            await save.click();
            await dialog.waitFor({state: "hidden"});
            const created = writes.shift();
            assert(created.warehouse && created.warehouse !== warehouse && !created.name);
            assert.equal(created.doctype, "Stock Minimum");
            assert.equal(created.item_code, item);
            assert.equal(created.minimum_qty, 2.5);
            assert.equal(created.recommended_qty, 6);
            await field.getByRole("button", {name: add}).click();
            const scope = dialog.locator("select[data-fieldname=minimum_scope]");
            await scope.waitFor();
            assert.equal(await scope.locator("option").count(), 3);
            await scope.selectOption("Same for each warehouse");
            await dialog.locator("input[data-fieldname=warehouse]").waitFor({state: "hidden"});
            await input.fill("10");
            await save.click();
            await dialog.waitFor({state: "hidden"});
            const shared = writes.shift();
            assert.equal(shared.minimum_scope, "Same for each warehouse");
            assert.equal(shared.warehouse, "");
            assert.equal(shared.recommended_qty, 20);
            assert.equal(writes.length, 0);
            await first.waitFor();
            await page.setViewportSize({width: 390, height: 844});
            assert(await field.evaluate(el => el.scrollWidth <= el.clientWidth));
            assert(await first.getByRole("button", {name: edit}).isVisible());
            await page.setViewportSize({width: 1440, height: 900});
        }
        assert.deepEqual(errors, []);
        console.log("PASS: Buying to Item, stock history, default and manual targets, shared and warehouse minimums in UK/RU/EN.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
