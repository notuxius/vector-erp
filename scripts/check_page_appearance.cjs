// Browser integration check against the running local site; restores appearance afterwards.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const { httpPort, adminLogin } = require('./local_demo.cjs');
const base = `http://localhost:${httpPort}`;

(async () => {
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    if (process.env.VECTOR_TEST_LOCAL_ASSETS) {
        for (const asset of ['css/interface_preferences.css', 'css/navigation_position.css', 'js/navigation_mobile.js',
            'js/navigation_resize.js', 'js/interface_preferences.js', 'js/page_appearance.js', 'js/dialog_navigation.js']) {
            await context.route(`**/assets/warehouse_core/${asset}*`, route => route.fulfill({
                path: path.join(root, 'apps/warehouse_core/warehouse_core/public', asset),
                contentType: asset.endsWith('.js') ? 'application/javascript' : 'text/css',
            }));
        }
    }
    const login = await context.request.post(`${base}/api/method/login`, {
        form: adminLogin,
    });
    assert.equal(login.status(), 200);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.stack || error.message));
    let initial;
    try {
        await page.goto(`${base}/desk/operations-overview`);
        await page.waitForFunction(() => window.frappe?.get_current_page?.()?.vector_appearance);
        initial = await page.evaluate(() => ({
            theme: document.documentElement.getAttribute('data-theme-mode'),
            layout: localStorage.getItem('container_fullwidth'),
        }));
        const trigger = () => page.locator('.vector-appearance-button:visible');
        const menu = () => page.locator('.es-menu[data-state="open"]');
        const checkContent = async (full) => {
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const size = await page.locator('.page-container:visible').evaluate(async container => {
                const el = container.querySelector(container.dataset.pageRoute === 'desktop'
                    ? '.desktop-container' : '.layout-main-section-wrapper');
                // Workspace charts can keep their previous SVG width until the resize handler runs.
                if (container.dataset.pageRoute === 'Workspaces') {
                    const deadline = performance.now() + 3000;
                    while (el.scrollWidth > el.clientWidth + 1 && performance.now() < deadline) {
                        await new Promise(requestAnimationFrame);
                    }
                }
                const bounds = el.getBoundingClientRect();
                const parent = el.parentElement.getBoundingClientRect();
                const parentStyle = getComputedStyle(el.parentElement);
                let left = parent.left + parseFloat(parentStyle.paddingLeft);
                let right = parent.right - parseFloat(parentStyle.paddingRight);
                for (const sibling of el.parentElement.children) {
                    if (sibling === el || !sibling.getClientRects().length) continue;
                    const rect = sibling.getBoundingClientRect();
                    const style = getComputedStyle(sibling);
                    if (rect.right <= bounds.left + 1) left = Math.max(left, rect.right + parseFloat(style.marginRight));
                    if (rect.left >= bounds.right - 1) right = Math.min(right, rect.left - parseFloat(style.marginLeft));
                }
                const list = el.matches('.list-view:not(.disable-scrolling)');
                const result = list && el.querySelector('.result-container');
                // Desktop lists extend only their scrollbar through the end margin.
                const end = result ? result.getBoundingClientRect().right : bounds.right;
                const scrollEdge = Math.max(bounds.right, end);
                return { route: container.dataset.pageRoute, left: bounds.left, width: bounds.width, list,
                    overflow: el.scrollWidth - el.clientWidth,
                    listOverflow: result ? result.scrollWidth - result.clientWidth : 0,
                    available: right - left,
                    centerOffset: Math.abs(bounds.left + bounds.right - left - right),
                    fits: bounds.left >= 0 && scrollEdge <= Math.min(right, innerWidth) + 1
                        && el.scrollWidth <= el.clientWidth + scrollEdge - bounds.right + 1 };
            });
            assert(size.fits, JSON.stringify(size));
            assert(size.centerOffset < 2, `centered content: ${JSON.stringify(size)}`);
            const expected = full ? size.available : Math.min(size.available, 1024);
            const difference = size.width - expected;
            assert(!full && size.list ? difference > -2 && size.width <= size.available + 1 : Math.abs(difference) < 2,
                `shared ${full ? 'full' : 'compact'} column: ${JSON.stringify(size)}`);
            if (!full && size.list) assert(size.listOverflow <= 1, `compact list fits: ${JSON.stringify(size)}`);
            console.log('CONTENT', full ? 'full' : 'compact', JSON.stringify(size));
            return size;
        };
        const checkWidth = async (selector, full) => {
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const size = await page.locator(selector).evaluate(el => {
                const bounds = el.getBoundingClientRect();
                const parent = el.parentElement.getBoundingClientRect();
                return { width: bounds.width, available: el.parentElement.clientWidth,
                    limit: parseFloat(getComputedStyle(el).getPropertyValue('--page-max-width')),
                    centered: Math.abs((bounds.left + bounds.right) - (parent.left + parent.right)) < 2,
                    fits: el.scrollWidth <= el.clientWidth + 1 && bounds.right <= innerWidth + 1 };
            });
            assert(size.fits, `${selector} must fit its viewport`);
            assert(Math.abs(size.width - (full ? size.available : Math.min(size.available, size.limit))) < 2,
                `${selector} ${full ? 'full' : 'compact'} width: ${JSON.stringify(size)}`);
            assert(size.centered, `${selector} must stay centered`);
            if (!full) assert.equal(size.limit, 1024, 'shared compact width');
            if (!full && selector === '.vector-overview') {
                assert.equal(await page.locator('.vo-domains').evaluate(el =>
                    getComputedStyle(el).gridTemplateColumns.split(' ').length), 1,
                    'compact dashboard keeps its readable single-column cards');
            }
            if (await page.evaluate(() => innerWidth >= 768)) {
                const gutter = await page.evaluate(() => {
                    const sidebar = document.querySelector('.body-sidebar-container').getBoundingClientRect();
                    return document.querySelector('.main-section').getBoundingClientRect().left - sidebar.right;
                });
                assert(Math.abs(gutter) < 2, `no unused sidebar gutter: ${gutter}`);
            }
            return size.width;
        };
        await trigger().click();
        console.log('MENU', await menu().innerText());
        assert.equal(await menu().getByRole('menuitemradio').count(), 7);
        assert.equal(await menu().getByRole('menuitemradio', { checked: true }).count(), 3);
        await page.screenshot({ path: path.join(root, '.artifacts/page-appearance-desktop.png'), animations: 'disabled' });
        await page.keyboard.press('Escape');
        assert.equal(await trigger().getAttribute('aria-expanded'), 'false');
        await trigger().focus();
        await page.keyboard.press('ArrowDown');
        assert.equal(await trigger().getAttribute('aria-expanded'), 'true');
        await page.keyboard.press('Escape');

        const missingUrl = `${base}/vector-theme-404-test`;
        const missing = await context.newPage();
        // Check the same missing URL after each preference save to catch stale 404 responses.
        for (const [label, value] of [['Темна', 'dark'], ['Світла', 'light'], ['Автоматична', 'automatic']]) {
            await trigger().click();
            const before = await page.evaluate(() => document.documentElement.getAttribute('data-theme-mode'));
            const saved = before === value ? null : page.waitForResponse(r => r.url().includes('user.switch_theme') && r.request().method() === 'POST');
            const [savedResponse] = await Promise.all([saved,
                menu().getByRole('menuitemradio', { name: label, exact: true }).click()]);
            if (savedResponse) assert.equal(savedResponse.status(), 200);
            assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme-mode')), value);
            await missing.emulateMedia({ colorScheme: value === 'light' ? 'dark' : 'light' });
            const response = await missing.goto(missingUrl);
            assert.equal(response.status(), 404);
            assert.equal(response.headers()['cache-control'], 'no-store');
            assert.equal(await missing.locator('html').getAttribute('data-theme-mode'), value);
            assert.equal(await missing.locator('html').getAttribute('data-theme'), value === 'automatic' ? 'light' : value);
        }
        await missing.emulateMedia({ colorScheme: 'dark' });
        await missing.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
        await missing.close();

        const guest = await browser.newPage({ colorScheme: 'dark' });
        assert.equal((await guest.goto(missingUrl)).status(), 404);
        assert.equal(await guest.locator('html').getAttribute('data-theme-mode'), 'automatic');
        assert.equal(await guest.locator('html').getAttribute('data-theme'), 'dark');
        await guest.emulateMedia({ colorScheme: 'light' });
        await guest.waitForFunction(() => document.documentElement.dataset.theme === 'light');
        await guest.close();

        for (const [label, value] of [['Повна ширина', true], ['Компактний', false]]) {
            await trigger().click();
            await menu().getByRole('menuitemradio', { name: label, exact: true }).click();
            assert.equal(await page.evaluate(() => document.body.classList.contains('full-width')), value);
            await checkWidth('.vector-overview', value);
            await trigger().click();
            await menu().getByRole('menuitemradio', { name: label, exact: true }).click();
            assert.equal(await page.evaluate(() => document.body.classList.contains('full-width')), value);
        }

        await page.evaluate(async () => {
            await frappe.require('user_settings_dialog.bundle.js');
            await frappe.ui.show_user_settings('appearance');
        });
        const settings = page.locator('.modal:visible');
        await settings.getByText('Тема оформлення', { exact: true }).waitFor();
        assert.equal(await settings.locator('.theme-card-wrapper.selected').filter({ hasText: 'Автоматична' }).count(), 1);
        assert.equal(await settings.locator('.theme-card-wrapper.selected').filter({ hasText: 'Компактний' }).count(), 1);
        const settingsSaved = page.waitForResponse(r => r.url().includes('user.switch_theme') && r.request().method() === 'POST');
        await settings.locator('.theme-card').filter({ hasText: 'Темна' }).click();
        await settingsSaved;
        await settings.locator('.theme-card').filter({ hasText: 'Повна ширина' }).click();
        await page.keyboard.press('Escape');
        await trigger().click();
        assert.equal(await menu().getByRole('menuitemradio', { name: 'Темна', exact: true }).getAttribute('aria-checked'), 'true');
        assert.equal(await menu().getByRole('menuitemradio', { name: 'Повна ширина', exact: true }).getAttribute('aria-checked'), 'true');
        await page.keyboard.press('Escape');
        await checkWidth('.vector-overview', true);

        // Measure real content on both custom pages, including wide screens and reloads.
        for (const [route, selector] of [['operations-overview', '.vector-overview'], ['knowledge-base', '.knowledge-base']]) {
            await page.goto(`${base}/desk/${route}`);
            await page.locator(selector).waitFor();
            for (const width of [1920, 1440, 390]) {
                await page.setViewportSize({ width, height: 1000 });
                if (width < 768) await page.waitForFunction(() => !frappe.app.sidebar.sidebar_expanded);
                const widths = [];
                for (const [label, full] of [['Компактний', false], ['Повна ширина', true]]) {
                    await trigger().click();
                    await menu().getByRole('menuitemradio', { name: label, exact: true }).click();
                    widths.push(await checkWidth(selector, full));
                    await checkContent(full);
                    if (width === 1440 && !full) await page.screenshot({
                        path: path.join(root, `.artifacts/page-appearance-${route}-compact.png`), animations: 'disabled',
                    });
                }
                if (width >= 1440) assert(widths[1] > widths[0], `${route} must visibly expand`);
            }
            await page.setViewportSize({ width: 1920, height: 1000 });
            await page.reload();
            await page.locator(selector).waitFor();
            await checkWidth(selector, true);
            await page.screenshot({ path: path.join(root, `.artifacts/page-appearance-${route}.png`), animations: 'disabled' });
        }
        await page.setViewportSize({ width: 1440, height: 1000 });

        // Cross the breakpoint without reload; mobile must not inherit an open desktop panel.
        for (const expanded of [true, false]) {
            await page.evaluate(expanded => {
                const sidebar = frappe.app.sidebar;
                expanded ? sidebar.open() : sidebar.close();
            }, expanded);
            const saved = await page.evaluate(() => localStorage.getItem('desk-sidebar-collapsed'));
            for (const width of [767, 390, 768, 1440]) {
                await page.setViewportSize({ width, height: 1000 });
                await page.waitForFunction(expected => frappe.app.sidebar.sidebar_expanded === expected,
                    width < 768 ? false : expanded);
                await trigger().click();
                await page.keyboard.press('Escape');
                assert.equal(await page.evaluate(() => localStorage.getItem('desk-sidebar-collapsed')), saved);
                if (width < 768) {
                    await page.locator('.sidebar-toggle-btn:visible').click();
                    await page.waitForFunction(() => frappe.app.sidebar.sidebar_expanded);
                    if (width === 767) {
                        await page.keyboard.press('Control+/');
                        await page.waitForFunction(() => !frappe.app.sidebar.sidebar_expanded);
                    }
                }
            }
        }

        // The same content width on native and custom pages, including after SPA navigation.
        await trigger().click();
        await menu().getByRole('menuitemradio', { name: 'Компактний', exact: true }).click();

        // The fitted module sidebar varies, so compare both column edges across routes.
        await page.evaluate(() => frappe.app.sidebar.open());
        await page.waitForFunction(() => document.querySelector('.body-sidebar').getAnimations()
            .every(animation => animation.transitionProperty !== 'width'));
        for (const width of [2066, 1280]) {
            await page.setViewportSize({ width, height: 894 });
            let first;
            const sidebarWidths = new Set();
            for (const workspace of ['Quality', 'Home', 'Accounting']) {
                await page.evaluate(workspace => frappe.set_route('Workspaces', workspace), workspace);
                await page.waitForFunction(workspace => frappe.get_route()[1] === workspace
                    && frappe.get_current_page()?.vector_appearance, workspace);
                const size = await checkContent(false);
                sidebarWidths.add(Math.round((await page.locator('.body-sidebar').boundingBox()).width));
                first ??= size;
                assert(Math.abs(size.width - first.width) < 1 && Math.abs(size.left - first.left) < 1,
                    `${workspace} compact column moved at ${width}px: ${JSON.stringify({ first, size })}`);
            }
            assert(sidebarWidths.size > 1, `sidebar widths should vary at ${width}px`);
            // Lookup tables center in the actual area beside the sidebar at each width.
            for (const workspace of ['Selling', 'Stock', 'Buying']) {
                await page.evaluate(workspace => frappe.set_route('Workspaces', workspace), workspace);
                await page.waitForFunction(workspace => frappe.get_route()[1] === workspace
                    && frappe.container.page.querySelector('.vs-active .vector-lookup:not([hidden])'), workspace);
                await checkContent(false);
                const padding = await page.locator('.layout-main:visible:has(.vs-active)').evaluate(el =>
                    getComputedStyle(el).paddingInlineStart);
                assert.equal(padding, '0px', workspace + ' lookup uses the entire available area');
            }
        }

        await page.setViewportSize({ width: 1920, height: 1000 });
        for (const [doctype, wide] of [['Supplier', false], ['Delivery Note', true]]) {
            await page.evaluate(doctype => frappe.set_route('List', doctype, 'List'), doctype);
            await page.locator('.list-row-head:visible').waitFor();
            const size = await checkContent(false);
            assert.equal(size.width > 1025, wide, `${doctype} compact width: ${size.width}`);
        }
        for (const width of [1280, 900, 768, 390]) {
            await page.setViewportSize({ width, height: 1000 });
            const size = await checkContent(false);
            assert(Math.abs(size.width - size.available) < 2, `Delivery Note uses the available width at ${width}px`);
        }

        await page.evaluate(() => frappe.app.sidebar.close());
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.waitForFunction(() => document.querySelector('.body-sidebar').getAnimations()
            .every(animation => animation.transitionProperty !== 'width'));

        for (const route of [['Workspaces'], ['Workspaces', 'Stock'], ['List', 'Item'],
            ['Form', 'System Settings'], ['Tree', 'Warehouse'], ['query-report', 'Stock Balance'],
            ['support-tickets'], ['desktop']]) {
            await page.evaluate(route => frappe.set_route(...route), route);
            await page.waitForFunction(() => window.frappe?.get_current_page?.()?.vector_appearance);
            await trigger().waitFor({ state: 'visible' });
            assert.equal(await trigger().count(), 1, `one header button: ${route}`);
            assert.equal(await menu().count(), 0);
            await checkContent(false);
            for (const width of [1920, 1440, 390]) {
                await page.setViewportSize({ width, height: 1000 });
                if (width < 768) await page.waitForFunction(() => !frappe.app.sidebar.sidebar_expanded);
                if (route[0] === 'desktop' && width < 768) {
                    const title = await page.locator('.desktop-navbar-title:visible').boundingBox();
                    const actions = await page.locator('.vector-desktop-actions:visible').boundingBox();
                    assert(title.x + title.width <= actions.x, 'the title stays clear of the toolbar on phones');
                }
                for (const [label, full] of [['Компактний', false], ['Повна ширина', true]]) {
                    await trigger().click();
                    await menu().getByRole('menuitemradio', { name: label, exact: true }).click();
                    await checkContent(full);
                    if (width === 1440 && !full) await page.screenshot({
                        path: path.join(root, `.artifacts/page-appearance-${route.join('-')}-compact.png`), animations: 'disabled',
                    });
                }
            }
            await page.setViewportSize({ width: 1440, height: 1000 });
            await trigger().click();
            await menu().getByRole('menuitemradio', { name: 'Компактний', exact: true }).click();
            await trigger().click();
        }
        await menu().getByRole('menuitemradio', { name: 'Повна ширина', exact: true }).click();
        await page.reload();
        await trigger().waitFor({ state: 'visible' });
        assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme-mode')), 'dark');
        assert.equal(await page.evaluate(() => document.body.classList.contains('full-width')), true);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.reload();
        await trigger().waitFor({ state: 'visible' });
        await trigger().click();
        const bounds = await menu().boundingBox();
        assert(bounds.x >= 0 && bounds.x + bounds.width <= 391, 'menu fits narrow viewport');
        await page.screenshot({ path: path.join(root, '.artifacts/page-appearance-mobile.png'), animations: 'disabled' });
        await page.keyboard.press('Escape');
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.goto(`${base}/desk`);
        await trigger().waitFor({ state: 'visible' });
        assert.equal(await trigger().count(), 1, 'All apps header');
        await trigger().click();
        assert.equal(await menu().getByRole('menuitemradio').count(), 7);
        await page.evaluate(() => frappe.set_route('List', 'Item'));
        await page.waitForFunction(() => frappe.get_route()[0] === 'List');
        await page.evaluate(() => frappe.set_route('desktop'));
        await page.waitForFunction(() => frappe.get_route()[0] === 'desktop');
        await trigger().waitFor({ state: 'visible' });
        assert.equal(await trigger().count(), 1, 'All apps revisit has no duplicate button');
        await trigger().click();
        assert.equal(await menu().getByRole('menuitemradio').count(), 7);
        await page.screenshot({ path: path.join(root, '.artifacts/page-appearance-apps.png'), animations: 'disabled' });
        await page.keyboard.press('Escape');
        await page.setViewportSize({ width: 320, height: 720 });
        await trigger().click();
        const appsBounds = await menu().boundingBox();
        assert(appsBounds.x >= 0 && appsBounds.x + appsBounds.width <= 321, 'All apps menu fits 320px');
        assert.deepEqual(errors, []);
        console.log('PASS: page coverage, keyboard, theme/layout choices, Settings sync both ways, reload persistence, narrow layout.');
    } finally {
        try { if (initial && await page.evaluate(() => !!window.frappe)) await page.evaluate(async initial => {
            await frappe.xcall('frappe.core.doctype.user.user.switch_theme', {
                theme: initial.theme[0].toUpperCase() + initial.theme.slice(1),
            });
            document.documentElement.setAttribute('data-theme-mode', initial.theme);
            if (initial.layout === null) localStorage.removeItem('container_fullwidth');
            else localStorage.setItem('container_fullwidth', initial.layout);
            frappe.ui.toolbar.set_fullwidth_if_enabled();
        }, initial); } finally { await browser.close(); }
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
