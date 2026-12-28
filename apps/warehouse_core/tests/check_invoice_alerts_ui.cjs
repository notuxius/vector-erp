// Navigate from Buying and inspect a new rule without saving credentials or sending anything.
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {httpPort, adminLogin} = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext();
        const login = await context.request.post(base + "/api/method/login", {form: adminLogin});
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        page.setDefaultTimeout(16000);
        const go = () => page.goto(base + "/desk/buying");
        await go();
        await page.waitForFunction(() => window.frappe?.db?.set_value);
        const original = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        const language = lang => page.evaluate(value =>
            frappe.db.set_value("User", "Administrator", "language", value), lang);
        try {
            for (const [lang, settings, log, email, notify, token, status] of [
                ["uk", "Сповіщення про рахунки", "Журнал сповіщень", "Сповіщати електронною поштою",
                    "Сповіщати", "Токен доступу WhatsApp", "Сервіс прийняв повідомлення"],
                ["ru", "Уведомления о счетах", "Журнал уведомлений", "Уведомлять по электронной почте",
                    "Уведомлять", "Токен доступа WhatsApp", "Сервис принял сообщение"],
                ["en", "Invoice alerts", "Alert log", "Notify by email",
                    "Notify", "WhatsApp access token", "Accepted by provider"],
            ]) {
                await language(lang);
                for (const [label, dt] of [[log, "Invoice Alert"], [settings, "Invoice Alert Rule"]]) {
                    await go();
                    const panel = page.locator(".vector-buying:visible");
                    await panel.locator('.vb-tabs button[data-view="payments"]').click();
                    await panel.locator('.vs-results[aria-busy="false"]').waitFor();
                    const button = panel.getByRole("button", {name: label, exact: true});
                    assert.equal(await button.locator("svg").count(), 1, label);
                    await button.click();
                    await page.waitForFunction(name => window.cur_list?.doctype === name && !frappe.request.ajax_count, dt);
                    assert.equal(await page.evaluate(() => __("Accepted by provider")), status);
                    if (lang !== "en") assert.notEqual(await page.evaluate(name => __(name), dt), dt);
                }
                await page.evaluate(() => frappe.new_doc("Invoice Alert Rule"));
                await page.waitForFunction(() => window.cur_frm?.doctype === "Invoice Alert Rule" && cur_frm.is_new());
                const field = name => page.locator('.frappe-control[data-fieldname="' + name + '"]:visible').first();
                await field("send_email").getByText(email, {exact: true}).waitFor();
                for (const channel of ["telegram", "viber", "whatsapp"]) {
                    const switchField = field("send_" + channel);
                    assert((await switchField.innerText()).includes(notify));
                    await switchField.locator("input[type=checkbox]:visible").check();
                    await field(channel + "_token").waitFor();
                }
                assert((await field("whatsapp_token").innerText()).includes(token));
                assert(!await page.evaluate(() => Boolean(cur_frm.doc.enabled)));
                await page.evaluate(() => { cur_frm.doc.__unsaved = 0; });
            }
            assert.deepEqual(errors, []);
        } finally {
            await language(original);
        }
        console.log("PASS: Buying → Payment queue → invoice alert rules and log in UK/RU/EN.");
    } finally {
        await browser.close();
    }
})().catch(error => {console.error(error); process.exitCode = 1;});
