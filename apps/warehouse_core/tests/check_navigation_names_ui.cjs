// Follow real links so a cached list, its sidebar and a named record are tested together.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort, adminLogin, setDeskLanguage } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        assert.equal((await page.request.post(base + "/api/method/login", { form: adminLogin })).status(), 200);
        const crumbs = page.locator(".page-head:visible .vector-navigation-breadcrumbs li");
        const settle = () => page.evaluate(() => new Promise(resolve => frappe.after_ajax(resolve)));
        for (const [lang, plural, singular] of [
            ["uk", "Постачальники", "Постачальник"],
            ["en", "Suppliers", "Supplier"],
            ["ru", "Поставщики", "Поставщик"],
        ]) {
            await setDeskLanguage(page, lang);
            await page.goto(base + "/desk/buying");
            const link = page.locator('.body-sidebar a[href="/desk/buying/supplier"]');
            await link.waitFor();
            assert.equal(await link.getAttribute("aria-label"), plural);
            await link.click();
            const record = page.locator('.list-row:visible a[href*="/supplier/"]').first();
            await record.waitFor();
            await settle();
            assert.equal((await crumbs.last().innerText()).trim(), plural);
            assert.equal(await page.title(), plural);
            await record.click();
            await page.waitForFunction(() => window.cur_frm?.doctype === "Supplier" && cur_frm.doc?.name);
            await settle();
            const type = crumbs.nth(-2);
            assert.equal((await type.innerText()).trim(), singular);
            assert.equal((await crumbs.last().innerText()).trim(),
                await page.evaluate(() => frappe.model.get_doc_title(cur_frm.doc)));
            assert.equal(await link.getAttribute("aria-label"), plural);
            await type.locator("a").click();
            await record.waitFor();
            await settle();
            assert.equal((await crumbs.last().innerText()).trim(), plural);
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
        }
        console.log("PASS: sidebar, list, record and return to cached list in UK/EN/RU.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
