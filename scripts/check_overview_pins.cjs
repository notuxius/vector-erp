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
            for (const name of ['navigation_breadcrumbs', 'user_navigation', 'layout_editor']) {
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
        const pins = page.locator('.body-sidebar .standard-sidebar-item[data-pin-key]');
        async function toggleShortcut(row, pinned = false, input = 'mouse') {
            const action = row.page().locator('.es-menu[data-state="open"] .vector-overview-action');
            if (input === 'keyboard') await row.locator('a[href], .drop-icon').first().press('Shift+F10');
            else if (input === 'touch') {
                const pin = row.locator('.vector-sidebar-pin');
                const target = await pin.count() ? pin : row;
                await target.scrollIntoViewIfNeeded();
                const box = await target.boundingBox();
                const cdp = await row.page().context().newCDPSession(row.page());
                const point = {x: box.x + box.width / 2, y: box.y + box.height / 2};
                await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [point]});
                await row.page().waitForTimeout(600);
                await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
                await cdp.detach();
            } else await row.click({button: 'right'});
            await action.waitFor();
            assert.equal(await action.locator(`use[href="#icon-${pinned ? 'pin-off' : 'pin'}"]`).count(), 1);
            if (input === 'keyboard') await action.press('Enter');
            else if (input === 'touch') await action.tap();
            else await action.click();
            await action.waitFor({state: 'hidden'});
        }
        const rows = page.locator('.body-sidebar [data-overview-key]');
        const group = page.locator('.body-sidebar [data-overview-group="pinned"]');
        const pinnedRows = group.locator(':scope > .nested-container > [data-overview-key]');
        const pinnedKeys = () => pinnedRows.evaluateAll(rows => rows.map(row => row.dataset.overviewKey));
        const keys = () => rows.evaluateAll(rows => rows.map(row => row.dataset.overviewKey));
        async function edit(target = page) {
            await target.locator('.vector-appearance-button:visible').click();
            await target.locator('.vector-edit-layout:visible').click();
            await target.locator('.vector-layout-toolbar').waitFor();
            await target.evaluate(() => frappe.app.sidebar.open());
        }
        async function finish() {
            await page.locator('.vector-layout-toolbar button').last().click();
            await page.locator('.vector-layout-toolbar').waitFor({ state: 'detached' });
            assert.equal(await pins.count(), 0);
        }
        async function overview() {
            await page.goto(base + '/desk/operations-overview');
            await page.locator('[data-overview-section="attention"]').waitFor();
            await page.evaluate(() => frappe.app.sidebar.open());
            await page.waitForTimeout(250);
        }
        await page.goto(base + '/desk/stock');
        await page.locator('.vector-appearance-button:visible').waitFor();
        await page.evaluate(() => frappe.app.sidebar.open());
        const firstLink = page.locator('.body-sidebar .sidebar-items a.item-anchor[href]').first();
        await firstLink.hover();
        await firstLink.focus();
        assert.equal(await pins.count(), 0, 'hover and focus never reveal pins outside the editor');
        await edit();
        const linkCount = await page.locator('.body-sidebar .sidebar-items a.item-anchor[href]').count();
        const groupPin = page.locator('.body-sidebar .section-item > .standard-sidebar-item[data-pin-key]');
        assert.equal(await groupPin.count(), 1, 'Stock has a pinnable More menu');
        assert.equal(await pins.count(), linkCount + 1, 'every destination and dropdown has a shortcut menu');
        const pin = pins.locator('visible=true').first();
        const key = await pin.getAttribute('data-pin-key');
        assert.equal(await page.locator('.vector-overview-pin').count(), 0, 'only the gray layout pin is visible');
        const before = page.url();
        assert.equal(await pin.evaluate(el => getComputedStyle(el).opacity), '1');
        await page.evaluate(() => {
            window.restorePinStorage = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                if (key.startsWith('vector-overview-pins:')) throw Error('Storage full');
                return window.restorePinStorage.call(this, key, value);
            };
        });
        await toggleShortcut(pin);
        await page.evaluate(() => { Storage.prototype.setItem = window.restorePinStorage; delete window.restorePinStorage; });
        // Failed storage must leave the action in its initial state.
        await toggleShortcut(pin);
        assert.equal(page.url(), before, 'pin does not navigate');
        await toggleShortcut(pin, true);
        await toggleShortcut(pin, false, 'keyboard');
        const secondPin = pins.locator('visible=true').nth(1);
        const secondKey = await secondPin.getAttribute('data-pin-key');
        await toggleShortcut(secondPin);
        await page.screenshot({ path: path.join(root, '.artifacts/overview-pin-button.png') });
        await finish();
        // Preserve the relative pin order saved before the Pinned group existed.
        await page.evaluate(({ key, secondKey }) => {
            const name = `vector-overview-pins:${frappe.session.user}`;
            const state = JSON.parse(localStorage.getItem(name));
            state.order = ['section:attention', secondKey, key];
            localStorage.setItem(name, JSON.stringify(state));
        }, { key, secondKey });
        await overview();
        await edit();
        assert.equal(await pins.count(), 2, 'only shortcuts have an Overview action');
        assert.equal(await page.locator('.standard-sidebar-item[data-pin-key] [data-overview-section]').count(), 0);
        await finish();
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
        assert.equal(await pins.count(), 0);
        assert.equal(await pinnedRows.count(), 2);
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
        await edit();
        await toggleShortcut(pinnedRow.locator('[data-pin-key]'), true);
        await pinnedRow.waitFor({ state: 'detached' });
        await finish();
        assert.equal(page.url(), openedPage, 'unpinning the active page does not navigate');
        assert.equal(await page.evaluate(() => frappe.app.sidebar.current_module), 'Operations Overview');
        assert.equal(await page.evaluate(() => frappe.get_route()[1]), 'Stock', 'active content is preserved');
        // Selecting a module still switches to that module's own sidebar.
        await page.locator('#desk-dock .dock-items > .dock-item').filter({ hasText: 'Склад' }).click();
        await page.waitForFunction(() => frappe.app.sidebar.current_module === 'Stock');
        await edit();
        // The original destination remains in its module and can be unpinned there.
        const target = page.locator(`.standard-sidebar-item[data-pin-key="${key}"]`);
        await toggleShortcut(target);
        await toggleShortcut(target, true, 'keyboard');
        await overview();
        assert(!(await keys()).includes(key), 'unpin removes only the shortcut');
        await edit();
        await toggleShortcut(pinnedRows.first().locator('[data-pin-key]'), true, 'keyboard');
        assert.equal(await group.count(), 0, 'no empty Pinned group');
        assert(await page.locator('[data-overview-section="attention"]').evaluate(el => el === document.activeElement),
            'keyboard focus returns to navigation after removing the last pin');
        await page.reload();
        await page.locator('[data-overview-section="attention"]').waitFor();
        assert.equal(await group.count(), 0, 'dropdown removals survive reload');

        // Whole dropdowns and direct shortcuts have separate identities, even for the same page.
        await page.goto(base + '/desk/stock');
        await edit();
        await toggleShortcut(groupPin);
        const menuKey = await groupPin.getAttribute('data-pin-key');
        const menu = page.locator('.body-sidebar [data-overview-group]:not([data-overview-group="pinned"])');
        await overview();
        await edit();
        assert.equal(await menu.getAttribute('data-overview-key'), menuKey);
        const toggle = menu.locator('.drop-icon');
        await toggle.click();
        const member = menu.locator('[data-pin-key="/desk/item"]');
        await toggleShortcut(member, false, 'keyboard');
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
        await edit();
        await toggleShortcut(menu.locator(':scope > .standard-sidebar-item'), true, 'keyboard');
        assert.equal(await menu.count(), 0);
        assert.deepEqual(await pinnedKeys(), ['/desk/item'], 'unpinning the dropdown keeps separately pinned links');
        await toggleShortcut(pinnedRows.locator('[data-pin-key]'), true);
        await finish();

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
            assert.equal(await pins.count(), 0);
            assert.equal(await pinnedRows.count(), destinations.length);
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
        if (!process.env.VECTOR_TEST_LOCAL_ASSETS) {
            assert.equal(await mobile.locator('[data-pin-key]').count(), 0);
            await edit(mobile);
            const mobileGroup = mobile.locator('.section-item > .standard-sidebar-item[data-pin-key]');
            await toggleShortcut(mobileGroup, false, 'touch');
            await mobile.goto(base + '/desk/operations-overview');
            await mobile.locator('[data-overview-section="attention"]').waitFor({ state: 'attached' });
            await edit(mobile);
            const mobileToggle = mobile.locator('[data-overview-group] .drop-icon');
            if (await mobileToggle.getAttribute('aria-expanded') === 'false') await mobileToggle.tap();
            const child = mobile.locator('[data-overview-group] [data-pin-key="/desk/item"]');
            await toggleShortcut(child, false, 'touch');
            await toggleShortcut(mobileGroup, true, 'touch');
            assert(await mobile.evaluate(() => frappe.app.sidebar.sidebar_expanded), 'pin changes keep the drawer open');
            await toggleShortcut(child, true, 'touch');
            await mobile.goto(base + '/desk/stock');
            await mobile.waitForFunction(() => frappe.app?.sidebar?.current_module === 'Stock');
            await edit(mobile);
            await toggleShortcut(mobileGroup, false, 'touch');
            await toggleShortcut(mobileGroup, true, 'touch');
            await toggleShortcut(mobile.locator('.standard-sidebar-item[data-pin-key]').first(), false, 'touch');
            await mobile.goto(base + '/desk/operations-overview');
            await mobile.locator('[data-overview-section="attention"]').waitFor({ state: 'attached' });
            await edit(mobile);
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
            await toggleShortcut(mobile.locator('[data-overview-group] [data-pin-key]'), true, 'touch');
            assert.equal(await mobile.locator('[data-overview-group]').count(), 0, 'touch can unpin directly from the group');
        }
        assert.deepEqual(errors, []);
        console.log('PASS: sidebar links and dropdowns, independent edit-only pins, failed storage, no navigation on pin, Overview exclusion, drag and keyboard order, reload/refresh, cross-tab updates, shortcut navigation, unpin, filters, deduplication, permissions and user isolation.'
            + ' Pinned workspaces, lists, record forms, pages and reports keep Overview; reload, Back, section links and explicit module switching passed.'
            + (process.env.VECTOR_TEST_LOCAL_ASSETS ? '' : ' Touch pinning and dragging passed.'));
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
