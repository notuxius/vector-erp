// Headless laptop check. Keep the shared rule write isolated from real System Settings.
// The server-side permission and persistence checks run separately in verify_field_rules.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort, adminLogin, setDeskLanguage } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const login = await context.request.post(base + "/api/method/login", {
            form: adminLogin,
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
        const badge = page.locator('.page-title .vector-layout-status[data-theme="blue"]');
        const action = index => toolbar.locator("button").nth(index).click();
        const edit = async () => {
            await page.locator(".vector-appearance-button:visible").click();
            const option = page.locator(".vector-edit-layout:visible");
            await option.waitFor();
            const label = (await option.innerText()).trim();
            await option.click();
            await toolbar.waitFor();
            assert.equal(await toolbar.getAttribute("aria-label"), label);
            assert.equal(await toolbar.getByText(label, { exact: true }).count(), 0);
            assert(await badge.isVisible());
        };
        const tabs = () => page.locator(".form-tabs .nav-link:visible").evaluateAll(nodes => nodes.map(n => n.dataset.fieldname));
        const modules = () => page.locator(".dock-items .dock-item").evaluateAll(nodes => nodes.map(n => n.dataset.layoutModule));
        const tab = id => page.locator('[data-layout-tab="tab:' + id + '"]');
        const toggle = node => node.locator(".vector-layout-toggle");
        const requirement = node => node.locator(".vector-layout-require");
        const menu = page.locator(".vector-column-menu[data-state=open]");
        const column = name => menu.getByRole("checkbox", { name, exact: true });
        const rightClick = node => node.click({ button: "right" });
        const columnGrip = key => page.locator(`[data-layout-column="${key}"] .vector-layout-grip`);
        let headingColors;
        const checkHeading = async (row, label) => {
            // Form grids can replace their initial heading while the document loads.
            const result = await page.waitForFunction(([row, selector]) => {
                const current = [...document.querySelectorAll(row)].find(node =>
                    node.offsetWidth && node.offsetHeight && node.querySelector(selector)?.offsetHeight);
                if (!current) return false;
                const cell = current.querySelector(selector);
                const style = getComputedStyle(cell);
                const background = getComputedStyle(cell.closest(".list-row-head, .grid-static-col, .dt-cell__content, th"));
                return {
                    font: [style.fontSize, style.fontWeight, style.lineHeight],
                    colors: [style.color, background.backgroundColor],
                    height: current.offsetHeight,
                    wraps: [...(current.cells || [])].some(th => {
                        const range = document.createRange();
                        range.selectNodeContents(th.querySelector(".vs-column-title") || th);
                        return range.getBoundingClientRect().height > 20;
                    }),
                };
            }, [row, label]);
            const heading = await result.jsonValue();
            await result.dispose();
            assert.deepEqual(heading.font, ["13px", "500", "18px"], row);
            headingColors ??= heading.colors;
            assert.deepEqual(heading.colors, headingColors, row);
            assert(heading.wraps ? heading.height > 40 : heading.height === 40, row + " height " + heading.height);
        };
        const checkWorkspaceHeading = () => checkHeading(".vs-results thead tr", ".vs-column-title");
        const checkColumnTools = async row => {
            const controls = await row.locator("[data-layout-column]").evaluateAll(cells => cells.map(cell => {
                const middle = node => {
                    const rect = node.getBoundingClientRect();
                    return rect.top + rect.height / 2;
                };
                const grip = cell.querySelector(".vector-layout-grip");
                const buttons = cell.querySelectorAll(".vector-layout-tools button:not([hidden])");
                return [grip, ...buttons].map(node => middle(node) - middle(cell));
            }));
            assert(controls.length >= 2);
            for (const offsets of controls) {
                assert(offsets.length >= 2 && offsets.every(delta => Math.abs(delta) <= 2), JSON.stringify(offsets));
            }
        };
        const checkLocked = async first => {
            const headings = page.locator(".dt-row-header:visible .dt-cell__content");
            const before = await headings.allTextContents();
            await headings.nth(first + 1).dragTo(headings.nth(first));
            assert.deepEqual(await headings.allTextContents(), before, "Dragging a heading outside the editor changed column order");
        };
        const checkInlineColumns = async () => {
            const offsets = await page.locator("[data-layout-column]:is(.list-row-col, th) .vector-layout-tools:visible")
                .evaluateAll(groups => groups.map(group => {
                    const cell = group.parentElement;
                    const handle = cell.querySelector(".vector-layout-grip");
                    const grip = handle.getBoundingClientRect();
                    const range = document.createRange();
                    range.selectNode(handle.nextSibling);
                    const label = range.getBoundingClientRect();
                    const tools = group.getBoundingClientRect();
                    return { label: range.toString().trim(), gripGap: label.left - grip.right,
                        gripShift: (grip.top + grip.bottom - label.top - label.bottom) / 2,
                        multiline: range.getClientRects().length > 1, gap: tools.left - label.right,
                        shift: (tools.top + tools.bottom - label.top - label.bottom) / 2,
                        clearance: cell.getBoundingClientRect().right - tools.right };
                }));
            assert(offsets.length >= 2);
            for (const offset of offsets) {
                assert(offset.label && offset.gripGap >= 0 && offset.gripGap <= 8 && Math.abs(offset.gripShift) <= 3,
                    JSON.stringify(offset));
                // A balanced multiline title can leave space after its longest line.
                assert(offset.clearance >= 0 && offset.gap >= 0 && (offset.multiline || offset.gap <= 8) &&
                    Math.abs(offset.shift) <= 3,
                    JSON.stringify(offset));
            }
        };
        const checkGridLayout = async () => {
            await visit("buying/purchase-order/PO-001", ".grid-heading-row .grid-static-col:visible");
            await checkHeading(".grid-heading-row .data-row:not(.filter-row)", ".grid-static-col[data-fieldname] .static-area");
            const grid = page.locator(".frappe-control[data-fieldname=items] .grid-field").first();
            const rows = () => grid.locator(".data-row").evaluateAll(lines => lines.map(row =>
                [...row.querySelectorAll(":scope > .grid-static-col[data-fieldname]")].map(c => c.dataset.fieldname)
            ).filter(cells => cells.length));
            const before = await rows();
            assert(before.length > 1);
            const [first, second, ...rest] = before[0];
            const moved = [second, first, ...rest];
            const a = columnGrip("grid:items:" + first), b = columnGrip("grid:items:" + second);
            await edit();
            await checkColumnTools(grid.locator(".grid-heading-row"));
            const mandatory = grid.locator(".grid-heading-row [data-fieldname=item_code]");
            assert.equal(await toggle(mandatory).getAttribute("aria-disabled"), "true");
            const warehouse = grid.locator(".grid-static-col[data-fieldname=warehouse]");
            await toggle(warehouse.first()).click();
            // The last column scrolls both drag handles out of view on phones.
            await a.evaluate(el => el.scrollIntoView({inline: "center", block: "center", behavior: "instant"}));
            await b.dragTo(a);
            for (const row of await rows()) assert.deepEqual(row, moved);
            await action(1);
            assert.deepEqual(await rows(), before);
            assert(await warehouse.first().isVisible());
            await edit();
            await toggle(warehouse.first()).click();
            await b.press("Alt+ArrowLeft");
            await action(2);
            assert.equal(await b.count(), 0);
            assert.equal(await page.evaluate(() => cur_frm.is_dirty()), false);
            await page.reload();
            await grid.locator(".grid-heading-row .grid-static-col[data-fieldname]").first().waitFor();
            await page.waitForFunction(field => {
                const grid = cur_frm.fields_dict.items.grid;
                return grid.grid_rows.length && [grid.header_row, ...grid.grid_rows].every(row =>
                    row.row[0].querySelector("[data-fieldname]")?.dataset.fieldname === field);
            }, second);
            for (const row of await rows()) assert.deepEqual(row, moved);
            assert(await warehouse.evaluateAll(cells => cells.length > 1 && cells.every(cell => !cell.offsetWidth)));
            // Frappe can replace the rows again after the initial form load.
            const redrawn = await grid.evaluate(async el => {
                cur_frm.fields_dict.items.grid.reset_grid();
                await new Promise(resolve => requestAnimationFrame(resolve));
                return [...el.querySelectorAll(".data-row:not(.filter-row)")].map(row =>
                    [...row.querySelectorAll(":scope > .grid-static-col[data-fieldname]")]
                        .filter(cell => cell.offsetWidth).map(cell => cell.dataset.fieldname));
            });
            assert.equal(redrawn.length, before.length);
            for (const row of redrawn) assert.deepEqual(row, moved.filter(field => field !== "warehouse"));
            await edit();
            assert.equal(await toggle(warehouse.first()).getAttribute("data-layout-icon"), "pin");
            await action(0);
            await action(2);
            assert(await warehouse.first().isVisible());
            assert.deepEqual(await rows(), before);
            assert.equal(await page.evaluate(() => cur_frm.is_dirty()), false);
        };
        const checkReportLayout = async (title, customer) => {
            const viewport = page.viewportSize();
            await page.setViewportSize({ width: 1440, height: 900 });
            const grid = page.locator(".report-wrapper .datatable");
            const header = grid.locator(".dt-row-header .dt-cell--col-2");
            const order = grid.locator(".dt-row-header .dt-cell--col-1");
            const cells = grid.locator(".dt-scrollable .dt-cell--col-2");
            await visit("stock/query-report/Daily%20Dispatch%20List?company=MTech&include_overdue=1", ".dt-row-0");
            assert(await grid.locator(".dt-row-0").evaluate(row =>
                row.offsetHeight === frappe.query_report.datatable.options.cellHeight),
                "report rows must fit their virtual scroll height");
            await checkHeading(".dt-row-header", ".dt-cell--col-2 .dt-cell__content");
            await checkLocked(1);
            await rightClick(header.locator(".dt-cell__content"));
            assert.equal(await menu.getAttribute("aria-label"), title);
            assert.equal(await menu.getByRole("checkbox").count(),
                await page.evaluate(() => frappe.query_report.get_visible_columns().length));
            assert(await column(customer).evaluate(el => el.checked && el === document.activeElement));
            await page.keyboard.press("Space");
            assert(await header.isHidden() && await cells.first().isHidden());
            assert(!await page.evaluate(() => frappe.query_report.get_visible_columns().some(col => col.id === "customer_name")));
            await page.keyboard.press("Escape");
            await page.reload();
            await order.waitFor();
            await header.waitFor({ state: "hidden" });
            assert(await cells.count() > 0 && !await cells.filter({ visible: true }).count());
            await rightClick(order);
            assert(!await column(customer).isChecked());
            await column(customer).check();
            assert(await header.isVisible() && await cells.first().isVisible());
            await page.keyboard.press("Escape");
            await edit();
            await checkColumnTools(grid.locator(".dt-row-header"));
            const edges = await grid.locator(".dt-row-header, .dt-row-filter, .dt-row-0").evaluateAll(rows =>
                rows.map(row => [...row.children].map(cell => Math.round(cell.getBoundingClientRect().right))));
            assert.equal(edges.length, 3);
            assert.deepEqual(edges[0], edges[1]);
            assert.deepEqual(edges[0], edges[2]);
            await rightClick(order);
            await column(customer).uncheck();
            await page.keyboard.press("Escape");
            assert(await header.isVisible() && await header.evaluate(el => el.classList.contains("vector-layout-muted")));
            assert.equal(await toggle(header).getAttribute("data-layout-icon"), "pin");
            await toggle(header).click();
            await requirement(header).click();
            assert.equal(await toggle(header).getAttribute("aria-disabled"), "true");
            await requirement(header).click();
            await toggle(header).click();
            const filters = page.locator(".page-form:visible");
            await requirement(filters.locator(".frappe-control[data-fieldname=warehouse]")).click();
            for (const width of [1440, 900, 320]) {
                await page.setViewportSize({ width, height: 900 });
                const offsets = await filters.evaluate(form => {
                    const rect = el => el.getBoundingClientRect();
                    return [...form.querySelectorAll(":scope > .frappe-control")].filter(el => el.offsetWidth).map(el => {
                        const field = rect(el.querySelector(".checkbox label, .form-control"));
                        const tools = rect(el.querySelector(".vector-layout-tools"));
                        const next = el.nextElementSibling?.getBoundingClientRect();
                        return { id: el.dataset.fieldname, gap: tools.left - field.right,
                            shift: tools.y + tools.height / 2 - field.y - field.height / 2,
                            clearance: next?.width && next.top < tools.bottom ? next.left - tools.right : null };
                    });
                });
                assert.equal(offsets.length, 4);
                for (const offset of offsets) {
                    assert(offset.gap >= 3 && offset.gap <= 8 && Math.abs(offset.shift) <= 1 &&
                        (offset.clearance === null || offset.clearance >= 8), JSON.stringify({width, ...offset}));
                }
            }
            await action(1);
            assert(await header.isVisible(), "Cancel restores report columns");
            await page.setViewportSize({ width: 1440, height: 900 });
            const originalValues = await cells.allTextContents();
            const verifyMoved = async () => {
                await grid.locator(".dt-row-header .dt-cell--col-1").filter({hasText: customer}).waitFor();
                assert.deepEqual(await grid.locator(".dt-scrollable .dt-cell--col-1").allTextContents(), originalValues);
                assert.equal(await page.evaluate(() => frappe.query_report.get_visible_columns()[0].id), "customer_name");
            };
            await edit();
            const grip = columnGrip("column:customer_name");
            await grip.dragTo(columnGrip("column:sales_order"));
            await verifyMoved();
            await action(2);
            assert.equal(await grip.count(), 0);
            await checkLocked(1);
            await page.reload();
            await verifyMoved();
            await checkLocked(1);
            await edit();
            await grip.press("Alt+ArrowRight");
            assert(await header.locator(".vector-layout-grip").evaluate(el => el === document.activeElement));
            await action(1);
            await verifyMoved();
            await checkLocked(1);
            await edit();
            await action(0);
            await action(2);
            assert((await header.innerText()).includes(customer));

            await visit("stock/item/view/report", ".dt-row-0");
            // The first row can render before the header's ResizeObserver updates the report height.
            await page.waitForFunction(() => {
                const main = document.querySelector(".main-section");
                return main.scrollHeight === main.clientHeight;
            });
            assert(await page.locator(".main-section").evaluate(el => el.scrollHeight === el.clientHeight),
                "Report View must fit below the header");
            await checkHeading(".dt-row-header", ".dt-cell--col-2 .dt-cell__content");
            await checkLocked(2); // Report View also has a checkbox column.
            const ids = () => page.evaluate(() => cur_list.datatable.datamanager.getColumns(true).map(col => col.id));
            const [first, second, ...rest] = await ids();
            await edit();
            await columnGrip("column:" + second).press("Alt+ArrowLeft");
            assert.deepEqual(await ids(), [second, first, ...rest]);
            assert.deepEqual(await page.evaluate(() => cur_list.columns.map(col => col.id)), await ids());
            await action(1);
            assert.deepEqual(await ids(), [first, second, ...rest]);
            await checkLocked(2);
            await page.setViewportSize(viewport);
        };
        const country = page.locator(".std-form-layout .frappe-control[data-fieldname=country]");
        const saved = () => page.evaluate(() => localStorage.getItem("vector-layout:Administrator"));
        await visit("system-settings", "#system-settings-__details-tab");
        const language = async lang => {
            await setDeskLanguage(page, lang);
            await visit("system-settings", "#system-settings-__details-tab");
            assert.equal(await page.locator("html").getAttribute("lang"), lang);
        };
        try {
            await language("uk");
            await checkReportLayout("Колонки", "Клієнт");
            await checkGridLayout();
            await page.setViewportSize({ width: 2560, height: 900 });
            await visit("selling/sales-order", ".list-row-head [data-fieldname=grand_total]");
            await checkHeading(".list-row-head", "[data-sort-by]");
            await edit();
            await checkInlineColumns();
            await page.setViewportSize({ width: 1440, height: 900 });
            await checkInlineColumns();
            await action(1);
            await visit("buying", ".vs-results tbody tr");
            await checkWorkspaceHeading();
            await edit();
            await page.locator(".vb-tabs [data-view=receipts]").click();
            await columnGrip("buy:receipts:pending").waitFor();
            assert.equal(await toggle(page.locator(".vs-results th").first()).getAttribute("data-layout-icon"), "lock-keyhole");
            await checkInlineColumns();
            await checkColumnTools(page.locator(".vs-results thead"));
            await action(1);
            await visit("selling", ".vs-results tbody tr");
            await checkWorkspaceHeading();
            await edit();
            const orderPin = toggle(page.locator(".vector-selling .vs-actions"));
            await page.locator(".vs-heading h2").hover();
            for (const icon of ["pin", "pin-off"]) {
                await orderPin.press("Enter");
                assert.equal(await orderPin.getAttribute("data-layout-icon"), icon);
                assert.equal(await orderPin.evaluate(async el => {
                    await Promise.all(el.getAnimations().map(animation => animation.finished));
                    return getComputedStyle(el).backgroundColor;
                }), "rgba(0, 0, 0, 0)");
            }
            await page.setViewportSize({ width: 1024, height: 900 });
            await checkInlineColumns();
            await action(1);
            await page.setViewportSize({ width: 1440, height: 900 });
            await visit("stock", ".vs-results tbody tr");
            await checkWorkspaceHeading();
            const held = page.locator(".vs-results th:nth-child(4)");
            await held.hover();
            await held.locator('.vector-column-button:has([href="#icon-ellipsis"])').click();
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
            await edit();
            await checkInlineColumns();
            await columnGrip("stock:reserved_stock").press("Alt+ArrowLeft");
            assert.equal(await page.locator(".vs-results th:nth-child(3)").getAttribute("data-column"), "stock:reserved_stock");
            assert.equal(await page.locator(".vs-results td:nth-child(3)").first().getAttribute("data-column"), "stock:reserved_stock");
            await action(1);
            assert.equal(await held.getAttribute("data-column"), "stock:reserved_stock");
            await visit("item/ITEM-001", "#item-purchasing_tab-tab");
            assert(await page.locator(".layout-side-section.right:visible").evaluate(side =>
                side.offsetHeight + side.closest(".page-container").querySelector(".page-head").offsetHeight
                    === side.closest(".main-section").clientHeight), "the form sidebar must fit under the header");
            await page.locator("#item-purchasing_tab-tab").click();
            const purchase = page.locator("#item-purchasing_tab");
            const picker = purchase.locator(".vector-item-suppliers");
            await picker.waitFor();
            const status = page.locator(".page-title .page-indicator-pill:visible");
            const originalStatus = await status.innerText();
            await edit();
            assert.equal(await badge.innerText(), "редагування макету сторінки");
            assert.equal(await status.count(), 0);
            for (const width of [1440, 320]) {
                await page.setViewportSize({ width, height: 900 });
                assert(await badge.evaluate(el => el.getBoundingClientRect().right <= el.parentElement.getBoundingClientRect().right + 1
                    && el.firstElementChild.scrollWidth <= el.firstElementChild.clientWidth + 1));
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
            assert.equal(await toggle(section).getAttribute("data-layout-icon"), "pin");
            assert.equal(await section.evaluate(el => el.classList.contains("collapsed")), collapsed);
            await toggle(section).press("Space");
            assert.equal(await toggle(section).getAttribute("data-layout-icon"), "pin-off");
            await requirement(section).press("Enter");
            assert.equal(await section.evaluate(el => el.classList.contains("collapsed")), collapsed);
            assert(await toggle(section).isDisabled());
            assert(await toggle(tab("purchasing_tab")).isDisabled());
            await requirement(section).press("Space");
            await purchase.locator(".checkbox > label + .vector-layout-inline .vector-layout-toggle").first().click();
            assert.equal(await page.evaluate(() => cur_frm.is_dirty()), false);
            await toggle(picker).click();
            await action(2);
            assert.equal(await badge.count(), 0);
            assert.equal(await status.innerText(), originalStatus);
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
                el.firstElementChild.offsetTop === el.lastElementChild.offsetTop));
            await page.setViewportSize({ width: 1440, height: 900 });
            assert.equal(await toggle(country).getAttribute("aria-label"), "Відкріпити й сховати «Країна»");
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
            assert.equal(await toggle(country).getAttribute("aria-label"), "Закріпити й показати «Країна»");
            assert.equal(await requirement(country).getAttribute("aria-label"), "Зробити «Країна» обов’язковим для всіх");
            await requirement(country).click();
            assert(await toggle(country).isDisabled());
            assert(await country.locator("label.reqd").isVisible());
            assert.equal(await requirement(country).getAttribute("aria-label"), "Зробити «Країна» необов’язковим для всіх");
            await tab("security_tab").locator(".nav-link").press("Alt+ArrowLeft");
            assert.equal((await tabs())[0], "security_tab");
            await action(1);
            assert.deepEqual(await tabs(), before);
            assert.deepEqual(await sections(), originalSections);
            assert.equal(await grip(first).count(), 0);
            assert(await country.isVisible());
            assert.equal(await country.locator("label.reqd").count(), 0);
            assert.deepEqual(JSON.parse(await saved() || "{}"), {});

            // Match native required styling without changing the schema or saving System Settings.
            const precision = details.locator(".frappe-control[data-fieldname=currency_precision]");
            const languageField = details.locator(".frappe-control[data-fieldname=language]");
            const marker = node => node.locator("label").evaluate(label => {
                const style = getComputedStyle(label, "::after");
                return [style.content, style.color];
            });
            const validate = value => page.evaluate(value => {
                const frm = cur_frm;
                const original = frm.doc.currency_precision;
                try {
                    frm.doc.currency_precision = value;
                    return frappe.ui.form.check_mandatory(frm);
                } finally { frm.doc.currency_precision = original; }
            }, value);
            const requests = [];
            await page.route("**/api/method/warehouse_core.field_rules.save*", async route => {
                const body = new URLSearchParams(route.request().postData());
                const fields = JSON.parse(body.get("fields"));
                requests.push([body.get("doctype"), JSON.parse(body.get("previous")), fields]);
                await route.fulfill({json: {message: fields}});
            });
            await edit();
            assert(await requirement(languageField).isHidden());
            await toggle(precision).click();
            await requirement(precision).press("Enter");
            assert(await toggle(precision).isDisabled());
            assert(await validate(""), "draft does not affect document saves");
            await action(2);
            await toolbar.waitFor({state: "detached"});
            assert.deepEqual(requests, [["System Settings", [], ["currency_precision"]]]);
            assert.deepEqual(JSON.parse(await saved()), {});
            await edit();
            await action(0);
            assert(await toggle(precision).isDisabled(), "reset preserves the shared requirement");
            await action(2);
            assert.equal(requests.length, 1);
            await precision.locator("label.reqd").waitFor();
            assert.deepEqual(await marker(precision), await marker(languageField));
            assert.equal(await precision.locator("select").getAttribute("aria-required"), "true");
            assert.equal(await page.evaluate(() => !!cur_frm.get_field("currency_precision").df.reqd || cur_frm.is_dirty()), false);
            assert(await validate("0"), "zero is a value");
            assert(await precision.evaluate(el => {
                el.classList.add("hide-control");
                try { return frappe.ui.form.check_mandatory(cur_frm); }
                finally { el.classList.remove("hide-control"); }
            }), "a conditionally hidden field cannot block a save");
            assert.equal(await validate(""), false);
            const message = page.locator(".modal.show").filter({ hasText: "Відсутні поля" });
            await message.getByText("Кількість десяткових знаків для валют").waitFor();
            await message.locator(".btn-modal-close").click();
            await edit();
            await requirement(precision).click();
            await action(2);
            await toolbar.waitFor({state: "detached"});
            assert.deepEqual(requests[1], ["System Settings", ["currency_precision"], []]);
            assert(await validate(""));
            assert.equal(await precision.locator("label.reqd, [aria-required=true]").count(), 0);
            assert.equal(await languageField.locator("label.reqd").count(), 1);
            assert.deepEqual(JSON.parse(await saved()), {});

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
            assert.equal(await badge.innerText(), "Editing page layout");
            assert.deepEqual(await sections(), reordered);
            assert.match(await grip(second).getAttribute("aria-label"), /^Move /);
            assert((await grip(second).boundingBox()).width >= 30);
            assert.equal(await toggle(country).getAttribute("aria-label"), "Pin and show Country");
            assert.equal(await requirement(country).getAttribute("aria-label"), "Make Country required for everyone");
            assert(await toolbar.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
            await requirement(country).click();
            assert.equal(await requirement(country).getAttribute("aria-label"), "Make Country optional for everyone");
            await action(2);
            await toolbar.waitFor({state: "detached"});
            assert(await country.isVisible());
            await page.setViewportSize({ width: 1440, height: 900 });
            await edit();
            await action(0);
            await action(2);
            assert.deepEqual(await tabs(), before);
            assert.deepEqual(await modules(), dock);
            assert.deepEqual(await sections(), originalSections);
            assert.equal(await country.locator("label.reqd").count(), 1);
            await edit();
            await requirement(country).click();
            await action(2);
            await toolbar.waitFor({state: "detached"});
            assert.equal(await country.locator("label.reqd").count(), 0);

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
            const count = list.locator(".list-row-head .list-count").filter({ hasText: /\d/ });
            await count.waitFor();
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
                    // The first grouped row can appear before the list releases its desktop height.
                    await page.waitForFunction(() => {
                        const main = document.querySelector(".main-section");
                        return main.scrollHeight > main.clientHeight;
                    });
                    assert(await main.evaluate(el => {
                        // Scroll without triggering infinite loading, which changes the header count.
                        el.scrollTop = 100;
                        return el.scrollTop > 0;
                    }), "the phone layout scrolls the page");
                }
                if (width < 768) continue;
                await checkListEdge();
                // Space for the menu must not change the flex widths relative to the data row.
                if (width === 900 || width === 1440) {
                    await list.locator(".list-row-head [data-fieldname=item_group]").hover();
                }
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
            await columnGrip("column:stock_uom").press("Alt+ArrowLeft");
            assert(await list.locator(".list-row-head [data-fieldname=stock_uom] + [data-fieldname=item_group]").isVisible());
            assert(await row.locator("[data-fieldname=stock_uom] + [data-fieldname=item_group]").isVisible());
            await action(1);
            await edit();
            await toggle(page.locator(".list-row-head [data-fieldname=item_group]")).click();
            await action(2);
            await page.reload();
            await page.locator(".list-row").first().waitFor();
            await page.locator(".list-row-head [data-fieldname=item_group]").waitFor({ state: "hidden" });
            assert.equal(await page.locator(".list-row [data-fieldname=item_group]:visible").count(), 0);
            // The menu and pins use the same settings. Changes in a draft respect Cancel.
            const subject = list.locator(".list-row-head .list-row-col.list-subject");
            const group = list.locator(".list-row-head [data-fieldname=item_group]");
            await subject.locator(".vector-column-button").press("Enter");
            assert.equal(await menu.getAttribute("aria-label"), "Columns");
            assert(!await column("Item Group").isChecked());
            await column("Item Group").check();
            assert(await group.isVisible() && await row.locator("[data-fieldname=item_group]").isVisible());
            await page.keyboard.press("Escape");
            await edit();
            await rightClick(group.locator("[data-sort-by]"));
            await column("Item Group").uncheck();
            assert.equal(await toggle(group).getAttribute("data-layout-icon"), "pin");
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
            await page.setViewportSize({ width: 320, height: 844 });
            await columnGrip("column:stock_uom").press("Alt+ArrowLeft");
            assert(await list.locator(".list-row-head [data-fieldname=stock_uom] + [data-fieldname=item_group]").isVisible());
            await columnGrip("column:stock_uom").press("Alt+ArrowRight");
            assert(await mobileId.evaluate(el => el.offsetHeight === el.querySelector("input").offsetHeight),
                "the ID input, operator and layout controls stay on one line");
            await page.setViewportSize({ width: 390, height: 844 });
            await toggle(mobileId).click();
            await action(2);
            await page.reload();
            await mobileId.waitFor({ state: "attached" });
            await mobileId.waitFor({ state: "hidden" });
            await checkReportLayout("Columns", "Customer");
            await checkGridLayout();
            await visit("operations-overview", '.vo-chart[data-chart="payments"] summary');
            const chart = page.locator('.vo-chart[data-chart="payments"]');
            await chart.locator("summary").click();
            await checkHeading(".vo-chart-table thead tr", "th");
            const values = () => chart.locator("tr").evaluateAll(rows =>
                rows.map(row => [...row.cells].map(cell => cell.textContent.trim())));
            const initial = await values();
            assert(initial.length > 1 && initial[0].length === 3);
            await edit();
            await checkColumnTools(chart.locator("thead"));
            await toggle(chart.locator("th").nth(1)).click();
            await chart.locator("th .vector-layout-grip").last().press("Alt+ArrowLeft");
            assert.deepEqual(await values(), initial.map(([month, received, paid]) => [month, paid, received]));
            await action(2);
            assert(await chart.locator("tr > :nth-child(3):visible").count() === 0);
            await edit();
            assert.equal(await toggle(chart.locator("th").nth(2)).getAttribute("data-layout-icon"), "pin");
            await action(0);
            await action(2);
            assert.deepEqual(await values(), initial);
            // The stock landing page stacks the same data in cards on phones.
            await visit("stock", ".vs-results tbody tr");
            await edit();
            await checkInlineColumns();
            const reserved = page.locator(".vs-results th:nth-child(4)");
            const stockActions = page.locator(".vs-actions");
            await toggle(reserved).click();
            await requirement(reserved).click();
            await action(2);
            await page.setViewportSize({ width: 1440, height: 900 });
            await rightClick(reserved);
            assert(await column("Reserved").isDisabled() && await column("Reserved").isChecked());
            await page.keyboard.press("Escape");
            await page.setViewportSize({ width: 390, height: 844 });
            await edit();
            await requirement(reserved).click();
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
            const moduleStyle = selector => page.locator(".vector-layout-module .dock-item" + selector).first()
                .evaluate(el => {
                    const { backgroundColor, boxShadow, color } = getComputedStyle(el);
                    return { backgroundColor, boxShadow, color };
                });
            assert.deepEqual(await moduleStyle(".active"), await moduleStyle(":not(.active)"));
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
            assert.equal(await badge.count(), 0);
            await card.waitFor({ state: "hidden" });
            assert.deepEqual(errors, []);
            console.log("PASS: layout pins, shared and system requirements, save validation, section and tab order, restore, persistence, column checkboxes and reordering in reports, lists and stock, responsive list columns, widgets, UK/EN and mobile.");
        } finally {
            await setDeskLanguage(page);
        }
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
