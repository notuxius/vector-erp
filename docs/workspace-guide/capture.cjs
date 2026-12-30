// Capture the local training site only. Each language gets a clean browser profile.
const { chromium } = require("playwright");
const { httpPort, adminLogin } = require("../../scripts/local_demo.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const base = "http://localhost:" + httpPort;

async function capture(browser, lang, out, from) {
    assert(["uk", "en", "ru"].includes(lang));
    const dir = path.resolve(out, lang);
    fs.mkdirSync(dir, { recursive: true });
    const c = await browser.newContext({
        viewport: { width: 1280, height: 780 },
        deviceScaleFactor: 1.5,
        locale: lang,
        colorScheme: "light",
    });
    assert.equal((await c.request.post(base + "/api/method/login", { form: adminLogin })).status(), 200);
    const p = await c.newPage();
    p.setDefaultTimeout(30000);
    const toggle = p.locator(".sidebar-toggle-btn:visible"),
        appears = p.locator(".vector-appearance-button:visible"),
        menu = p.locator('.es-menu[data-state="open"]'),
        bar = p.locator("body > .body-sidebar-container .body-sidebar"),
        tb = p.locator(".vector-layout-toolbar:visible");
    const tr = (s) => p.evaluate((key) => __(key), s);
    const choose = async (key) =>
        menu
            .getByText(await tr(key), { exact: true })
            .first()
            .click();
    const act = (i) => tb.locator("button").nth(i).click();
    async function settle() {
        await p.evaluate(() => new Promise((r) => frappe.after_ajax(r)));
        await p.evaluate(() => document.fonts.ready);
        await p.waitForTimeout(480);
    }
    async function visit(route) {
        await p.goto(base + "/desk/" + route + "?_lang=" + lang);
        await appears.waitFor();
        await settle();
        assert.equal(await p.evaluate(() => frappe.boot.lang), lang);
    }
    async function shot(n, focus, options = {}) {
        if (!options.hover) await p.mouse.move(603, 55);
        await settle();
        let clip = options.clip;
        if (focus) {
            await focus.waitFor();
            const box = await focus.boundingBox();
            const w = options.w || 940,
                h = options.h || 450;
            clip = {
                x: Math.round(Math.max(0, Math.min(1280 - w, box.x + box.width / 2 - w / 2))),
                y: Math.round(Math.max(0, Math.min(780 - h, box.y + box.height / 2 - h / 2))),
                width: w,
                height: h,
            };
            await focus.evaluate((e) => e.setAttribute("data-manual-focus", ""));
        }
        const css = await p.addStyleTag({
            content:
                "[data-manual-focus]{outline:3px solid #0074d9!important;outline-offset:2px!important;border-radius:5px!important}",
        });
        await p.screenshot({ path: path.join(dir, n + ".png"), clip });
        await css.evaluate((e) => e.remove());
        if (focus) await focus.evaluate((e) => e.removeAttribute("data-manual-focus"));
        console.log(lang, n);
    }
    const expand = async () => {
        if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
        await settle();
    };
    const edit = async () => {
        await appears.click();
        await choose("Edit page layout");
        await tb.waitFor();
        await settle();
    };
    const sidebarEditor = async () => {
        await expand();
        await bar.locator(".sidebar-header .header-title").click();
        await p
            .getByText(await tr("Edit Sidebar"), { exact: true })
            .first()
            .click();
        await p.locator(".vector-sidebar-editor:visible").waitFor();
    };
    if (from <= 2) {
        await visit("buying/supplier");
        await expand();
        await p.locator(".list-row-head:visible").first().waitFor();
        await shot(2, null, { clip: { x: 0, y: 0, width: 1280, height: 212 } });
        await visit("stock");
        await expand();
        await appears.click();
        await shot(3, menu.getByText(await tr("Icons only"), { exact: true }), { w: 920, h: 645 });
        await choose("Hide completely");
        await shot(5, toggle);
        await expand();
        await appears.click();
        await choose("Icons only");
        await shot(4, toggle);
        const more = bar.locator(".section-item button.drop-icon").first();
        await more.click();
        await shot(7, bar.locator(".section-item .item-anchor:visible").first(), { w: 870, h: 510 });
        await more.click();
        await expand();
        await appears.click();
        await choose("Collapse after selection");
        await settle();
        if (!(await menu.isVisible())) await appears.click();
        await shot(6, menu.getByText(await tr("Collapse after selection"), { exact: true }));
        await p.keyboard.press("Escape");
        await sidebarEditor();
        await shot(8, p.locator(".vector-sidebar-width-slider"), { w: 1250, h: 540 });
    }
    if (from <= 9) {
        await visit("stock");
        await expand();
        await appears.click();
        await shot(9, menu.getByText(await tr("Edit page layout"), { exact: true }));
        await choose("Edit page layout");
        await tb.waitFor();
        const col = p.locator('[data-layout-column="stock:reserved_stock"]');
        await shot(10, col, { w: 1040, h: 510 });
        const receipt = bar.locator(
            '.vector-sidebar-pin[data-layout-link="Link|DocType|Purchase Receipt||"]',
        );
        await receipt.click();
        await settle();
        if (!(await receipt.isVisible())) await bar.locator(".section-item button.drop-icon").first().click();
        await shot(11, receipt);
        await act(1);
        await settle();
        await edit();
        await col.locator(".vector-layout-grip").press("Alt+ArrowLeft");
        await shot(12, col);
        await col.locator(".vector-layout-toggle").click();
        await shot(13, col.locator(".vector-layout-toggle"));
        const btn = p.locator(".vs-heading .vector-layout-toggle:visible").first();
        await btn.click();
        await shot(14, btn);
        await shot(15, tb.locator("button").nth(2));
        await shot(43, tb.locator("button").first());
        await act(1);
    }
    if (from <= 16) {
        await visit("item/ITEM-001");
        await p.locator("#item-purchasing_tab-tab").waitFor();
        if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
        await appears.click();
        await shot(16, menu.getByText(await tr("Edit page layout"), { exact: true }));
        await choose("Edit page layout");
        await tb.waitFor();
        await settle();
        const field = (k) =>
            p.locator('.std-form-layout .frappe-control[data-fieldname="' + k + '"]').first();
        const name = field("item_name"),
            check = field("is_sales_item"),
            pin = name.locator(".vector-layout-toggle").first();
        await pin.click();
        await shot(17, pin);
        await pin.click();
        const req = (n) => n.locator(".vector-layout-require").first();
        await req(name).click();
        await shot(18, req(name));
        await req(name).click();
        await req(check).click();
        await shot(19, req(check));
        await req(check).click();
        const section = p.locator("#item-details .form-section.visible-section").nth(1);
        const show = section.locator(".section-head .vector-layout-toggle").first();
        await show.click();
        await shot(22, show);
        await show.click();
        await section.locator(":scope > .vector-layout-grip").press("Alt+ArrowUp");
        await shot(
            21,
            p
                .locator("#item-details .form-section.visible-section")
                .first()
                .locator(":scope > .vector-layout-grip"),
        );
        const tab = p.locator("#item-item_tax_section_break-tab");
        await tab.press("Alt+ArrowLeft");
        await shot(20, tab, { w: 1120 });
        assert(!(await p.evaluate(() => cur_frm.is_dirty())));
        await act(2);
        await settle();
        await p.reload();
        await name.waitFor();
        await shot(23, p.locator(".form-tabs:visible").first(), { w: 1200, h: 540 });
    }
    if (from <= 24) {
        await visit("stock");
        await sidebarEditor();
        const modal = p.locator(".vector-sidebar-editor:visible"),
            eyes = modal.locator(".ws-item-eye"),
            pens = modal.locator(".ws-item-edit");
        await shot(24, p.locator(".vector-sidebar-fit-text"), { w: 1250, h: 545 });
        await shot(25, eyes.nth(1).locator(".."), { w: 1230, h: 570 });
        await eyes.nth(2).click();
        await shot(26, eyes.nth(2), { w: 1180, h: 560 });
        await eyes.nth(2).click();
        await pens.first().click();
        await shot(27, p.locator("input:focus"));
        await p.getByRole("button", { name: await tr("Done"), exact: true }).click();
        await modal.locator(".ws-add").click();
        await shot(28, p.locator(".modal.show").last().locator(".modal-content").first(), { h: 600 });
    }
    if (from <= 29) {
        await visit("stock");
        // Keep the example filter in this tab. Never change saved account filters.
        await p.evaluate(() => {
            const u = frappe.model.user_settings,
                old = u.get.bind(u),
                x = frappe.xcall.bind(frappe);
            const mem = {};
            u.get = (key, ...args) => (key === "List Filter" ? Promise.resolve(mem) : old(key, ...args));
            frappe.xcall = (m, args, ...a) => {
                if (m === "frappe.model.utils.user_settings.save" && args.doctype === "List Filter") {
                    Object.assign(mem, args.user_settings);
                    return Promise.resolve(mem);
                }
                return x(m, args, ...a);
            };
        });
        const d = p.locator(".vector-presets-dialog:visible"),
            button = p.locator(".vector-filter-presets:visible"),
            open = async () => {
                await button.click();
                await d.waitFor();
                await settle();
            },
            line = d.locator(".vector-preset-row").first(),
            wait = async () => {
                await d.waitFor({ state: "hidden" });
                await settle();
            };
        const state = p.locator(".vs-state"),
            item = p.locator(".vs-filters input");
        await item.fill("TRAIN");
        await state.selectOption("free");
        await settle();
        await open();
        const input = d.locator('input[data-fieldname="filter_name"]');
        await input.fill({ en: "Training items", ru: "Учебные товары", uk: "Навчальні товари" }[lang]);
        await shot(29, input);
        await d.locator(".btn-modal-primary").click();
        await wait();
        await open();
        await shot(30, line.locator(".vector-preset-default"));
        await line.locator(".vector-preset-default").click();
        await wait();
        await state.selectOption("all");
        await settle();
        await open();
        await shot(31, line);
    }
    if (from <= 32) {
        await visit("stock");
        await p.locator("#desk-dock .avatar:visible").last().click();
        await p
            .getByText(await tr("My Settings"), { exact: true })
            .first()
            .click();
        await p.locator('[data-tab-id="vector_modules"]').click();
        await shot(32);
        await visit("stock");
        await expand();
        const links = bar.locator(".vector-overview-pin");
        await links.nth(1).hover();
        await shot(33, links.nth(1), { hover: true });
        await links.nth(1).click();
        await links.nth(4).click();
        await visit("operations-overview");
        await expand();
        await shot(34, bar.locator("[data-overview-key]:visible").last(), { w: 1000, h: 530 });
    }
    if (from <= 35) {
        await visit("sales-order/DISPATCH-SO-001");
        await p.locator(".page-head:visible .menu-more-button").click();
        const row = menu
            .locator(".vector-menu-row")
            .filter({ has: p.getByRole("menuitem", { name: await tr("Print"), exact: true }) });
        await row.hover();
        await shot(35, row.locator(".vector-menu-pin"), { hover: true });
        const [preview] = await Promise.all([p.waitForEvent("popup"), choose("Print")]);
        await preview.waitForLoadState();
        const url = new URL(preview.url());
        url.searchParams.set("_lang", lang);
        await preview.goto(url.href);
        await preview.waitForTimeout(1350);
        await preview.screenshot({
            path: path.join(dir, "40.png"),
            clip: { x: 0, y: 0, width: 1280, height: 470 },
        });
        await preview.close();
        await p.locator(".page-head:visible .menu-more-button").click();
        await choose("Print Format");
        const fmt = p.locator('input[data-fieldname="print_format"]:visible').first();
        await fmt.waitFor();
        await settle();
        if (await p.locator(".modal.show").count()) {
            // Dismiss the optional company setup prompt on the training site.
            await p.keyboard.press("Escape");
        }
        await fmt.click();
        await fmt.fill("");
        await fmt.press("ArrowDown");
        await shot(39, fmt);
        await fmt.press("Enter");
        await p.waitForTimeout(1800);
    }
    if (from <= 36) {
        await visit("stock");
        await p.locator(".vs-results th").nth(3).click({ button: "right" });
        await shot(36, p.locator(".vector-column-menu:visible"));
        await p.keyboard.press("Escape");
        await appears.click();
        await shot(37, appears, { h: 555 });
        await shot(38, menu.getByText(await tr("Full Width"), { exact: true }), { h: 525 });
        await p.keyboard.press("Escape");
        await p.setViewportSize({ width: 390, height: 844 });
        await settle();
        await toggle.click();
        await shot(41);
        await p.mouse.click(350, 430);
        await settle();
        await p.locator(".vector-workspace-chip:visible").click();
        await shot(42);
        await p.setViewportSize({ width: 1280, height: 780 });
        await visit("stock");
        await shot(44, null, { clip: { x: 0, y: 0, width: 1280, height: 570 } });
    }
    if (from <= 45) {
        await visit("stock");
        await expand();
        const home = p.locator('.vm-home[data-module="Stock"]');
        await home.locator('.vm-records[aria-busy="false"]').first().waitFor();
        await shot(45, null, { clip: { x: 0, y: 0, width: 1280, height: 590 } });
        await edit();
        const grip = home.locator('[data-home-key="Stock Entry"] .vector-layout-grip');
        await grip.press("Alt+ArrowLeft");
        await shot(46, grip, { w: 1260, h: 510 });
        await act(1);
    }
    if (from <= 51) {
        await p.setViewportSize({width: 1600, height: 1350});
        await visit("buying");
        const buying = p.locator(".vector-buying:visible");
        const search = async (text) => {
            await buying.locator("input[type=search]").fill(text);
            await p.waitForTimeout(450);
            await buying.locator('.vs-results[aria-busy="false"]').waitFor();
            await settle();
        };
        const buyingShot = async (n, focus) => {
            await settle();
            await focus.evaluate(el => el.setAttribute("data-manual-focus", ""));
            const style = await p.addStyleTag({content:
                "[data-manual-focus]{outline:3px solid #0074d9!important;outline-offset:2px!important;border-radius:5px!important}"});
            await buying.screenshot({path:path.join(dir, n + ".png")});
            await focus.evaluate(el => el.removeAttribute("data-manual-focus"));
            await style.evaluate(el => el.remove());
        };
        await search("TRAIN-BUY-BEARING");
        const sample = buying.locator("tbody tr").filter({hasText:"TRAIN-BUY-BEARING"}).first();
        await sample.locator("input").check();
        await sample.locator("td:first-child > a").hover();
        await buyingShot(47, sample.getByRole("button", {name: await tr("Compare suppliers")}));
        await buying.locator("h2").hover();
        await buyingShot(48, buying.getByRole("button", {name: await tr("Upload invoice")}));
        for (const [key, n] of [["payments", 49], ["receipts", 50]]) {
            const tab = buying.locator('.vb-tabs button[data-view="' + key + '"]');
            await tab.click();
            await search(key === "payments" ? "ТЕСТ VET" : "TRAIN-PO-SPINDLES");
            await buyingShot(n, tab);
        }
        await expand();
        const orders = buying.locator('.vb-tabs button[data-view="orders"]');
        await orders.click();
        await search("PO-001");
        await buyingShot(51, orders);
    }
    if (from <= 52) {
        await p.setViewportSize({width: 1920, height: 1080});
        await visit("buying/purchase-order/TRAIN-PO-SPINDLES");
        await p.locator(".vb-progress:visible").getByRole("button", {
            name: await tr("Receive goods"), exact: true,
        }).click();
        const items = p.locator('.frappe-control[data-fieldname="items"]:visible .grid-field');
        const qty = items.locator('.grid-body .grid-static-col[data-fieldname="qty"]').first();
        await qty.waitFor();
        await settle();
        await qty.click();
        await qty.locator("input").evaluate(el => el.style.outline = "3px solid #0074d9");
        await items.screenshot({path: path.join(dir, "52.png")});
    }
    if (from <= 53) {
        await p.setViewportSize({width: 1440, height: 900});
        await visit("item/TRAIN-BUY-BEARING");
        await p.locator("#item-purchasing_tab-tab").click();
        const section = p.locator('.form-section[data-fieldname="custom_stock_minimums_section"]');
        await section.locator("td button").first().waitFor();
        await settle();
        await section.screenshot({path: path.join(dir, "53.png")});
    }
    if (from <= 56) {
        await p.setViewportSize({width:1450,height:1000});
        await visit("buying/purchase-order/TRAIN-BUY-INVOICE");
        const buying = p.locator(".vb-progress:visible");
        await buying.getByRole("button", {name:await tr("Send for payment"), exact:true}).waitFor();
        await buying.screenshot({path:path.join(dir, "54.png")});
        await visit("selling/sales-order/TRAIN-SALE-TERMS");
        const sales = p.locator('[data-fieldname="custom_completion_check"] .alert:visible');
        const issue = sales.getByRole("button", {name:await tr("Issue payment request"), exact:true});
        await issue.waitFor();
        await sales.screenshot({path:path.join(dir, "55.png")});
        await issue.click();
        await settle();
        await p.locator(".modal-content:visible").first().screenshot({path:path.join(dir, "56.png")});
    }
    await c.close();
}
(async () => {
    const [out, langs = "uk,en,ru", from = "2"] = process.argv.slice(2);
    assert(out, "Pass a screenshot output directory");
    const browser = await chromium.launch({ headless: true });
    try {
        await Promise.all(langs.split(",").map((lang) => capture(browser, lang, out, Number(from))));
    } finally {
        await browser.close();
    }
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
