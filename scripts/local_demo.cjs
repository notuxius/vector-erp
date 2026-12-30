const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { parseEnv } = require("node:util");

const env = parseEnv(readFileSync(resolve(__dirname, "../.env"), "utf8"));
// The laptop demo is shared with the owner. Override only this test page's
// Desk requests, including reloads after sidebar links drop the query string.
const deskDocument = url => url.pathname === "/desk" || url.pathname.startsWith("/desk/");
async function setDeskLanguage(page, lang) {
    await page.unroute(deskDocument);
    if (!lang) return;
    await page.route(deskDocument, route => {
        const request = route.request();
        const url = new URL(request.url());
        if (!request.isNavigationRequest() || url.searchParams.has("_lang")) return route.continue();
        url.searchParams.set("_lang", lang);
        return route.continue({url: url.href});
    });
}

module.exports = {
    setDeskLanguage,
    httpPort: env.HTTP_PORT || 8080,
    adminLogin: { usr: env.ADMIN_LOGIN_EMAIL || "Administrator", pwd: env.ADMIN_PASSWORD },
};
