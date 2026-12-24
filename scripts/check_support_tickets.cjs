// Real local page/API checks; seeded renderer data never creates tickets or sends notifications.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {chromium} = require("playwright");
const { httpPort, adminLogin } = require("./local_demo.cjs");
const api = "warehouse_core.warehouse_core.doctype.vectoria_feedback.vectoria_feedback.";

async function checkAttachmentPicker(page) {
    const uploads = [];
    await page.route("**/api/method/" + api + "report_error", route => route.fulfill({json: {message: "TEST-ERROR"}}));
    await page.route("**/api/method/" + api + "submit", async route => {
        const request = route.request();
        const body = await new Response(request.postDataBuffer(), {headers: {"content-type": request.headers()["content-type"]}}).formData();
        uploads.push({
            requestId: body.get("request_id"),
            message: body.get("message"), category: body.get("category"), context: body.get("context"),
            files: await Promise.all(body.getAll("attachments").map(async file => [file.name, await file.text()])),
        });
        await route.fulfill({json: {message: uploads.length === 1 ? "" : "TEST-UPLOAD"}});
    });
    const launcher = page.locator("#vector-feedback-launcher");
    assert.equal(await launcher.getAttribute("aria-label"), "Написати в підтримку");
    assert.equal(await launcher.getAttribute("data-vector-tooltip"), "Написати в підтримку");
    const assistant = page.locator("#vector-flow-launcher, #vector-ai-launcher");
    for (const width of [1440, 390]) {
        await page.setViewportSize({width, height: 844});
        const nav = page.locator("body.has-mobile-nav frappe-mobile-nav");
        await nav.waitFor({state: width === 390 ? "visible" : "hidden"});
        const rect = await launcher.boundingBox();
        const floor = width === 390 ? (await nav.boundingBox()).y : 844;
        const gap = floor - rect.y - rect.height;
        assert.ok(rect.x + rect.width >= width - 24 && gap > 0 && gap <= 24);
        if (await assistant.count()) {
            const other = await assistant.boundingBox();
            assert.ok(other.y + other.height < rect.y);
        }
    }
    await launcher.click();
    const form = page.locator(".modal:visible").filter({has: page.getByRole("radiogroup", {name: "Тип звернення"})});
    await form.locator('textarea[data-fieldname="message"]').fill("Звіт про помилку");
    await form.getByRole("radio", {name: "Помилка"}).check();
    const context = await form.locator('textarea[data-fieldname="context"]').inputValue();
    assert.match(context, /^Сторінка: \/desk\/[^\n?]+\nЧас \(UTC\): .*390x844/);
    const choose = form.getByRole("button", {name: "Додати файли"});
    assert.equal(await choose.locator("use").getAttribute("href"), "#icon-paperclip");
    const file = (name, content) => ({name, mimeType: "text/plain", buffer: Buffer.from(content)});
    const picker = form.locator('input[type="file"]');
    await picker.setInputFiles(file("unsupported.html", "example"));
    await form.getByRole("status").filter({hasText: "unsupported.html"}).waitFor();
    const choosing = page.waitForEvent("filechooser");
    await choose.click();
    await (await choosing).setFiles([file("звіт.txt", "first"), file("remove.txt", "remove")]);
    await form.getByRole("button", {name: "Видалити файл remove.txt"}).click();
    await picker.setInputFiles(file("details.log", "second"));
    await form.locator(".btn-modal-primary").click();
    await form.getByRole("status").filter({hasText: "Текст і вибрані файли залишилися у формі"}).waitFor();
    assert.deepEqual(await form.locator(".vector-support-files li > span").allTextContents(), ["звіт.txt", "details.log"]);
    await form.locator(".btn-modal-primary").click();
    const confirmation = page.locator(".modal:visible").filter({hasText: "TEST-UPLOAD"});
    await confirmation.getByRole("status").filter({hasText: "TEST-UPLOAD"}).waitFor();
    assert.equal(uploads.length, 2);
    assert.ok(uploads[0].requestId);
    assert.equal(uploads[0].message, "Звіт про помилку");
    assert.equal(uploads[0].category, "Помилка");
    assert.equal(uploads[0].context.replaceAll("\r\n", "\n"), context);
    assert.equal(await page.locator("#vector-ai-panel, flow-launcher [role=dialog]:not([inert])").count(), 0);
    assert.deepEqual(uploads[0].files, [["звіт.txt", "first"], ["details.log", "second"]]);
    assert.deepEqual(uploads[0], uploads[1]);
    await confirmation.locator(".btn-modal-close").click();
    await confirmation.waitFor({state: "hidden"});
    await page.setViewportSize({width: 1280, height: 720});
}

