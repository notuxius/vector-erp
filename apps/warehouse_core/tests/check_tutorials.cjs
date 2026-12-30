// Exercise real Desk navigation without submitting documents or changing user settings.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const {adminLogin, httpPort, setDeskLanguage} = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;
const titles = {en: "Interactive tutorials", uk: "Інтерактивні інструкції", ru: "Интерактивные инструкции"};

async function check(context, lang) {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(25000);
    await setDeskLanguage(page, lang);
    async function visit(path) {
        await page.goto(base + "/desk/" + path + "?_lang=" + lang);
        await page.locator(".vector-appearance-button:visible").first().waitFor();
        await page.evaluate(() => new Promise(r => frappe.after_ajax(r)));
    }
    const menu = page.locator(".vt-list:visible");
    const card = page.locator(".vt-card:visible");
    const focus = page.locator(".vt-focus:visible").first();
    const choice = id => menu.locator('[data-tutorial="' + id + '"]');
    const next = () => card.locator(".vt-nav button").last().click();
    async function open(mobile = false, local = false) {
        if (mobile) {
            await page.locator(".sidebar-toggle-btn:visible").first().click();
            await page.locator(".dropdown-navbar-user:visible").first().click();
        } else await page.locator("#desk-dock .avatar:visible").last().click();
        const help = page.getByRole("menuitem", {name: await page.evaluate(() => __("Help")), exact: true});
        if (mobile) await help.click();
        else await help.hover();
        const name = local ? await page.evaluate(() => frappe.vector_tutorials.here) : titles[lang];
        await page.getByRole("menuitem", {name, exact: true}).click();
        await menu.waitFor();
    }
    async function start(id) {
        await choice(id).click();
        await menu.waitFor({state: "hidden"});
        await card.waitFor();
        await focus.waitFor();
        assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
        if (lang !== "en") assert(!/^[A-Za-z]/.test(await card.locator("p").innerText()), id);
    }
    async function guide(root, number) {
        const link = root.locator(".vt-guide");
        assert.equal(await link.getAttribute("href"),
            "/api/method/warehouse_core.workspace_guide.open_guide?_lang=" + lang + "#page=" + number);
        assert.equal(await link.getAttribute("target"), "_blank");
        assert((await link.getAttribute("aria-label")).includes(String(number)));
        return link;
    }
    async function checkStepButtons() {
        const positions = await card.locator(".vt-nav button").evaluateAll(buttons =>
            buttons.map(btn => Math.round(btn.getBoundingClientRect().top)));
        assert.equal(positions.length, 3);
        assert.equal(new Set(positions).size, 1, "Keep the three step buttons aligned in " + lang);
    }
    async function checkButtons() {
        const fit = await menu.evaluate(root => {
            const rect = el => el.getBoundingClientRect();
            const near = (a, b) => Math.abs(a - b) < 1;
            const center = r => r.top + r.height / 2;
            const buttons = [...root.querySelectorAll(".vt-choices button, .vt-mode button")];
            return buttons.every(btn => {
                const box = rect(btn);
                const [icon, arrow] = [...btn.querySelectorAll("svg")].map(rect);
                const label = rect(btn.querySelector(".es-button__label"));
                return btn.scrollWidth <= btn.clientWidth + 1 && near(center(box), center(label)) &&
                    near(center(box), center(icon)) && near(label.left - icon.right, arrow ? 10 : 8) &&
                    (!arrow || (near(icon.left - box.left, box.right - arrow.right) && near(center(arrow), center(box))));
            });
        });
        assert(fit, "Tutorial button padding, alignment or wrapping in " + lang);
    }
    await visit("stock");
    await open();
    await checkButtons();
    assert.deepEqual(await menu.locator("[data-tutorial]").evaluateAll(rows => rows.map(r => r.dataset.tutorial)),
        ["find", "transfer", "item", "sales", "receipt", "buyer", "payment", "dispatch", "request", "repair", "issue"]);
    await menu.locator(".vt-mode button").last().click();
    await checkButtons();
    await choice("issue").click();
    const example = menu.locator("input");
    await example.fill("incorrect");
    assert(await menu.locator(".vt-nav button").last().isDisabled());
    await example.fill("TRAIN-ISSUE-6204");
    await menu.locator(".vt-nav button").last().click();
    const pdf = await guide(menu, 60);
    const [response] = await Promise.all([
        context.waitForEvent("response", r => r.url().includes("warehouse_core.workspace_guide.open_guide") &&
            r.request().isNavigationRequest()),
        pdf.click(),
    ]);
    assert.equal(response.status(), 200);
    assert.match(response.headers()["content-type"], /application\/pdf/);
    assert(response.headers()["content-disposition"].includes("-" + lang + ".pdf"));
    for (const tab of context.pages()) if (tab !== page) await tab.close();
    await example.fill("11");
    assert(await menu.locator(".vt-nav button").last().isDisabled());
    for (const value of [6, 10]) {
        await example.fill(String(value));
        const numbers = (await menu.locator(".vt-feedback").innerText()).match(/\d+/g).map(Number);
        assert.deepEqual(numbers, [value, 10, 10 - value]);
    }
    for (let i = 0; i < 3; i++) await menu.locator(".vt-nav button").last().click();
    await menu.waitFor({state: "hidden"});
    assert.equal(new URL(page.url()).pathname, "/desk/stock");
    await open(false, true);
    assert.equal(await choice("buyer").count(), 0);
    await start("find");
    await guide(card, 64);
    await checkStepButtons();
    await focus.click();
    await page.waitForURL(/stock-entry.*stock_entry_type=Material/);
    await page.locator(".filter-selector.vt-focus").waitFor();
    await next();
    await visit("stock");
    for (const id of ["buyer", "payment", "receipt", "dispatch", "sales", "item", "request", "repair", "transfer", "issue"]) {
        console.log(lang, id);
        await open();
        await start(id);
        await guide(card, {buyer: 47, payment: 49, receipt: 50, dispatch: 69, sales: 68,
            item: 57, request: 61, repair: 66, transfer: 64, issue: 59}[id]);
        if (["buyer", "payment", "receipt"].includes(id)) {
            const view = {buyer: "needs", payment: "payments", receipt: "receipts"}[id];
            const tab = page.locator('.vb-tabs .vt-focus[data-view="' + view + '"]');
            if (await tab.getAttribute("aria-pressed") !== "true") await tab.click();
            await page.locator('.vector-buying[data-view="' + view + '"] tbody tr').first().waitFor();
            if (id === "buyer") {
                await next();
                await page.locator(".vs-filters.vt-focus").waitFor();
                await next();
                await page.locator('.vector-buying tbody input.vt-focus').first().check();
                await page.locator(".vector-buying tbody button.vt-focus").waitFor();
            }
        } else if (id === "repair") {
            await focus.click();
            await page.locator(".vpr-modes button:last-child.vt-focus").click();
            for (const [selector, value] of [
                [".vpr-purpose input", "TEST"],
                ["input[data-fieldname=source]", "Основний склад - MTech"],
                ["input[data-fieldname=target]", "Виробничий склад - MTech"],
                ["input[data-fieldname=part]", "TRAIN-ISSUE-6204"],
                [".vpr-part input[inputmode=decimal]", "6"],
            ]) {
                const input = page.locator(".modal.show " + selector + ".vt-focus");
                await input.fill(value);
                await input.press("Tab");
            }
            await page.locator(".modal.show .btn-modal-primary.vt-focus").waitFor();
            await page.locator(".modal.show .btn-modal-close").click();
        } else if (id === "issue") {
            await page.locator(".vp-issues input.vt-focus").fill("TRAIN-ISSUE-6204");
            await next();
            const input = page.locator(".vp-request input.vt-focus").first();
            await input.fill("0");
            await input.press("Tab");
            assert(await card.locator(".vt-nav button").last().isDisabled());
            await input.fill(String(Number(await input.getAttribute("data-remaining")) + 1));
            await input.press("Tab");
            assert(await card.locator(".vt-nav button").last().isDisabled());
            await input.fill("1");
            await input.press("Tab");
            await page.locator(".vp-request footer button.vt-focus").first().click();
            await page.locator(".modal.show .btn-modal-primary.vt-focus").waitFor();
            await page.locator(".modal.show .btn-modal-close").click();
        } else {
            await focus.click();
            const target = {
                transfer: '.grid-static-col[data-fieldname="s_warehouse"]',
                sales: '.frappe-control[data-fieldname="customer"]',
                item: '.frappe-control[data-fieldname="item_code"]',
                request: ".vpr-order select",
                dispatch: "[data-packing-order]",
            }[id];
            await page.locator(target + ".vt-focus").first().waitFor();
            if (id === "dispatch") {
                assert(await focus.evaluate(button => {
                    const cell = button.closest(".dt-cell").getBoundingClientRect();
                    return button.getBoundingClientRect().right < cell.right;
                }), "Packing action clipped in " + lang);
            }
            if (id === "transfer") {
                await guide(card, 67);
                assert(await card.locator(".vt-nav button").last().isDisabled());
                await card.locator(".vt-bar button").first().click();
                assert.equal(await focus.count(), 0);
                await card.locator("button").first().click();
                await focus.waitFor();
                await card.locator(".vt-nav button").nth(1).click();
                await page.locator('[data-fieldname="t_warehouse"].vt-focus').waitFor();
                await card.locator(".vt-nav button").first().click();
                await page.locator(target + ".vt-focus").waitFor();
            }
        }
        if (await card.isVisible()) await card.locator(".vt-bar button").last().click();
        if (["request", "repair", "item", "sales", "transfer", "dispatch"].includes(id)) await visit("stock");
    }
    await visit("stock");
    await page.setViewportSize({width: 390, height: 844});
    await open(true);
    await checkButtons();
    await start("transfer");
    await page.locator(".vt-spot:visible").waitFor();
    assert.equal(await page.locator(".vt-spot").evaluate(el => getComputedStyle(el).pointerEvents), "none");
    await checkStepButtons();
    await page.setViewportSize({width: 320, height: 844});
    await checkStepButtons();
    const box = await card.boundingBox();
    assert(box.x >= 0 && box.x + box.width <= 321);
    assert.deepEqual(errors, []);
    await page.close();
}

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1440, height: 920}, colorScheme: "light"});
        assert.equal((await context.request.post(base + "/api/method/login", {form: adminLogin})).status(), 200);
        for (const lang of Object.keys(titles)) await check(context, lang);
        console.log("PASS: interactive tutorials, live controls, practice, navigation and mobile Help in EN/UK/RU");
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

