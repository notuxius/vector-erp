const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort, adminLogin } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 2200, height: 900}});
        const login = await context.request.post(base + "/api/method/login", {form: adminLogin});
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.addInitScript(() => localStorage.container_fullwidth = "true");
        await page.goto(base + "/desk/stock/query-report/Daily%20Dispatch%20List?company=MTech&include_overdue=1");
        await page.locator("button[data-packing-order]").first().waitFor();
        await page.evaluate(() => document.fonts.ready);

        const fit = index => page.locator(`.dt-cell--header-${index} .dt-cell__resize-handle`).dblclick();
        const [date, packing] = await page.evaluate(() => ["delivery_date", "packing"].map(id =>
            frappe.query_report.datatable.getColumns().find(column => column.id === id).colIndex));
        await fit(date);
        await fit(packing);
        for (const width of [2200, 2050]) {
            await page.setViewportSize({width, height: 900});
            await page.waitForFunction(() => {
                const t = frappe.query_report.datatable;
                return t.header.clientWidth === t.datatableWrapper.clientWidth;
            });
            await page.evaluate(([date, packing]) => {
                const table = frappe.query_report.datatable;
                const body = table.bodyScrollable;
                const row = body.querySelector(".dt-row");
                if (body.clientWidth !== table.datatableWrapper.clientWidth || row.offsetWidth !== body.clientWidth)
                    throw Error("Wide reports must fill their available width");
                for (const cell of row.children) {
                    const i = cell.dataset.colIndex;
                    for (const other of table.header.querySelectorAll(".dt-cell--col-" + i)) {
                        if (Math.abs(other.getBoundingClientRect().right - cell.getBoundingClientRect().right) > 1)
                            throw Error("Misaligned header or filter for column " + i);
                    }
                }
                const textWidths = [...table.wrapper.querySelectorAll(`.dt-cell--col-${date}:not(.dt-cell--filter) .dt-cell__content`)]
                    .map(el => {
                        const range = document.createRange();
                        range.selectNodeContents(el.firstChild);
                        return range.getBoundingClientRect().width;
                    });
                if (row.children[date].offsetWidth > Math.ceil(Math.max(...textWidths)) + 16)
                    throw Error("Dispatch Date reserves space for an invisible menu");
                const pack = row.children[packing];
                if (pack.offsetWidth !== table.getColumn(packing).width + 1 ||
                    pack.querySelector("button").getBoundingClientRect().right > pack.getBoundingClientRect().right)
                    throw Error("Packing button must fit at the right edge");
            }, [date, packing]);
        }
        await page.setViewportSize({width: 1440, height: 900});
        const columns = await page.evaluate(() => frappe.query_report.datatable.getColumns()
            .filter(c => c.resizable).map(c => c.colIndex));
        for (const index of columns) {
            // Scroll the data pane, which also moves the header above it.
            await page.evaluate(i => {
                const table = frappe.query_report.datatable;
                const body = table.bodyScrollable;
                const header = table.header.querySelector(".dt-cell--header-" + i);
                const right = header.getBoundingClientRect().right - body.getBoundingClientRect().left;
                if (right >= body.clientWidth) body.scrollLeft += right - body.clientWidth / 2;
            }, index);
            await fit(index);
        }
        assert.deepEqual(await page.evaluate(() => {
            const table = frappe.query_report.datatable;
            return [...table.wrapper.querySelectorAll(".dt-cell:not(.dt-cell--filter) .dt-cell__content")]
                .filter(el => el.scrollWidth > el.clientWidth).map(el => el.textContent.trim());
        }), [], "Every header, formatted value and packing button fits");
        assert(await page.locator("button[data-packing-order]").first().evaluate(button =>
            button.getBoundingClientRect().right <= button.closest(".datatable").getBoundingClientRect().right));

        // A shorter string can be wider, even when its row hasn't been rendered yet.
        await page.evaluate(() => {
            const host = document.body.appendChild(document.createElement("div"));
            host.id = "test-table";
            host.style.cssText = "position:fixed; inset:0; width:240px; z-index:9999";
            new frappe.DataTable(host, {serialNoColumn: false, columns: [{name: "Item", width: 50}],
                data: Array.from({length: 250}, (_, i) => [i === 249 ? "W".repeat(25) : "i".repeat(40)])});
        });
        const last = page.locator("#test-table .dt-cell--0-249 .dt-cell__content");
        assert.equal(await last.count(), 0);
        await page.locator("#test-table .dt-cell__resize-handle").dblclick();
        await page.locator("#test-table .dt-scrollable").evaluate(body => body.scrollTop = body.scrollHeight);
        assert(await last.evaluate(el => el.scrollWidth <= el.clientWidth));
        // Enter through Stock so the page and report are checked in the same language.
        const menu = page.locator('.es-menu[data-state="open"]');
        const customer = page.locator(".dt-row-header .dt-cell--header-2");
        const more = customer.locator(".vector-column-button");
        for (const [lang, name, freeze, unfreeze] of [
            ["uk", "Меню колонки «Клієнт»", "Закріпити колонку", "Відкріпити колонку"],
            ["ru", "Меню столбца «Клиент»", "Закрепить столбец", "Открепить столбец"],
            ["en", "Column menu for Customer", "Freeze column", "Unfreeze column"],
        ]) {
            await page.goto(base + "/desk/stock?_lang=" + lang);
            await page.locator('.vector-stock .vs-actions button:has([href="#icon-truck"])').click();
            await page.locator(".dt-row-0").first().waitFor();
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            await customer.hover();
            assert.equal(await more.getAttribute("aria-label"), name);
            assert.equal(await more.locator('use[href="#icon-ellipsis"]').count(), 1);
            assert(await more.evaluate(button => {
                const rect = button.getBoundingClientRect();
                const cell = button.closest(".dt-cell--header").getBoundingClientRect();
                return rect.height === 28 && Math.abs(rect.top + rect.height / 2 - cell.top - cell.height / 2) <= 1
                    && rect.right <= cell.right - 5;
            }));
            await more.press("Enter");
            await menu.getByText(freeze, {exact: true}).click();
            await customer.hover();
            await more.click();
            await menu.getByText(unfreeze, {exact: true}).click();
            await more.press("ArrowDown");
            await menu.waitFor();
            await page.keyboard.press("Escape");
            assert(await more.evaluate(button => button === document.activeElement));
        }
        assert.deepEqual(errors, []);
        console.log("PASS: Wide and narrow reports, aligned column edges, fitted dates, packing buttons, offscreen values and column menus in UK/RU/EN.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
