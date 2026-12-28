// First Desk loads persist session data and touch the same User row as login.
const assert = require("node:assert/strict");
const { request } = require("playwright");
const { httpPort, adminLogin } = require("../../../scripts/local_demo.cjs");

async function checkSessions() {
    const sessions = await Promise.all([1, 2].map(() =>
        request.newContext({ baseURL: "http://localhost:" + httpPort })));
    const headers = [{}, {}];
    try {
        const logins = await Promise.all(sessions.map(client =>
            client.post("/api/method/login", { form: adminLogin })));
        for (const login of logins) {
            assert.equal(login.status(), 200, "Concurrent login failed");
            assert.equal((await login.json()).message, "Logged In");
        }

        const pages = await Promise.all(sessions.map(client => client.get("/desk/stock")));
        for (const [index, page] of pages.entries()) {
            assert.equal(page.status(), 200, "Concurrent Stock load failed");
            const csrf = (await page.text()).match(/frappe\.csrf_token = "([^"]+)"/);
            assert(csrf, "Stock did not boot an authenticated session");
            headers[index]["X-Frappe-CSRF-Token"] = csrf[1];
            const result = await sessions[index].post("/api/method/frappe.auth.get_logged_user", {
                headers: headers[index],
            });
            assert.equal(result.status(), 200);
            assert.equal((await result.json()).message, "Administrator");
        }
    } finally {
        for (const [index, client] of sessions.entries()) {
            await client.post("/api/method/logout", { headers: headers[index] });
            await client.dispose();
        }
    }
}

checkSessions().then(() => console.log("PASS: simultaneous logins and first Stock loads keep both sessions usable."))
    .catch(error => { console.error(error); process.exitCode = 1; });
