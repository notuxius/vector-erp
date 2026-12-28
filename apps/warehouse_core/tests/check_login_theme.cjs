const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { httpPort } = require("../../../scripts/local_demo.cjs");

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        for (const [lang, theme, light, dark, system, signIn, back] of [
            ["uk", "Тема оформлення", "Світла", "Темна", "Системна", "Увійти", "Назад до входу"],
            ["en", "Theme", "Light", "Dark", "System", "Sign In", "Back to sign in"],
            ["ru", "Тема", "Светлая", "Тёмная", "Системная", "Войти", "Вернуться ко входу"],
        ]) {
            const page = await browser.newPage({ colorScheme: "dark" });
            page.setDefaultTimeout(10000);
            const errors = [];
            page.on("pageerror", error => errors.push(error.message));
            const picker = page.getByRole("radiogroup", { name: theme, exact: true });
            const choice = name => picker.getByRole("radio", { name, exact: true });
            async function check(selected, scheme) {
                assert.ok(await choice(selected).isChecked());
                await page.waitForFunction(value => document.documentElement.dataset.theme === value, scheme);
                const colors = await page.evaluate(() => [document.body, document.querySelector("input#login_email")]
                    .map(el => getComputedStyle(el).backgroundColor));
                assert.equal(colors[0], colors[1]);
                assert.equal(colors[0] === "rgb(255, 255, 255)", scheme === "light");
            }

            await page.goto(`http://localhost:${httpPort}/login?_lang=${lang}&redirect-to=%2Fdesk`);
            assert.equal(await page.locator(".for-login h4").innerText(), signIn);
            await check(system, "dark");
            await page.emulateMedia({ colorScheme: "light" });
            await check(system, "light");
            await page.locator("#login_email").fill("guest@example.test");
            await choice(dark).check();
            await check(dark, "dark");
            assert.equal(await page.locator("#login_email").inputValue(), "guest@example.test");

            await page.reload();
            await check(dark, "dark");
            await choice(dark).press("ArrowLeft");
            await page.emulateMedia({ colorScheme: "dark" });
            await check(light, "light");
            await page.setViewportSize({ width: 320, height: 640 });
            await page.locator('.for-login a[href="#forgot"]').click();
            await page.locator("#forgot_email").waitFor();
            await check(light, "light");
            await choice(system).check();
            await check(system, "dark");
            await page.getByRole("link", { name: back, exact: true }).click();
            await page.locator("#login_email").waitFor();
            const link = page.locator('.for-login a[href="#login-with-email-link"]');
            if (await link.isVisible()) {
                await link.click();
                await page.locator("#login_with_email_link_email").waitFor();
                await check(system, "dark");
                await page.locator('.for-login-with-email-link a[href="#login"]').click();
            }
            await page.reload();
            await check(system, "dark");
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            assert.deepEqual(errors, []);
            await page.close();
        }
        console.log("PASS: login themes, system changes, keyboard, persistence, recovery links and mobile in UK/EN/RU.");
    } finally {
        await browser.close();
    }
})();
