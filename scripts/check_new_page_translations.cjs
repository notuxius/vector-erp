const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const { httpPort, adminLogin } = require("./local_demo.cjs");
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
        const setDeskLanguage = async language => {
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
        const verifyReport = async lang => {
            const [report, defaults, format, save, summary, description, hint] = {
                uk: ["Залишки товарів", "Налаштувати друк за замовчуванням", "Друкована форма за замовчуванням",
                    "Зберегти", "Зведення залишків за складами", "Кількість і вартість товарів",
                    "Що показує звіт і на які запитання він відповідає"],
                ru: ["Баланс запасов", "Настроить печать по умолчанию", "Формат печати по умолчанию",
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
        const originalLanguage = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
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
                await setDeskLanguage(lang);
                await page.getByRole("heading", {level: 3, name: {
                    en: "Needs attention", uk: "Потребує уваги", ru: "Требует внимания",
                }[lang], exact: true}).waitFor();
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
            await setDeskLanguage("uk");
            await visit("/desk/build", "uk");
            await page.locator("#desk-dock").getByRole("button", { name: "Студія", exact: true }).waitFor();
            for (const width of [1816, 390]) {
                await page.setViewportSize({ width, height: 900 });
                await verifyFlowPanel("Відкрити Потік", /^Запитайте .+…$/, true);
            }
        } finally {
            await openDesk();
            await page.evaluate(value => frappe.db.set_value("User", "Administrator", "language", value), originalLanguage);
        }

        assert.deepEqual(errors.filter(message => message !== "/api/method/frappe.client.insert ValidationError"), []);
        console.log("PASS: language picker, report printing, BOM Browser, Valuation Rate Breakdown, Studio, Desk, Flow and paused Vectoria in English, Ukrainian and Russian.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
