// Read the service fixture through the same Stock Entry list link a user follows.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort, adminLogin } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;
const labels = {
    uk: "Лише бухгалтер може проводити й скасовувати списання та інвентаризацію.",
    en: "Only an accountant can submit or cancel write-offs and inventory adjustments.",
    ru: "Только бухгалтер может проводить и отменять списания и инвентаризацию.",
};

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1440, height: 900}});
        assert.equal((await context.request.post(base + "/api/method/login", {form: adminLogin})).status(), 200);
        for (const [lang, notice] of Object.entries(labels)) {
            const page = await context.newPage();
            const errors = [];
            page.on("pageerror", error => errors.push(error.message));
            await page.goto(base + "/desk/stock-entry?_lang=" + lang + "&name=TRAIN-SERVICE-ISSUE");
            await page.locator('a[href*="/stock-entry/TRAIN-SERVICE-ISSUE"]:visible').first().click();
            await page.getByText(notice, {exact: true}).first().waitFor();
            await page.evaluate(() => new Promise(resolve => frappe.after_ajax(resolve)));
            assert.deepEqual(await page.evaluate(() =>
                [frappe.boot.lang, cur_frm.doc.name, cur_frm.doc.purpose, !!cur_frm.toolbar.can_cancel()]),
                [lang, "TRAIN-SERVICE-ISSUE", "Material Issue", false]);
            // Exercise create-only field rendering without giving the shared demo account a new role.
            assert.deepEqual(await page.evaluate(async () => {
                await frappe.model.with_doctype("Item");
                const cached = frappe.perm.doctype_perm;
                const previous = cached.Item;
                try {
                    cached.Item = [{read: 1, create: 1, write: 0}];
                    const doc = {doctype: "Item", __islocal: 1};
                    const status = () => frappe.perm.get_field_display_status({fieldname: "item_code"}, doc);
                    const allowed = status();
                    const unchanged = frappe.perm.get_perm("Item")[0].write;
                    cached.Item[0].create = 0;
                    return [allowed, unchanged, status()];
                } finally {
                    if (previous) cached.Item = previous;
                    else delete cached.Item;
                }
            }), ["Write", 0, "Read"]);
            assert.deepEqual(errors, []);
            await page.close();
        }
        console.log("PASS: Stock Entry list opens the protected write-off in UK/EN/RU. Administrator cannot cancel.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
