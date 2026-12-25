// Toolbar choices live only in this isolated browser context.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {resolve} = require("node:path");
const {chromium} = require("playwright");
const { httpPort, adminLogin } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1440, height: 900}});
        const login = await context.request.post(base + "/api/method/login", {
            form: adminLogin,
        });
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.addLocatorHandler(page.locator(".modal.show").filter({hasText: /Frappe.*v\d+\./}),
            () => page.keyboard.press("Escape"));
        const visit = async path => {
            await page.goto(base + "/desk/" + path);
            await page.waitForFunction(() => window.frappe?.container?.page?.page?.menu_dropdown);
            await page.evaluate(() => new Promise(resolve => frappe.after_ajax(resolve)));
        };
        const header = page.locator(".page-head:visible");
        const menu = header.locator(".menu-more-button:visible");
        const row = label => page.locator('.es-menu[data-state="open"] .vector-menu-row')
            .filter({has: page.getByRole("menuitem", {name: label, exact: true})});
        const pin = label => row(label).locator(".vector-menu-pin");
        const shortcut = label => header.locator(`.vector-pinned-action[aria-label="${label}"]`);
        const printer = page.locator('button:visible:has(use[href="#icon-printer"])');
        const report = "query-report/Daily%20Dispatch%20List";
        // Only toggle the pins. Running the actions themselves could modify a document.
        const checkAllPins = async () => {
            await menu.click();
            const results = await page.locator('.es-menu[data-state="open"] .vector-menu-row').evaluateAll(rows => {
                const header = frappe.container.page.querySelector(".page-head");
                return rows.map(row => {
                    const label = row.querySelector(".es-menu__label").textContent;
                    const pin = row.querySelector(".vector-menu-pin");
                    const check = () => {
                        const pinned = pin.getAttribute("aria-pressed") === "true";
                        const buttons = [...header.querySelectorAll("button")].filter(button => {
                            if (!button.getClientRects().length) return false;
                            if (label === __("Refresh") && button.querySelector('use[href="#icon-refresh-cw"]')) return true;
                            return (button.getAttribute("aria-label") || button.innerText.trim()) === label;
                        });
                        return {pinned, count: buttons.length};
                    };
                    const before = check();
                    pin.click();
                    const toggled = check();
                    pin.click();
                    return {label, before, toggled, after: check()};
                });
            });
            assert(results.length > 0);
            for (const {label, before, toggled, after} of results) {
                assert.equal(before.count, Number(before.pinned), label + " initially");
                assert.deepEqual(toggled, {pinned: !before.pinned, count: Number(!before.pinned)}, label);
                assert.deepEqual(after, before, label + " restored");
            }
            await page.keyboard.press("Escape");
        };
        await visit("stock");
        const original = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        const language = lang => page.evaluate(value => frappe.db.set_value("User", "Administrator", "language", value), lang);
        try {
            await language("uk");
            await visit("selling");
            const orders = page.locator(".vector-selling");
            const editOrders = async () => {
                await header.locator(".vector-appearance-button").click();
                await page.locator(".vector-edit-layout:visible").click();
                await orders.locator(".vs-actions .vector-layout-toggle").click();
                await orders.locator(".vs-filters .vector-layout-toggle").click();
                await header.getByRole("button", {name: "Зберегти макет", exact: true}).click();
            };
            await orders.locator("tbody tr").first().waitFor();
            await editOrders();
            await page.reload();
            await orders.locator("tbody tr").first().waitFor();
            assert(await orders.locator(".vs-actions").isHidden() && await orders.locator(".vs-filters").isHidden());
            await menu.click();
            assert.equal(await row("Нове замовлення").count(), 1);
            await pin("Нове замовлення").click();
            await row("Збережені фільтри").getByRole("menuitem").click();
            await page.locator(".vector-presets-dialog:visible .btn-modal-close").click();
            await shortcut("Нове замовлення").waitFor();
            await menu.click();
            await row("Повний список").getByRole("menuitem").press("Enter");
            await page.waitForFunction(() => window.cur_list?.doctype === "Sales Order");
            await page.goBack();
            await orders.locator("tbody tr").first().waitFor();
            await editOrders();
            await orders.locator(".vs-actions").waitFor();
            await menu.waitFor({state: "hidden"});
            assert.equal(await shortcut("Нове замовлення").count(), 0);

            await visit(report);
            await page.waitForFunction(() => window.frappe?.query_report?.data?.length);
            await printer.waitFor();
            await checkAllPins();
            await menu.click();
            assert.equal(await pin("Друк").getAttribute("aria-pressed"), "true");
            await pin("Друк").click();
            await printer.waitFor({state: "hidden"});
            await pin("Друк").click();
            assert.equal(await printer.count(), 1);
            const label = "Закріпити «Експорт» на панелі інструментів";
            assert.equal(await pin("Експорт").getAttribute("aria-label"), label);
            await pin("Експорт").click();
            assert.equal(await pin("Експорт").getAttribute("aria-pressed"), "true");
            assert.equal(await pin("Експорт").locator("use").getAttribute("href"), "#icon-pin-off");
            assert.equal(await page.locator(".modal.show").count(), 0);
            await page.keyboard.press("Escape");
            const button = shortcut("Експорт");
            assert.equal(await button.getAttribute("data-vector-tooltip"), "Експорт");
            assert.equal(await button.locator("use").getAttribute("href"), "#icon-download");
            const pos = await button.boundingBox(), dots = await menu.boundingBox();
            assert(pos.x + pos.width <= dots.x && Math.abs(pos.y - dots.y) < 2);
            await button.click();
            await page.locator(".modal.show").last().waitFor();
            await page.keyboard.press("Escape");
            await page.evaluate(() => frappe.set_route("query-report", "Stock Balance"));
            await page.waitForFunction(() => frappe.query_report?.report_name === "Stock Balance");
            await button.waitFor({state: "hidden"});

            const order = "selling/sales-order/SO-001";
            await visit(order);
            await page.waitForFunction(() => window.cur_frm?.doc?.name === "SO-001");
            assert.equal(await printer.count(), 0);
            await checkAllPins();
            await page.reload();
            await menu.waitFor();
            assert.equal(await printer.count(), 0);
            await menu.click();
            const print = pin("Друк");
            assert.equal(await print.getAttribute("aria-pressed"), "false");
            await row("Друк").getByRole("menuitem").press("ArrowRight");
            assert(await print.evaluate(b => b === document.activeElement));
            await print.press("Enter");
            assert.equal(await printer.count(), 1);
            await pin("Друкована форма").click();
            await page.keyboard.press("Escape");
            await shortcut("Друкована форма").click();
            await page.waitForURL("**/print/Sales%20Order/SO-001*");
            await page.locator("iframe:visible").first().waitFor();

            await language("en");
            await visit(order);
            await printer.waitFor();
            await shortcut("Print Format").waitFor();
            await menu.click();
            assert.equal(await pin("Print").getAttribute("aria-label"), "Unpin Print from toolbar");
            await pin("Print").click();
            assert.equal(await printer.count(), 0);
            await shortcut("Print Format").waitFor();
            await pin("Print Format").click();
            await shortcut("Print Format").waitFor({state: "detached"});
            await page.keyboard.press("Escape");
            await visit(order);
            await menu.waitFor();
            assert.equal(await printer.count(), 0);
            for (const path of ["item/ITEM-001", "delivery-note/DISPATCH-DN-001", "sales-order/DISPATCH-SO-001",
                "work-order/CNC-WO-001", "sales-order/view/report", "sales-order"]) {
                await visit(path);
                await checkAllPins();
            }
            await menu.click();
            await pin("List Settings").click();
            await page.keyboard.press("Escape");
            await shortcut("List Settings").waitFor();

            await visit(report);
            await shortcut("Export").waitFor();
            await page.setViewportSize({width: 390, height: 844});
            await menu.click();
            await pin("Refresh").click();
            assert.equal(await header.locator('button:visible:has(use[href="#icon-refresh-cw"])').count(), 0);
            await pin("Save").click();
            await pin("Export").click();
            await page.keyboard.press("Escape");
            assert.equal(await shortcut("Export").count(), 0);
            await shortcut("Save").waitFor();
            assert.equal(await printer.count(), 1);
            assert(await header.locator(".vector-pinned-action, .menu-more-button").evaluateAll(buttons =>
                buttons.every(el => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth)));
            await page.reload();
            await shortcut("Save").waitFor();
            assert.equal(await shortcut("Export").count(), 0);
            await page.setViewportSize({width: 1440, height: 900});
            assert.equal(await header.locator('button:visible:has(use[href="#icon-refresh-cw"])').count(), 0);
            assert.deepEqual(errors, []);
        } finally {
            await language(original);
        }
        console.log("PASS: unpinned workspace actions and filters, document, list and report menu pins, persistence, keyboard, print, export, mobile and UK/EN.");
    } finally {
        await browser.close();
    }
})().catch(error => {console.error(error); process.exitCode = 1;});
