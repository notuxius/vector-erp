// Exercise the real Supplier link search. All Item changes stay in the unsaved form.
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
        page.setDefaultTimeout(12500);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.goto(base + "/desk/stock");
        await page.waitForFunction(() => window.frappe?.db?.set_value);
        const original = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        const language = lang => page.evaluate(value =>
            frappe.db.set_value("User", "Administrator", "language", value), lang);
        const picker = page.locator(".vector-item-suppliers");
        const panel = page.locator('.es-combobox__panel[data-state="open"]');
        const rows = () => page.evaluate(() => (cur_frm.doc.supplier_items || [])
            .map(row => [row.supplier, row.supplier_part_no || ""]));
        try {
            for (const lang of ["uk", "en"]) {
                await language(lang);
                await page.goto(base + "/desk/item/ITEM-001");
                await page.locator("#item-purchasing_tab-tab").click();
                await picker.waitFor();
                assert.equal(await page.locator("html").getAttribute("lang"), lang);
                assert.equal(await picker.locator("label").innerText(), lang === "uk" ? "Постачальники" : "Suppliers");
                assert.equal(await page.evaluate(() => cur_frm.is_dirty()), false);
                // A second supplier exists only in this browser, even on a freshly seeded demo.
                await page.evaluate(() => {
                    frappe.model.clear_table(cur_frm.doc, "supplier_items");
                    cur_frm.add_child("supplier_items", {supplier: "Sample A", supplier_part_no: "A-42"});
                    cur_frm.refresh_field("supplier_items");
                });
                const pills = picker.locator(".es-combobox__pill");
                assert.equal(await pills.innerText(), "Sample A");
                await picker.locator(".es-combobox--multi").click();
                const sample = panel.getByRole("option").filter({hasText: "Sample A"});
                assert.equal(await sample.getAttribute("aria-selected"), "true");
                await sample.click();
                assert.deepEqual(await rows(), []);
                await sample.click();
                await panel.locator("input").fill("NO-SUCH-SUPPLIER-42");
                await panel.getByText(/NO-SUCH-SUPPLIER-42/).waitFor();
                await panel.locator("input").fill("Постачальник");
                await panel.getByRole("option").filter({hasText: "Постачальник"}).first().click();
                assert.deepEqual(await rows(), [["Sample A", "A-42"], ["Постачальник", ""]]);
                assert.equal(await pills.count(), 2);
                await panel.getByRole("button", {name: lang === "uk" ? "Очистити все" : "Clear All"}).click();
                assert.deepEqual(await rows(), []);
                await page.keyboard.press("Escape");
                await page.evaluate(async () => {
                    const row = cur_frm.add_child("supplier_items");
                    cur_frm.refresh_field("supplier_items");
                    await frappe.model.set_value(row.doctype, row.name, "supplier", "Постачальник");
                });
                assert.equal(await pills.innerText(), "Постачальник");
                await page.evaluate(() => cur_frm.set_df_property("supplier_items", "read_only", 1));
                await picker.waitFor({state: "hidden"});
            }
            assert.deepEqual(errors, []);
            console.log("PASS: Item supplier multi-select, search, part numbers, manual rows and read-only mode in UK and EN.");
        } finally {
            await language(original);
        }
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
