// Edit only an unsaved, mapped receipt. Check the formatted cell and the recalculated line amount.
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {httpPort, adminLogin, setDeskLanguage} = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const page = await browser.newPage({viewport: {width: 1440, height: 900}});
        assert.equal((await page.request.post(base + "/api/method/login", {form: adminLogin})).status(), 200);
        const cell = page.locator('.frappe-control[data-fieldname="items"]:visible .grid-body .grid-static-col[data-fieldname="qty"]').first();
        const input = cell.locator("input");
        const edit = async key => {
            await cell.click();
            await input.fill("1");
            await input.press(key);
            await input.waitFor({state: "hidden"});
        };
        const check = async qty => {
            await page.waitForFunction(q => {
                const row = cur_frm.doc.items[0];
                return row.qty === q && row.amount === q * row.rate && row.rate > 0;
            }, qty);
            assert.equal((await cell.innerText()).split("\u00a0")[0], String(qty));
            assert(await page.evaluate(() => !!cur_frm.is_new() && cur_frm.doc.items.length === 1));
        };

        for (const [lang, receive, label] of [
            ["uk", "Прийняти", "Прийнята кількість"],
            ["en", "Receive goods", "Accepted Quantity"],
            ["ru", "Принять", "Количество принятых"],
        ]) {
            await setDeskLanguage(page, lang);
            await page.goto(base + "/desk/buying/purchase-order/TRAIN-PO-SPINDLES");
            await page.locator(".vb-progress:visible").getByRole("button", {name: receive, exact: true}).click();
            // The order has the same quantity cell while the mapped receipt is loading.
            await page.waitForFunction(() => window.cur_frm?.doctype === "Purchase Receipt" && cur_frm.is_new()
                && cur_frm.doc.items[0]?.purchase_order === "TRAIN-PO-SPINDLES");
            await cell.waitFor();
            await page.evaluate(() => new Promise(resolve => frappe.after_ajax(resolve)));
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            await check(2);
            await edit("Escape");
            assert.equal(await input.getAttribute("placeholder"), label);
            await check(2);
            await edit("Enter");
            await check(1);
            await page.keyboard.press("Escape");
            await check(2);
            await edit("Enter");
            await check(1);
            await page.keyboard.press("Tab");
            await page.keyboard.press("Escape");
            await check(1);
        }
        console.log("PASS: receipt quantity, amount, Enter, Esc and focus changes in UK/EN/RU.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
