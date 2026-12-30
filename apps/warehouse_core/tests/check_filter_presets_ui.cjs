// Exercise the real user settings store, cleaning up only this test's presets.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort, adminLogin, setDeskLanguage } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const login = await context.request.post(base + "/api/method/login", {
            form: adminLogin,
        });
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        await page.addLocatorHandler(page.locator(".modal.show").filter({ hasText: /Frappe.*v\d+\./ }),
            () => page.keyboard.press("Escape"));
        const button = page.locator(".vector-filter-presets:visible");
        const dialog = page.locator(".vector-presets-dialog:visible");
        const input = dialog.locator("input[data-fieldname=filter_name]");
        const submit = dialog.locator(".btn-modal-primary");
        const name = "Фільтр & " + Date.now();
        const alternate = "Alt " + Date.now();
        const row = dialog.locator(".vector-preset-row").filter({ hasText: name });
        const other = dialog.locator(".vector-preset-row").filter({hasText: alternate});
        const visit = async route => {
            await page.goto(base + "/desk/" + route);
            await button.waitFor();
            await page.evaluate(() => new Promise(resolve => frappe.after_ajax(resolve)));
        };
        const open = async () => {
            // Changing or clearing stock filters starts an asynchronous table rebuild.
            await page.locator('.vector-stock .vs-results[aria-busy="true"]').waitFor({state: "hidden"});
            await button.click();
            await dialog.waitFor();
            // Bootstrap ignores hide() while the opening transition is still running.
            await page.waitForFunction(() => window.cur_dialog?.display && cur_dialog.$wrapper.hasClass("vector-presets-dialog"));
            assert.equal(await dialog.locator("[title]:not([title=''])").count(), 0);
        };
        const save = async (label = name) => {
            await input.fill(label);
            await submit.click();
            await dialog.waitFor({state: "hidden"});
        };
        const apply = async () => {
            await open();
            await row.locator(".vector-preset-apply").click();
            await dialog.waitFor({state: "hidden"});
        };
        const pin = async (target = row, pinned = false) => {
            await open();
            if (pinned) {
                assert.equal(await row.locator(".vector-preset-default").getAttribute("aria-pressed"), "false");
                assert.equal(await dialog.locator(".vector-preset-default[aria-pressed=true]").count(), 1);
            }
            const toggle = target.locator(".vector-preset-default");
            assert.equal(await toggle.getAttribute("aria-pressed"), String(pinned));
            assert.equal(await toggle.locator("use").getAttribute("href"), pinned ? "#icon-pin-off" : "#icon-pin");
            const uk = (await page.getAttribute("html", "lang")) === "uk";
            const action = uk ? (pinned ? "Більше не використовувати" : "Використовувати")
                : (pinned ? "Remove" : "Set");
            assert((await toggle.getAttribute("aria-label")).startsWith(action));
            await toggle.click();
            await dialog.waitFor({state: "hidden"});
        };
        const change = async (action, target = row) => {
            await open();
            assert.equal(await target.count(), 1, `Expected one saved preset to ${action}`);
            await target.locator(".vector-preset-" + action).click();
            await page.locator(".modal:visible:has(.frappe-confirm-message) .btn-modal-primary").click();
            await dialog.waitFor({state: "hidden"});
        };
        await visit("stock");
        const listSettings = await page.evaluate(async () => (await frappe.model.user_settings.get("Item")).List || {});
        const keys = ["vector-stock", "vector-list:Item", "vector-report:Daily Dispatch List"];
        const original = await page.evaluate(async keys => {
            const settings = await frappe.model.user_settings.get("List Filter");
            return Object.fromEntries(keys.map(key => [key, settings[key] || []]));
        }, keys);
        try {
            // Keep the owner's presets intact even when they already chose defaults.
            await page.evaluate(async original => {
                const overrides = {};
                for (const [key, rows] of Object.entries(original)) {
                    if (rows.some(row => row.is_default)) {
                        overrides[key] = rows.map(row => ({...row, is_default: false}));
                    }
                }
                if (Object.keys(overrides).length) await frappe.xcall("frappe.model.utils.user_settings.save",
                    {doctype: "List Filter", user_settings: overrides});
            }, original);
            await setDeskLanguage(page, "uk");
            await visit("stock");
            assert.equal(await button.getAttribute("aria-label"), "Збережені фільтри");
            const state = page.locator(".vs-state");
            const warehouse = page.locator(".vs-warehouse");
            const item = page.locator(".vs-filters input");
            const first = page.locator(".vs-results td:nth-child(2)").first();
            await first.waitFor();
            await open();
            await submit.click();
            await dialog.locator(".alert:visible").filter({hasText: "Введіть назву фільтра."}).waitFor();
            await input.fill(name);
            await submit.click();
            await dialog.locator(".alert:visible").filter({hasText: "Спочатку задайте умови фільтрування."}).waitFor();
            await page.keyboard.press("Escape");
            await dialog.waitFor({state: "hidden"});
            await warehouse.selectOption({label: "Склад - MTech"});
            await item.fill("ITEM");
            await state.selectOption("free");
            await open();
            await save();
            await pin();
            await page.setViewportSize({ width: 320, height: 840 });
            await visit("stock");
            await page.waitForFunction(() => document.querySelector(".vs-state").value === "free" &&
                document.querySelector(".vs-results").getAttribute("aria-busy") === "false");
            assert.equal(await state.inputValue(), "free");
            assert.equal(await warehouse.inputValue(), "Stores - MTech");
            assert.equal(await item.inputValue(), "ITEM");
            assert(await page.locator(".vs-filters").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
            await state.selectOption("all");
            await change("update");
            await page.locator(".vs-clear").click();
            await apply();
            assert.equal(await state.inputValue(), "all");
            await state.selectOption("production");
            await open();
            assert.equal(await row.locator("small").textContent(), "За замовчуванням");
            assert(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
            await save(alternate);
            await pin(other);
            await pin(other, true);
            await visit("stock");
            await first.waitFor();
            assert.equal(await state.inputValue(), "");
            await change("delete", other);
            await pin();
            await page.setViewportSize({ width: 1440, height: 900 });

            const quick = page.locator(".standard-filter-section [data-fieldname=name].frappe-control");
            for (const [locale, expected, inList, hint] of [
                ["uk", "Містить", "Є в списку", "Значення через кому"],
                ["ru", "Содержит", "Входит в список", "Значения через запятую"],
                ["en", "Contains", "Is one of", "Values, comma separated"],
            ]) {
                await visit("item?_lang=" + locale);
                await quick.locator(".match-type-dropdown-btn").click();
                assert.equal(await quick.locator('[data-match-type="like"]').innerText(), expected);
                const operators = await page.evaluate(() => {
                    const filter = Object.create(frappe.ui.Filter.prototype);
                    filter.set_conditions();
                    return [filter.get_condition_label("like"), filter.get_condition_label("in"),
                        filter.get_placeholder({fieldtype: "Data"}, "in")];
                });
                assert.deepEqual(operators, [expected, inList, hint]);
            }
            await setDeskLanguage(page, "en");
            await visit("item");
            assert.equal(await button.getAttribute("aria-label"), "Saved Filters");
            const conditions = [["Item", "name", "=", "ITEM-001"], ["Item", "disabled", "=", 0]];
            await page.evaluate(async filters => {
                await cur_list.filter_area.clear(false);
                await cur_list.filter_area.set(filters);
                cur_list.filter_area.refresh_list_view();
            }, conditions);
            await page.waitForFunction(() => cur_list.data.length === 1 && cur_list.data[0].name === "ITEM-001");
            const before = await page.evaluate(() => cur_list.get_filters_for_args());
            assert.equal(before.length, 2);
            await open();
            await save();
            await page.locator(".filter-x-button:visible").click();
            await page.waitForFunction(() => cur_list.get_filters_for_args().length === 0);
            await apply();
            assert.deepEqual(await page.evaluate(() => cur_list.get_filters_for_args()), before);
            await page.locator(".filter-button:visible").click();
            await page.locator(".filter-popover .filter-box").nth(1).waitFor();
            await page.keyboard.press("Escape");
            await open();
            await input.fill(" " + name + " ");
            await submit.click();
            await dialog.locator(".alert:visible").filter({hasText: /This name is taken/}).waitFor();
            await page.keyboard.press("Escape");
            await quick.locator(".match-type-dropdown-btn").click();
            assert.equal(await quick.locator('[data-match-type="like"]').innerText(), "Contains");
            await quick.locator('[data-match-type="like"]').click();
            await quick.locator("input").fill("ITEM-00");
            await quick.locator("input").press("Tab");
            await page.waitForFunction(() => cur_list.get_filters_for_args().some(f =>
                f[1] === "name" && f[2] === "like" && f[3] === "%ITEM-00%"));
            await change("update");
            await page.locator(".filter-x-button:visible").click();
            await page.waitForFunction(() => !cur_list.get_filters_for_args().length);
            await apply();
            assert.equal(await quick.locator("input").inputValue(), "ITEM-00");
            assert.equal(await quick.locator(".match-type-dropdown-btn use").getAttribute("href"), "#icon-equal-approximately");
            await pin();
            await visit("item?name=ITEM-001");
            await page.waitForFunction(() => cur_list.data.length === 1 && cur_list.data[0].name === "ITEM-001");
            assert.deepEqual(await page.evaluate(() => cur_list.get_filters_for_args().map(f => f.slice(0, 4))),
                conditions.slice(0, 1));
            await visit("item");
            await page.waitForFunction(() => cur_list.data.length > 1 &&
                cur_list.get_filters_for_args().some(f => f[2] === "like" && f[3] === "%ITEM-00%"));
            assert.equal(await quick.locator("input").inputValue(), "ITEM-00");
            await change("delete");

            const report = "query-report/Daily%20Dispatch%20List";
            await visit(report);
            const originalDate = await page.evaluate(() => frappe.query_report.get_filter_value("date"));
            const overdue = page.locator(".page-form input[data-fieldname=include_overdue]");
            await overdue.uncheck();
            await open();
            assert.equal(await row.count(), 0);
            await save();
            await overdue.check();
            await page.evaluate(() => frappe.query_report.get_filter("date").set_value(frappe.datetime.add_days(frappe.datetime.get_today(), 1)));
            await apply();
            assert.equal(await overdue.isChecked(), false);
            assert.equal(await page.evaluate(() => frappe.query_report.get_filter_value("date")), originalDate);
            await pin();
            await visit(report);
            await page.waitForFunction(() => frappe.query_report.get_filter_value("include_overdue") == 0);
            await visit(report + "?include_overdue=1");
            assert.equal(await overdue.isChecked(), true);
            await page.evaluate(() => frappe.set_route("Workspaces", "Stock"));
            await page.waitForFunction(() => document.querySelector(".vs-state")?.value === "all" &&
                document.querySelector(".vs-results").getAttribute("aria-busy") === "false");
            assert.equal(await warehouse.inputValue(), "Stores - MTech");
            await page.locator(".vs-clear").click();
            assert.equal(await state.inputValue(), "");
            await page.evaluate(() => frappe.set_route("query-report", "Daily Dispatch List"));
            await overdue.waitFor();
            await page.waitForFunction(() => frappe.query_report.get_filter_value("include_overdue") == 0);
            await change("delete");
            await visit(report);
            assert.equal(await overdue.isChecked(), true);
            await visit("stock");
            await change("delete");
            await open();
            assert.equal(await row.count(), 0);
            await page.keyboard.press("Escape");
            assert.deepEqual(errors, []);
            console.log("PASS: personal filter presets, per-page defaults, filtered links, cached reports, mobile stock in UK/EN and list operators in UK/RU/EN.");
        } finally {
            await page.evaluate(async ({name, alternate, original, listSettings}) => {
                const settings = await frappe.model.user_settings.get("List Filter");
                const save = (doctype, user_settings) =>
                    frappe.xcall("frappe.model.utils.user_settings.save", {doctype, user_settings});
                for (const [key, previous] of Object.entries(original)) {
                    const current = settings[key] || [];
                    const rows = current.filter(row => ![name, alternate].includes(row.name));
                    const restored = rows.map(row => {
                        const prior = previous.find(item => item.name === row.name);
                        if (!prior || row.is_default) return row;
                        const {is_default, ...rest} = row;
                        return Object.hasOwn(prior, "is_default") ? {...rest, is_default: prior.is_default} : rest;
                    });
                    if (JSON.stringify(restored) !== JSON.stringify(current)) await save("List Filter", {[key]: restored});
                }
                await save("Item", {List: listSettings});
            }, {name, alternate, original, listSettings});
            await setDeskLanguage(page);
        }
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
