// The release runner enables all modules on the training site and restores the account afterwards.
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {httpPort, adminLogin} = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;
const stock = {
    uk: ["Надходження", "Переміщення", "Відправлення"],
    ru: ["Поступления", "Перемещения", "Отправка"],
    en: ["Receipts", "Transfers", "Dispatch"],
};

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1600, height: 900}});
        const login = await context.request.post(base + "/api/method/login", {form: adminLogin});
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(25000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        const home = page.locator(".vm-home:visible");
        const records = home.locator(".vm-recent");
        const open = async lang => {
            await page.goto(base + "/desk/stock?_lang=" + lang);
            await home.locator(".vector-stock tbody tr").first().waitFor();
        };
        const edit = async () => {
            await page.locator(".vector-appearance-button:visible").click();
            await page.locator(".vector-edit-layout:visible").click();
            await page.locator(".vector-layout-toolbar").waitFor();
        };
        const action = i => page.locator(".vector-layout-toolbar button").nth(i).click();
        for (const [lang, labels] of Object.entries(stock)) {
            await open(lang);
            const modules = await page.evaluate(() => frappe.boot.vector_modules.filter(m => m.workspace).map(m => m.key));
            assert.equal(modules.length, 11);
            for (const name of modules) {
                if (name !== "Stock") await page.locator('#desk-dock [data-layout-module="Sidebar|' + name + '|"]').click();
                await page.locator('.vm-home[data-module="' + name + '"]:visible .vm-records[aria-busy=false]').first().waitFor();
                await home.locator(".vm-records[aria-busy=true]").first().waitFor({state: "hidden"});
                // Desk also loads native widgets after the recent records arrive.
                // Finish that render before switching the shared editor to another workspace.
                await page.evaluate(() => new Promise(resolve => frappe.after_ajax(resolve)));
                if (!["Stock", "Buying", "Selling", "CRM"].includes(name)) {
                    await page.waitForFunction(() => frappe.workspace?.editor && !document.querySelector(".item-anchor.disable-click"));
                    await page.evaluate(() => frappe.workspace.editor.isReady.then(() =>
                        new Promise(resolve => frappe.after_ajax(resolve))));
                }
                assert.equal(await home.count(), 1);
                const first = page.locator(".body-sidebar .sidebar-items a.item-anchor").first();
                assert.equal(await first.getAttribute("aria-label"), {uk: "Головна", ru: "Главная", en: "Home"}[lang], name);
                assert.equal(await first.locator("use").first().getAttribute("href"), "#icon-house", name);
                assert(await records.count() >= 3, name);
                assert.equal(await home.locator(".vm-records button").count(), 0, name);
                assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
                const headings = await records.locator("h3 a span").allTextContents();
                if (name === "Stock") assert.deepEqual(headings, labels);
                if (lang !== "en") for (const title of headings) assert(/[а-яіїєё]/i.test(title), name + " " + title);
                assert(await records.evaluateAll(items => items.every(item => {
                    const button = item.querySelector(".vm-heading button");
                    return item.querySelector("h3 a[href]") && (!button || button.getAttribute("aria-label") &&
                        button.querySelector("svg use") && !button.title) && item.querySelectorAll(".vm-records a").length <= 3;
                })), name);
            }
            await open(lang);
            await records.nth(1).locator("h3 a").click();
            await page.waitForFunction(() => window.cur_list?.doctype === "Stock Entry" &&
                cur_list.filter_area?.get().some(f => f[1] === "stock_entry_type" && f[3] === "Material Transfer"));
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            await open(lang);
            await records.nth(1).locator(".vm-heading button").click();
            await page.waitForFunction(() => window.cur_frm?.is_new() && cur_frm.doc.stock_entry_type === "Material Transfer");
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            await open(lang);
            const delivery = records.last().locator(".vm-records a").first();
            const id = await delivery.locator("strong").innerText();
            await delivery.click();
            await page.waitForFunction(id => window.cur_frm?.doctype === "Delivery Note" && cur_frm.docname === id, id);
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
        }
        await open("uk");
        await edit();
        assert.equal(await page.locator('.vector-sidebar-pin[data-layout-link="Link|Workspace|Stock||"]').count(), 0);
        const table = home.locator(".vector-stock");
        const grip = table.locator(".vm-edit .vector-layout-grip");
        for (let i = 0; i < 3; i++) await grip.press("Alt+ArrowUp");
        assert(await table.evaluate(el => el === el.parentElement.firstElementChild));
        await action(1);
        assert(await table.evaluate(el => el === el.parentElement.lastElementChild));
        await edit();
        await records.nth(1).locator(".vector-layout-grip").press("Alt+ArrowLeft");
        await records.last().locator(".vector-layout-toggle").click();
        await action(2);
        await page.reload();
        const visible = home.locator(".vm-recent:visible h3 a span");
        await visible.first().waitFor();
        assert.deepEqual(await visible.allTextContents(), [stock.uk[1], stock.uk[0]]);
        await edit();
        await action(0);
        await action(2);
        assert.deepEqual(await visible.allTextContents(), stock.uk);
        await page.setViewportSize({width: 390, height: 844});
        assert(await home.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        assert.deepEqual(errors, []);
        console.log("PASS: module landing pages, localized records, filtered transfers, forms, layout persistence, reset and mobile in UK/RU/EN.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
