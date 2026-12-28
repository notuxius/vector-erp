// Run against the deployed, authenticated Desk. No profile changes or saved records.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { chromium, request } = require("playwright");
const { httpPort, adminLogin } = require("../../../scripts/local_demo.cjs");
const { checkReview } = require("../../../docs/workspace-guide/review.cjs");

const base = "http://localhost:" + httpPort;
const endpoint = "/api/method/warehouse_core.workspace_guide.open_guide";
const labels = {
    uk: ["Допомога", "Посібник користувача (PDF)"],
    en: ["Help", "Workspace guide (PDF)"],
    ru: ["Помощь", "Руководство пользователя (PDF)"],
};

async function checkGuide(context, lang) {
    const page = await context.newPage();
    const [help, label] = labels[lang];
    const url = base + endpoint + "?_lang=" + lang;
    const filename = "Vector-ERP-personalization-" + lang + ".pdf";
    await page.goto(base + "/desk/stock?_lang=" + lang);
    await page.locator(".vector-appearance-button:visible").first().waitFor();
    await page.evaluate(() => new Promise((resolve) => frappe.after_ajax(resolve)));
    assert.equal(await page.evaluate(() => frappe.boot.lang), lang);
    const original = page.url();
    for (const mobile of [false, true]) {
        if (mobile) {
            await page.setViewportSize({ width: 390, height: 844 });
            await page.locator(".sidebar-toggle-btn:visible").click();
            await page.locator(".dropdown-navbar-user:visible").first().click();
        } else {
            await page.locator("#desk-dock .avatar:visible").last().click();
        }
        const section = page.getByRole("menuitem", { name: help, exact: true });
        if (mobile) await section.click();
        else await section.hover();
        const link = page.getByRole("menuitem", { name: label, exact: true });
        await link.waitFor();
        assert.equal(await link.count(), 1);
        assert.equal(await link.evaluate((a) => a.href), url);
        assert.equal(await link.getAttribute("target"), "_blank");
        assert.equal(await link.locator('use[href="#icon-book-open"]').count(), 1);
        const [response] = await Promise.all([
            context.waitForEvent("response", (r) => r.url() === url && r.request().isNavigationRequest()),
            link.click(),
        ]);
        assert.equal(response.status(), 200);
        assert.equal(response.headers()["content-type"], "application/pdf");
        assert.match(response.headers()["content-disposition"], /^inline;/);
        assert(response.headers()["content-disposition"].includes(filename));
        assert.equal(page.url(), original);
        for (const tab of context.pages()) if (tab !== page) await tab.close();
    }
    // Headless Chromium may hand PDFs to its download handler. Read the authenticated
    // bytes separately to verify the complete edition, including all screenshots.
    const pdf = await context.request.get(url);
    assert.equal(pdf.status(), 200);
    const expected = readFileSync(path.resolve(__dirname, "../warehouse_core/guides", filename));
    assert((await pdf.body()).equals(expected), "Wrong or incomplete PDF for " + lang);
    await page.close();
}

(async () => {
    checkReview();
    const guest = await request.newContext();
    try {
        const denied = await guest.get(base + endpoint, { maxRedirects: 0 });
        assert([401, 403].includes(denied.status()), "Guide must require sign-in: " + denied.status());
    } finally {
        await guest.dispose();
    }
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 1360, height: 850 } });
        assert.equal(
            (await context.request.post(base + "/api/method/login", { form: adminLogin })).status(),
            200,
        );
        for (const lang of Object.keys(labels)) await checkGuide(context, lang);
        console.log(
            "PASS: Help opens the packaged workspace PDF on desktop and mobile in UK/EN/RU, guests denied.",
        );
    } finally {
        await browser.close();
    }
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
