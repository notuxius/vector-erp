// Headless laptop check. All layout changes stay in this disposable browser context.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const env = readFileSync(resolve(__dirname, "../../../.env"), "utf8");
const base = "http://localhost:" + (env.match(/^HTTP_PORT=(.*)$/m)?.[1].trim() || 8080);

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const login = await context.request.post(base + "/api/method/login", {
            form: { usr: "Administrator", pwd: env.match(/^ADMIN_PASSWORD=(.*)$/m)[1].trim() },
        });
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(12500);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.addLocatorHandler(page.locator(".modal.show").filter({ hasText: /Frappe.*v\d+\./ }),
            () => page.keyboard.press("Escape"));
        const visit = async (path, selector) => {
            await page.goto(base + "/desk/" + path);
            await page.locator(selector).first().waitFor();
        };
        const toolbar = page.locator(".vector-layout-toolbar");
        const action = index => toolbar.locator("button").nth(index).click();
        const edit = async () => {
            await page.locator(".vector-appearance-button:visible").click();
            const option = page.locator(".vector-edit-layout:visible");
            await option.waitFor();
            await option.click();
            await toolbar.waitFor();
        };
        const tabs = () => page.locator(".form-tabs .nav-link:visible").evaluateAll(nodes => nodes.map(n => n.dataset.fieldname));
        const modules = () => page.locator(".dock-items .dock-item").evaluateAll(nodes => nodes.map(n => n.dataset.layoutModule));
        const tab = id => page.locator('[data-layout-tab="tab:' + id + '"]');
        const toggle = node => node.locator(".vector-layout-toggle");
        const country = page.locator(".std-form-layout .frappe-control[data-fieldname=country]");
        const saved = () => page.evaluate(() => localStorage.getItem("vector-layout:Administrator"));
        await visit("system-settings", "#system-settings-__details-tab");
        const original = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        const language = async lang => {
            await page.evaluate(value => frappe.db.set_value("User", "Administrator", "language", value), lang);
            await visit("system-settings", "#system-settings-__details-tab");
            assert.equal(await page.locator("html").getAttribute("lang"), lang);
        };
        try {
            await language("uk");
            const menu = page.locator(".vector-column-menu[data-state=open]");
            const column = name => menu.getByRole("checkbox", { name, exact: true });
            const rightClick = node => node.click({ button: "right" });
            await visit("stock", ".vs-results tbody tr");
            const held = page.locator(".vs-results th:nth-child(4)");
            await rightClick(held);
            await menu.waitFor();
            assert.equal(await menu.getAttribute("aria-label"), "Колонки");
            assert.equal(await menu.getByRole("checkbox").count(), 4);
            assert(await column("У резерві").isChecked());
            await page.keyboard.press("Space");
            assert(await held.isHidden());
            await column("Вільно").uncheck();
            await page.keyboard.press("Escape");
            await menu.waitFor({ state: "hidden" });
            await page.reload();
            await page.locator(".vs-results tbody tr").first().waitFor();
            assert.equal(await page.locator(".vs-results td:is(:nth-child(4), :nth-child(5)):visible").count(), 0);
            await rightClick(page.locator(".vs-results th").first());
            assert(!await column("У резерві").isChecked());
            await column("У резерві").check();
            await column("Вільно").check();
            await page.locator(".vs-heading h2").click();
            await menu.waitFor({ state: "hidden" });
            assert(await held.isVisible() && await page.locator(".vs-results td:nth-child(4)").first().isVisible());
            await visit("item/ITEM-001", "#item-purchasing_tab-tab");
            await page.locator("#item-purchasing_tab-tab").click();
            const purchase = page.locator("#item-purchasing_tab");
            const picker = purchase.locator(".vector-item-suppliers");
            await picker.waitFor();
            await edit();
            for (const width of [1440, 320]) {
                await page.setViewportSize({ width, height: 900 });
                const offsets = await purchase.locator("label.control-label + .vector-layout-inline:visible")
                    .evaluateAll(buttons => buttons.map(button => {
                        const range = document.createRange();
                        range.selectNodeContents(button.previousElementSibling);
                        const last = [...range.getClientRects()].at(-1);
                        const hit = button.getBoundingClientRect();
                        return [hit.left - last.right, (hit.top + hit.bottom - last.top - last.bottom) / 2];
                    }));
                assert(offsets.length >= 5);
                for (const [gap, shift] of offsets) {
                    assert(gap >= 0 && gap <= 10 && Math.abs(shift) <= 3, JSON.stringify({width, gap, shift}));
                }
            }
            await page.setViewportSize({ width: 1440, height: 900 });
            const section = purchase.locator(".section-head.collapsible:visible").first();
            const collapsed = await section.evaluate(el => el.classList.contains("collapsed"));
            await toggle(section).press("Enter");
            assert.equal(await toggle(section).getAttribute("data-layout-icon"), "eye");
            assert.equal(await section.evaluate(el => el.classList.contains("collapsed")), collapsed);
            await toggle(section).press("Space");
            assert.equal(await toggle(section).getAttribute("data-layout-icon"), "eye-off");
            await purchase.locator(".checkbox > label + .vector-layout-inline").first().click();
            assert.equal(await page.evaluate(() => cur_frm.is_dirty()), false);
            await toggle(picker).click();
            await action(2);
            assert(await picker.isHidden());
            assert(await purchase.locator('[data-fieldname="supplier_items"] .grid-field').isVisible());
            await edit();
            await action(0);
            await action(2);
            assert(await picker.isVisible());
            await visit("system-settings", "#system-settings-__details-tab");
            const before = await tabs();
            const dock = await modules();
            const details = page.locator("#system-settings-__details");
            const sections = () => details.locator(":scope > .form-section.visible-section")
                .evaluateAll(rows => rows.map(row => row.dataset.fieldname));
            const grip = id => details.locator(`[data-layout-section="section:${id}"] > .vector-layout-grip`);
            const originalSections = await sections();
            const [first, second, ...rest] = originalSections;
            const reordered = [second, first, ...rest];
            assert(dock.length > 2 && dock.every(Boolean));
            assert.equal(await page.locator(".vector-layout-toggle").count(), 0);
            assert.equal(await page.locator(".form-section > .vector-layout-grip").count(), 0);
            await edit();
            assert.equal(await toolbar.getAttribute("aria-label"), "Редагувати макет сторінки");
            assert.equal(await toolbar.getByText("Зберегти макет").count(), 1);
            await page.setViewportSize({ width: 390, height: 844 });
            assert(await toolbar.getByText("Зберегти макет").isVisible());
            assert(await toolbar.evaluate(el => el.getBoundingClientRect().right <= innerWidth &&
                el.firstElementChild.nextElementSibling.offsetTop === el.lastElementChild.offsetTop));
            await page.setViewportSize({ width: 1440, height: 900 });
            assert.equal(await toggle(country).getAttribute("aria-label"), "Сховати Країна");
            assert.match(await grip(second).getAttribute("aria-label"), /^Перемістити /);
            assert.equal(await grip(first).getAttribute("title"), null);
            assert.equal(await page.locator("#system-settings-password_tab .vector-layout-grip").count(), 0);
            await toggle(country).press("Alt+ArrowDown");
            assert.deepEqual(await sections(), originalSections);
            await grip(first).press("Alt+ArrowDown");
            assert.deepEqual(await sections(), reordered);
            assert(await grip(first).evaluate(el => el === document.activeElement));
            assert.equal(await toggle(tab("__details")).getAttribute("aria-disabled"), "true");
            assert.equal(await toggle(page.locator(".std-form-layout .frappe-control[data-fieldname=language]"))
                .getAttribute("aria-disabled"), "true");
            await toggle(country).click();
            assert.equal(await toggle(country).getAttribute("aria-label"), "Показати Країна");
            await tab("security_tab").locator(".nav-link").press("Alt+ArrowLeft");
            assert.equal((await tabs())[0], "security_tab");
            await action(1);
            assert.deepEqual(await tabs(), before);
            assert.deepEqual(await sections(), originalSections);
            assert.equal(await grip(first).count(), 0);
            assert(await country.isVisible());
            assert.deepEqual(JSON.parse(await saved() || "{}"), {});

            await edit();
            // Keep both grips in view so Playwright doesn't scroll between pointer down and drag start.
            await grip(first).evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
            await grip(second).dragTo(grip(first));
            assert.deepEqual(await sections(), reordered);
            await tab("password_tab").locator(".vector-layout-grip").dragTo(tab("__details"),
                { targetPosition: { x: 5, y: 15 } });
            assert.equal((await tabs())[0], "password_tab");
            await toggle(country).click();
            await tab("security_tab").locator(".nav-link").click();
            await toggle(tab("security_tab")).click();
            await page.locator(".vector-layout-module .dock-item").nth(1).press("Alt+ArrowLeft");
            await toggle(page.locator(".vector-layout-module").nth(2)).click();
            assert.deepEqual(JSON.parse(await saved() || "{}"), {});
            await action(2);
            await toolbar.waitFor({ state: "detached" });
            const checkSaved = async () => {
                await page.locator("#system-settings-password_tab.active").waitFor();
                assert.equal((await tabs())[0], "password_tab");
                assert(!(await tabs()).includes("security_tab"));
                assert.deepEqual(await modules(), [dock[1], dock[0], ...dock.slice(3)]);
                await page.locator("#system-settings-__details-tab").click();
                await country.waitFor({ state: "hidden" });
                assert.deepEqual(await sections(), reordered);
                assert.equal(await details.locator(".vector-layout-grip").count(), 0);
                assert.equal(await page.evaluate(() => cur_frm.is_dirty()), false);
                assert.equal(await page.locator(".vector-layout-toggle").count(), 0);
            };
            await checkSaved();
            await language("en");
            await page.locator("#system-settings-security_tab-tab").waitFor({ state: "hidden" });
            assert.equal((await tabs())[0], "password_tab");
            assert.deepEqual(await modules(), [dock[1], dock[0], ...dock.slice(3)]);
            await country.waitFor({ state: "hidden" });
            await page.setViewportSize({ width: 390, height: 844 });
            await edit();
            assert.equal(await toolbar.getAttribute("aria-label"), "Edit page layout");
            assert.deepEqual(await sections(), reordered);
            assert.match(await grip(second).getAttribute("aria-label"), /^Move /);
            assert((await grip(second).boundingBox()).width >= 30);
            assert.equal(await toggle(country).getAttribute("aria-label"), "Show Country");
            assert(await toolbar.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
            await toggle(country).click();
            await action(2);
            assert(await country.isVisible());
            await page.setViewportSize({ width: 1440, height: 900 });
            await edit();
            await action(0);
            await action(2);
            assert.deepEqual(await tabs(), before);
            assert.deepEqual(await modules(), dock);
            assert.deepEqual(await sections(), originalSections);

            await edit();
            await grip(first).press("Alt+ArrowDown");
            await tab("security_tab").locator(".nav-link").press("Alt+ArrowLeft");
            await page.evaluate(() => frappe.set_route("List", "Item", "List"));
            await page.locator(".list-row:visible").first().waitFor();
            assert.equal(await toolbar.count(), 0);
            await page.evaluate(() => frappe.set_route("Form", "System Settings"));
            await page.locator("#system-settings-__details-tab").waitFor();
            assert.deepEqual(await tabs(), before);
            assert.deepEqual(await sections(), originalSections);
            assert.equal(await page.locator(".main-section").evaluate(el => getComputedStyle(el).scrollbarGutter), "stable");
            const list = page.locator(".frappe-list:visible");
            const main = page.locator(".main-section");
            const checkListEdge = async () => {
                assert(await main.evaluate(el => el.scrollHeight <= el.clientHeight),
                    "desktop lists must not add a second page scrollbar");
                const bounds = await list.locator(".result-container").evaluate(el => ({
                    gap: innerWidth - el.getBoundingClientRect().right,
                    inset: el.parentElement.getBoundingClientRect().right - el.querySelector(".result").getBoundingClientRect().right,
                    scrollbar: el.offsetWidth - el.clientWidth,
                }));
                assert(Math.abs(bounds.gap) <= 1, `list scrollbar flush with window: ${JSON.stringify(bounds)}`);
                assert(Math.abs(bounds.inset - bounds.scrollbar) <= 1, `preserve row inset: ${JSON.stringify(bounds)}`);
            };
            await page.evaluate(() => frappe.set_route("List", "Supplier", "List"));
            await list.locator(".list-row-head").waitFor();
            await checkListEdge();
            await page.evaluate(() => frappe.set_route("List", "Item", "List"));
            await page.locator(".list-row:visible").first().waitFor();
            // Resizing through tablet width used to leave mobile fields under desktop headers.
            const row = list.locator(".list-row").first();
            const count = list.locator(".list-row-head .list-count");
            await count.filter({ hasText: /\d/ }).waitFor();
            const total = await count.textContent();
            const paging = list.locator(".list-paging-area");
            const hasPaging = await paging.isVisible();
            for (const width of [670, 2400, 900, 390, 1440]) {
                await page.setViewportSize({ width, height: 900 });
                const grouped = row.locator(".mobile-layout-line");
                await grouped.waitFor({ state: width < 768 ? "visible" : "detached" });
                assert.equal(await count.textContent(), total);
                assert.equal(await paging.isVisible(), width >= 768 && hasPaging, `paging at ${width}px`);
                assert(await list.locator(".result-container").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
                if (width === 390) {
                    // A scrolled phone page used to leave an extra scrollbar on desktop.
                    assert(await main.evaluate(el => {
                        el.scrollTop = el.scrollHeight;
                        return el.scrollTop > 0;
                    }), "the phone layout scrolls the page");
                }
                if (width < 768) continue;
                await checkListEdge();
                const [header, cells] = await list.evaluate(el => {
                    const columns = selector => [...el.querySelector(selector)
                        .querySelectorAll(":scope > .level-left > .list-row-col")]
                        .filter(cell => cell.offsetWidth)
                        .map(cell => [cell.dataset.fieldname, cell.getBoundingClientRect().left, cell.offsetWidth]);
                    return [columns(".list-row-head"), columns(".list-row")];
                });
                assert.deepEqual(cells, header, `column alignment at ${width}px`);
                if (width === 2400) {
                    assert((await list.boundingBox()).width > 1800, "wide list uses the available space");
                    assert(header[0][2] > 350, "item name expands with the list");
                }
            }
            await edit();
            await toggle(page.locator(".list-row-head [data-fieldname=item_group]")).click();
            await action(2);
            await page.reload();
            await page.locator(".list-row").first().waitFor();
            await page.locator(".list-row-head [data-fieldname=item_group]").waitFor({ state: "hidden" });
            assert.equal(await page.locator(".list-row [data-fieldname=item_group]:visible").count(), 0);
            // The menu and eye buttons use the same settings. Changes in a draft respect Cancel.
            const subject = list.locator(".list-row-head .list-row-col.list-subject");
            const group = list.locator(".list-row-head [data-fieldname=item_group]");
            await rightClick(subject);
            assert.equal(await menu.getAttribute("aria-label"), "Columns");
            assert(!await column("Item Group").isChecked());
            await column("Item Group").check();
            assert(await group.isVisible() && await row.locator("[data-fieldname=item_group]").isVisible());
            await page.keyboard.press("Escape");
            await edit();
            await rightClick(group.locator("[data-sort-by]"));
            await column("Item Group").uncheck();
            assert.equal(await toggle(group).getAttribute("data-layout-icon"), "eye");
            await action(1);
            assert(await group.isVisible());
            await rightClick(group.locator("[data-sort-by]"));
            await column("Item Group").uncheck();
            await page.reload();
            await page.locator(".list-row").first().waitFor();
            await group.waitFor({ state: "hidden" });
            assert.equal(await page.locator(".list-row [data-fieldname=item_group]:visible").count(), 0);
            await page.setViewportSize({ width: 390, height: 844 });
            const mobileId = page.locator(".mobile-id-filter > .frappe-control[data-fieldname=name]");
            await mobileId.waitFor();
            await edit();
            await toggle(mobileId).click();
            await action(2);
            await page.reload();
            await mobileId.waitFor({ state: "attached" });
            await mobileId.waitFor({ state: "hidden" });
            // The stock landing page stacks the same data in cards on phones.
            await visit("stock", ".vs-results tbody tr");
            await edit();
            const reserved = page.locator(".vs-results th:nth-child(4)");
            const stockActions = page.locator(".vs-actions");
            await toggle(reserved).click();
            await toggle(stockActions).click();
            await action(2);
            await page.reload();
            await page.locator(".vs-results tbody tr").first().waitFor();
            assert(await stockActions.isHidden());
            const quantities = page.locator(".vs-results td:nth-child(4)");
            assert(await quantities.count() > 0);
            assert(await quantities.evaluateAll(cells => cells.every(cell => !cell.offsetWidth)));
            await page.setViewportSize({ width: 1440, height: 900 });
            assert(await reserved.isHidden());
            await edit();
            await action(0);
            await action(2);
            assert(await reserved.isVisible() && await quantities.first().isVisible() && await stockActions.isVisible());
            await visit("stock?reports=1", ".ce-block .widget-title");
            await edit();
            const card = page.locator(".ce-block:has(.widget-title)").first();
            await toggle(card).click();
            await action(2);
            await page.reload();
            await card.waitFor({ state: "attached" });
            await card.waitFor({ state: "hidden" });
            await edit();
            await toggle(card).click();
            await page.evaluate(() => {
                const write = Storage.prototype.setItem;
                Storage.prototype.setItem = function (key, value) {
                    if (key.startsWith("vector-layout:")) throw new Error("Quota exceeded");
                    return write.call(this, key, value);
                };
            });
            await action(2);
            await page.getByText("Could not save the layout in this browser.", { exact: true }).first().waitFor();
            assert(await toolbar.isVisible());
            await action(1);
            await card.waitFor({ state: "hidden" });
            assert.deepEqual(errors, []);
            console.log("PASS: layout editing, section and tab order, required fields, restore, persistence, column checkboxes, responsive list columns, widgets, UK/EN and mobile.");
        } finally {
            await page.evaluate(value => frappe.db.set_value("User", "Administrator", "language", value), original);
        }
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
