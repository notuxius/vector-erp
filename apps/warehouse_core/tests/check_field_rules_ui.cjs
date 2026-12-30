// Check Desk controls without changing any shared rules or user assignments.
// verify_field_rules exercises the server with a real non-manager and rolls back.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort, adminLogin } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;
const labels = {
    uk: ["Зробити «Назва товару» обов’язковим для всіх", "Зробити «Назва товару» необов’язковим для всіх"],
    en: ["Make Item Name required for everyone", "Make Item Name optional for everyone"],
    ru: ["Сделать «Название товара» обязательным для всех", "Сделать «Название товара» необязательным для всех"],
};

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: {width: 1440, height: 900} });
        assert.equal((await context.request.post(base + "/api/method/login", { form: adminLogin })).status(), 200);
        // Keep the single-item link's filter in this context. Other list tests need the full catalog.
        await context.route("**/api/method/frappe.model.utils.user_settings.save*", route => {
            const params = new URLSearchParams(route.request().postData());
            if (params.get("doctype") !== "Item") return route.continue();
            return route.fulfill({json: {message: JSON.parse(params.get("user_settings"))}});
        });
        for (const [lang, [add, remove]] of Object.entries(labels)) {
            const page = await context.newPage();
            page.setDefaultTimeout(20000);
            const errors = [];
            page.on("pageerror", error => errors.push(error.message));
            await page.addInitScript(() => {
                localStorage.setItem("vector-layout:Administrator", JSON.stringify({
                    '["Form","Item"]': {required: ["field:item_name", "picker:supplier_items"]},
                }));
            });
            await page.goto(base + "/desk/item?_lang=" + lang + "&name=ITEM-001");
            await page.locator('a[href$="/ITEM-001"]:visible').first().click();
            const field = page.locator('.std-form-layout .frappe-control[data-fieldname="item_name"]');
            await field.waitFor();
            await page.evaluate(() => new Promise(resolve => frappe.after_ajax(resolve)));
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            assert.equal(await field.locator("label.reqd").count(), 0);
            const edit = async () => {
                await page.locator(".vector-appearance-button:visible").click();
                await page.locator(".vector-edit-layout:visible").click();
                await page.locator(".vector-layout-toolbar").waitFor();
            };
            const cancel = () => page.locator(".vector-layout-toolbar button").nth(1).click();
            const star = field.locator(".vector-layout-require");
            await edit();
            assert.equal(await star.getAttribute("aria-label"), add);
            assert.equal(await star.getAttribute("data-vector-tooltip"), add);
            await star.click();
            assert.equal(await star.getAttribute("aria-label"), remove);
            assert.equal(await star.getAttribute("data-layout-icon"), "circle-minus");
            assert(await field.locator(".vector-layout-toggle").isDisabled());
            await cancel();
            assert.equal(await field.locator("label.reqd").count(), 0);
            // Render the same editor with the manager role absent in this tab.
            await page.evaluate(() => {
                const hasRole = frappe.user.has_role.bind(frappe.user);
                frappe.user.has_role = role => role !== "System Manager" && hasRole(role);
            });
            await edit();
            assert(await star.isHidden());
            assert.equal(await page.locator(".std-form-layout .frappe-control > .vector-layout-tools .vector-layout-require:visible").count(), 0);
            await field.locator(".vector-layout-toggle").click();
            assert.equal(await field.locator(".vector-layout-toggle").getAttribute("data-layout-icon"), "pin");
            await cancel();
            assert.deepEqual(errors, []);
            await page.close();
        }
        console.log("PASS: administrator field controls, legacy preferences, cancellation and personal visibility in UK/EN/RU.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
