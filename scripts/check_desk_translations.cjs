const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");

const env = readFileSync(resolve(__dirname, "../.env"), "utf8");
const base = `http://localhost:${env.match(/^HTTP_PORT=(.*)$/m)?.[1].trim() || 8080}`;
const overview = `${base}/desk/operations-overview`;
const method = "/api/method/warehouse_core.desk_translations.ukrainian";
const isCatalog = url => url.pathname === method;

(async () => {
    const browser = await chromium.launch();
    const context = await browser.newContext();
    const page = await context.newPage();
    const open = async (url = overview) => {
        const response = await page.goto(url);
        assert.equal(response.status(), 200);
        await page.locator(".vo-domains .vo-metric").first().waitFor();
        return response;
    };
    const currentCatalog = () => page.locator(`script[src^="${method}"]`).getAttribute("src");
    const transfer = () => page.evaluate(path => performance.getEntriesByType("resource")
        .filter(entry => new URL(entry.name).pathname === path)
        .map(entry => entry.transferSize), method);
    const call = (method, args) => page.evaluate(async ([method, args]) =>
        (await frappe.call({ method, args })).message, [method, args]);
    let override;
    try {
        const login = await context.request.post(`${base}/api/method/login`, {
            form: { usr: "Administrator", pwd: env.match(/^ADMIN_PASSWORD=(.*)$/m)[1].trim() },
        });
        assert.equal(login.status(), 200);
        const fetched = page.waitForResponse(response => response.url().includes(method));
        const htmlResponse = await open();
        const translationResponse = await fetched;
        assert.equal(translationResponse.status(), 200);
        assert.match(await translationResponse.headerValue("cache-control"), /private.*immutable/);
        assert.equal(await translationResponse.headerValue("cross-origin-resource-policy"), "same-origin");
        assert.match(await htmlResponse.headerValue("cache-control"), /no-store/);
        assert.doesNotMatch(await htmlResponse.text(), /"__messages"\s*:/);
        const version = await currentCatalog();
        const denied = await browser.newContext();
        try {
            assert.equal((await denied.request.get(`${base}${version}`)).status(), 403);
        } finally {
            await denied.close();
        }
        assert.ok((await transfer()).some(bytes => bytes > 500000));
        const dictionary = () => page.evaluate(() => ({
            same: frappe.boot.__messages === frappe._messages,
            count: Object.keys(frappe._messages).length,
            items: __("Item"),
        }));
        const initial = await dictionary();
        assert.equal(initial.same, true);
        assert.ok(initial.count > 18000);
        assert.notEqual(initial.items, "Item");
        await page.reload();
        await page.locator(".vo-domains .vo-metric").first().waitFor();
        assert.equal(await currentCatalog(), version);
        assert.deepEqual(await transfer(), [0]);
        assert.deepEqual(await dictionary(), initial);

        const key = `Vector ERP translation cache check ${Date.now()}`;
        const label = "Перевірка кешу перекладів";
        override = (await call("frappe.client.insert", { doc: {
            doctype: "Translation", language: "uk", source_text: key, translated_text: label,
        } })).name;
        await open();
        assert.notEqual(await currentCatalog(), version);
        assert.equal(await page.evaluate(key => __(key), key), label);
        assert.equal((await context.request.get(`${base}${version}`)).status(), 404);
        await call("frappe.client.delete", { doctype: "Translation", name: override });
        override = undefined;
        await open();
        assert.equal(await currentCatalog(), version);
        assert.equal(await page.evaluate(key => __(key), key), key);

        await page.route(isCatalog, route => route.abort());
        const fallback = page.waitForResponse(response => response.request().isNavigationRequest()
            && new URL(response.url()).searchParams.get("_vector_inline_translations") === "1");
        await page.goto(overview, { waitUntil: "commit" });
        assert.equal((await fallback).status(), 200);
        await page.locator(".vo-domains .vo-metric").first().waitFor();
        assert.equal(await page.locator(`script[src^="${method}"]`).count(), 0);
        assert.deepEqual(await dictionary(), initial);
        await page.unroute(isCatalog);

        const english = await open(`${overview}?_lang=en`);
        const englishHtml = await english.text();
        assert.match(englishHtml, /<html[^>]* lang="en"/);
        assert.equal(await page.locator(`script[src^="${method}"]`).count(), 0);
        assert.match(englishHtml, /"__messages"\s*:/);
        console.log("PASS: private versioned catalog, zero-byte reload, saved override invalidation, inline fallback and native non-Ukrainian path.");
    } finally {
        try {
            if (override) await call("frappe.client.delete", { doctype: "Translation", name: override });
            await page.evaluate(() => frappe.call("logout"));
        } finally {
            await browser.close();
        }
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
