// Saved demo documents only. All changes stay in the estimation dialog.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {resolve} = require("node:path");
const {chromium} = require("playwright");
const env = readFileSync(resolve(__dirname, "../../../.env"), "utf8");
const base = "http://localhost:" + (env.match(/^HTTP_PORT=(.*)$/m)?.[1].trim() || 8080);

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1680, height: 980}});
        const login = await context.request.post(base + "/api/method/login", {
            form: {usr: "Administrator", pwd: env.match(/^ADMIN_PASSWORD=(.*)$/m)[1].trim()},
        });
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        await page.goto(base + "/desk/stock");
        await page.waitForFunction(() => window.frappe?.db?.set_value);
        const original = await page.evaluate(async () =>
            (await frappe.db.get_value("User", "Administrator", "language")).message.language);
        const language = lang => page.evaluate(value =>
            frappe.db.set_value("User", "Administrator", "language", value), lang);
        const dialog = page.locator(".modal:visible").last();
        const field = name => dialog.locator('[data-fieldname="' + name + '"] input').first();
        const forecast = dialog.locator('[data-fieldname="forecast"]');
        try {
            for (const lang of ["uk", "en"]) {
                const uk = lang === "uk";
                await language(lang);
                const open = async route => {
                    await page.goto(base + "/desk/" + route);
                    const button = page.getByRole("button", {name: uk ? "Оцінити строк виконання" : "Estimate completion", exact: true});
                    assert.equal(await button.locator("use").first().getAttribute("href"), "#icon-timer");
                    assert.equal(await page.locator("html").getAttribute("lang"), lang);
                    await button.click();
                    await page.waitForFunction(() => window.cur_dialog?.fields_dict?.labor);
                };
                await open("work-order/CNC-WO-001");
                await dialog.getByText(uk ? "Оцінка часу складання" : "Assembly time estimate", {exact: true}).waitFor();
                assert.match(await forecast.innerText(), uk ? /людино-годин/ : /person-hours/);
                assert.equal(await dialog.locator("tbody tr").count(), 2);
                await field("labor").fill("24");
                await field("people").fill("0");
                assert.match(await forecast.innerText(), uk ? /працівників/ : /workers/);
                await field("people").fill("2");
                const dates = await page.evaluate(async () => {
                    const friday = moment().add(2, "weeks").isoWeekday(5);
                    await cur_dialog.set_value("start", friday.format("YYYY-MM-DD"));
                    return [3, 4].map(n => frappe.datetime.str_to_user(friday.clone().add(n, "days").format("YYYY-MM-DD")));
                });
                assert.ok((await forecast.innerText()).includes(dates[0]), await forecast.innerText());
                assert.match(await forecast.innerText(), uk ? /12 год · Робочих днів: 2/ : /12 h · Working days: 2/);
                await field("daily").fill("4");
                assert.ok((await forecast.innerText()).includes(dates[1]), await forecast.innerText());
                await page.keyboard.press("Escape");
                await dialog.waitFor({state: "hidden"});
                assert.equal(await page.evaluate(() => cur_frm.is_dirty()), false);
                await open("sales-order/DISPATCH-SO-001");
                assert.match(await forecast.innerText(), uk ? /Можна відправити/ : /Ready to dispatch/);
                assert.equal(await dialog.locator("tbody tr td").nth(1).innerText(), "1");
                await field("labor").fill("1,5");
                assert.match(await forecast.innerText(), /1[.,]5/);
                await page.keyboard.press("Escape");
                await dialog.waitFor({state: "hidden"});
                assert.equal(await page.evaluate(() => cur_frm.is_dirty()), false);
            }
            assert.deepEqual(errors, []);
            console.log("PASS: UK/EN estimates, crew capacity, weekend, invalid input, partial dispatch and clean forms.");
        } finally {
            await language(original);
        }
    } finally {
        await browser.close();
    }
})().catch(error => {console.error(error); process.exitCode = 1;});
