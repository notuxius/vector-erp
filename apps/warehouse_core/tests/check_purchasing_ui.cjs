// The browser only prepares drafts. Posted vouchers are exercised by verify_purchasing.
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {httpPort, adminLogin, setDeskLanguage} = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1440, height: 920}});
        const login = await context.request.post(base + "/api/method/login", {form: adminLogin});
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        page.setDefaultTimeout(18000);
        const go = route => page.goto(base + "/desk/buying" + route);
        const panel = page.locator(".vector-buying:visible");
        const ready = () => panel.locator('.vs-results[aria-busy="false"]').waitFor();
        const tab = async view => {
            await panel.locator('.vb-tabs button[data-view="' + view + '"]').click();
            await ready();
        };
        const columnLayouts = async () => {
            const layout = page.locator(".vector-layout-toolbar");
            const edit = async () => {
                await page.locator(".vector-appearance-button:visible").click();
                await page.locator(".vector-edit-layout:visible").click();
                await layout.waitFor();
            };
            const action = index => layout.locator("button").nth(index).click();
            const grip = key => panel.locator(`[data-layout-column="buy:${key}"] .vector-layout-grip`);
            const headers = panel.locator("th[data-column]");
            const order = () => headers.evaluateAll(cells => cells.map(c => c.dataset.column));
            const aligned = async () => {
                const keys = await order();
                const rows = await panel.locator("tbody tr").evaluateAll(rows => rows.map(row =>
                    [...row.querySelectorAll("td[data-column]")].map(cell => cell.dataset.column)));
                for (const row of rows) assert.deepEqual(row, keys);
            };
            const values = () => panel.locator("tbody tr").first().evaluate(row => Object.fromEntries(
                [...row.querySelectorAll("td[data-column]")].map(cell => [cell.dataset.column, [cell.dataset.label, cell.innerText]])));
            const before = await order();
            await headers.nth(1).dragTo(headers.first());
            assert.deepEqual(await order(), before);
            await edit();
            for (const [name, count] of [["orders", 5], ["receipts", 6], ["payments", 6], ["needs", 8]]) {
                await tab(name);
                const grips = headers.locator(".vector-layout-grip:visible");
                await grips.nth(count - 1).waitFor();
                assert.equal(await grips.count(), count);
                assert.equal(await panel.locator("th:first-child .vector-layout-grip").count(), 0);
                const [a, b, ...rest] = await order();
                await grips.nth(1).press("Alt+ArrowLeft");
                assert.deepEqual(await order(), [b, a, ...rest]);
                await aligned();
            }
            await action(1);
            assert.deepEqual(await order(), before);
            await tab("orders");
            const initial = await order();
            assert.equal(initial[0], "buy:orders:delivery");
            const original = await values();
            await edit();
            await grip("orders:payment").dragTo(grip("orders:delivery"));
            const moved = [initial[1], initial[0], ...initial.slice(2)];
            assert.deepEqual(await order(), moved);
            await action(2);
            assert.equal(await panel.locator("th .vector-layout-grip").count(), 0);
            await tab("receipts");
            assert.equal((await order())[0], "buy:receipts:delivery");
            await tab("orders");
            assert.deepEqual(await order(), moved);
            assert.deepEqual(await values(), original);
            await aligned();
            await page.reload();
            await ready();
            await tab("orders");
            await panel.locator('th:nth-child(2)[data-column="buy:orders:payment"]').waitFor();
            await headers.nth(1).dragTo(headers.first());
            assert.deepEqual(await order(), moved);
            await page.setViewportSize({width: 390, height: 845});
            await edit();
            await grip("orders:payment").waitFor();
            assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
            await action(0);
            await action(2);
            await page.setViewportSize({width: 1440, height: 920});
            assert.deepEqual(await order(), initial);
            await tab("needs");
        };
        try {
            const supplierMail = {
                uk: ["Додати постачальника", "Запит пропозицій", "Просимо у відповідь", "Рахунок із пошти", "Прикріпити рахунок"],
                ru: ["Добавить поставщика", "Запрос предложений", "Просим в ответном", "Счёт из почты", "Прикрепить счёт"],
                en: ["Add Supplier", "Request for Quotation", "Please reply with", "Invoice from email", "Attach invoice"],
            };
            for (const [lang, module, heading, demand, available, negative, zero, toBuy] of [
                ["uk", "Закупівлі", "Потреба в закупівлі", "Зобов’язання", "Доступно", "Від’ємна доступність", "Нульова доступність", "До закупівлі"],
                ["ru", "Закупки", "Потребность в закупке", "Обязательства", "Доступно", "Отрицательная доступность", "Нулевая доступность", "К закупке"],
                ["en", "Buying", "Replenishment", "Committed quantity", "Available", "Negative availability", "Zero availability", "To purchase"],
            ]) {
                await setDeskLanguage(page, lang);
                await page.goto(base + "/desk/stock");
                await page.locator("#desk-dock").getByRole("button", {name: module, exact: true}).click();
                await ready();
                assert.equal(await panel.locator("h2").innerText(), heading);
                const [orderStatus, ...lists] = {
                    uk: ["Стан замовлень", "Постачальники", "Заявки на товари", "Запити пропозицій",
                        "Пропозиції постачальників", "Замовлення постачальникам", "Надходження товарів"],
                    ru: ["Статус заказов", "Поставщики", "Заявки на товары", "Запросы предложений",
                        "Предложения поставщиков", "Заказы поставщикам", "Поступления товаров"],
                    en: ["Order status", "Suppliers", "Material requests", "Requests for quotation",
                        "Supplier quotations", "Purchase orders", "Purchase receipts"],
                }[lang];
                const sidebar = page.locator(".body-sidebar .sidebar-items");
                assert.deepEqual((await sidebar.locator(".sidebar-item-label").allTextContents()).slice(2, 8), lists);
                await page.evaluate(() => document.fonts.ready);
                const tabBounds = () => panel.locator(".vb-tabs").evaluate(nav => {
                    const origin = nav.getBoundingClientRect();
                    return [...nav.querySelectorAll("button")].map(button => {
                        const box = button.getBoundingClientRect();
                        return [box.left - origin.left, box.top - origin.top, box.width, box.height];
                    });
                });
                const bounds = await tabBounds();
                for (const view of ["orders", "receipts", "payments", "needs"]) {
                    await tab(view);
                    if (view === "orders") assert.equal(await panel.locator("h2").innerText(), orderStatus);
                    assert.deepEqual(await tabBounds(), bounds, `${lang}: tabs moved on ${view}`);
                }
                const category = panel.locator('[data-filter="supplier_group"]');
                assert.equal(await category.getAttribute("aria-label"),
                    {uk:"Категорія постачальника", ru:"Категория поставщика", en:"Supplier category"}[lang]);
                await category.selectOption({index: 1});
                await ready();
                assert(await category.inputValue());
                await category.selectOption("");
                await ready();
                const filter = panel.locator('[data-filter="available"]');
                assert.equal(await filter.getAttribute("aria-label"), available);
                assert.equal(await filter.locator('[value="negative"]').textContent(), negative);
                assert.equal(await filter.locator('[value="zero"]').textContent(), zero);
                await filter.selectOption("negative");
                await ready();
                const row = panel.locator("tbody tr").filter({hasText: "TRAIN-CONTROL"});
                await row.waitFor();
                const cell = key => row.locator(`td[data-column="buy:needs:${key}"]`);
                for (const [key, label] of [["reserved", demand], ["free", available], ["need", toBuy]]) {
                    assert.equal(await cell(key).getAttribute("data-label"), label);
                }
                assert.equal(await cell("minimum").locator("a").count(), 0);
                const buyingUrl = page.url();
                await cell("free").click();
                assert.equal(page.url(), buyingUrl);
                const unit = lang === "en" ? "Nos" : "шт.";
                const checkQuantities = async () => {
                    for (const key of ["actual", "reserved", "free", "minimum", "recommended", "incoming", "need"]) {
                        const amount = cell(key).locator(".vector-quantity");
                        assert.equal(await amount.evaluate(el => el.getClientRects().length), 1);
                        assert((await amount.innerText()).endsWith("\u00a0" + unit));
                    }
                };
                await checkQuantities();
                assert.equal(await cell("free").innerText(), "-1\u00a0" + unit);
                assert.equal(await cell("minimum").innerText(), "0\u00a0" + unit);
                assert.equal(await cell("need").innerText(), "1\u00a0" + unit);
                assert(await cell("free").evaluate(el => el.classList.contains("vb-deficit")
                    && getComputedStyle(el).color !== getComputedStyle(el.parentElement).color));
                await page.setViewportSize({width: 390, height: 845});
                assert(await cell("free").isVisible());
                await checkQuantities();
                assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
                await page.setViewportSize({width: 1440, height: 920});
                await filter.selectOption("zero");
                await ready();
                assert.equal(await row.count(), 0);
                const [add, quote, greeting, invoice, attach] = supplierMail[lang];
                const actions = panel.locator(".vs-actions");
                const [compare, upload] = {uk: ["Порівняти постачальників", "Завантажити рахунок"],
                    en: ["Compare suppliers", "Upload invoice"], ru: ["Сравнить поставщиков", "Загрузить счёт"]}[lang];
                assert.equal(await actions.getByRole("button", {name: upload, exact: true}).locator("svg").count(), 1);
                await filter.selectOption("negative");
                await ready();
                await row.locator("td:first-child").getByRole("button", {name: compare, exact: true}).click();
                const comparison = page.locator(".modal:visible").filter({hasText: "TRAIN-CONTROL"});
                await comparison.locator(".btn-modal-close").click();
                await comparison.waitFor({state:"hidden"});
                const supplier = actions.getByRole("button", {name: add, exact: true});
                assert.equal(await supplier.locator("svg").count(), 1);
                await supplier.click();
                const entry = page.locator(".modal:visible").filter({has: page.locator('[data-fieldname="email_address"]')});
                await entry.locator('[data-fieldname="supplier_name"] input:visible').waitFor();
                assert.equal(await entry.locator(".btn-modal-primary svg").count(), 1);
                await entry.locator(".btn-modal-close").click();
                await entry.waitFor({state: "hidden"});
                await filter.selectOption("negative");
                await ready();
                await row.locator('input[type="checkbox"]').check();
                await actions.getByRole("button", {name: quote, exact: true}).click();
                await page.waitForFunction(() => window.cur_frm?.doctype === "Request for Quotation" &&
                    cur_frm.is_new() && cur_frm.doc.items[0]?.item_code === "TRAIN-CONTROL");
                await page.waitForFunction(text => cur_frm.doc.message_for_supplier.includes(text), greeting);
                assert(await page.evaluate(label => cur_frm.doc.subject === label &&
                    !!cur_frm.doc.send_document_print && cur_frm.doc.items[0].qty === 1, quote));
                await go("");
                await ready();
                await tab("orders");
                await panel.locator("a").filter({hasText: /^PO-001$/}).click();
                const inbox = page.locator(".vb-progress:visible").getByRole("button", {name: invoice, exact: true});
                await inbox.waitFor();
                assert.equal(await inbox.locator("svg").count(), 1);
                // The server check uses real MIME mail. Keep the browser independent of the owner's inbox.
                const endpoint = "**/warehouse_core.purchase_mail.invoice_emails*";
                await page.route(endpoint, route => route.fulfill({json: {message: {rows: [{
                    sender: "vendor@example.test", subject: "Invoice <b>001</b>", date: "2026-01-02 12:00:00",
                    filename: "sample.pdf", url: "/private/files/sample.pdf", file: "sample",
                }]}}}));
                await inbox.click();
                const picker = page.locator(".modal:visible").filter({hasText: "vendor@example.test"});
                await picker.getByText("Invoice <b>001</b>", {exact: true}).waitFor();
                assert.equal(await picker.getByRole("button", {name: attach, exact: true}).locator("svg").count(), 1);
                await picker.locator(".btn-modal-close").click();
                await page.unroute(endpoint);

                // Replay carrier data only. Receipt posting and cancellation use real vouchers in verify_purchasing.
                const [caption, receive, partial, prepare] = {
                    uk: ["Вхідні ТТН Нової пошти", "Прийняти", "За цією ТТН очікується ще товар", "Підготувати надходження"],
                    ru: ["Входящие ТТН Новой почты", "Принять", "По этой ТТН ожидается ещё товар", "Подготовить поступление"],
                    en: ["Incoming Nova Poshta waybills", "Receive goods", "More goods expected under this waybill", "Prepare receipt"],
                }[lang];
                const progressUrl = "**/warehouse_core.purchasing.progress*";
                let inconsistent = false;
                await page.route(progressUrl, async route => {
                    const response = await route.fetch();
                    const data = await response.json();
                    data.message.shipments = ["received", "partial", "waiting"].map((state, index) => ({
                        waybill: "2040000000000" + index, state, receipts: [],
                    }));
                    if (inconsistent) Object.assign(data.message, {
                        pending: [], receipt: "issue", receiving: true, can_receive: false,
                    });
                    await route.fulfill({response, json: data});
                });
                await go("");
                await ready();
                await tab("receipts");
                await panel.locator("a").filter({hasText: /^TRAIN-PO-SPINDLES$/}).click();
                const parcels = page.locator(".vb-progress:visible .vb-parcel");
                await parcels.nth(2).waitFor();
                assert.equal(await parcels.first().locator("button").count(), 0);
                assert.equal(await page.evaluate(() => __(cur_frm.fields_dict.custom_inbound_waybills.df.label)), caption);
                assert.equal(await page.evaluate(() => __(cur_frm.fields_dict.custom_automatic_status.df.label)),
                    {uk:"Автоматичний статус", ru:"Автоматический статус", en:"Automatic status"}[lang]);
                const action = parcels.nth(1).getByRole("button", {name: receive + " 20400000000001", exact: true});
                assert.equal(await action.locator("svg").count(), 1);
                await action.click();
                const dialog = page.locator(".modal:visible").filter({hasText: partial});
                await dialog.locator('[data-fieldname="quantity_0"] input:visible').first().waitFor();
                assert.equal(await dialog.getByRole("button", {name: prepare, exact: true}).locator("svg").count(), 1);
                await dialog.locator(".btn-modal-close").click();
                inconsistent = true;
                await page.evaluate(() => cur_frm.reload_doc());
                const warning = {
                    uk: "Увесь товар уже прийнято, але деякі ТТН досі відкриті.",
                    ru: "Весь товар уже принят, но некоторые ТТН ещё открыты.",
                    en: "All quantities have been received but some waybills are open.",
                }[lang];
                await page.locator(".vb-progress:visible").getByText(warning).waitFor();
                assert.equal(await parcels.locator("button").count(), 0);
                assert.equal(await page.locator(".vb-progress:visible").getByRole("button", {name: receive}).count(), 0);
                await page.unroute(progressUrl);
                const [advance, bank, creditors] = {
                    uk: ["Оформити передоплату", "Банк", "Кредитори"],
                    ru: ["Оформить предоплату", "Банк", "Кредиторы"],
                    en: ["Record advance", "Bank", "Creditors"],
                }[lang];
                await page.locator(".vb-progress:visible").getByRole("button", {name: advance, exact: true}).click();
                await page.waitForFunction(() => window.cur_frm?.doctype === "Payment Entry" && cur_frm.is_new()
                    && cur_frm.fields_dict.paid_to?.$input?.is(":visible") && cur_frm.fields_dict.paid_from?.$input?.val());
                assert.deepEqual(await page.evaluate(() => ["paid_from", "paid_to"].map(key => {
                    const field = cur_frm.fields_dict[key];
                    return [field.$input.val(), field.get_input_value(), cur_frm.doc[key]];
                })), [
                    [bank + " - MTech", "Bank - MTech", "Bank - MTech"],
                    [creditors + " - MTech", "Creditors - MTech", "Creditors - MTech"],
                ]);
                await go("");
                await ready();
                await tab("orders");
                const listLink = sidebar.locator('a[href="/desk/buying/purchase-order"]');
                assert.equal(await listLink.getAttribute("aria-label"), lists[4]);
                await panel.locator(".vs-actions").getByRole("button", {
                    name: {uk: "Повний список", ru: "Полный список", en: "Full list"}[lang], exact: true,
                }).click();
                await page.waitForFunction(() => window.cur_list?.doctype === "Purchase Order" && cur_list.data?.length);
                assert.equal(new URL(page.url()).pathname, await listLink.getAttribute("href"));
                assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
                await sidebar.locator('a[href="/desk/buying"]').click();
                await ready();
                assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            }
            console.log("PASS: UK/RU/EN buying navigation, availability, mobile rows, supplier entry, RFQ and invoice picker.");
            for (const lang of ["uk", "en"]) {
                const uk = lang === "uk";
                await setDeskLanguage(page, lang);
                await go("");
                await ready();
                assert.equal(await panel.locator("h2").innerText(), uk ? "Потреба в закупівлі" : "Replenishment");
                assert.equal(await panel.locator(".vb-tabs button svg").count(), 4);
                assert.equal(await panel.locator(".vector-filter-presets").count(), 1);
                await columnLayouts();
                const country = panel.locator('[data-filter="country"]');
                await country.selectOption("Ukraine");
                await ready();
                assert.equal(await country.locator("option:checked").innerText(), uk ? "Україна" : "Ukraine");
                await panel.locator("input[type=search]").fill("no-buying-results-998");
                await panel.getByText(uk ? "Товарів не знайдено. Перевірте фільтри або задайте мінімальні залишки."
                    : "No matching items. Check the filters or set stock minimums.", {exact: true}).waitFor();
                const zeroTotals = uk ? "Нижче мінімуму: 0 · До закупівлі: 0" : "Below minimum: 0 · To purchase: 0";
                await tab("needs");
                assert.equal(await panel.locator("input[type=search]").inputValue(), "no-buying-results-998");
                const refreshing = await panel.evaluate(el => {
                    el.querySelector('.vs-filters button:has(use[href="#icon-refresh-cw"])').click();
                    return el.querySelector(".vb-summary").innerText;
                });
                assert.equal(refreshing, zeroTotals);
                await ready();
                assert.equal(await panel.locator(".vb-summary").innerText(), zeroTotals);
                await panel.locator("input[type=search]").fill("TRAIN-BUY-BEARING");
                const sample = panel.locator("tr").filter({hasText: "TRAIN-BUY-BEARING"});
                const stock = await page.evaluate(async () => (await frappe.db.get_list("Stock Minimum",
                    {filters: {item_code: "TRAIN-BUY-BEARING"}})).length);
                if (stock) {
                    await sample.waitFor();
                    assert.equal(await sample.locator('[data-column="buy:needs:minimum"] a').count(), 0);
                    const checkbox = sample.locator("input[type=checkbox]");
                    if (await checkbox.count()) {
                        await checkbox.check();
                        await panel.locator(".vs-actions button").last().click();
                        if (await sample.locator('[data-column="buy:needs:drafts"] a').count()) {
                            await page.locator(".modal:visible:has(.frappe-confirm-message) .btn-modal-primary").click();
                        }
                        const dialog = page.locator(".modal:visible").filter({hasText: uk ? "Підготувати чернетку" : "Prepare draft"});
                        await dialog.locator("button.btn-modal-primary").click();
                        await page.waitForFunction(() => window.cur_frm?.doctype === "Purchase Order" && cur_frm.is_new()
                            && cur_frm.doc.items[0]?.item_code === "TRAIN-BUY-BEARING");
                        assert(await page.evaluate(() => cur_frm.doc.items[0].qty > 0 && !!cur_frm.doc.supplier));
                    }
                }
                await go("");
                await ready();
                await tab("orders");
                await panel.locator("a").filter({hasText: "PO-001"}).first().waitFor();
                await panel.locator('a').filter({hasText: /^PO-001$/}).click();
                const progress = page.locator(".vb-progress:visible");
                await progress.waitFor();
                assert.equal(await progress.locator("dd").count(), 4);
                assert.equal(await progress.locator("dd").first().innerText(), uk ? "Чернетка" : "Draft");
                assert.equal(await progress.getByRole("button", {name: uk ? "Передати на оплату" : "Send for payment"})
                    .locator("svg").count(), 1);
                await go("/purchase-order/TRAIN-PO-SPINDLES");
                await progress.waitFor();
                const issue = progress.getByRole("button", {name: uk ? "Зафіксувати розбіжність" : "Report discrepancy"});
                if (await issue.count()) {
                    await issue.click();
                    const modal = page.locator(".modal:visible").filter({has: page.locator('[data-fieldname="note"]')});
                    await modal.waitFor();
                    assert.equal(await modal.locator("button.btn-modal-primary svg").count(), 1);
                    await modal.locator(".btn-modal-close").click();
                    await modal.waitFor({state: "hidden"});
                }
                const receive = progress.getByRole("button", {name: uk ? "Прийняти" : "Receive goods", exact: true});
                if (await receive.count()) {
                    await receive.click();
                    await page.waitForFunction(() => window.cur_frm?.doctype === "Purchase Receipt" && cur_frm.is_new()
                        && cur_frm.doc.items.some(line => line.purchase_order === "TRAIN-PO-SPINDLES" && line.qty > 0));
                }
                await go("");
                await ready();
                await tab("payments");
                assert.equal(await panel.locator("h2").innerText(), uk ? "Черга оплат" : "Payment queue");
                await tab("receipts");
                assert.equal(await panel.locator("h2").innerText(), uk ? "Очікувані надходження" : "Expected receipts");
                await page.setViewportSize({width: 390, height: 845});
                for (const view of ["receipts", "orders", "needs", "payments"]) {
                    await tab(view);
                    assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), view);
                }
                await page.setViewportSize({width: 1440, height: 920});
            }
            assert.deepEqual(errors, []);
        } finally {
            await setDeskLanguage(page);
        }
        console.log("PASS: UK/EN buying workspace, filters, order progress, payment queue and mobile views.");
    } finally {
        await browser.close();
    }
})().catch(error => {console.error(error); process.exitCode = 1;});
