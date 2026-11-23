const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");

const env = readFileSync(resolve(__dirname, "../.env"), "utf8");
const base = `http://localhost:${env.match(/^HTTP_PORT=(.*)$/m)?.[1].trim() || 8080}`;

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 1816, height: 900 } });
        const login = await context.request.post(`${base}/api/method/login`, {
            form: { usr: "Administrator", pwd: env.match(/^ADMIN_PASSWORD=(.*)$/m)[1].trim() },
        });
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        const desk = "/desk/operations-overview";
        const visit = async (route, lang) => {
            const response = await page.goto(`${base}${route}?_lang=${lang}`);
            assert.equal(response.status(), 200);
            assert.equal(await page.locator("html").getAttribute("lang"), lang, route);
        };
        const openDesk = async () => {
            await page.goto(base + desk);
            await page.waitForFunction(() => typeof window.frappe?.db?.set_value === "function");
        };
        const setDeskLanguage = language => page.evaluate(value =>
            frappe.db.set_value("User", "Administrator", "language", value), language);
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
            for (const [lang, createApp, heading, search, openFlow, composer, paused] of [
                ["en", "New App", "Studio", "Search", "Open Flow", /^Ask .+…$/, "Vectoria is paused."],
                ["uk", "Новий застосунок", "Студія", "Пошук", "Відкрити Потік", /^Запитайте .+…$/, "Векторію призупинено."],
            ]) {
                await openDesk();
                await setDeskLanguage(lang);
                await visit("/studio", lang);
                await page.getByRole("heading", { name: heading, exact: true }).waitFor();
                const studioSearch = page.getByPlaceholder(search, { exact: true });
                await studioSearch.fill("vector-erp-release-no-match");
                await page.getByText(lang === "uk" ? "Застосунків за запитом не знайдено" : "No matching apps found", { exact: true }).waitFor();
                await studioSearch.clear();
                await page.getByRole("button", { name: createApp, exact: true }).click();
                const dialog = page.getByRole("dialog", { name: createApp });
                await dialog.getByLabel(lang === "uk" ? "Назва застосунку" : "App Name", { exact: true }).fill("Invalid App Name!");
                await dialog.getByRole("button", { name: lang === "uk" ? "Створити" : "Create", exact: true }).click();
                await dialog.getByText(lang === "uk"
                    ? /Назва застосунку має бути в нижньому регістрі/
                    : /App Name must be lowercase/).waitFor();
                await visit(desk, lang);
                await verifyFlowPanel(openFlow, composer);
                const legacy = await context.request.get(`${base}/api/method/warehouse_core.ai_chat.status?_lang=${lang}`);
                assert.equal(legacy.status(), 403);
                const { _server_messages } = await legacy.json();
                assert.ok(JSON.parse(_server_messages).some(row => JSON.parse(row).message === paused));
                await visit("/flow", lang);
                await page.getByPlaceholder(composer).waitFor();
                await page.getByRole("button", { name: /^Flow(?: Flow)?$/ }).click();
                await page.getByRole("menuitem", { name: lang === "uk" ? /^Налаштування/ : /^Settings/ }).click();
                await page.getByRole("dialog").getByRole("switch", {
                    name: lang === "uk" ? "Показувати кожен крок окремо" : "Show each step separately", exact: true,
                }).waitFor();
            }

            await visit("/desk/build", "uk");
            await page.locator("#desk-dock").getByRole("button", { name: "Студія", exact: true }).waitFor();
            for (const width of [1816, 390]) {
                await page.setViewportSize({ width, height: 900 });
                await verifyFlowPanel("Відкрити Потік", /^Запитайте .+…$/, true);
            }
        } finally {
            await openDesk();
            await setDeskLanguage(originalLanguage);
        }

        assert.deepEqual(errors.filter(message => message !== "/api/method/frappe.client.insert ValidationError"), []);
        console.log("PASS: Studio search and validation, Flow in Desk and standalone settings, and paused Vectoria in Ukrainian and English.");
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
