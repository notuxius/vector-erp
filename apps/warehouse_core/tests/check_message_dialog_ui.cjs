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
        const notice = page.locator(".es-toast-container .vector-update-ready");
        const refresh = notice.getByRole("button");
        async function checkPosition() {
            await notice.waitFor();
            await notice.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
            const bounds = await notice.boundingBox();
            const support = await page.locator("#vector-feedback-launcher").boundingBox();
            assert(bounds.x >= 0 && bounds.x + bounds.width <= support.x);
            assert(Math.abs(bounds.y + bounds.height - support.y - support.height) < 15);
        }
        page.on("dialog", async dialog => {
            errors.push("Unexpected browser dialog: " + dialog.type());
            await dialog.dismiss();
        });
        // Exercise Desk's validation, save and document sync without writing to the demo.
        const writes = [];
        await page.route("**/api/method/frappe.desk.form.save.savedocs*", route => {
            const args = new URLSearchParams(route.request().postData());
            const doc = JSON.parse(args.get("doc"));
            writes.push([args.get("action"), doc.name, doc.item_name]);
            delete doc.__unsaved;
            return route.fulfill({json: {docs: [doc]}});
        });
        for (const [lang, label, action, warning, status, discard, caution, cancel, save] of [
            ["uk", "Оновлення готове", "Оновити", "Збережіть документ.", "Статус", "Усе одно оновити",
                "Після оновлення сторінки незбережені зміни буде втрачено.", "Скасувати", "Зберегти й оновити"],
            ["en", "Update ready", "Refresh", "Save the document.", "Status", "Refresh anyway",
                "Refreshing this page will discard your unsaved changes.", "Cancel", "Save and refresh"],
            ["ru", "Обновление готово", "Обновить", "Сохраните документ.", "Статус", "Всё равно обновить",
                "После обновления страницы несохранённые изменения будут потеряны.", "Отмена", "Сохранить и обновить"],
        ]) {
            // The sidebar drops _lang. Reloading here used to revert to the account language.
            await page.goto("/desk/stock?_lang=" + lang);
            await receipts.waitFor();
            assert.equal(await notice.count(), 0);
            await receipts.focus();
            await update();
            await notice.waitFor();
            assert(await receipts.evaluate(link => link === document.activeElement));
            await receipts.click();
            const header = page.locator(".list-row-head:visible").getByText(status, {exact: true}).first();
            await header.waitFor();
            assert(await notice.isVisible());
            const url = page.url();
            assert.equal(new URL(url).searchParams.has("_lang"), false);
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            await update();
            assert.equal(await notice.count(), 1);
            assert.equal(await notice.locator(".es-toast__message").innerText(), label);
            assert.equal(await refresh.innerText(), action);
            assert.equal(await notice.locator(".es-toast__close").count(), 0);
            assert.equal(await notice.locator('use[href="#icon-refresh-cw"]').count(), 1);
            assert.equal(await page.locator(".modal.show").count(), 0);
            await checkPosition();

            await page.evaluate(() => {
                const warning = {message: __("Save the document."), indicator: "orange"};
                frappe.msgprint([warning, JSON.stringify(warning)]);
                frappe.msgprint("Details");
                frappe.msgprint(warning);
            });
            await shown();
            await update();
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
            await Promise.all([page.waitForEvent("domcontentloaded"), refresh.click()]);
            assert.equal(await page.locator("html").getAttribute("lang"), lang);
            await header.waitFor();
            assert.equal(page.url(), url);
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            assert.equal(await notice.count(), 0);

            await page.goto("/desk/item/ITEM-001?_lang=" + lang);
            await page.waitForFunction(() => window.cur_frm?.doc?.name === "ITEM-001");
            await page.evaluate(() => new Promise(resolve => frappe.after_ajax(resolve)));
            await page.evaluate(() => {
                cur_frm.doc.item_name = "Unsaved draft";
                cur_frm.dirty();
            });
            await update();
            await page.setViewportSize({width: 390, height: 844});
            await checkPosition();
            await refresh.click();
            const confirm = page.locator(".modal.show").filter({has: page.locator(".frappe-confirm-message")});
            const saveButton = confirm.getByRole("button", {name: save, exact: true});
            assert.equal(await confirm.locator(".frappe-confirm-message").innerText(), caution);
            assert.equal(await saveButton.locator('use[href="#icon-save"]').count(), 1);
            assert(await confirm.locator(".modal-footer").evaluate(el => el.scrollWidth <= el.clientWidth));
            await confirm.getByRole("button", {name: cancel, exact: true}).click();
            await closed();
            assert.equal(await page.evaluate(() => cur_frm.doc.item_name), "Unsaved draft");
            const group = await page.evaluate(() => {
                const group = cur_frm.doc.item_group;
                cur_frm.doc.item_group = "";
                return group;
            });
            await refresh.click();
            await saveButton.click();
            await shown();
            assert.equal(writes.length, 0);
            assert(await page.evaluate(() => cur_frm.is_dirty() && cur_frm.doc.item_name === "Unsaved draft"));
            await modal.locator(".btn-modal-close").click();
            await closed();
            await page.evaluate(group => { cur_frm.doc.item_group = group; }, group);
            await refresh.click();
            await Promise.all([page.waitForEvent("domcontentloaded"), saveButton.click()]);
            assert.deepEqual(writes.splice(0), [["Save", "ITEM-001", "Unsaved draft"]]);
            await page.waitForFunction(() => window.cur_frm?.doc?.name === "ITEM-001");
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            assert.equal(await notice.count(), 0);
            await page.evaluate(() => {
                cur_frm.doc.item_name = "Unsaved draft";
                cur_frm.dirty();
                cur_frm.disable_save();
            });
            await update();
            await refresh.click();
            assert.equal(await saveButton.count(), 0);
            await Promise.all([page.waitForEvent("domcontentloaded"),
                confirm.getByRole("button", {name: discard, exact: true}).click()]);
            await page.waitForFunction(() => window.cur_frm?.doc?.name === "ITEM-001");
            assert.notEqual(await page.evaluate(() => cur_frm.doc.item_name), "Unsaved draft");
            assert.equal(await notice.count(), 0);
            await page.setViewportSize({width: 1280, height: 720});
        }
        assert.deepEqual(errors, []);
        assert.equal(writes.length, 0);
        console.log("PASS: UK/EN/RU persistent update, cancel, validation, save, discard, route, language and independent dialogs.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
