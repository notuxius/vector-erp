// Replay Desk's installed update listeners in this browser only.
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {httpPort, adminLogin} = require("../../../scripts/local_demo.cjs");

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const page = await browser.newPage({baseURL: "http://localhost:" + httpPort});
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        assert.equal((await page.request.post("/api/method/login", {form: adminLogin})).status(), 200);
        await page.goto("/desk/stock");
        await page.waitForFunction(() => window.frappe?.db?.set_value);
        const original = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        const language = lang => page.evaluate(value =>
            frappe.db.set_value("User", "Administrator", "language", value), lang);
        const modal = page.locator(".modal.show").filter({has: page.locator(".msgprint")});
        const area = modal.locator(".msgprint");
        const update = () => page.evaluate(() => {
            for (const listener of frappe.realtime.socket.listeners("version-update")) listener();
        });
        const shown = () => page.waitForFunction(() => frappe.msg_dialog?.display);
        const closed = () => page.locator(".modal-backdrop").waitFor({state: "detached"});
        try {
            for (const lang of ["uk", "en"]) {
                const uk = lang === "uk";
                await language(lang);
                await page.reload();
                await page.waitForFunction(() => window.frappe?.realtime?.socket?.listeners("version-update").length);
                await update();
                await shown();
                await update();
                assert.equal(await modal.locator(".modal-title").innerText(), uk ? "Версія оновлена" : "Version Updated");
                assert.equal(await area.innerText(), uk
                    ? "Застосунок оновлено до нової версії, будь ласка, оновіть цю сторінку"
                    : "The application has been updated to a new version, please refresh this page");
                assert.equal(await area.locator("hr").count(), 0);
                const refresh = modal.getByRole("button", {name: uk ? "Оновити" : "Refresh", exact: true});
                assert.equal(await refresh.getAttribute("data-variant"), "solid");
                assert.equal(await refresh.locator('use[href="#icon-refresh-cw"]').count(), 1);
                assert.equal(await modal.locator(".btn-modal-close").isVisible(), false);
                await page.keyboard.press("Escape");
                await closed();

                await page.evaluate(() => {
                    const warning = {message: __("Save the document."), indicator: "orange"};
                    frappe.msgprint([warning, JSON.stringify(warning)]);
                    frappe.msgprint("Details");
                    frappe.msgprint(warning);
                });
                await shown();
                assert.equal(await area.textContent(), (uk ? "Збережіть документ." : "Save the document.") + "Details");
                assert.equal(await area.locator("hr").count(), 1);
                assert.equal(await modal.locator(".modal-footer").isVisible(), false);
                await modal.locator(".btn-modal-close").click();
                await closed();

                await page.evaluate(() => {
                    frappe.msgprint({message: "Details", secondary_action: {
                        label: __("Close"), action: () => frappe.hide_msgprint(),
                    }});
                });
                await shown();
                await modal.locator(".btn-modal-secondary").click();
                await closed();
                await update();
                await shown();
                assert.equal(await modal.locator(".btn-modal-secondary").isVisible(), false);
                await Promise.all([page.waitForEvent("domcontentloaded"), refresh.click()]);
                await page.waitForFunction(() => window.frappe?.db?.set_value);
            }
            assert.deepEqual(errors, []);
            console.log("PASS: UK/EN update notice, refresh, repeated and distinct messages, and popup controls.");
        } finally {
            await language(original);
        }
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