async function checkPagination(page) {
    let total = 0;
    const records = Array.from({length: 53}, (_, index) => ({
        name: `DEMO-${53 - index}`, category: "Запитання", reported_by: "demo@example.test",
        message: ["Уточнення щодо статусу замовлення", "Запит на оновлення даних", "Питання щодо доступу"][index % 3],
        status: "Open", creation: "2026-11-18 09:00:00", modified: "2026-11-18 09:00:00",
    }));
    await page.route("**/api/method/" + api + "tickets*", route => {
        const query = new URL(route.request().url()).searchParams;
        const start = Number(query.get("start"));
        const matching = query.get("status") === "Resolved" ? 0 : total;
        return route.fulfill({json: {message: {admin: true, counts: {Open: total, "In Progress": 0, Resolved: 0},
            tickets: records.slice(0, matching).slice(start, start + 50), total: matching}}});
    });
    await page.setViewportSize({width: 1440, height: 690});
    await page.goto("/desk/support-tickets");
    const root = page.locator(".vector-support");
    const note = root.getByRole("status");
    const controls = root.locator("[data-page]");
    const back = controls.filter({hasText: /Назад|Back/});
    const next = controls.filter({hasText: /Далі|Next/});
    const refresh = page.getByRole("button", {name: /^(Оновити|Refresh)$/});
    const shot = name => page.screenshot({path: path.join(__dirname, `../.artifacts/support-tickets/${name}.png`), animations: "disabled"});

    await note.filter({hasText: /Немає звернень|No tickets/}).waitFor();
    assert.equal(await controls.count(), 0);
    assert.equal(await note.count(), 1);
    await shot("pagination-empty");

    total = 3;
    await refresh.click();
    await note.filter({hasText: /Усього звернень: 3|Total tickets: 3/}).waitFor();
    assert.equal(await controls.count(), 0);
    await shot("pagination-single");

    total = 53;
    await refresh.click();
    const first = note.filter({hasText: /1–50 (із|of) 53/});
    const last = note.filter({hasText: /51–53 (із|of) 53/});
    await first.waitFor();
    assert(await back.isDisabled());
    assert(await next.isEnabled());
    assert.deepEqual(await controls.locator("use").evaluateAll(icons => icons.map(icon => icon.getAttribute("href"))),
        ["#icon-arrow-left", "#icon-arrow-right"]);
    await first.scrollIntoViewIfNeeded();
    await shot("pagination-first");
    await next.click();
    await last.waitFor();
    assert(await back.isEnabled());
    assert(await next.isDisabled());
    assert(await back.evaluate(button => button === document.activeElement));
    await shot("pagination-last");

    await back.click();
    await first.waitFor();
    await next.click();
    await last.waitFor();
    total = 50;
    await refresh.click();
    await note.filter({hasText: /Усього звернень: 50|Total tickets: 50/}).waitFor();
    assert.equal(await root.locator("tr[data-ticket]").count(), 50);
    assert.equal(await controls.count(), 0);
    await root.locator('[data-status="Resolved"]').click();
    await note.filter({hasText: /Немає звернень|No tickets/}).waitFor();
    assert.equal(await controls.count(), 0);
}

