const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort, adminLogin } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext();
        const login = await context.newPage();
        await login.goto(base + "/login");
        const bundle = await login.locator('link[rel="prefetch"][as="style"]').first().evaluate(el => el.href);
        assert.match(bundle, /\/desk\.bundle\.[^.]+\.css$/);
        await login.close();
        assert.equal((await context.request.post(base + "/api/method/login", {form: adminLogin})).status(), 200);
        for (const lang of ["uk", "en", "ru"]) {
            const page = await context.newPage();
            const documents = [];
            page.on("request", request => {
                if (request.resourceType() === "document") documents.push(request.url());
            });
            await page.route(bundle, route => lang === "uk" ? route.abort()
                : lang === "ru" ? route.fulfill({contentType: "text/css", body: ""}) : route.continue());
            const path = "/desk/stock?stock_entry_type=Material%20Transfer&_lang=" + lang;
            await page.goto(base + path, {waitUntil: "commit"});
            await page.locator(".vector-stock tbody tr a").first().waitFor();
            assert.equal(documents.length, lang === "en" ? 1 : 2);
            const url = new URL(page.url());
            assert.equal(url.searchParams.get("stock_entry_type"), "Material Transfer");
            assert(!url.searchParams.has("_vector_inline_css"));
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            assert.match(await page.evaluate(() => getComputedStyle(document.body).fontFamily), /Inter/);
            assert.equal(await page.locator("#vector-desk-css").count(), lang === "en" ? 0 : 1);
            await page.close();
        }
        console.log("PASS: Desk loads normally or recovers once from a blocked or empty stylesheet.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
