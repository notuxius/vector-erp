// Open the new unpaid training orders through the actual module pages. Never post vouchers.
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {httpPort, adminLogin, setDeskLanguage} = require("./local_demo.cjs");
const base = "http://localhost:" + httpPort;
const labels = {
    uk: ["Бухгалтер має виставити рахунок", "Виставити рахунок на оплату", "Передоплата", "Післяплата",
        "Відтерміновано", "Самовивіз", "Передати на оплату", "Прийняти", "дочекайтеся повної оплати"],
    en: ["Awaiting payment request", "Issue payment request", "Prepayment", "Cash on delivery",
        "Deferred payment", "Customer pickup", "Send for payment", "Receive goods", "pay in full"],
    ru: ["Бухгалтер должен выставить счёт", "Выставить счёт на оплату", "Предоплата", "Наложенный платёж",
        "Отсрочка платежа", "Самовывоз", "Передать на оплату", "Принять", "полной оплаты"],
};

async function check(browser, lang) {
    const [pending, issue, advance, cod, deferred, pickup, send, receive, wait] = labels[lang];
    const [heading, item, quantity, finishSale, finishPurchase] = {
        uk: ["Рахунок на оплату №", "Товар / послуга", "Кількість", "Підтвердити оплату й завершити", "Завершити закупівлю"],
        en: ["Payment request No.", "Item / service", "Quantity", "Confirm payment and complete", "Complete purchase"],
        ru: ["Счёт на оплату №", "Товар / услуга", "Количество", "Подтвердить оплату и завершить", "Завершить закупку"],
    }[lang];
    const context = await browser.newContext({viewport: {width: 1440, height: 960}, colorScheme: "light"});
    const login = await context.request.post(base + "/api/method/login", {form: adminLogin});
    assert.equal(login.status(), 200);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    await setDeskLanguage(page, lang);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    async function open(module, order) {
        await page.goto(base + "/desk/" + module + "?_lang=" + lang);
        const panel = page.locator(".vector-" + module + ":visible");
        if (module === "buying") await panel.locator('button[data-view="orders"]').click();
        await panel.locator('.vs-results[aria-busy="false"]').waitFor();
        await panel.locator('input[type="search"]').fill(order);
        await page.waitForTimeout(500);
        await panel.locator('.vs-results[aria-busy="false"]').waitFor();
        const link = panel.getByRole("link", {name: order, exact: true});
        await link.waitFor();
        if (module === "selling") assert.ok((await link.locator("xpath=ancestor::tr").innerText()).includes(pending));
        await link.click();
        await page.waitForFunction(name => window.cur_frm?.doc?.name === name, order);
        assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
    }
    const button = (panel, name) => panel.getByRole("button", {name, exact: true});
    // Replay eligibility only for the last step. Server verification covers real postings with rollback.
    async function checkCompletion(panel, endpoint, changes, name) {
        await page.route("**/warehouse_core." + endpoint + "*", async route => {
            const response = await route.fetch();
            const data = await response.json();
            Object.assign(data.message, changes, {can_complete: true});
            await route.fulfill({response, json: data});
        });
        await page.reload();
        await button(panel, name).waitFor();
        assert.equal(await button(panel, name).locator("svg").count(), 1);
    }
    await open("selling", "TRAIN-SALE-TERMS");
    const sales = page.locator('[data-fieldname="custom_completion_check"] .alert:visible');
    await button(sales, issue).waitFor();
    assert.ok((await sales.innerText()).includes(pending));
    assert.equal(await button(sales, issue).locator("svg").count(), 1);
    await button(sales, issue).click();
    const dialog = page.locator(".modal-content:visible").filter({hasText: pickup});
    await dialog.waitFor();
    const terms = dialog.locator('[data-fieldname="payment"] select');
    assert.deepEqual((await terms.locator("option").allTextContents()).map(t => t.trim()).filter(Boolean),
        [advance, cod, deferred]);
    await terms.selectOption({label: cod});
    assert.equal(await button(dialog, issue).locator("svg").count(), 1);
    let choice;
    await page.route("**/warehouse_core.order_workflow.issue_request*", async route => {
        choice = new URLSearchParams(route.request().postData());
        await route.fulfill({json: {}});
    });
    const [print] = await Promise.all([page.waitForEvent("popup"), button(dialog, issue).click()]);
    assert.equal(choice.get("payment"), "Cash on delivery");
    assert.equal(choice.get("order"), "TRAIN-SALE-TERMS");
    const url = new URL(print.url());
    assert.equal(url.searchParams.get("format"), "Vector Payment Request");
    // The customer's document language can differ from the operator's Desk language.
    url.searchParams.set("_lang", lang);
    await print.goto(url.href);
    await print.locator(".print-format h1").waitFor();
    const text = await print.locator(".print-format").innerText();
    for (const key of [heading, item, quantity]) assert.ok(text.includes(key), key);
    await print.close();
    await checkCompletion(sales, "sales_completion.get_completion_check",
        {terms: cod, can_issue: false, settled: true}, finishSale);

    await open("buying", "TRAIN-BUY-INVOICE");
    const purchase = page.locator(".vb-progress:visible");
    await button(purchase, send).waitFor();
    assert.equal(await button(purchase, send).locator("svg").count(), 1);
    assert.equal(await button(purchase, receive).count(), 0);
    assert.ok((await purchase.innerText()).includes(wait));
    await checkCompletion(purchase, "purchasing.progress",
        {receipt: "received", payment: "paid", sent: true, awaiting_payment: false, awaiting_completion: true},
        finishPurchase);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(lang, "Order links, payment choices, pickup and purchasing handoff verified");
}

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        for (const lang of Object.keys(labels)) await check(browser, lang);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
