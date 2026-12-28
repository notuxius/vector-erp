// Browser-local preferences only; no records, roles or server preferences change.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const assets = path.join(root, 'apps/warehouse_core/warehouse_core/public');
const { httpPort, adminLogin } = require('./local_demo.cjs');
const base = `http://localhost:${httpPort}`;
(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
        assert.equal((await context.request.post(base + '/api/method/login', {
            form: adminLogin,
        })).status(), 200);
        if (process.env.VECTOR_TEST_LOCAL_ASSETS) {
            await context.route('**/assets/warehouse_core/js/dashboard_navigation.js*', route => route.fulfill({
                body: fs.readFileSync(path.join(assets, 'js/overview_pins.js'), 'utf8') + '\n'
                    + fs.readFileSync(path.join(assets, 'js/dashboard_navigation.js'), 'utf8'),
                contentType: 'application/javascript',
            }));
            await context.route('**/assets/warehouse_core/js/overview_pins.js*', route => route.fulfill({ body: '' }));
            for (const name of ['navigation_breadcrumbs', 'user_navigation']) {
                await context.route(`**/assets/warehouse_core/js/${name}.js*`, route => route.fulfill({
                    path: path.join(assets, `js/${name}.js`), contentType: 'application/javascript',
                }));
            }
            await context.route('**/assets/warehouse_core/css/navigation_position.css*', route => route.fulfill({
                path: path.join(assets, 'css/navigation_position.css'), contentType: 'text/css',
            }));
        }
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.stack));
        const pins = page.locator('.body-sidebar .vector-overview-pin');
        const rows = page.locator('.body-sidebar [data-overview-key]');
        const group = page.locator('.body-sidebar [data-overview-group="pinned"]');
        const pinnedRows = group.locator(':scope > .nested-container > [data-overview-key]');
        const pinnedKeys = () => pinnedRows.evaluateAll(rows => rows.map(row => row.dataset.overviewKey));
        const keys = () => rows.evaluateAll(rows => rows.map(row => row.dataset.overviewKey));
        async function overview() {
            await page.goto(base + '/desk/operations-overview');
            await page.locator('[data-overview-section="attention"]').waitFor();
            await page.evaluate(() => frappe.app.sidebar.open());
            await page.waitForTimeout(250);
        }
        await page.goto(base + '/desk/stock');
        await pins.first().waitFor({ state: 'attached' });
        await page.evaluate(() => frappe.app.sidebar.open());
        const linkCount = await page.locator('.body-sidebar .sidebar-items a.item-anchor[href]').count();
        const groupPin = page.locator('.body-sidebar .section-item > .standard-sidebar-item > .vector-overview-pin');
        assert.equal(await groupPin.count(), 1, 'Stock has a pinnable More menu');
        assert.equal(await pins.count(), linkCount + 1, 'every destination and dropdown has a pin');
        const pin = pins.locator('visible=true').first();
        const key = await pin.getAttribute('data-pin-key');
        const sourceRow = pin.locator('..');
        const href = await sourceRow.locator('a').getAttribute('href');
        const before = page.url();
        await page.mouse.move(1000, 500);
        assert.equal(await pin.evaluate(el => getComputedStyle(el).opacity), '0');
        await sourceRow.hover();
        assert.equal(await pin.evaluate(el => getComputedStyle(el).opacity), '1');
        await page.evaluate(() => {
            window.restorePinStorage = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                if (key.startsWith('vector-overview-pins:')) throw Error('Storage full');
                return window.restorePinStorage.call(this, key, value);
            };
        });
        await pin.click();
        assert.equal(await pin.getAttribute('aria-pressed'), 'false', 'failed save does not claim pinning succeeded');
        await page.evaluate(() => { Storage.prototype.setItem = window.restorePinStorage; delete window.restorePinStorage; });
        await pin.click();
        assert.equal(await pin.getAttribute('aria-pressed'), 'true');
        assert.equal(page.url(), before, 'pin does not navigate');
        assert.equal(await pin.getAttribute('title'), null, 'styled tooltip only');
        await page.mouse.move(1000, 500);
        assert.equal(await pin.evaluate(el => getComputedStyle(el).opacity), '0.45', 'mouse focus does not keep the pinned icon highlighted');
        await pin.hover();
        assert.equal(await pin.evaluate(el => getComputedStyle(el).opacity), '1', 'hover restores full opacity');
        await pin.click();
        assert.equal(await pin.getAttribute('aria-pressed'), 'false');
        await page.mouse.move(1000, 500);
        assert.equal(await pin.evaluate(el => getComputedStyle(el).opacity), '0', 'unpin then hover-out hides the icon without blurring');
        await sourceRow.hover();
        await pin.click();
        await page.mouse.move(1000, 500);
        await sourceRow.locator('a').focus();
        await page.keyboard.press('Tab');
        assert(await pin.evaluate(el => el === document.activeElement));
        assert.equal(await pin.evaluate(el => getComputedStyle(el).opacity), '1', 'keyboard focus restores full opacity');
        const secondPin = pins.locator('visible=true').nth(1);
        const secondKey = await secondPin.getAttribute('data-pin-key');
        await secondPin.click();
        // Preserve the relative pin order saved before the Pinned group existed.
        await page.evaluate(({ key, secondKey }) => {
            const name = `vector-overview-pins:${frappe.session.user}`;
            const state = JSON.parse(localStorage.getItem(name));
            state.order = ['section:attention', secondKey, key];
            localStorage.setItem(name, JSON.stringify(state));
        }, { key, secondKey });
        await page.screenshot({ path: path.join(root, '.artifacts/overview-pin-button.png') });
        await overview();
        assert.equal(await pins.count(), 2, 'only pinned pages have unpin buttons in Overview');
        assert.equal(await page.locator('[data-overview-section] .vector-overview-pin').count(), 0);
        assert.equal((await keys()).filter(k => k === key).length, 1);
        const pinnedHref = `/desk/operations-overview/${key.slice(6)}`;
        const pinnedRow = pinnedRows.filter({ has: page.locator(`a[href="${pinnedHref}"]`) });
        assert.equal(await pinnedRow.locator('a').getAttribute('target'), null);
        assert.equal(await group.count(), 1);
        assert.deepEqual(await pinnedKeys(), [secondKey, key], 'existing pins keep their order within the group');
        const groupToggle = group.locator(':scope > .standard-sidebar-item .drop-icon');
        await groupToggle.click();
        assert.equal(await groupToggle.getAttribute('aria-expanded'), 'false');
        await pinnedRow.waitFor({ state: 'hidden' });
        await page.reload();
        await page.locator('[data-overview-section="attention"]').waitFor();
        assert.equal(await groupToggle.getAttribute('aria-expanded'), 'false', 'collapsed group survives reload');
        await groupToggle.focus();
        await page.keyboard.press('Enter');
        assert.equal(await groupToggle.getAttribute('aria-expanded'), 'true');
        // Drag pages inside the group; the group can move among dashboard sections.
        const firstKey = (await keys())[0];
        await pinnedRow.dragTo(pinnedRows.first());
        await page.waitForTimeout(250);
        assert.deepEqual(await pinnedKeys(), [key, secondKey], 'drag changes the order inside Pinned');
        await group.locator(':scope > .standard-sidebar-item').dragTo(rows.first());
        await page.waitForTimeout(250);
        assert.equal((await keys())[0], 'group:pinned', 'group moves as a whole');
        await page.reload();
        await page.locator('[data-overview-section="attention"]').waitFor();
        assert.equal((await pinnedKeys())[0], key, 'drag survives reload');
        const other = await context.newPage();
        await other.goto(base + '/desk/operations-overview');
        await other.locator('[data-overview-section="attention"]').waitFor();
        await pinnedRows.first().locator('a').focus();
        await page.keyboard.press('Alt+ArrowDown');
        assert.equal((await pinnedKeys())[1], key, 'keyboard reorder');
        await other.waitForFunction(key => document.querySelectorAll('.body-sidebar [data-overview-group] > .nested-container > [data-overview-key]')[1]?.dataset.overviewKey === key, key);
        await other.close();
        await page.locator('.page-head:visible .primary-action').click();
        await page.waitForFunction(() => document.querySelector('.vector-overview').getAttribute('aria-busy') === 'false');
        assert.equal((await pinnedKeys())[1], key, 'data refresh keeps order');
        await page.screenshot({ path: path.join(root, '.artifacts/overview-pinned-pages.png') });
        await pinnedRow.locator('a').click();
        await page.waitForURL(url => url.pathname === new URL(pinnedHref, base).pathname);
        await page.waitForFunction(() => frappe.get_route()[0] === 'Workspaces' && frappe.get_route()[1] === 'Stock');
        assert.equal(await page.evaluate(() => frappe.app.sidebar.current_module), 'Operations Overview');
        assert.equal(await page.locator('#desk-dock .vector-dashboard-link.active').count(), 1);
        assert.equal(await page.locator('#desk-dock .dock-items > .active').count(), 0);
        assert.equal(await pins.count(), 2);
        assert.equal(await pinnedRow.locator('a').getAttribute('aria-current'), 'page');
        assert(await page.locator('.page-head:visible .vector-navigation-breadcrumbs').innerText().then(text => text.startsWith('Огляд')));
        await page.reload();
        await page.locator('[data-overview-section="attention"]').waitFor();
        assert.equal(await page.evaluate(() => frappe.app.sidebar.current_module), 'Operations Overview', 'reload retains Overview');
        assert.deepEqual(await keys(), ['group:pinned', secondKey, key, firstKey, 'section:sales', 'section:accounting', 'section:purchasing', 'section:stock', 'section:shortcuts']);
        await page.locator('[data-overview-section="accounting"]').click();
        await page.waitForURL(url => url.pathname === '/desk/operations-overview' && url.hash === '#vo-accounting');
        await page.waitForFunction(() => document.querySelector('[data-overview-section="accounting"]')?.getAttribute('aria-current') === 'location');
        await page.goBack();
        await page.waitForURL(url => url.pathname === new URL(pinnedHref, base).pathname);
        assert.equal(await page.evaluate(() => frappe.app.sidebar.current_module), 'Operations Overview', 'Back retains Overview');
        await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(root, '.artifacts/overview-pinned-content.png') });
        const openedPage = page.url();
        await pinnedRow.locator('.vector-overview-pin').click();
        await pinnedRow.waitFor({ state: 'detached' });
        assert.equal(page.url(), openedPage, 'unpinning the active page does not navigate');
        assert.equal(await page.evaluate(() => frappe.app.sidebar.current_module), 'Operations Overview');
        assert.equal(await page.evaluate(() => frappe.get_route()[1]), 'Stock', 'active content is preserved');
        // Selecting a module still switches to that module's own sidebar.
        await page.locator('#desk-dock .dock-items > .dock-item').filter({ hasText: 'Склад' }).click();
        await page.waitForFunction(() => frappe.app.sidebar.current_module === 'Stock');
        await pins.first().waitFor({ state: 'attached' });
        // The original destination remains in its module and can be unpinned there.
        const target = await page.locator('.vector-overview-pin').evaluateAll((buttons, key) =>
            buttons.findIndex(button => button.dataset.pinKey === key), key);
        assert(target >= 0);
        assert.equal(await pins.nth(target).getAttribute('aria-pressed'), 'false', 'source menu reflects dropdown removal');
        await pins.nth(target).click();
        await pins.nth(target).focus();
        await page.keyboard.press('Enter');
        await overview();
        assert(!(await keys()).includes(key), 'unpin removes only the shortcut');
        await pinnedRows.first().locator('.vector-overview-pin').focus();
        await page.keyboard.press('Enter');
        assert.equal(await group.count(), 0, 'no empty Pinned group');
        assert(await page.locator('[data-overview-section="attention"]').evaluate(el => el === document.activeElement),
            'keyboard focus returns to navigation after removing the last pin');
        await page.reload();
        await page.locator('[data-overview-section="attention"]').waitFor();
        assert.equal(await group.count(), 0, 'dropdown removals survive reload');

        // Whole dropdowns and direct shortcuts have separate identities, even for the same page.
        await page.goto(base + '/desk/stock');
        await groupPin.click();
        const menuKey = await groupPin.getAttribute('data-pin-key');
        const menu = page.locator('.body-sidebar [data-overview-group]:not([data-overview-group="pinned"])');
        await overview();
        assert.equal(await menu.getAttribute('data-overview-key'), menuKey);
        const toggle = menu.locator('.drop-icon');
        await toggle.click();
        const member = menu.locator('.vector-overview-pin[data-pin-key="/desk/item"]');
        await member.press('Enter');
        assert.equal(await member.getAttribute('aria-pressed'), 'true');
        assert.deepEqual(await pinnedKeys(), ['/desk/item']);
        const menuPosition = (await keys()).indexOf(menuKey);
        await toggle.press('Alt+ArrowUp');
        await page.reload();
        await menu.waitFor();
        assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
        assert.equal((await keys()).indexOf(menuKey), menuPosition - 1);
        const remaining = await page.evaluate(menuKey => {
            const stock = frappe.boot.module_sidebars.Stock;
            const original = stock.items;
            try {
                stock.items = original.filter(row => !row.child);
                return frappe.vector_overview_pins.arrange([]).some(row => row.overview_key === menuKey);
            } finally { stock.items = original; }
        }, menuKey);
        assert.equal(remaining, false, 'a dropdown with no remaining permitted links disappears');
        await menu.locator(':scope > .standard-sidebar-item .vector-overview-pin').press('Enter');
        assert.equal(await menu.count(), 0);
        assert.deepEqual(await pinnedKeys(), ['/desk/item'], 'unpinning the dropdown keeps separately pinned links');
        await pinnedRows.locator('.vector-overview-pin').click();

        const destinations = await page.evaluate(() => {
            const all = Object.entries(frappe.boot.module_sidebars).filter(([name]) => name !== 'Operations Overview')
                .flatMap(([, sidebar]) => sidebar.items);
            const entries = [['DocType', 'Item'], ['Page', 'knowledge-base'], ['Report', 'Expected Production']]
                .map(([kind, name]) => all.find(item => item.link_type === kind && item.link_to === name));
            const paths = entries.map(item => frappe.ui.sidebar_item.get_route(item));
            localStorage.setItem(`vector-overview-pins:${frappe.session.user}`, JSON.stringify({ pins: paths, order: [] }));
            frappe.vector_overview_navigation.refresh();
            return paths;
        });
        for (const destination of destinations) {
            const url = new URL(`/desk/operations-overview/${destination.slice(6)}`, base);
            const href = url.pathname + url.search + url.hash;
            await page.locator(`.body-sidebar a[href="${href}"]`).click();
            await page.waitForURL(url => url.pathname === new URL(href, base).pathname);
            await page.evaluate(() => new Promise(resolve => frappe.after_ajax(resolve)));
            assert.equal(await page.evaluate(() => frappe.app.sidebar.current_module), 'Operations Overview');
            assert.equal(await page.locator('.body-sidebar .vector-overview-pin').count(), destinations.length);
            assert(await page.locator('.page-head:visible .vector-navigation-breadcrumbs').innerText().then(text => text.startsWith('Огляд')));
            if (destination === destinations[0]) {
                await page.waitForFunction(() => cur_list?.doctype === 'Item');
                await page.evaluate(async () => {
                    const [item] = await frappe.db.get_list('Item', { limit: 1 });
                    await frappe.set_route('Form', 'Item', item.name);
                });
                await page.waitForFunction(() => cur_frm?.doctype === 'Item');
                assert.equal(await page.evaluate(() => frappe.app.sidebar.current_module), 'Operations Overview', 'a pinned list keeps its record forms in Overview');
            } else if (destination === destinations[1]) {
                await page.locator('.knowledge-base:visible input').fill('TRAIN-CNC');
                await page.locator('.knowledge-base:visible button[type="submit"]').click();
                await page.evaluate(() => new Promise(resolve => frappe.after_ajax(resolve)));
                assert.equal(await page.evaluate(() => frappe.app.sidebar.current_module), 'Operations Overview');
            } else {
                await page.waitForFunction(() => frappe.query_report?.report_name === 'Expected Production' && frappe.query_report.filters?.length);
            }
        }

        // Resolve only currently permitted entries; keep filters and separate users.
        const checks = await page.evaluate(() => {
            const key = `vector-overview-pins:${frappe.session.user}`;
            const fixture = { type: 'Link', link_type: 'DocType', link_to: 'Item', label: 'Filtered items',
                filters: JSON.stringify([['Item', 'disabled', '=', 0]]) };
            frappe.boot.module_sidebars.Stock.items.push(fixture);
            const route = frappe.ui.sidebar_item.get_route(fixture);
            localStorage.setItem(key, JSON.stringify({ pins: [route, route, '/desk/not-permitted'], order: [] }));
            const arranged = frappe.vector_overview_pins.arrange([]).filter(item => item.overview_pin);
            frappe.boot.module_sidebars.Stock.items.pop();
            const revoked = frappe.vector_overview_pins.arrange([]);
            localStorage.setItem(key.replace(frappe.session.user, 'another@example.test'), JSON.stringify({ pins: [route] }));
            localStorage.removeItem(key);
            const isolated = frappe.vector_overview_pins.arrange([]);
            localStorage.setItem(key, '{broken');
            const malformed = frappe.vector_overview_pins.arrange([]);
            localStorage.removeItem(key);
            return { arranged, revoked, isolated, malformed, route };
        });
        assert.equal(checks.arranged.length, 1, 'deduplicated and permission filtered');
        assert(checks.arranged[0].url.includes('?disabled=0'), 'filters preserved');
        assert.equal(checks.revoked.length, 0, 'revoked destination is omitted');
        assert.equal(checks.isolated.length, 0, 'another user cannot supply these pins');
        assert.equal(checks.malformed.length, 0);
        const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true,
            hasTouch: true, storageState: await context.storageState() });
        const mobile = await touch.newPage();
        await mobile.goto(base + '/desk/stock');
        await mobile.waitForFunction(() => frappe.app?.sidebar?.current_module === 'Stock');
        await mobile.evaluate(() => frappe.app.sidebar.open());
        if (!process.env.VECTOR_TEST_LOCAL_ASSETS) {
            const mobileGroup = mobile.locator('.section-item > .standard-sidebar-item > .vector-overview-pin');
            await mobileGroup.tap();
            assert.equal(await mobileGroup.getAttribute('aria-pressed'), 'true');
            await mobile.goto(base + '/desk/operations-overview');
            await mobile.locator('[data-overview-section="attention"]').waitFor({ state: 'attached' });
            await mobile.evaluate(() => frappe.app.sidebar.open());
            const mobileToggle = mobile.locator('[data-overview-group] .drop-icon');
            if (await mobileToggle.getAttribute('aria-expanded') === 'false') await mobileToggle.tap();
            const child = mobile.locator('[data-overview-group] [data-pin-key="/desk/item"]');
            await child.tap();
            await mobileGroup.tap();
            assert(await mobile.evaluate(() => frappe.app.sidebar.sidebar_expanded), 'pin changes keep the drawer open');
            await child.tap();
            await mobile.goto(base + '/desk/stock');
            await mobile.waitForFunction(() => frappe.app?.sidebar?.current_module === 'Stock');
            await mobile.evaluate(() => frappe.app.sidebar.open());
            assert.equal(await mobileGroup.getAttribute('aria-pressed'), 'false');
            const mobilePin = mobile.locator('.vector-overview-pin').first();
            assert.equal(await mobilePin.evaluate(el => getComputedStyle(el).opacity), '1');
            await mobilePin.click();
            assert.equal(await mobilePin.getAttribute('aria-pressed'), 'true');
            await mobile.goto(base + '/desk/operations-overview');
            await mobile.locator('[data-overview-section="attention"]').waitFor({ state: 'attached' });
            await mobile.evaluate(() => frappe.app.sidebar.open());
            const mobileRows = mobile.locator('.body-sidebar .sidebar-items > [data-overview-key]');
            const originalKey = await mobileRows.last().getAttribute('data-overview-key');
            const start = await mobileRows.last().locator(':scope > .standard-sidebar-item').boundingBox();
            const end = await mobileRows.first().boundingBox();
            const cdp = await touch.newCDPSession(mobile);
            const x = start.x + start.width / 2;
            const y = start.y + start.height / 2;
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
            await mobile.waitForTimeout(300);
            for (let i = 1; i <= 10; i++) {
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (end.y - y + 3) * i / 10 }] });
                await mobile.waitForTimeout(30);
            }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await mobile.waitForTimeout(200);
            assert.equal(await mobileRows.first().getAttribute('data-overview-key'), originalKey, 'touch drag reorders');
            await mobile.locator('[data-overview-group] .vector-overview-pin').tap();
            assert.equal(await mobile.locator('[data-overview-group]').count(), 0, 'touch can unpin directly from the group');
        }
        assert.deepEqual(errors, []);
        console.log('PASS: sidebar links and dropdowns, independent pins, hover/focus pin, failed storage, no navigation on pin, Overview exclusion, drag and keyboard order, reload/refresh, cross-tab updates, shortcut navigation, unpin, filters, deduplication, permissions and user isolation.'
            + ' Pinned workspaces, lists, record forms, pages and reports keep Overview; reload, Back, section links and explicit module switching passed.'
            + (process.env.VECTOR_TEST_LOCAL_ASSETS ? '' : ' Touch pinning and dragging passed.'));
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
