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
        assert.deepEqual(errors, []);
        console.log("PASS: Wide and narrow reports, aligned column edges, fitted dates, packing buttons and offscreen values.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
