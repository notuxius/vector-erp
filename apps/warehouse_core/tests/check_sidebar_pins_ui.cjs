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
        const toggle = page.locator(".sidebar-toggle-btn:visible");
        const iconsOnly = () => page.waitForFunction(() => !frappe.app.sidebar.sidebar_expanded
            && document.querySelector(".body-sidebar").offsetWidth === 56);
        const group = name => side.locator('.section-item[data-id="' + name + '"]');
        const pin = key => side.locator('.vector-sidebar-pin[data-layout-link="' + key + '"]');
        const receipt = pin("Link|DocType|Purchase Receipt||");
        const entry = pin("Link|DocType|Stock Entry||");
        const overviewAction = page.locator('.es-menu[data-state="open"] .vector-overview-action');
        const noPins = async () => assert.equal(await side.locator(".vector-sidebar-pin, [data-pin-key]").count(), 0);
        const edit = async () => {
            await noPins();
            await page.locator(".vector-appearance-button:visible").click();
            await page.locator(".vector-edit-layout:visible").click();
            await page.locator(".vector-layout-toolbar").waitFor();
            assert.equal(await side.locator(".vector-overview-pin").count(), 0, "no second pin");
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
            ["uk", "Ще", "Відкріпити «Надходження» і перемістити в «Ще»", "Закріпити «Надходження» на бічній панелі", "Надходження", "Статус"],
            ["ru", "Ещё", "Открепить «Поступления» и переместить в «Ещё»", "Закрепить «Поступления» на боковой панели", "Поступления", "Статус"],
            ["en", "More", "Unpin Receipts and move it to More", "Pin Receipts in the sidebar", "Receipts", "Status"],
        ]) {
            await visit("stock", lang);
            await side.locator(href).hover();
            await noPins();
            await edit();
            assert.equal(await side.locator(href).locator("..").locator("button").count(), 1);
            assert.equal(await receipt.getAttribute("aria-label"), unpin);
            assert.equal(await receipt.getAttribute("data-vector-tooltip"), unpin);
            assert.equal(await receipt.locator("use").getAttribute("href"), "#icon-pin-off");
            await receipt.press("Enter");
            assert.equal(await receipt.getAttribute("aria-label"), restore);
            assert.equal(await receipt.locator("use").getAttribute("href"), "#icon-pin");
            assert(await receipt.evaluate(button => button === document.activeElement));
            assert.equal(await group(more).locator(href).count(), 1);
            await action(2);
            await noPins();
            await page.reload();
            const dropdown = group(more).locator("button.drop-icon");
            await toggle.click();
            await iconsOnly();
            await dropdown.press("Enter");
            assert.equal(await side.locator(href).count(), 1);
            await group(more).locator(href).click();
            await page.locator(".list-row-head:visible").getByText(status, {exact: true}).first().waitFor();
            await page.locator(".list-row:visible, .list-view .no-result:visible").first().waitFor();
            assert.deepEqual(await page.evaluate(() => frappe.get_route().slice(0, 2)), ["List", "Purchase Receipt"]);
            assert.deepEqual(await page.evaluate(() => frappe.get_current_page().get_breadcrumbs().slice(-2).map(b => b.label)),
                [more, title]);
            await iconsOnly();
            assert.equal(await toggle.getAttribute("aria-expanded"), "false");
            await toggle.click();
            await edit();
            await receipt.click();
            assert.equal(await group(more).locator(href).count(), 0);
            const heading = group(more).locator(":scope > .standard-sidebar-item");
            const menuPin = heading.locator(".vector-sidebar-pin");
            const before = await dropdown.getAttribute("data-state");
            await menuPin.press("Enter");
            assert.equal(await menuPin.getAttribute("aria-pressed"), "false");
            assert.equal(await menuPin.locator("use").getAttribute("href"), "#icon-pin");
            assert.equal(await dropdown.getAttribute("data-state"), before, "pinning doesn't expand or close the menu");
            assert(await menuPin.evaluate(button => button === document.activeElement));
            await action(2);
            await visit("stock", lang);
            await side.locator(href).waitFor();
            assert.equal(await group(more).isVisible(), false, "the entire dropdown stays hidden");
            await edit();
            await menuPin.click();
            assert.equal(await menuPin.getAttribute("aria-pressed"), "true");
            await action(2);
            await edit();
            await menuPin.press("Shift+F10");
            const [module, pinLabel, unpinLabel, itemName, column] = {
                uk: ["Склад", "Закріпити «Ще» в огляді", "Відкріпити «Ще» з огляду", "Товари", "Назва товару"],
                ru: ["Склад", "Закрепить «Ещё» в обзоре", "Открепить «Ещё» от обзора", "Товары", "Название товара"],
                en: ["Stock", "Pin More to Overview", "Unpin More from Overview", "Items", "Item Name"],
            }[lang];
            assert.equal(await overviewAction.innerText(), pinLabel);
            const count = await group(more).locator("a[href]").count();
            const state = await dropdown.getAttribute("data-state");
            await overviewAction.press("Enter");
            assert.equal(await dropdown.getAttribute("data-state"), state);
            await menuPin.click({button: "right"});
            assert.equal(await overviewAction.innerText(), unpinLabel);
            assert.equal(await overviewAction.locator('use[href="#icon-pin-off"]').count(), 1);
            await page.keyboard.press("Escape");
            await action(2);
            await noPins();
            await visit("operations-overview", lang);
            await side.locator("[data-overview-section=stock]").waitFor();
            const name = module + " · " + more;
            const saved = group(name);
            assert.equal(await saved.locator("a[href]").count(), count);
            const shipment = saved.locator('a[href$="/nova-poshta-shipment"] .sidebar-item-label');
            assert.equal(await shipment.textContent(), {en: "Nova Poshta shipments",
                uk: "Відправлення Нової пошти", ru: "Отправления Новой почты"}[lang]);
            const savedToggle = saved.locator(".drop-icon");
            if (await savedToggle.getAttribute("data-state") === "closed") await savedToggle.click();
            await saved.locator('a[href="/desk/operations-overview/item"]').click();
            await page.locator(".list-row-head:visible").getByText(column, {exact: true}).first().waitFor();
            await page.locator(".list-row:visible, .list-view .no-result:visible").first().waitFor();
            await page.evaluate(() => new Promise(resolve => frappe.after_ajax(resolve)));
            assert.deepEqual(await page.evaluate(() => frappe.get_current_page().get_breadcrumbs().slice(-2).map(b => b.label)),
                [name, itemName]);
            assert.equal(await page.evaluate(() => frappe.app.sidebar.current_module), "Operations Overview");
            await edit();
            await savedToggle.click({button: "right"});
            await overviewAction.click();
            assert.equal(await saved.count(), 0);
            await action(1);
            await noPins();
            assert.equal(new URL(page.url()).pathname, "/desk/operations-overview/item");
        }

        await visit("stock");
        // Explicitly expanded panels stay open unless the user enables automatic collapse.
        const appearance = page.locator(".vector-appearance-button:visible");
        const auto = page.locator('.es-menu[data-state="open"]').getByRole("menuitemcheckbox",
            {name: "Collapse after selection"});
        await appearance.click();
        assert.equal(await auto.getAttribute("aria-checked"), "false");
        await auto.press("Enter");
        await page.reload();
        await side.locator(href).press("Enter");
        // Language overrides and saved list filters can both add query parameters.
        await page.waitForURL(url => url.pathname === "/desk/stock/purchase-receipt");
        await iconsOnly();
        await appearance.click();
        assert.equal(await auto.getAttribute("aria-checked"), "true");
        await auto.click();
        await toggle.click();
        await side.locator('a[href="/desk/stock"]').click();
        await page.locator(".vector-stock tbody tr").first().waitFor();
        assert(await page.evaluate(() => frappe.app.sidebar.sidebar_expanded));

        // Restore the test language for the next reload.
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
        await edit();
        await receipt.click({button: "right"});
        await overviewAction.click();
        await action(2);
        await visit("operations-overview");
        const warehouse = side.locator('[data-overview-section="stock"]');
        await warehouse.waitFor();
        await edit();
        await pin("/desk/purchase-receipt").click();
        await pin("section:stock").click();
        assert.equal(await group("More").locator('[data-pin-key="/desk/purchase-receipt"] .vector-sidebar-pin').count(), 1);
        await action(2);
        await noPins();
        await group("More").locator(".drop-icon").click();
        await warehouse.click();
        assert.equal(await page.evaluate(() => document.activeElement.id), "vo-stock");

        await page.setViewportSize({width: 390, height: 844});
        await visit("selling");
        await edit();
        await page.locator(".sidebar-toggle-btn:visible").click();
        const mobileMenu = group("More").locator(":scope > .standard-sidebar-item .vector-sidebar-pin");
        await mobileMenu.click();
        assert.equal(await mobileMenu.getAttribute("aria-pressed"), "false");
        await mobileMenu.click();
        await pin("Link|DocType|Customer||").click();
        await group("More").locator('a[href$="/customer"]').waitFor();
        assert(await page.evaluate(() => frappe.app.sidebar.sidebar_expanded));
        assert.deepEqual(errors, []);
        console.log("PASS: sidebar link and dropdown pins, icon strip, automatic collapse, Overview, More, keyboard, saved links, reset, cancel, mobile and UK/RU/EN destinations.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