(async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({baseURL: "http://localhost:" + httpPort});
        page.setDefaultTimeout(20000);
        assert.equal((await page.request.post("/api/method/login", {
            form: adminLogin,
        })).status(), 200);
        await page.goto("/desk/support-tickets");
        await page.locator(".vector-support [data-status]").first().waitFor();
        const sidebarLinks = await page.locator('.body-sidebar a.item-anchor').evaluateAll(links => links.map(a => a.getAttribute('href')));
        const knowledgeIndex = sidebarLinks.findIndex(href => href?.endsWith('/knowledge-base'));
        assert.ok(knowledgeIndex >= 0);
        assert.ok(sidebarLinks[knowledgeIndex + 1]?.endsWith('/support-tickets'));
        await page.locator('.body-sidebar a.item-anchor[href$="/support-tickets"]').waitFor();
        await page.locator(".dock-user-button:visible, .sidebar-user-button:visible").first().click();
        await page.locator('.es-menu[data-state="open"]').first().waitFor();
        assert.equal(await page.locator('.es-menu[data-state="open"] a[href$="/support-tickets"]').count(), 0);
        await page.keyboard.press("Escape");
        const actual = await page.request.get("/api/method/" + api + "tickets");
        assert.equal(actual.status(), 200);
        assert.equal((await actual.json()).message.admin, true);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await checkAttachmentPicker(page);
        let admin = true, status = "Open";
        const record = {name: "TEST-1", category: "Помилка", reported_by: "sender@example.test",
            message: '<script>alert("unsafe")</script>', context: "Submitted context", analysis: "Private analysis",
            attachments: [{name: "test-file", file_name: "<звіт>.txt"}],
            creation: "2026-11-17 10:00:00", modified: "2026-11-17 10:00:00"};
        await page.route("**/api/method/" + api + "tickets*", route => {
            const query = new URL(route.request().url()).searchParams;
            const filter = query.get("status");
            const matches = !filter || filter === status;
            return route.fulfill({json: {message: {admin, counts: {Open: status === "Open" ? 1 : 0,
                "In Progress": status === "In Progress" ? 1 : 0, Resolved: status === "Resolved" ? 1 : 0},
                tickets: matches ? [{...record, status}] : [], total: matches ? 1 : 0}}});
        });
        await page.route("**/api/method/" + api + "ticket?*", route =>
            route.fulfill({json: {message: {...record, analysis: admin ? record.analysis : undefined, status}}}));
        await page.route("**/api/method/" + api + "update_status", route => {
            status = new URLSearchParams(route.request().postData()).get("status");
            return route.fulfill({json: {message: status}});
        });
        await page.reload();
        const root = page.locator(".vector-support");
        const ticketButton = root.getByRole("button", {name: "TEST-1", exact: true});
        assert.equal(await ticketButton.locator("use").getAttribute("href"), "#icon-file-text");
        assert.deepEqual(await root.locator("[data-status] use").evaluateAll(icons => icons.map(icon => icon.getAttribute("href"))),
            ["#icon-list", "#icon-circle-dot", "#icon-clock", "#icon-circle-check"]);
        const ticketRow = root.locator('tr[data-ticket="TEST-1"]');
        const layout = () => root.locator("th, td").evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().toJSON()));
        await page.mouse.move(0, 0);
        const idleLayout = await layout();
        await ticketRow.getByRole("cell").first().hover();
        assert.deepEqual(await layout(), idleLayout, "highlight must keep table columns and rows in place");
        await ticketRow.getByRole("cell").last().click();
        const dialog = page.locator(".modal:visible");
        const attachment = dialog.getByRole("link", {name: "<звіт>.txt"});
        assert.equal(await attachment.getAttribute("href"), "/api/method/" + api + "download_attachment?name=test-file");
        assert.equal(await attachment.locator("use").getAttribute("href"), "#icon-download");
        await dialog.getByText("Private analysis", {exact: true}).waitFor();
        await dialog.locator('select[data-fieldname="status"]').selectOption("In Progress");
        const save = dialog.getByRole("button", {name: /Зберегти статус|Save status/});
        assert.equal(await save.locator("use").getAttribute("href"), "#icon-save");
        await save.click();
        await root.locator("td .indicator-pill").filter({hasText: /У роботі|In progress/}).waitFor();
        await root.locator('[data-status="Resolved"]').click();
        await root.getByText(/Немає звернень|No tickets/).waitFor();
        await root.locator('[data-status=""]').click();
        await root.getByRole("button", {name: "TEST-1", exact: true}).waitFor();
        await page.goto('/desk/support-tickets?status=In%20Progress');
        await root.locator('[data-status="In Progress"][aria-pressed="true"]').waitFor();
        await page.goto('/desk/support-tickets?ticket=TEST-1');
        await dialog.getByText("Private analysis", {exact: true}).waitFor();
        await dialog.locator(".btn-modal-close").click();
        await dialog.waitFor({state: "hidden"});
        await page.goto('/desk/support-tickets?status=invalid');
        await root.locator('[data-status=""][aria-pressed="true"]').waitFor();
        await page.goto('/desk/support-tickets');
        await root.getByRole("button", {name: "TEST-1", exact: true}).waitFor();
        assert.equal(await root.locator("script").count(), 0);
        fs.mkdirSync(path.join(__dirname, "../.artifacts/support-tickets"), {recursive: true});
        await page.screenshot({path: path.join(__dirname, "../.artifacts/support-tickets/admin.png"), fullPage: true});
        admin = false;
        await page.reload();
        await ticketButton.press("Enter");
        await dialog.locator("summary").waitFor();
        assert.equal(await dialog.locator('select[data-fieldname="status"]').count(), 0);
        assert.equal(await dialog.getByText("Private analysis", {exact: true}).count(), 0);
        await dialog.locator(".btn-modal-close").click();
        await dialog.waitFor({state: "hidden"});
        await page.setViewportSize({width: 390, height: 844});
        await page.reload();
        await root.getByRole("button", {name: "TEST-1", exact: true}).waitFor();
        await page.screenshot({path: path.join(__dirname, "../.artifacts/support-tickets/user-mobile.png"), fullPage: true});
        await page.evaluate(() => frappe.vector_feedback_received("TEST-1"));
        const link = page.getByRole("link", {name: /Перейти до моїх звернень|Go to my support tickets/});
        await link.waitFor();
        assert.equal(await link.getAttribute("href"), "/desk/support-tickets");
        await link.click();
        await page.locator(".modal:visible").waitFor({state: "hidden"});
        await root.getByRole("button", {name: "TEST-1", exact: true}).waitFor();
        await checkPagination(page);
        assert.deepEqual(errors, []);
        console.log("PASS: local support page/API, row click and keyboard activation, attachments, status controls, filters, pagination and mobile layout.");
    } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode = 1;});
