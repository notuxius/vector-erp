const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");

const config = readFileSync(resolve(__dirname, "../.env"), "utf8");
const base = `http://localhost:${config.match(/^HTTP_PORT=(.*)$/m)?.[1].trim() || 8080}`;

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext();
        const absentChannel = await context.request.get(`${base}/api/method/warehouse_core.messaging.receive?channel=verify-no-channel`);
        assert.equal(absentChannel.status(), 404);
        const reply = await context.request.post(`${base}/api/method/login`, {
            form: { usr: "Administrator", pwd: config.match(/^ADMIN_PASSWORD=(.*)$/m)[1].trim() },
        });
        assert.equal(reply.status(), 200);
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        const packingName = "VERIFY-PACKING-UI";
        const returnName = "VERIFY-RETURN-UI";
        await page.route("**/api/method/frappe.desk.form.load.getdoc*", route => {
            const request = route.request();
            const name = [packingName, returnName].find(value => request.url().includes(value) || request.postData()?.includes(value));
            if (!name) return route.continue();
            const doctype = name === packingName ? "Packing Session" : "Return Intake";
            const now = new Date().toISOString();
            return route.fulfill({json: {
                docs: [{doctype, name, docstatus: 0, status: "Packing", company: "MTech",
                    owner: "Administrator", modified: now, creation: now}],
                docinfo: {doctype, name, permissions: {read: 1},
                    assignments: [], attachments: [], communications: [], comments: [], views: [], versions: [],
                    shared: [], assignment_logs: [], attachment_logs: [], info_logs: [], like_logs: [],
                    workflow_logs: [], automated_messages: [], additional_timeline_content: [], milestones: [], tags: ""},
            }});
        });
        let packed = 0;
        await page.route("**/api/method/warehouse_core.packing.progress*", route => route.fulfill({
            json: {message: [{line: "check-line", idx: 1, item_code: "CHECK-SKU", uom: "Nos",
                stock_qty: 1, packed_qty: packed, serialized: 0}]},
        }));
        await page.route("**/api/method/warehouse_core.packing.pack_scan*", route => {
            assert.match(route.request().postData() || "", /CHECK-BARCODE/);
            packed += 1;
            return route.fulfill({json: {message: {item: "CHECK-SKU", qty: 1, uom: "Nos"}}});
        });
        let received = 0;
        await page.route("**/api/method/warehouse_core.returns.start*", route => {
            assert.match(route.request().postData() || "", /20400000000001/);
            return route.fulfill({json: {message: returnName}});
        });
        await page.route("**/api/method/warehouse_core.returns.progress*", route => route.fulfill({
            json: {message: {lines: [{item: "RETURN-SKU", available: 1, received, uom: "Nos"}]}},
        }));
        await page.route("**/api/method/warehouse_core.returns.scan*", route => {
            assert.match(route.request().postData() || "", /RETURN-BARCODE/);
            received += 1;
            return route.fulfill({json: {message: {item: "RETURN-SKU", qty: 1, received, uom: "Nos"}}});
        });
        let imported = 0;
        await page.route("**/api/method/warehouse_core.cod_reconciliation.import_payouts*", route => {
            assert.match(route.request().postData() || "", /VERIFY-CSV/);
            imported += 1;
            return route.fulfill({json: {message: {imported: 1, duplicates: 0}}});
        });
        const overview = async () => {
            const reply = await page.goto(`${base}/desk/operations-overview`);
            assert.equal(reply.status(), 200);
            await page.waitForFunction(() => typeof window.frappe?.db?.set_value === "function");
        };
        await overview();
        const original = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        try {
            for (const [language, labels] of Object.entries({
                en: ["Manufacturing Material Planning", "Enable Commerce", "Enable Agent Access", "Enable Customer Messaging", "Enable Payment Verification", "Enable COD Reconciliation", "Enable Return Intake"],
                uk: ["Планування матеріалів для виробництва", "Увімкнути канали продажів", "Увімкнути доступ для агентів", "Увімкнути повідомлення клієнтів", "Увімкнути перевірку оплат", "Увімкнути звірку післяплати", "Увімкнути приймання повернень"],
            })) {
                await overview();
                await page.evaluate(value => frappe.db.set_value("User", "Administrator", "language", value), language);
                await overview();
                await page.evaluate(() => frappe.set_route("Form", "Automation Settings"));
                for (const label of labels) await page.getByText(label, { exact: true }).first().waitFor();
                await page.evaluate(() => cur_frm.set_value("enable_cod_reconciliation", 1));
                await page.getByText(language === "uk" ? "Автоматично оновлювати відстеження післяплати" : "Refresh COD Tracking Automatically",
                    {exact: true}).first().waitFor();
                await page.evaluate(() => {
                    cur_frm.doc.__unsaved = 0;
                    frappe.boot.vector_cod_enabled = true;
                    frappe.set_route("query-report", "COD Reconciliation", {company: "MTech"});
                });
                const register = language === "uk" ? "Зареєструвати відправлення з післяплатою" : "Register COD Delivery";
                const upload = language === "uk" ? "Імпортувати CSV NovaPay" : "Import NovaPay CSV";
                const confirm = language === "uk" ? "Підтвердити звірку післяплати" : "Confirm COD Reconciliation";
                await page.getByText(language === "uk" ? "Лише випадки, що потребують уваги" : "Show Exceptions Only",
                    {exact: true}).first().waitFor();
                for (const [button, field] of [
                    [register, language === "uk" ? "Очікувана сума післяплати" : "Expected COD Amount"],
                    [confirm, language === "uk" ? "Номер операції в банківській виписці" : "Bank Statement Reference"],
                ]) {
                    await page.getByRole("button", {name: button, exact: true}).click();
                    const dialog = page.getByRole("dialog", {name: button});
                    await dialog.getByText(field, {exact: true}).waitFor();
                    await dialog.locator(".btn-modal-close").click();
                    await dialog.waitFor({state: "hidden"});
                }
                await page.getByRole("button", {name: upload, exact: true}).click();
                const payout = page.getByRole("dialog", {name: upload});
                await payout.getByLabel(language === "uk" ? "CSV-файл NovaPay" : "NovaPay CSV File").setInputFiles({
                    name: "verify.csv", mimeType: "text/csv", buffer: Buffer.from(
                        "reference,waybill,paid_on,gross,fee,net\nVERIFY-CSV,20400000000001,2026-11-25,100,5,95\n"),
                });
                await payout.getByRole("button", {name: upload, exact: true}).click();
                await payout.waitFor({state: "hidden"});
                const uk = language === "uk";
                await page.getByRole("button", {name: uk ? "Меню" : "Menu", exact: true}).first().click();
                const correction = uk ? "Виправити виплату NovaPay" : "Correct NovaPay Payout";
                await page.getByText(correction, {exact: true}).filter({visible: true}).click();
                const correctionDialog = page.getByRole("dialog", {name: correction});
                await correctionDialog.getByText(uk ? "Причина виправлення" : "Correction Reason", {exact: true}).waitFor();
                await correctionDialog.locator(".btn-modal-close").click();
                const waybillButton = uk ? "Сканувати ТТН повернення" : "Scan Return Waybill";
                const returnScanner = uk ? "Сканувати повернені товари" : "Scan Returned Items";
                const barcode = uk ? "Штрихкод або серійний номер" : "Barcode or Serial Number";
                received = 0;
                await page.setViewportSize({width: 390, height: 820});
                await page.evaluate(() => {
                    frappe.boot.vector_returns_enabled = true;
                    frappe.set_route("query-report", "Return Intake Queue", {company: "MTech"});
                });
                await page.getByRole("button", {name: waybillButton, exact: true}).click();
                const lookup = page.getByRole("dialog", {name: waybillButton});
                await lookup.getByLabel(uk ? "ТТН" : "Waybill", {exact: true}).fill("20400000000001");
                await page.setViewportSize({width: 1280, height: 720});
                await lookup.getByRole("button", {name: uk ? "Прийняти повернення" : "Receive Return", exact: true}).click();
                await page.getByRole("table", {name: uk ? "Хід приймання повернення" : "Return Progress"}).waitFor();
                await page.getByRole("button", {name: returnScanner, exact: true}).click();
                const incoming = page.getByRole("dialog", {name: returnScanner});
                await incoming.getByLabel(barcode, {exact: true}).fill("RETURN-BARCODE");
                await incoming.getByLabel(barcode, {exact: true}).press("Enter");
                await incoming.getByRole("status").getByText(/RETURN-SKU/).waitFor();
                await incoming.getByLabel(barcode, {exact: true}).fill("RETURN-BARCODE");
                await incoming.getByLabel(barcode, {exact: true}).press("Enter");
                await incoming.getByRole("status").getByText(/RETURN-SKU.*2/).waitFor();
                assert.equal(received, 2);
                await incoming.locator(".btn-modal-close").click();
                const prepareReturn = uk ? "Підготувати складське повернення" : "Prepare Stock Return";
                await page.getByRole("button", {name: prepareReturn, exact: true}).click();
                const disposition = page.getByRole("dialog", {name: prepareReturn});
                await disposition.getByText(uk ? "Рішення щодо повернення" : "Return Disposition", {exact: true}).waitFor();
                await disposition.locator(".btn-modal-close").click();
                await page.evaluate(() => frappe.new_doc("Commerce Channel"));
                await page.getByText(language === "uk" ? "Джерело замовлень" : "Order Source", { exact: true }).first().waitFor();
                await page.evaluate(() => cur_frm.set_value("provider", "Prom.ua"));
                await page.getByText(language === "uk" ? "Автоматично імпортувати замовлення Prom.ua" : "Import Prom.ua Orders Automatically", { exact: true }).first().waitFor();
                await page.evaluate(() => {
                    cur_frm.doc.__unsaved = 0;
                    frappe.new_doc("Order Direct Cost");
                });
                await page.getByText(language === "uk" ? "Вид прямої витрати" : "Direct Cost Type", { exact: true }).first().waitFor();
                await page.evaluate(() => frappe.new_doc("Messaging Channel"));
                await page.getByText(language === "uk" ? "Сервіс повідомлень" : "Messaging Provider", { exact: true }).first().waitFor();
                const scan = language === "uk" ? "Сканувати товари пакунка" : "Scan Package Items";
                packed = 0;
                await page.evaluate(name => frappe.set_route("Form", "Packing Session", name), packingName);
                await page.getByRole("table", {name: language === "uk" ? "Хід пакування" : "Packing Progress"}).waitFor();
                const scanButton = page.getByRole("button", {name: scan, exact: true});
                await scanButton.click();
                const scanner = page.getByRole("dialog", {name: scan});
                const input = scanner.getByLabel(barcode, {exact: true});
                await input.fill("CHECK-BARCODE");
                await input.press("Enter");
                await scanner.getByRole("status").getByText(/CHECK-SKU/).waitFor();
                assert.equal(packed, 1);
            }
        } finally {
            await overview();
            await page.evaluate(value => frappe.db.set_value("User", "Administrator", "language", value), original);
        }
        assert.equal(imported, 2);
        assert.deepEqual(errors, []);
        console.log("PASS: MTech overview, automation, commerce, messaging, packing, COD reconciliation, and scan-to-return in Ukrainian and English.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
