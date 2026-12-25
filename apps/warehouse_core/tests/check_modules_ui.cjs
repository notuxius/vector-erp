const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort, adminLogin } = require("../../../scripts/local_demo.cjs");
const base = "http://localhost:" + httpPort;

(async () => {
    const browser = await chromium.launch({headless: true});
    try {
        const context = await browser.newContext({viewport: {width: 1440, height: 900}});
        const reply = await context.request.post(base + "/api/method/login", {
            form: adminLogin,
        });
        assert.equal(reply.status(), 200);
        const page = await context.newPage();
        page.setDefaultTimeout(12500);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        const ready = () => page.waitForFunction(() => window.frappe?.app?.sidebar && frappe.boot.vector_modules);
        async function visit(path) {
            await page.goto(base + path);
            await ready();
        }
        await visit("/desk/stock");
        const original = await page.evaluate(async () => ({
            language: (await frappe.db.get_value("User", "Administrator", "language")).message.language,
            modules: [...frappe.boot.vector_modules.filter(item => item.enabled).map(item => item.key),
                ...(frappe.boot.vector_overview ? ["Operations Overview"] : [])],
        }));
        const panel = page.locator(".settings-dialog-panel:visible");
        const home = page.locator("#desk-dock .dock-logo .shell-header");
        const moduleField = async key => {
            const index = await page.evaluate(name => frappe.boot.vector_modules.findIndex(m => m.key === name), key);
            assert(index >= 0, key);
            return panel.locator('[data-fieldname="vector_module_' + index + '"]');
        };
        const save = () => Promise.all([page.waitForNavigation(), panel.locator(".settings-dialog-panel-actions button").first().click()]).then(ready);
        const dock = () => page.evaluate(() => frappe.app.sidebar.collect_dock_entries(
            frappe.boot.app_data.find(a => a.app_name === "erpnext")).map(row => row.module));
        const open = async () => {
            await page.evaluate(() => frappe.ui.open_user_settings());
            await page.locator('[data-tab-id="vector_modules"]').click();
        };
        const sidebarWidth = width => page.waitForFunction(expected => {
            const bar = document.querySelector("body > .body-sidebar-container .body-sidebar");
            return bar && bar.getBoundingClientRect().width === expected && bar.inert === (expected === 0)
                && document.querySelector(".main-section").getBoundingClientRect().left === expected;
        }, width);
        async function checkSidebar(uk) {
            const title = uk ? "Згорнута бічна панель" : "Collapsed sidebar";
            const icons = uk ? "Лише значки" : "Icons only";
            const hide = uk ? "Сховати повністю" : "Hide completely";
            const trigger = page.locator(".vector-appearance-button:visible");
            const menu = page.locator('.es-menu[data-state="open"]');
            const toggle = page.locator(".sidebar-toggle-btn:visible");
            await trigger.click();
            await menu.getByText(title, {exact: true}).waitFor();
            await menu.getByRole("menuitemradio", {name: icons, checked: true}).waitFor();
            await menu.getByRole("menuitemradio", {name: hide}).click();
            await sidebarWidth(0);
            await page.reload();
            await ready();
            await sidebarWidth(0);
            await toggle.press("Enter");
            await page.locator(".body-sidebar .sidebar-item-label:visible").first().waitFor();
            await toggle.click();
            await sidebarWidth(0);
            await page.setViewportSize({width: 390, height: 844});
            await trigger.click();
            assert.equal(await menu.getByRole("menuitemradio").count(), 5);
            await page.keyboard.press("Escape");
            await page.setViewportSize({width: 1440, height: 900});
            await sidebarWidth(0);
            await page.evaluate(() => frappe.ui.open_user_settings("appearance"));
            await page.waitForFunction(() => window.cur_dialog?.display && cur_dialog === frappe.ui._user_settings_dialog);
            const select = panel.getByRole("combobox", {name: title});
            assert.equal(await select.inputValue(), "hidden");
            await select.selectOption("icons");
            await page.keyboard.press("Escape");
            await page.locator(".modal-backdrop").waitFor({state: "detached"});
            await sidebarWidth(56);
            await toggle.click();
            await page.locator(".body-sidebar .sidebar-item-label:visible").first().waitFor();
        }
        async function collapsedLabels(sidebar) {
            // The closing animation keeps nested links visible until the slide ends.
            await sidebar.locator(".nested-container .sidebar-item-label:visible").first().waitFor({state: "hidden"});
            return (await sidebar.locator(".sidebar-item-label:visible").allTextContents()).map(label => label.trim());
        }
        async function checkStock(uk) {
            const lookup = page.locator(".vector-stock");
            const rows = lookup.locator("tbody tr");
            await rows.first().waitFor();
            assert.equal(await lookup.locator("h2").textContent(), uk ? "Залишки товарів" : "Stock Balance");
            const warehouse = lookup.locator(".vs-warehouse");
            const options = await warehouse.evaluate(el => Object.fromEntries([...el.options].map(o => [o.value, o.label])));
            assert.equal(options["Stores - MTech"], uk ? "Склад - MTech" : "Stores - MTech");
            assert.equal(options["Finished Goods - MTech"], uk ? "Готова продукція - MTech" : "Finished Goods - MTech");
            assert.equal(options["Work In Progress - MTech"], uk ? "Склад незавершеного виробництва - MTech" : "Work In Progress - MTech");
            for (const label of await rows.locator("td:nth-child(2)").allTextContents()) {
                assert(Object.values(options).includes(label), `Unexpected warehouse label: ${label}`);
            }
            assert.equal(await page.locator(".ce-block, svg.frappe-chart").count(), 0);
            const sidebar = page.locator(".body-sidebar .sidebar-items");
            assert.deepEqual(await collapsedLabels(sidebar), uk
                ? ["Залишки", "Надходження", "Переміщення", "Відправлення", "Ще"]
                : ["Stock on hand", "Receipts", "Transfers", "Dispatch", "More"]);
            const more = sidebar.locator("button.drop-icon").first();
            const checkArrow = async () => {
                assert(await more.evaluate(button => {
                    const icon = button.querySelector("svg").getBoundingClientRect();
                    const row = button.closest(".item-anchor").getBoundingClientRect();
                    const section = button.closest(".section-item").getBoundingClientRect();
                    return Math.abs(icon.y + icon.height / 2 - row.y - row.height / 2) < 0.5
                        && row.right <= section.right + 0.5;
                }), "More arrow stays centered in its row and inside the sidebar");
            };
            await checkArrow();
            await more.click();
            await sidebar.locator('a[href*="stock-reconciliation"]').first().waitFor();
            await sidebar.locator('a[href="/desk/stock?reports=1"]').waitFor();
            await checkArrow();
            await more.click();
            const code = await rows.first().locator("td").first().evaluate(el =>
                el.querySelector("small")?.textContent || el.querySelector("a").textContent);
            const location = await rows.first().locator("td").nth(1).textContent();
            const input = lookup.locator("input");
            await input.fill("NO-STOCK-RECORD-0123456789");
            await lookup.getByText(uk ? "За цим запитом залишків не знайдено."
                : "No stock records match these filters.", {exact: true}).waitFor();
            await input.fill(code);
            await warehouse.selectOption({label: location});
            await rows.first().waitFor();
            assert((await rows.first().innerText()).includes(code));
            assert((await rows.first().innerText()).includes(location));
            await page.setViewportSize({width: 390, height: 844});
            assert(await lookup.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
            assert.equal(await lookup.locator(".vs-actions button:visible svg").count(), 3);
            await page.setViewportSize({width: 1440, height: 900});
            const actions = lookup.locator(".vs-actions button");
            for (const [index, type] of [[0, "Purchase Receipt"], [1, "Stock Entry"]]) {
                await actions.nth(index).click();
                await page.waitForFunction(name => window.cur_frm?.doctype === name && cur_frm.is_new(), type);
                if (index) await page.waitForFunction(() => cur_frm.doc.stock_entry_type === "Material Transfer");
                await visit("/desk/stock");
            }
            await actions.last().click();
            await page.waitForFunction(() => frappe.get_route().join("/") === "query-report/Daily Dispatch List");
            await visit("/desk/stock");
        }
        async function checkSelling(uk) {
            const lookup = page.locator(".vector-selling");
            const rows = lookup.locator("tbody tr");
            const input = lookup.getByRole("searchbox", {name: uk ? "Номер замовлення або клієнт" : "Order number or customer"});
            const state = lookup.locator(".vs-state");
            const sidebar = page.locator(".body-sidebar .sidebar-items");
            await rows.first().waitFor();
            assert.equal(await lookup.locator("h2").textContent(), uk ? "Замовлення" : "Orders");
            assert.equal(await page.locator(".ce-block, svg.frappe-chart").count(), 0);
            assert.deepEqual(await collapsedLabels(sidebar),
                uk ? ["Замовлення", "Клієнти", "Комерційні пропозиції", "Видаткові накладні", "Ще"]
                    : ["Orders", "Customers", "Quotations", "Delivery Notes", "More"]);
            assert.equal(await lookup.locator(".vs-actions button svg").count(), 2);
            await sidebar.locator("button.drop-icon").first().click();
            await sidebar.locator('a[href="/desk/selling?reports=1"]').waitFor();
            await sidebar.locator('a[href="/desk/selling/sales-order"]').waitFor();
            await sidebar.locator("button.drop-icon").first().click();

            const empty = lookup.getByText(uk ? "Замовлень не знайдено." : "No orders found.", {exact: true});
            await input.fill("NO-SUCH-ORDER-0123456789");
            await empty.waitFor();
            const order = lookup.getByRole("link", {name: "DISPATCH-SO-001", exact: true});
            await input.fill("DISPATCH-SO");
            await order.waitFor();
            const customer = await order.locator("..").locator("..").locator("td").nth(1).textContent();
            await state.selectOption("Draft");
            await empty.waitFor();
            await input.fill(customer);
            await state.selectOption("");
            await order.waitFor();
            await page.setViewportSize({width: 390, height: 844});
            assert(await lookup.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
            await lookup.locator(".vs-clear").click();
            assert.equal(await input.inputValue(), "");
            await page.setViewportSize({width: 1440, height: 900});
            await order.click();
            await page.waitForFunction(() => window.cur_frm?.doctype === "Sales Order" && cur_frm.docname === "DISPATCH-SO-001");
            await visit("/desk/selling");
            await lookup.getByRole("button", {name: uk ? "Повний список" : "Full list", exact: true}).click();
            await page.waitForFunction(() => window.cur_list?.doctype === "Sales Order");
            await visit("/desk/selling");
            await lookup.getByRole("button", {name: uk ? "Нове замовлення" : "New order", exact: true}).click();
            await page.waitForFunction(() => window.cur_frm?.doctype === "Sales Order" && cur_frm.is_new());
            await visit("/desk/selling");
            await page.evaluate(() => frappe.set_route("Workspaces", "Stock"));
            await page.locator(".vector-stock tbody tr").first().waitFor();
            assert(await lookup.isHidden());
            await page.evaluate(() => frappe.set_route("Workspaces", "Selling"));
            await rows.first().waitFor();
            assert(await page.locator(".vector-stock").isHidden());
        }
        async function checkEditor(shell) {
            const manager = await page.evaluateHandle(async name => {
                await new Promise(resolve => frappe.after_ajax(resolve));
                const bar = frappe.app.sidebar;
                if (bar.current_module !== name) bar.setup(name);
                const action = bar.sidebar_header.menu_items().flatMap(group => group.options || [])
                    .find(option => option.name === "edit-sidebar");
                const panel = [...bar.$items_container[0].querySelectorAll(".sidebar-item-label")]
                    .map(el => el.textContent.trim());
                const icons = bar.$items_container.find(".sidebar-item-icon use").get().map(el => el.getAttribute("href"));
                return {panel, icons, editor: await action.onclick()};
            }, shell);
            await page.waitForFunction(({editor}) => editor.loaded && editor.dialog.display, manager);
            const result = await manager.evaluate(async ({editor, panel, icons}) => {
                const labels = elements => elements.map(el => el.textContent.trim());
                const preview = () => labels(editor.$preview.find(".ws-item-label, .ws-preview-section").get());
                const before = preview();
                const previewIcons = editor.$preview.find(".ws-item-icon use").get().map(el => el.getAttribute("href"));
                const entries = labels(editor.$arrangement.find(".ws-item:not(.ws-item-hidden) .ws-item-label").get());
                const args = editor.save_args();
                if (!("modified" in args && "site_modified" in args)) throw Error("Missing sidebar revision stamps");
                const saved = JSON.parse(args.items);
                const transfers = saved.filter(row => row.link_to === "Stock Entry");
                if (editor.shell === "Stock") {
                    const filtered = transfers.find(row => row.filters);
                    editor.toggle(filtered.key);
                    if (preview().length !== before.length - 1) throw Error("Transfer visibility");
                    editor.toggle(filtered.key);
                }
                const after = preview();
                await new Promise(resolve => {
                    editor.dialog.$wrapper.one("hidden.bs.modal", resolve);
                    editor.dialog.hide();
                });
                return {panel, icons, previewIcons, entries, before, after, layer: editor.layer, keys: saved.map(row => row.key)};
            });
            await manager.dispose();
            assert.equal(result.layer, "user");
            assert.deepEqual(result.before, result.panel, shell + " preview");
            assert.deepEqual(result.previewIcons, result.icons, shell + " preview icons");
            assert.deepEqual(result.after, result.panel, shell + " preview after toggle");
            assert.equal(new Set(result.keys).size, result.keys.length, shell + " duplicate keys");
            assert.deepEqual(result.entries, result.panel, shell + " entries");
        }
        const configure = async (modules, language) => page.evaluate(async values => {
            await frappe.xcall("warehouse_core.module_preferences.save", {modules: values.modules});
            await frappe.db.set_value("User", "Administrator", "language", values.language);
        }, {modules, language});
        try {
            for (const lang of ["uk", "en"]) {
                const uk = lang === "uk";
                await configure(["Stock"], lang);
                await visit("/desk/operations-overview");
                await page.waitForFunction(() => frappe.get_route().join("/") === "Workspaces/Stock");
                await checkStock(uk);
                assert.equal(await page.locator("#vector-flow-launcher, #vector-ai-launcher").count(), 0);
                const support = page.getByRole("button", {name: uk ? "Написати в підтримку" : "Contact support", exact: true});
                assert.equal(await support.locator("use").getAttribute("href"), "#icon-headset");
                assert.equal(await support.getAttribute("title"), null);
                await support.press("Enter");
                const feedback = page.locator(".modal.show");
                await feedback.getByRole("radiogroup", {name: uk ? "Тип звернення" : "Feedback type"}).waitFor();
                assert.equal(await feedback.locator('textarea[data-fieldname="message"]').inputValue(), "");
                const details = await feedback.locator('textarea[data-fieldname="context"]').inputValue();
                assert.match(details, uk ? /^Сторінка: \/desk\/stock\nЧас/ : /^Page: \/desk\/stock\nTime/);
                assert.equal(details.split("\n").length, 2);
                await feedback.getByRole("button", {name: uk ? "Додати файли" : "Add files"}).waitFor();
                await feedback.getByRole("button", {name: uk ? "Надіслати в підтримку" : "Send to support"}).waitFor();
                await page.waitForFunction(() => window.cur_dialog?.display);
                await feedback.locator(".btn-modal-close").click();
                await page.locator(".modal-backdrop").waitFor({state: "detached"});
                await checkEditor("Stock");
                await checkSidebar(uk);
                assert.deepEqual(await dock(), ["Stock"]);
                assert.equal(await page.locator("html").getAttribute("lang"), lang);
                assert.equal(await page.locator(".vector-overview-pin").count(), 0);
                assert.equal(await home.getAttribute("href"), "/desk/stock");
                assert(await home.isHidden(), "Home would duplicate the Stock tab");
                const search = () => page.evaluate(() => new frappe.search.AwesomeBar().get_options(
                    __("Sales Order")).some(o => o.route?.[1] === "Sales Order"));
                assert.equal(await search(), false);
                await open();
                await page.setViewportSize({width: 890, height: 850});
                await page.setViewportSize({width: 1440, height: 900});
                await panel.getByText(uk ? "Модулі ERP" : "ERP Modules", {exact: true}).waitFor();
                await panel.getByRole("button", {name: uk ? "Зберегти" : "Save", exact: true}).waitFor();
                assert.equal(await panel.locator('use[href="#icon-check"]').count(), 1);
                assert.equal(await panel.locator(".switch-control .label-area").first().innerText(), uk ? "Склад" : "Stock");
                const stock = await moduleField("Stock");
                await stock.getByText(uk ? "Склад" : "Stock", {exact: true}).waitFor();
                assert.equal(await stock.locator("input").isChecked(), true);
                await stock.locator(".switch-visual").click();
                assert(await panel.locator(".settings-dialog-panel-actions button").first().isDisabled());
                await panel.getByText(uk ? "Залиште ввімкненим хоча б один модуль ERP."
                    : "Keep at least one ERP module enabled.", {exact: true}).first().waitFor();
                await stock.locator(".switch-visual").click();
                await (await moduleField("Selling")).locator(".switch-visual").click();
                await save();
                assert.deepEqual((await dock()).sort(), ["Selling", "Stock"]);
                await visit("/desk/selling");
                assert.equal(await search(), true);
                await checkSelling(uk);
                await checkEditor("Selling");
                await page.setViewportSize({width: 390, height: 844});
                await open();
                const selling = await moduleField("Selling");
                assert.equal(await selling.locator("input").isChecked(), true);
                await selling.locator(".switch-visual").click();
                await save();
                assert.deepEqual(await dock(), ["Stock"]);
                await visit("/desk/selling");
                await page.waitForFunction(() => frappe.get_route().join("/") === "Workspaces/Stock");
                await page.locator(".vector-workspace-chip:visible").click();
                await page.locator("#desk-dock .dock-items > .dock-item").first().waitFor();
                assert(await home.isHidden(), "Home stays hidden in the mobile drawer");
                await page.locator(".vector-mobile-menu-close").click();
                await page.setViewportSize({width: 1440, height: 900});
                const modules = await page.evaluate(() => frappe.boot.vector_modules.filter(m => m.workspace).map(m => m.key));
                await configure(modules, lang);
                await visit("/desk/stock");
                await page.locator(".vector-stock tbody tr").first().waitFor();
                const shells = await page.evaluate(() => Object.keys(frappe.boot.module_sidebars));
                for (const shell of shells) await checkEditor(shell);
                console.log("PASS: sidebar previews match all " + shells.length + " module panels in " + lang);
            }
            for (const [lang, label, heading, hint, chart] of [
                ["en", "Show Overview", "Available modules", "To show the overview, enable", "Stock value by warehouse"],
                ["ru", "Показывать обзор", "Доступные модули", "Чтобы видеть обзор, включите", "Стоимость запасов по складам"],
                ["uk", "Показувати огляд", "Доступні модулі", "Щоб бачити огляд, увімкніть", "Вартість запасів за складами"],
            ]) {
                await configure(["Stock"], lang);
                await visit("/desk/stock");
                await open();
                const overview = panel.getByRole("checkbox", {name: label, exact: true});
                await panel.getByText(heading, {exact: true}).waitFor();
                assert.equal(await overview.isChecked(), false);
                await overview.check();
                const stock = (await moduleField("Stock")).locator(".switch-visual");
                const crm = (await moduleField("CRM")).locator(".switch-visual");
                await crm.click();
                await stock.click();
                assert(await overview.isDisabled());
                assert.equal(await overview.isChecked(), false);
                await panel.getByText(hint).waitFor();
                await stock.click();
                await crm.click();
                assert(await overview.isChecked());
                await save();
                await page.waitForURL("**/desk/operations-overview");
                await page.locator("#vo-stock").getByText(chart, {exact: true}).waitFor();
                assert.equal(await page.locator("#vo-attention, #vo-sales, #vo-accounting, #vo-purchasing").count(), 0);
                await visit("/desk/stock");
                await home.click();
                await page.locator("#vo-stock").getByText(chart, {exact: true}).waitFor();
                await open();
                assert(await overview.isChecked());
                await overview.uncheck();
                await save();
                await page.locator(".vector-stock tbody tr").first().waitFor();
                assert(await home.isHidden());
                console.log("PASS: separate Overview checkbox, source modules and navigation in " + lang);
            }
            await configure(["Stock", "Operations Overview"], "uk");
            await visit("/desk/stock");
            const row = page.locator(".body-sidebar .vector-pinnable-row:visible").first();
            await row.locator(".vector-overview-pin").waitFor();
            await page.locator(".vector-appearance-button:visible").click();
            await page.getByRole("menuitemradio", {name: "Лише значки"}).click();
            await sidebarWidth(56);
            assert(await row.evaluate(el => {
                const icon = el.querySelector(".sidebar-item-icon").getBoundingClientRect();
                const center = el.getBoundingClientRect().left + el.clientWidth / 2;
                return Math.abs(icon.x + icon.width / 2 - center) < 1
                    && !!document.elementFromPoint(center, icon.y + icon.height / 2).closest(".item-anchor");
            }), "the centered icon opens its destination without hitting the pin");
            assert.deepEqual(errors, []);
            console.log("PASS: module settings, sidebar modes, warehouse search, receipts, transfers, dispatch, sales orders, mobile, UK and EN.");
        } finally {
            await visit("/desk");
            await configure(original.modules, original.language);
        }
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
