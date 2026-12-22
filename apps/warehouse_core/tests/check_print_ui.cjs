// Never open a printer dialog on the host. Check the print media layout in isolated Chromium.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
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
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.addInitScript(() => { window.print = () => { window.printRequested = true; }; });
        const button = page.locator(".vector-print-button:visible");
        const sheet = page.locator(".vector-print-sheet");
        const checkPrinter = async printer => {
            await printer.locator('use[href="#icon-printer"]').waitFor({state: "attached"});
            const label = await page.evaluate(() => __("Print"));
            assert.equal(await printer.getAttribute("aria-label"), label);
            assert.equal(await printer.getAttribute("data-vector-tooltip"), label);
            assert.equal(await printer.getAttribute("title"), null);
            assert.equal(await printer.innerText(), "");
            const {width, height} = await printer.boundingBox();
            assert.equal(width, height);
        };
        const visit = async (path, lang) => {
            await page.goto(base + "/desk/" + path);
            await button.waitFor();
            await checkPrinter(button);
            if (lang) assert.equal(await button.getAttribute("aria-label"), lang === "uk" ? "Друк" : "Print");
            if (path === "stock" || path === "selling") {
                assert(await button.evaluate(el => Math.abs(el.getBoundingClientRect().right
                    - el.closest(".standard-actions").getBoundingClientRect().right) < 1),
                    path + ": no reserved space after Print");
            }
        };
        const print = async () => {
            await button.click();
            assert(await page.evaluate(() => window.printRequested));
            await page.emulateMedia({media: "print"});
            await sheet.waitFor();
            assert.equal(await page.locator(".page-head:visible, #desk-dock:visible, .body-sidebar:visible").count(), 0);
            assert.equal(await sheet.locator("button, input, a[href]").count(), 0);
        };
        const close = async () => {
            await page.emulateMedia({media: "screen"});
            await page.evaluate(() => {
                window.dispatchEvent(new Event("afterprint"));
                window.printRequested = false;
            });
            assert.equal(await sheet.count(), 0);
        };

        await visit("stock");
        const original = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        const language = lang => page.evaluate(value => frappe.db.set_value("User", "Administrator", "language", value), lang);
        try {
            for (const [lang, heading] of [["uk", "Залишки товарів"], ["en", "Stock Balance"]]) {
                await language(lang);
                await visit("stock", lang);
                const input = page.locator(".vector-stock input");
                await page.locator('.vector-stock .vs-results[aria-busy="false"]').waitFor();
                await input.fill("NO-RESULT-1234567890");
                await page.locator(".vector-stock .vs-status").filter({hasText: /не знайдено|No stock/}).waitFor();
                assert(await button.isDisabled());
                await input.fill("ITEM-001");
                await page.locator(".vector-stock tbody tr").first().waitFor();
                await print();
                assert.equal(await sheet.locator("h1").textContent(), heading);
                assert.match(await sheet.locator("p").textContent(), /ITEM-001/);
                assert.deepEqual(await sheet.locator("tbody tr").allTextContents(),
                    await page.locator(".vector-stock tbody tr").allTextContents());
                await close();

                await visit("selling", lang);
                await page.locator('.vector-selling .vs-results[aria-busy="false"]').waitFor();
                await page.locator(".vector-selling input").fill("DISPATCH-SO-001");
                await page.locator(".vector-selling tbody tr:only-child").filter({hasText: "DISPATCH-SO-001"}).waitFor();
                await page.setViewportSize({width: 320, height: 844});
                await print();
                assert.equal(await sheet.locator("tbody tr").count(), 1);
                assert.match(await sheet.locator("tbody").innerText(), /DISPATCH-SO-001/);
                await close();
                await page.setViewportSize({width: 1440, height: 900});
            }
        } finally {
            await language(original);
        }
        await visit("system-settings");
        await page.waitForFunction(() => window.cur_frm?.doc?.doctype === "System Settings");
        assert(await button.isDisabled());
        await visit("item");
        await page.locator(".list-row [data-fieldname=item_group]").first().waitFor();
        await page.locator(".list-row-head [data-fieldname=item_group]").evaluate(el =>
            el.setAttribute("data-vector-layout-hidden", ""));
        await print();
        assert.equal(await sheet.locator("tbody tr").count(), await page.evaluate(() => cur_list.data.length));
        assert.equal(await sheet.locator("th").count(), await page.locator(
            ".list-header-subject .list-row-col[data-fieldname]:not(.hide, [data-vector-layout-hidden])").count());
        assert((await page.pdf({format: "A4"})).length > 1000);
        await close();

        for (const [path, name, format] of [["sales-order", "DISPATCH-SO-001", "Vector Payment Request"],
            ["delivery-note", "DISPATCH-DN-001", "Vector Delivery Note"]]) {
            await page.goto(base + "/desk/" + path + "/" + name);
            await page.waitForFunction(id => window.cur_frm?.doc?.name === id, name);
            await page.locator(".page-head:visible .menu-more-button").click();
            const printLabel = await page.evaluate(() => __("Print"));
            const pin = page.locator(".vector-menu-row").filter({
                has: page.getByRole("menuitem", {name: printLabel, exact: true}),
            }).locator(".vector-menu-pin");
            assert.equal(await pin.getAttribute("aria-pressed"), "false");
            assert.equal(await button.count(), 0);
            await pin.click();
            await page.keyboard.press("Escape");
            await checkPrinter(button);
            const [preview] = await Promise.all([page.waitForEvent("popup"), button.click()]);
            await preview.locator(".print-format h1").filter({hasText: name}).waitFor();
            assert.equal(new URL(preview.url()).searchParams.get("format"), format);
            assert.equal(await preview.locator(".action-banner a").count(), 2);
            await preview.close();
        }
        await visit("item/ITEM-001");
        await page.waitForFunction(() => window.cur_frm?.doc?.name === "ITEM-001");
        await button.click();
        await page.waitForFunction(() => frappe.get_route().join("/") === "print/Item/ITEM-001");
        await checkPrinter(page.locator(".page-head .primary-action:visible"));
        assert.equal(await button.count(), 0);

        await visit("query-report/Daily%20Dispatch%20List");
        await page.waitForFunction(() => window.frappe?.query_report?.data?.length);
        await button.click();
        await page.waitForFunction(() => frappe.get_route()[0] === "report-print");
        await checkPrinter(page.locator(".page-head .primary-action:visible"));
        assert.equal(await button.count(), 0);

        await visit("desktop");
        await page.setViewportSize({width: 320, height: 844});
        await print();
        assert(await page.locator(".desktop-navbar").isHidden());
        await close();
        // All apps reuses its controls when Desk rebuilds the navbar on a return visit.
        await page.evaluate(() => frappe.set_route("Workspaces", "Stock"));
        await page.locator(".vector-stock:visible tbody tr").first().waitFor();
        await page.evaluate(() => frappe.set_route("desktop"));
        await page.locator(".desktop-navbar:visible").waitFor();
        await print();
        await close();
        assert.deepEqual(errors, []);
        console.log("PASS: Desk printing, filtered stock and orders, lists, sales formats, document and report previews, mobile, UK and EN.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
