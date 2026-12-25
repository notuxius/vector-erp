// Personal sidebar changes stay in a disposable browser profile.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort, adminLogin } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1440, height: 900}});
        assert.equal((await context.request.post(base + "/api/method/login", {form: adminLogin})).status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(12500);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.addLocatorHandler(page.locator(".modal.show").filter({hasText: /Frappe.*v\d+\./}),
            () => page.keyboard.press("Escape"));
        const side = page.locator(".body-sidebar .sidebar-items");
        const group = name => side.locator('.section-item[data-id="' + name + '"]');
        const pin = key => side.locator('.vector-sidebar-pin[data-layout-link="' + key + '"]');
        const receipt = pin("Link|DocType|Purchase Receipt||");
        const entry = pin("Link|DocType|Stock Entry||");
        const edit = async () => {
            await page.locator(".vector-appearance-button:visible").click();
            await page.locator(".vector-edit-layout:visible").click();
            await page.locator(".vector-layout-toolbar").waitFor();
            assert.equal(await side.locator(".vector-overview-pin:visible").count(), 0);
        };
        const action = index => page.locator(".vector-layout-toolbar button").nth(index).click();
        const visit = async (route, language = "en") => {
            const reply = await page.goto(base + "/desk/" + route + "?_lang=" + language);
            assert.equal(reply.status(), 200);
            await page.locator(".vector-appearance-button:visible").waitFor();
            assert.equal(await page.evaluate(() => frappe.boot.lang), language);
        };
        const href = 'a[href="/desk/stock/purchase-receipt"]';
        for (const [lang, more, unpin, restore, title, status] of [
            ["uk", "Ще", "Відкріпити «Надходження» і перемістити в «Ще»", "Закріпити «Надходження» на бічній панелі", "Надходження товарів", "Статус"],
            ["ru", "Ещё", "Открепить «Поступления» и переместить в «Ещё»", "Закрепить «Поступления» на боковой панели", "Квитанция о покупке", "Статус"],
            ["en", "More", "Unpin Receipts and move it to More", "Pin Receipts in the sidebar", "Purchase Receipt", "Status"],
        ]) {
            await visit("stock", lang);
            await edit();
            assert.equal(await receipt.getAttribute("aria-label"), unpin);
            assert.equal(await receipt.getAttribute("data-vector-tooltip"), unpin);
            assert.equal(await receipt.locator("use").getAttribute("href"), "#icon-pin-off");
            await receipt.press("Enter");
            assert.equal(await receipt.getAttribute("aria-label"), restore);
            assert.equal(await receipt.locator("use").getAttribute("href"), "#icon-pin");
            assert(await receipt.evaluate(button => button === document.activeElement));
            assert.equal(await group(more).locator(href).count(), 1);
            await action(2);
            assert.equal(await side.locator(".vector-sidebar-pin").count(), 0);
            await page.reload();
            const dropdown = group(more).locator("button.drop-icon");
            if (await dropdown.getAttribute("data-state") === "closed") await dropdown.click();
            assert.equal(await side.locator(href).count(), 1);
            await group(more).locator(href).click();
            await page.locator(".list-row-head:visible").getByText(status, {exact: true}).first().waitFor();
            await page.locator(".list-row:visible, .list-view .no-result:visible").first().waitFor();
            assert.deepEqual(await page.evaluate(() => frappe.get_route().slice(0, 2)), ["List", "Purchase Receipt"]);
            assert.deepEqual(await page.evaluate(() => frappe.get_current_page().get_breadcrumbs().slice(-2).map(b => b.label)),
                [more, title]);
            await edit();
            await receipt.click();
            assert.equal(await group(more).locator(href).count(), 0);
            await action(2);
        }

        await visit("stock");
        await edit();
        const dropdown = group("More").locator(".drop-icon");
        if (await dropdown.getAttribute("data-state") === "closed") await dropdown.click();
        await entry.click();
        const stockLinks = side.locator(':scope > .sidebar-item-container > .standard-sidebar-item a[href*="/stock-entry"]');
        assert.equal(await stockLinks.count(), 2, "filtered Transfers and the full list are independent");
        await action(2);
        await page.reload();
        await stockLinks.nth(1).waitFor();
        await edit();
        await action(0);
        assert.equal(await stockLinks.count(), 1);
        await action(1);
        assert.equal(await stockLinks.count(), 2);
        await edit();
        const transfers = side.locator('a[href*="stock_entry_type"]');
        await transfers.locator("..").locator(".vector-sidebar-pin").click();
        await action(2);
        if (await dropdown.getAttribute("data-state") === "closed") await dropdown.click();
        await transfers.click();
        await page.waitForFunction(() => window.cur_list?.doctype === "Stock Entry" &&
            frappe.get_current_page().get_breadcrumbs().some(crumb => crumb.label === "More"));
        assert.equal(new URL(page.url()).searchParams.get("stock_entry_type"), "Material Transfer");

        await visit("buying");
        await edit();
        const supplier = pin("Link|DocType|Supplier||");
        await supplier.click();
        assert.equal(await group("More").locator('a[href$="/supplier"]').count(), 1);
        await action(1);
        assert.equal(await group("More").count(), 0);

        // Moving an Overview shortcut must not remove it from the user's shortcuts.
        await visit("stock");
        await side.locator(href).locator("..").locator(".vector-overview-pin").click();
        await visit("operations-overview");
        const warehouse = side.locator('[data-overview-section="stock"]');
        await warehouse.waitFor();
        await edit();
        await pin("/desk/purchase-receipt").click();
        await pin("section:stock").click();
        await action(2);
        assert.equal(await group("More").locator(".vector-overview-pin[aria-pressed=true]").count(), 1);
        await group("More").locator(".drop-icon").click();
        await warehouse.click();
        assert.equal(await page.evaluate(() => document.activeElement.id), "vo-stock");

        await page.setViewportSize({width: 390, height: 844});
        await visit("selling");
        await edit();
        await page.locator(".sidebar-toggle-btn:visible").click();
        await pin("Link|DocType|Customer||").click();
        await group("More").locator('a[href$="/customer"]').waitFor();
        assert(await page.evaluate(() => frappe.app.sidebar.sidebar_expanded));
        assert.deepEqual(errors, []);
        console.log("PASS: sidebar pins, More, keyboard, saved links, reset, cancel, mobile and UK/RU/EN destinations.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
