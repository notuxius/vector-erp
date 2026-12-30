const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const { httpPort, adminLogin, setDeskLanguage } = require("./local_demo.cjs");
const base = `http://localhost:${httpPort}`;

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 1816, height: 900 } });
        const login = await context.request.post(`${base}/api/method/login`, {
            form: adminLogin,
        });
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        const desk = "/desk/operations-overview";
        const visit = async (route, lang) => {
            const url = new URL(route, base);
            url.searchParams.set("_lang", lang);
            const response = await page.goto(url.href);
            assert.equal(response.status(), 200);
            assert.equal(await page.locator("html").getAttribute("lang"), lang, route);
        };
        const openDesk = async () => {
            await page.goto(base + desk);
            await page.waitForFunction(() => typeof window.frappe?.db?.set_value === "function");
        };
        // Exercise real persistence on the disposable CI site only.
        const shared = process.env.GITHUB_ACTIONS !== "true";
        let selected;
        if (shared) {
            await page.route("**/api/method/frappe.client.set_value*", async route => {
                const args = new URLSearchParams(route.request().postData());
                if (args.get("doctype") !== "User" || args.get("fieldname") !== "language") return route.continue();
                selected = args.get("value");
                await setDeskLanguage(page, selected);
                await route.fulfill({json: {message: {language: selected}}});
            });
        }
        const changeLanguage = async language => {
            await page.evaluate(async () => {
                await frappe.require("user_settings_dialog.bundle.js");
                await frappe.ui.show_user_settings("preferences");
            });
            const panel = page.locator(".settings-dialog-panel:visible");
            await panel.getByRole("button", {name: await page.evaluate(() => __("Change Language")), exact: true}).click();
            const dialog = page.locator(".modal.show:not(.settings-dialog-wrapper)").last();
            const selection = dialog.locator('[data-fieldname="language"] select');
            await selection.waitFor();
            assert.deepEqual(await selection.locator("option").evaluateAll(options => options.slice(0, 3)
                .map(option => option.value)), ["uk", "ru", "en"]);
            assert.deepEqual(await selection.locator("option").allTextContents().then(options => options.slice(0, 2)),
                ["Українська", "Русский"]);
            await selection.selectOption(language);
            const save = dialog.getByRole("button", {name: await page.evaluate(() => __("Save")), exact: true});
            assert.equal(await save.locator('use[href="#icon-check"]').count(), 1);
            await Promise.all([page.waitForNavigation(), save.click()]);
            await page.waitForFunction(lang => frappe.boot?.lang === lang && document.documentElement.lang === lang, language);
        };
        const verifyDashboard = async lang => {
            const [sections, metric, chart, period, headings, empty] = {
                uk: [["Потребує уваги", "Продажі", "Бухгалтерія", "Закупівлі", "Склад", "Швидкий доступ"],
                    "Замовлення до відвантаження", "Продажі за місяцями", "Період графіків: 6 місяців",
                    ["Замовлення", "Потреба в закупівлі", "Залишки товарів"],
                    ["Замовлень не знайдено.", "Товарів не знайдено. Перевірте фільтри або задайте мінімальні залишки.",
                        "За цим запитом залишків не знайдено."]],
                en: [["Needs attention", "Sales", "Accounting", "Purchases", "Warehouse", "Quick access"],
                    "Orders awaiting shipment", "Monthly sales", "Chart period: 6 months",
                    ["Orders", "Replenishment", "Stock Balance"],
                    ["No orders found.", "No matching items. Check the filters or set stock minimums.",
                        "No stock records match these filters."]],
                ru: [["Требует внимания", "Продажи", "Бухгалтерия", "Закупки", "Склад", "Быстрый доступ"],
                    "Заказы к отгрузке", "Продажи по месяцам", "Период графиков: 6 месяцев",
                    ["Заказы", "Потребность в закупке", "Остатки на складе"],
                    ["Заказов не найдено.", "Товары не найдены. Проверьте фильтры или задайте минимальные остатки.",
                        "По этому запросу остатков не найдено."]],
            }[lang];
            await page.locator("#vo-sales .vo-chart").waitFor();
            assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
            assert.deepEqual(await page.locator(".body-sidebar [data-overview-section] .sidebar-item-label").allTextContents(), sections);
            assert.deepEqual(await page.locator(".vo-domain h3").allTextContents(), sections.slice(1, -1));
            assert.equal(await page.locator("#vo-sales .vo-chart figcaption strong").innerText(), chart);
            assert.equal(await page.locator(".vo-period-button").getAttribute("aria-label"), period);
            assert.ok((await page.locator("#vo-sales .vo-metric-label").first().innerText()).startsWith(metric));
            for (const [i, key] of ["sales", "purchasing", "stock"].entries()) {
                if (i) await visit(desk, lang);
                await page.locator(`[data-overview-section="${key}"]`).click();
                await page.locator(`#vo-${key} .vo-panel-heading a`).click();
                const panel = page.locator(".vector-lookup:visible");
                await panel.getByRole("heading", {name: headings[i], exact: true}).waitFor();
                await panel.locator('.vs-results[aria-busy="false"]').waitFor();
                await panel.locator('input[type="search"]').fill("vector-release-no-match-8017");
                await panel.getByText(empty[i], {exact: true}).waitFor();
                assert(await page.locator(".main-section").evaluate(el => el.scrollHeight === el.clientHeight),
                    `${lang} ${key}: an empty workspace should fit without scrolling`);
                await panel.locator('input[type="search"]').clear();
                const row = panel.locator("tbody tr").first();
                const record = row.locator("td:first-child > a").first();
                const name = await record.evaluate(link => decodeURIComponent(link.pathname.split("/").pop()));
                const listUrl = page.url();
                await row.locator("td[data-column]:visible").first().click({position: {x: 4, y: 4}});
                assert.equal(page.url(), listUrl);
                await record.click();
                await page.waitForFunction(name => window.cur_frm?.doc?.name === name, name);
                assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
                const timeline = page.locator(".form-footer .new-timeline:visible");
                const activity = {uk: "Активність", en: "Activity", ru: "Активность"}[lang];
                const toggle = timeline.getByRole("button", {name: activity, exact: true});
                const items = timeline.locator(":scope > .timeline-items");
                const comments = page.locator(".form-footer .comment-box:visible");
                const title = {uk: "Коментарі", en: "Comments", ru: "Комментарии"}[lang];
                const compose = comments.getByRole("button", {name: title, exact: true});
                const editor = comments.locator(".ql-editor");
                assert.equal(await compose.getAttribute("aria-expanded"), "false");
                assert(await editor.isHidden());
                // Measure both positions in the same frame while the form finishes loading.
                const gap = await compose.or(toggle).evaluateAll(([comments, activity]) =>
                    activity.getBoundingClientRect().top - comments.getBoundingClientRect().bottom);
                assert(gap >= 0 && gap <= 16, `Comments to Activity gap: ${gap}px`);
                await compose.click();
                assert.equal(await compose.getAttribute("aria-expanded"), "true");
                await editor.waitFor();
                assert.equal(await toggle.getAttribute("aria-expanded"), "false");
                assert(await items.isHidden());
                await toggle.click();
                assert.equal(await toggle.getAttribute("aria-expanded"), "true");
                await items.locator(".timeline-item").first().waitFor();
                await compose.press("Enter");
                assert(await editor.isHidden());
                assert(await items.isVisible());
                await toggle.press("Enter");
                assert(await items.isHidden());
            }
        };
        const verifyReport = async lang => {
            const [report, defaults, format, save, summary, description, hint] = {
                uk: ["Залишки товарів", "Налаштувати друк за замовчуванням", "Друкована форма за замовчуванням",
                    "Зберегти", "Зведення залишків за складами", "Кількість і вартість товарів",
                    "Що показує звіт і на які запитання він відповідає"],
                ru: ["Остатки на складе", "Настроить печать по умолчанию", "Формат печати по умолчанию",
                    "Сохранить", "Сводка остатков по складам", "Количество и стоимость товаров",
                    "Что показывает отчёт и на какие вопросы он отвечает"],
                en: ["Stock Balance", "Set Print Defaults", "Default Print Format", "Save", "Warehouse Stock Summary",
                    "Quantity and value of each item", "What the report shows and which questions it answers"],
            }[lang];
            await visit("/desk/print-format?name=Warehouse%20Stock%20Summary", lang);
            const row = page.locator('.list-row').filter({has: page.locator('a[data-name="Warehouse Stock Summary"]')});
            await row.getByText(summary, {exact: true}).waitFor();
            assert.equal((await row.locator('[data-fieldname="report"]').innerText()).trim(), report);
            await visit("/desk/report?name=Stock%20Balance", lang);
            const link = page.locator('.list-row a[data-name="Stock Balance"]');
            assert.equal(await link.innerText(), report);
            await link.click();
            const action = page.getByRole("button", {name: defaults, exact: true});
            await action.locator('use[href="#icon-file-cog"]').waitFor({state: "attached"});
            const field = page.locator('.frappe-control[data-fieldname="description"]:visible');
            assert.ok((await field.locator(".control-value").innerText()).startsWith(description));
            assert.equal(await field.locator(".help-box").innerText(), hint);
            assert.ok(await page.evaluate(() => cur_frm.doc.description.startsWith("Quantity and value") && !cur_frm.is_dirty()));
            await action.click();
            const dialog = page.locator(".modal.show");
            await dialog.getByText(defaults, {exact: true}).waitFor();
            await dialog.getByText(format, {exact: true}).waitFor();
            await dialog.getByRole("button", {name: save, exact: true}).locator('use[href="#icon-save"]')
                .waitFor({state: "attached"});
            await dialog.locator(".btn-modal-close").click();
            await dialog.waitFor({state: "detached"});
        };
        const verifyFlowPanel = async (name, composer, keyboard = false) => {
            const launcher = page.getByRole("button", { name, exact: true });
            await launcher.waitFor();
            assert.equal(await launcher.locator("svg use").getAttribute("href"), "#icon-sparkles");
            assert.equal(await page.locator('symbol[id="icon-sparkles"]').count(), 1);
            assert.equal(await page.locator('#desk-dock use:is([href="#icon-flow"], [href="#icon-flow-soft"])').count(), 0);
            assert.equal(await page.locator("#vector-ai-launcher").count(), 0);
            const url = page.url();
            const tabs = context.pages().length;
            if (keyboard) await launcher.press("Enter");
            else await launcher.click();
            const openPanel = page.locator('flow-launcher [role="dialog"]:not([inert])');
            await openPanel.waitFor();
            await page.locator("flow-launcher").getByPlaceholder(composer).waitFor();
            assert.equal(page.url(), url);
            assert.equal(context.pages().length, tabs);
            await page.keyboard.press("Control+i");
            await openPanel.waitFor({ state: "detached" });
        };

        await openDesk();
        const defaultLanguage = await page.locator("html").getAttribute("lang");
        const originalLanguage = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        const receipts = shared && await context.newPage();
        if (shared) {
            await receipts.goto(base + "/desk/stock");
            await receipts.locator('.body-sidebar a[href="/desk/stock/purchase-receipt"]').click();
            await receipts.locator(".list-row-head:visible").first().waitFor();
        }
        try {
            for (const [lang, createApp, heading, search, openFlow, composer, paused, empty, name, submit, validation, settings, steps] of [
                ["en", "New App", "Studio", "Search", "Open Flow", /^Ask .+…$/, "Vectoria is paused.",
                    "No matching apps found", "App Name", "Create", /App Name must be lowercase/, /^Settings/, "Show each step separately"],
                ["uk", "Новий застосунок", "Студія", "Пошук", "Відкрити Потік", /^Запитайте .+…$/, "Векторію призупинено.",
                    "Застосунків за запитом не знайдено", "Назва застосунку", "Створити", /Назва застосунку має бути в нижньому регістрі/, /^Налаштування/, "Показувати кожен крок окремо"],
                ["ru", "Новое приложение", "Студия", "Поиск", "Открыть Flow", /^Спросите .+…$/, "Вектория приостановлена.",
                    "Приложения по запросу не найдены", "Название приложения", "Создать", /Название приложения должно быть в нижнем регистре/, /^Настройки/, "Показывать каждый шаг отдельно"],
            ]) {
                await openDesk();
                await changeLanguage(lang);
                if (shared) {
                    assert.equal(selected, lang);
                    await receipts.reload();
                    await receipts.locator(".list-row-head:visible").first().waitFor();
                    assert.equal(await receipts.evaluate(() => frappe.boot.lang), defaultLanguage);
                    assert.equal(await page.evaluate(async () =>
                        (await frappe.db.get_value("User", "Administrator", "language")).message.language), originalLanguage);
                }
                await verifyDashboard(lang);
                if (lang === "en") {
                    // An explicit Ukrainian URL takes precedence over the English default.
                    await visit(desk, "uk");
                    await verifyDashboard("uk");
                    await openDesk();
                    assert.equal(await page.locator("html").getAttribute("lang"), "en");
                }
                const [bomPrompt, valuationPrompt] = {
                    en: ["Select a BOM to see every level of it", "Choose an item and a warehouse"],
                    uk: ["Виберіть специфікацію, щоб переглянути всі її рівні", "Виберіть товар і склад"],
                    ru: ["Выберите спецификацию, чтобы увидеть все ее уровни", "Выберите товар и склад"],
                }[lang];
                await verifyReport(lang);
                await visit("/desk/bom-browser", lang);
                await page.getByText(bomPrompt, { exact: true }).waitFor();
                await visit("/desk/valuation-rate-breakdown", lang);
                await page.getByText(valuationPrompt, { exact: true }).waitFor();
                // Studio sends validation requests outside Desk's AJAX prefilter.
                if (shared) await page.setExtraHTTPHeaders({"X-Vector-Desk-Language": lang});
                await visit("/studio", lang);
                await page.getByRole("heading", { name: heading, exact: true }).waitFor();
                const studioSearch = page.getByPlaceholder(search, { exact: true });
                await studioSearch.fill("vector-erp-release-no-match");
                await page.getByText(empty, { exact: true }).waitFor();
                await studioSearch.clear();
                await page.getByRole("button", { name: createApp, exact: true }).click();
                const dialog = page.getByRole("dialog", { name: createApp });
                await dialog.getByLabel(name, { exact: true }).fill("Invalid App Name!");
                await dialog.getByRole("button", { name: submit, exact: true }).click();
                await dialog.getByText(validation).waitFor();
                if (shared) await page.setExtraHTTPHeaders({});
                await visit(desk, lang);
                await verifyFlowPanel(openFlow, composer);
                const legacy = await context.request.get(`${base}/api/method/warehouse_core.ai_chat.status?_lang=${lang}`);
                assert.equal(legacy.status(), 403);
                const { _server_messages } = await legacy.json();
                assert.ok(JSON.parse(_server_messages).some(row => JSON.parse(row).message === paused));
                await visit("/flow", lang);
                await page.getByPlaceholder(composer).waitFor();
                await page.getByRole("button", { name: /^Flow(?: Flow)?$/ }).click();
                await page.getByRole("menuitem", { name: settings }).click();
                await page.getByRole("dialog").getByRole("switch", {
                    name: steps, exact: true,
                }).waitFor();
            }

            await openDesk();
            await changeLanguage("uk");
            await visit("/desk/build", "uk");
            await page.locator("#desk-dock").getByRole("button", { name: "Студія", exact: true }).waitFor();
            for (const width of [1816, 390]) {
                await page.setViewportSize({ width, height: 900 });
                await verifyFlowPanel("Відкрити Потік", /^Запитайте .+…$/, true);
            }
        } finally {
            if (!shared) {
                await openDesk();
                await page.evaluate(value => frappe.db.set_value("User", "Administrator", "language", value), originalLanguage);
            }
        }

        assert.deepEqual(errors.filter(message => message !== "/api/method/frappe.client.insert ValidationError"), []);
        console.log("PASS: language picker, dashboard and linked workspaces, report printing, BOM Browser, Valuation Rate Breakdown, Studio, Desk, Flow and paused Vectoria in English, Ukrainian and Russian.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
