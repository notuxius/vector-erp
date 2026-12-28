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
        const modal = page.locator(".modal.show").filter({has: page.locator(".msgprint")});
        const area = modal.locator(".msgprint");
        const update = () => page.evaluate(() => {
            for (const listener of frappe.realtime.socket.listeners("version-update")) listener();
        });
        const shown = () => page.waitForFunction(() => frappe.msg_dialog?.display);
        const closed = () => page.locator(".modal-backdrop").waitFor({state: "detached"});
        const receipts = page.locator('.body-sidebar a[href="/desk/stock/purchase-receipt"]');
        for (const [lang, title, message, action, warning, status] of [
            ["uk", "Версія оновлена", "Застосунок оновлено до нової версії, будь ласка, оновіть цю сторінку",
                "Оновити", "Збережіть документ.", "Статус"],
            ["en", "Version Updated", "The application has been updated to a new version, please refresh this page",
                "Refresh", "Save the document.", "Status"],
            ["ru", "Обновленная версия", "Приложение было обновлено до новой версии, пожалуйста, обновите эту страницу",
                "Обновить", "Сохраните документ.", "Статус"],
        ]) {
            // The sidebar drops _lang. Reloading here used to revert to the account language.
            await page.goto("/desk/stock?_lang=" + lang);
            await receipts.click();
            const header = page.locator(".list-row-head:visible").getByText(status, {exact: true}).first();
            await header.waitFor();
            const url = page.url();
            assert.equal(new URL(url).searchParams.has("_lang"), false);
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            await update();
            await shown();
            await update();
            assert.equal(await modal.locator(".modal-title").innerText(), title);
            assert.equal(await area.innerText(), message);
            assert.equal(await area.locator("hr").count(), 0);
            const refresh = modal.getByRole("button", {name: action, exact: true});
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
            assert.equal(await area.textContent(), warning + "Details");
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
            assert.equal(await page.locator("html").getAttribute("lang"), lang);
            await header.waitFor();
            assert.equal(page.url(), url);
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
        }
        assert.deepEqual(errors, []);
        console.log("PASS: UK/EN/RU update notice, language and route after refresh, repeated and distinct messages, and popup controls.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
