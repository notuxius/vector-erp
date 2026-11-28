// Server-owned context. Stock cards are rendered from ERP data, never model text.
(() => {
    const widget = frappe.vector_ai_widget;
    if (!widget || document.getElementById("vector-ai-panel")) return;
    const {launcher, assistantName, feedbackApi, diagnostics, autoReport, reportFailure} = widget;
    const icon = (name, spacing = "mr-1") => frappe.utils.icon(name, "sm", "", "", spacing, true);
    const setAction = (node, name, text) => {
        node.textContent = text;
        node.insertAdjacentHTML("afterbegin", icon(name));
    };
    const make = (tag, className, text, name) => {
        const node = document.createElement(tag);
        node.className = className;
        if (name) setAction(node, name, text);
        else if (text) node.textContent = text;
        return node;
    };
    const panel = make("section", "vector-ai-panel");
    panel.id = "vector-ai-panel";
    panel.hidden = true;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", "vector-ai-heading");
    const header = make("div", "vector-ai-header");
    const heading = make("h2", "vector-ai-heading", assistantName);
    heading.id = "vector-ai-heading";
    const reset = frappe.ui.button({label: __("Новий чат"), icon: "message-square-plus"})[0];
    const info = frappe.ui.button({
        icon: "info", css_class: "vector-ai-info", attrs: {"aria-label": __("Як помічниця обробляє дані")},
    })[0];
    const infoTip = new frappe.ui.Tooltip(info, {side: "bottom", align: "end", text_align: "start"});
    let infoWasOpen;
    // Espresso dismisses on press, before the button receives its click.
    const rememberInfoVisibility = () => { infoWasOpen = info.hasAttribute("aria-describedby"); };
    info.addEventListener("pointerdown", rememberInfoVisibility, true);
    info.addEventListener("keydown", event => {
        if ((event.key === "Enter" || event.key === " ") && !event.repeat) rememberInfoVisibility();
    }, true);
    info.onclick = () => {
        if (infoWasOpen ?? info.hasAttribute("aria-describedby")) infoTip.hide();
        else infoTip.show();
        infoWasOpen = undefined;
    };
    const close = frappe.ui.button({
        icon: "x", variant: "ghost", css_class: "vector-ai-close", attrs: {"aria-label": __("Закрити чат")},
    })[0];
    header.append(heading, info, reset, close);
    const modes = make("div", "vector-ai-modes");
    const picker = make("div", "vector-ai-mode-picker");
    const modeLabel = make("label", "vector-ai-mode-label", __("Режим помічниці"));
    modeLabel.id = "vector-ai-mode-label";
    modeLabel.htmlFor = "vector-ai-mode";
    const mode = make("button", "vector-ai-mode-trigger");
    mode.type = "button";
    mode.id = "vector-ai-mode";
    mode.value = "assistant";
    mode.setAttribute("aria-labelledby", "vector-ai-mode-label vector-ai-mode");
    const menu = make("div", "vector-ai-mode-menu");
    menu.id = "vector-ai-mode-options";
    mode.setAttribute("aria-controls", menu.id);
    function expandModes(open) {
        menu.hidden = !open;
        menu.inert = !open;
        mode.setAttribute("aria-expanded", String(open));
    }
    for (const [value, name, description, glyph] of [
        ["assistant", __("Залишки та база знань"), __("Залишки, інструкції з ERP і робочі процеси"), "layers"],
        ["draft", __("Чернетка відповіді клієнту"), __("Підготувати текст за затвердженими статтями"), "file-pen-line"],
    ]) {
        const option = make("button", "vector-ai-mode-option");
        option.type = "button";
        option.value = value;
        option.append(make("strong", "", name, glyph), make("small", "", description));
        option.setAttribute("aria-pressed", String(value === mode.value));
        const caption = make("span", "", name);
        caption.setAttribute("aria-hidden", String(value !== mode.value));
        mode.append(caption);
        option.onclick = async () => {
            expandModes(false);
            mode.focus();
            if (busy || value === mode.value) return;
            mode.value = value;
            for (const item of mode.querySelectorAll(":scope > span")) item.setAttribute("aria-hidden", String(item !== caption));
            for (const item of menu.children) item.setAttribute("aria-pressed", String(item === option));
            await clearChat();
            syncMode();
            update();
            if (!panel.hidden && document.activeElement === document.body) mode.focus();
        };
        menu.append(option);
    }
    mode.insertAdjacentHTML("beforeend", icon("chevron-down", ""));
    mode.onclick = () => expandModes(menu.hidden);
    expandModes(false);
    picker.append(mode, menu);
    picker.addEventListener("focusout", event => {
        if (!picker.contains(event.relatedTarget)) expandModes(false);
    });
    document.addEventListener("pointerdown", event => {
        if (!menu.hidden && !picker.contains(event.target)) expandModes(false);
        if (!info.contains(event.target)) infoTip.hide();
    });
    const library = make("a", "", __("База знань"));
    library.href = "/desk/knowledge-base";
    library.insertAdjacentHTML("afterbegin", icon("book-open", ""));
    library.insertAdjacentHTML("beforeend", icon("arrow-right", ""));
    library.onclick = event => {
        if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) hide();
    };
    const filterToggle = make("button", "vector-stock-toggle", __("Фільтри залишків"));
    filterToggle.type = "button";
    filterToggle.insertAdjacentHTML("afterbegin", icon("sliders-horizontal", ""));
    filterToggle.insertAdjacentHTML("beforeend", icon("chevron-down", ""));
    const modeActions = make("div", "vector-ai-mode-actions");
    modeActions.append(filterToggle, library);
    modes.append(modeLabel, picker, modeActions);
    const state = make("div", "vector-ai-state", __("Перевіряємо доступність…"));
    state.setAttribute("role", "status");
    const stockForm = make("div", "vector-stock-filters");
    stockForm.id = "vector-stock-filters";
    filterToggle.setAttribute("aria-controls", stockForm.id);
    function setFiltersExpanded(expanded) {
        stockForm.hidden = !expanded;
        stockForm.inert = !expanded;
        filterToggle.setAttribute("aria-expanded", String(expanded));
    }
    setFiltersExpanded(false);
    filterToggle.onclick = () => setFiltersExpanded(stockForm.hidden);
    const stockFields = make("div", "vector-stock-fields");
    const controls = {};
    for (const [key, caption] of [["query", __("Назва або артикул")], ["company", __("Компанія")],
        ["warehouse", __("Склад")], ["item_group", __("Група товарів")], ["stock_state", __("Показати")]]) {
        const wrapper = make("label", "", caption);
        const field = make(key === "query" ? "input" : "select", "form-control");
        field.id = `vector-stock-${key}`;
        field.setAttribute("aria-label", caption);
        if (key === "query") { field.type = "search"; field.maxLength = 140; }
        wrapper.append(field); stockFields.append(wrapper); controls[key] = field;
    }
    function choices(field, rows, empty) {
        field.replaceChildren();
        if (empty) { const option = make("option", "", empty); option.value = ""; field.append(option); }
        rows.forEach(([value, label]) => { const option = make("option", "", label); option.value = value; field.append(option); });
    }
    choices(controls.company, [], __("Усі доступні компанії"));
    choices(controls.warehouse, [], __("Усі доступні склади"));
    choices(controls.item_group, [], __("Усі доступні групи"));
    choices(controls.stock_state, [["in_stock", __("Є фізично")], ["free", __("Є вільний залишок")],
        ["production", __("Є виробнича потреба")], ["all", __("Усі залишки, включно з нульовими")]]);
    const stockSearch = make("button", "btn btn-default btn-sm", __("Показати залишки"), "package-search"); stockSearch.type = "button";
    const stockHelp = make("p", "vector-stock-help", __("Показуємо облік ERP. Тимчасовий каталог MTech не є джерелом залишків."));
    stockForm.append(stockFields, stockSearch, stockHelp);
    const log = make("div", "vector-ai-messages");
    log.setAttribute("role", "log");
    log.setAttribute("aria-label", __("Повідомлення чату"));
    log.setAttribute("aria-live", "polite");
    const welcome = make("div", "vector-ai-welcome");
    welcome.append(make("div", "vector-ai-welcome-mark"),
        make("h3", "", __("З чим допомогти?")),
        make("p", "vector-ai-intro", ""));
    const suggestions = make("div", "vector-ai-suggestions");
    welcome.append(suggestions);
    log.append(welcome);
    const form = make("form", "vector-ai-form");
    const label = make("label", "sr-only", __("Ваше повідомлення"));
    label.htmlFor = "vector-ai-input";
    const input = make("textarea", "form-control vector-ai-input");
    input.id = "vector-ai-input";
    input.rows = 3;
    input.maxLength = 4000;
    const footer = make("div", "vector-ai-compose-footer");
    const hint = make("span", "", __("Enter — надіслати"));
    hint.append(document.createElement("br"), __("Ctrl+Enter — новий рядок"));
    const submit = make("button", "btn btn-primary btn-sm", __("Надіслати"), "send");
    submit.type = "submit";
    const feedback = make("button", "btn btn-default btn-sm", __("Написати в підтримку"), "headset");
    feedback.type = "button";
    feedback.setAttribute("aria-label", __("Написати в підтримку"));
    feedback.onclick = () => openFeedback();
    footer.append(hint, feedback, submit);
    form.append(label, input, footer);
    panel.append(header, modes, stockForm, state, log, form);
    document.body.append(panel);
    frappe.vector_tooltip?.(close, __("Закрити чат"));
    let busy = false, available = false, checking = false, optionsReady = false;
    let hasSentQuestion = false;
    let quotaResetAt = 0, quotaTimer, quotaRequest = 0;
    const conversations = new Map();
    let previousMode = null, clarificationSubject = null;
    let warehouseOptions = [];
    function feedbackRequestId() {
        return [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, "0")).join("");
    }
    function outageReportButton(result, chatMode, time) {
        const label = __("Надіслати в підтримку");
        const button = make("button", "btn btn-default btn-sm vector-ai-report", label, "send");
        button.type = "button";
        const requestId = feedbackRequestId();
        button.onclick = async () => {
            if (button.disabled) return;
            button.disabled = true;
            setAction(button, "loader-circle", __("Надсилання…"));
            try {
                const {message: receipt} = await frappe.call({method: feedbackApi + "submit", type: "POST",
                    args: {category: "Помилка", message: result.message, request_id: requestId,
                        context: [time, chatMode, result.incident].filter(Boolean).join(" · ")},
                    silent: true, error: () => {}});
                if (typeof receipt !== "string" || !receipt.trim()) throw new Error();
                setAction(button, "check", __("Надіслано в підтримку"));
                frappe.vector_feedback_received(receipt, result.message);
            } catch {
                button.disabled = false;
                setAction(button, "send", label);
                frappe.msgprint(__("Не вдалося підтвердити надсилання. Натисніть «Надіслати в підтримку», щоб спробувати ще раз."));
            }
        };
        return button;
    }
    function openFeedback() {
        if (busy) return;
        const original = input.value;
        const rows = [...log.querySelectorAll(".vector-ai-message:not([data-private])")].slice(-6);
        const excerpt = rows.map(row => [row.dataset.time, ...[...row.querySelectorAll(".vector-ai-speaker, .vector-ai-text, .vector-ai-sources a")]
            .map(el => el.textContent.trim())].filter(Boolean).join("\n").slice(0, 1100)).join("\n");
        const env = diagnostics();
        const stock = rows.findLast(row => row.querySelector(".vector-stock-stamp"));
        const context = [__("Сторінка: {0}", [location.pathname.split("/").slice(0, 3).join("/")]),
            __("Режим: {0}", [mode.querySelector('[aria-hidden="false"]').textContent]),
            __("Час (UTC): {0} · Екран: {1} · З’єднання браузера: {2}", [env.observed_at, env.viewport, env.connection]),
            env.build && __("Версія вебчату: {0}", [env.build]), widget.lastIncident && __("Останній збій: {0}", [widget.lastIncident]),
            stock && [".vector-stock-stamp", ".vector-stock-scope"].map(s => stock.querySelector(s)?.textContent).filter(Boolean).join("\n"),
            excerpt].filter(Boolean).join("\n");
        const requestId = feedbackRequestId();
        const files = [];
        const extensions = ".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.log,.csv,.docx,.xlsx,.zip".split(",");
        const dialog = new frappe.ui.Dialog({
            title: __("Написати в підтримку"),
            fields: [
                {fieldname: "message", fieldtype: "Small Text", label: __("Повідомлення (необов’язково)"),
                    default: original},
                {fieldname: "review", fieldtype: "HTML", options: `
                    <div class="d-flex mb-3" role="radiogroup" aria-label="${frappe.utils.escape_html(__("Тип звернення"))}">
                        <label class="mr-3"><input type="radio" name="${requestId}" value="Пропозиція" checked> ${frappe.utils.escape_html(__("Пропозиція"))}</label>
                        <label><input type="radio" name="${requestId}" value="Помилка"> ${frappe.utils.escape_html(__("Помилка"))}</label>
                    </div>
                    <details class="vector-disclosure"><summary>${icon("file-text")}${frappe.utils.escape_html(__("Контекст для аналізу"))}</summary>
                        <textarea class="form-control mt-2" data-fieldname="context" aria-label="${frappe.utils.escape_html(__("Контекст для аналізу"))}" rows="4" readonly></textarea>
                    </details>
                    <p class="text-muted small mt-2">${frappe.utils.escape_html(__("Підтримка отримає повідомлення та доданий контекст."))}</p>
                    <button type="button" class="btn btn-default btn-sm vector-support-choose" aria-describedby="attachments-${requestId}">${icon("paperclip")}${frappe.utils.escape_html(__("Додати файли"))}</button>
                    <input type="file" hidden multiple accept="${extensions.join(",")}">
                    <p id="attachments-${requestId}" class="text-muted small mt-1 mb-1">${frappe.utils.escape_html(__("До 5 файлів по 4 МБ. PNG, JPG, GIF, WebP, PDF, TXT, LOG, CSV, DOCX, XLSX, ZIP."))}</p>
                    <p class="vector-support-file-status small mb-0" role="status"></p>
                    <ul class="list-unstyled mb-0 vector-support-files" aria-label="${frappe.utils.escape_html(__("Вибрані файли"))}"></ul>`},
            ],
            primary_action_label: __("Надіслати в підтримку"),
            primary_action: async values => {
                const message = (values.message || "").trim();
                if (!message && !contextInput.value.trim() && !files.length) {
                    frappe.msgprint(__("Додайте повідомлення, контекст або файл."));
                    return;
                }
                dialog.disable_primary_action();
                fileStatus.textContent = "";
                const fileButtons = [...review.querySelectorAll(".vector-support-choose, .vector-support-files button")];
                fileButtons.forEach(button => { button.disabled = true; });
                let receipt;
                try {
                    const args = {message, category: review.querySelector("input:checked").value,
                        context: contextInput.value, request_id: requestId};
                    let response;
                    if (files.length) {
                        const body = new FormData();
                        for (const [key, value] of Object.entries(args)) body.append(key, value);
                        for (const file of files) body.append("attachments", file);
                        const upload = await fetch("/api/method/" + feedbackApi + "submit", {
                            method: "POST", headers: {"X-Frappe-CSRF-Token": frappe.csrf_token}, body,
                        });
                        if (!upload.ok) throw upload;
                        response = await upload.json();
                    } else {
                        response = await frappe.call({method: feedbackApi + "submit",
                            type: "POST", args, silent: true, error: () => {}});
                    }
                    if (typeof response.message !== "string" || !response.message.trim()) throw new Error();
                    receipt = response.message;
                } catch (error) {
                    reportFailure("feedback", error);
                    if (files.length) {
                        fileStatus.textContent = __("Не вдалося підтвердити надсилання. Текст і вибрані файли залишилися у формі. Спробуйте ще раз.");
                    } else {
                        frappe.msgprint(__("Не вдалося підтвердити надсилання. Ваш текст залишився у формі. Спробуйте ще раз."));
                    }
                    return;
                } finally {
                    dialog.enable_primary_action();
                    fileButtons.forEach(button => { button.disabled = false; });
                }
                if (input.value === original) input.value = "";
                update();
                dialog.hide();
                frappe.vector_feedback_received(receipt);
            },
        });
        dialog.get_primary_btn().find(".es-button__label").before(icon("send", ""));
        dialog.fields_dict.message.$input.attr("maxlength", 4000);
        const review = dialog.fields_dict.review.wrapper;
        const contextInput = review.querySelector("textarea");
        contextInput.value = context.slice(0, 8000);
        const choose = review.querySelector(".vector-support-choose");
        const fileInput = review.querySelector('input[type="file"]');
        const fileList = review.querySelector(".vector-support-files");
        const fileStatus = review.querySelector(".vector-support-file-status");
        function showFiles() {
            fileList.replaceChildren(...files.map((file, index) => {
                const row = make("li", "d-flex align-items-center mt-1");
                const remove = make("button", "btn btn-default btn-sm ml-2", "", "x");
                remove.type = "button";
                remove.setAttribute("aria-label", __("Видалити файл {0}", [file.name]));
                remove.onclick = () => {
                    files.splice(index, 1);
                    fileStatus.textContent = "";
                    showFiles();
                    (fileList.querySelectorAll("button")[index] || choose).focus();
                };
                row.append(make("span", "text-break", file.name), remove);
                return row;
            }));
        }
        choose.onclick = () => fileInput.click();
        fileInput.onchange = () => {
            fileStatus.textContent = "";
            const selected = [...fileInput.files];
            fileInput.value = "";
            if (files.length + selected.length > 5) {
                fileStatus.textContent = __("До звернення можна додати до 5 файлів.");
                return;
            }
            for (const file of selected) {
                const extension = file.name.substring(file.name.lastIndexOf(".")).toLowerCase();
                if (!extensions.includes(extension) || file.name.length > 180 || /[/\\\x00-\x1f]/.test(file.name)
                    || !file.size || file.size > 4 * 1024 * 1024) {
                    fileStatus.textContent = __("Перевірте назву, формат і розмір файлу {0}.", [file.name]);
                    return;
                }
            }
            files.push(...selected);
            showFiles();
        };
        dialog.show();
    }
    function syncMode() {
        const combined = mode.value === "assistant";
        welcome.querySelector(".vector-ai-intro").textContent = combined
            ? __("Запитайте про наявність товару, умови гарантії чи порядок дій. Можна поєднати обидва питання в одному повідомленні.")
            : __("Підготую відповідь клієнту за затвердженими статтями. Перевірте її перед надсиланням.");
        infoTip.set_text((combined
            ? __("Кількості обчислює ERP. Для складніших запитань OpenAI отримує запит, попередні фільтри або контекст бази знань із дозволеними уривками.")
            : __("Пам’ятаю до 5 обмінів протягом 30 хв. Контекст і дозволені уривки надсилаються до OpenAI. Перевіряйте джерела."))
            + " " + __("Звіт про збій містить операцію, режим, код помилки, час, версію вебчату, тип сторінки, розмір вікна й стан з’єднання."));
        input.placeholder = combined ? __("Запитайте про товар або роботу у Вектор ERP") : __("Запит на чернетку або /usage для лімітів");
        renderSuggestions(suggestions);
        state.textContent = combined ? (available ? __("Готова допомогти") : __("ШІ недоступний. Артикул і фільтри можна перевірити без ШІ."))
            : available ? __("Готова допомогти") : __("ШІ тимчасово недоступний.");
    }
    function renderSuggestions(list) {
        list.replaceChildren();
        const icons = {combined: "layers", draft: "file-pen-line", knowledge: "book-open", stock: "package-search"};
        const prompts = (frappe.boot.vector_ai_quick_inputs || []).filter(
            prompt => (prompt.kind === "draft") === (mode.value === "draft")
        );
        prompts.forEach(({label, question, kind}) => {
            const caption = __(question);
            const button = make("button", "vector-ai-suggestion", __(label), icons[kind]); button.type = "button";
            button.setAttribute("aria-label", caption);
            button.onclick = () => sendMessage(question, kind === "knowledge" ? {mode: "knowledge"} : {}, caption);
            list.append(button);
        });
    }
    function appendFollowUp(row) {
        if (!suggestions.childElementCount) return;
        const picker = make("details", "vector-ai-follow-up vector-disclosure");
        picker.name = "vector-ai-follow-ups";
        const summary = make("summary", "", mode.value === "draft" ? __("Готові звернення") : __("Готові запитання"), "list");
        const list = make("div", "vector-ai-suggestions");
        picker.append(summary, list);
        picker.ontoggle = () => {
            if (picker.open && !list.childElementCount) {
                renderSuggestions(list);
                update();
            }
        };
        row.append(picker);
    }
    function warehouseChoices() {
        choices(controls.warehouse, warehouseOptions.filter(w => !controls.company.value || w.company === controls.company.value)
            .map(w => [w.name, w.name]), __("Усі доступні склади"));
    }
    controls.company.onchange = warehouseChoices;
    async function loadOptions() {
        try {
            const response = await frappe.call({method: "warehouse_core.availability.options", type: "GET", silent: true, error: () => {}});
            const data = response.message;
            if (typeof data?.ok !== "boolean") throw new Error("Invalid stock options");
            optionsReady = data.ok;
            if (optionsReady) {
                const old = Object.fromEntries(Object.entries(controls).map(([k, v]) => [k, v.value]));
                choices(controls.company, data.companies.map(v => [v, v]), __("Усі доступні компанії"));
                controls.company.value = data.companies.includes(old.company) ? old.company : "";
                warehouseOptions = data.warehouses; warehouseChoices();
                if ([...controls.warehouse.options].some(o => o.value === old.warehouse)) controls.warehouse.value = old.warehouse;
                choices(controls.item_group, data.groups.map(v => [v, v]), __("Усі доступні групи"));
                if (data.groups.includes(old.item_group)) controls.item_group.value = old.item_group;
                stockHelp.textContent = __("Лише доступні склади, без транзиту й браку. Дані — з ERP, не з тимчасового каталогу.");
            } else { stockHelp.textContent = data?.message || __("Немає доступу до залишків."); }
        } catch (error) { reportFailure("options", error); optionsReady = false; stockHelp.textContent = __("Не вдалося завантажити фільтри. Відкрийте панель знову."); }
        update();
    }
    async function clearChat() {
        widget.lastIncident = null;
        busy = true;
        update();
        const tokens = [...conversations.values()];
        conversations.clear();
        hasSentQuestion = false;
        previousMode = clarificationSubject = null;
        log.replaceChildren(welcome);
        for (const token of tokens) {
            await frappe.call({method: "warehouse_core.ai_chat.reset", type: "POST",
                args: {conversation_id: token}, silent: true, error: () => {}}).catch(error => reportFailure("reset", error));
        }
        busy = false;
        update();
    }
    function update() {
        const ms = Math.max(0, quotaResetAt - Date.now());
        const waiting = busy || ms > 0;
        const sendUnavailable = waiting || (mode.value === "draft" && !available);
        const command = /^\/(usage|help)$/i.test(input.value.trim());
        clearTimeout(quotaTimer);
        if (ms) quotaTimer = setTimeout(update, ms);
        submit.disabled = busy || (!command && sendUnavailable) || !input.value.trim();
        feedback.disabled = busy;
        log.querySelectorAll(".vector-ai-suggestion").forEach(button => { button.disabled = sendUnavailable; });
        reset.disabled = busy || !hasSentQuestion;
        input.disabled = busy;
        mode.disabled = busy;
        stockSearch.disabled = waiting || !optionsReady;
        Object.values(controls).forEach(control => { control.disabled = busy || !optionsReady; });
        log.querySelectorAll(".vector-stock-more, .vector-stock-refresh, .vector-ai-choice").forEach(button => {
            button.disabled = waiting || button.dataset.expired === "true";
        });
        form.setAttribute("aria-busy", String(busy));
    }
    async function refreshQuota() {
        const request = ++quotaRequest;
        try {
            const {message} = await frappe.call({method: "warehouse_core.ai_chat.question_usage", type: "POST", silent: true, error: () => {}});
            if (!Number.isFinite(message?.retry_after)) throw new Error("Invalid question allowance");
            if (request === quotaRequest) {
                quotaResetAt = Date.now() + Math.ceil(message.retry_after * 1000);
                update();
            }
        } catch (error) {
            reportFailure("usage", error);
        }
    }
    async function refreshStatus() {
        if (checking) return;
        checking = true;
        try {
            const response = await frappe.call({method: "warehouse_core.ai_chat.status", type: "GET", silent: true, error: () => {}});
            if (typeof response.message?.available !== "boolean") throw new Error("Invalid status");
            autoReport("status", response.message.incident);
            available = response.message?.available === true;
            state.textContent = response.message?.message || __("ШІ тимчасово недоступний.");
        } catch (error) {
            reportFailure("status", error);
            available = false;
            state.textContent = __("Не вдалося перевірити з’єднання. Відкрийте чат ще раз.");
        } finally {
            checking = false;
            syncMode();
            state.classList.toggle("is-unavailable", !available);
            update();
        }
    }
    function hide() {
        infoTip.hide();
        expandModes(false);
        panel.inert = true;
        panel.hidden = true;
        launcher.hidden = false;
        launcher.setAttribute("aria-expanded", "false");
        launcher.focus();
    }
    launcher.onclick = () => {
        panel.inert = false;
        panel.hidden = false;
        launcher.hidden = true;
        launcher.setAttribute("aria-expanded", "true");
        input.focus();
        refreshQuota();
        refreshStatus();
        loadOptions();
    };
    close.onclick = hide;
    panel.addEventListener("keydown", event => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        if (menu.hidden) hide();
        else { expandModes(false); mode.focus(); }
    });
    reset.onclick = async () => {
        if (reset.disabled) return;
        input.value = "";
        await clearChat();
        refreshStatus();
        input.focus();
    };
    function addMessage(kind, text) {
        welcome.remove();
        const row = make("div", `vector-ai-message is-${kind}`);
        row.dataset.time = new Date().toISOString();
        row.append(make("div", "vector-ai-speaker", kind === "user" ? __("Ви") : kind === "assistant" ? assistantName : __("Повідомлення")),
            make("div", "vector-ai-text", text));
        log.append(row);
        log.scrollTop = log.scrollHeight;
        return row;
    }
    input.addEventListener("input", update);
    input.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        if (event.ctrlKey) {
            const {selectionStart, selectionEnd} = input;
            if (input.value.length - (selectionEnd - selectionStart) < input.maxLength) {
                input.setRangeText("\n", selectionStart, selectionEnd, "end");
                input.dispatchEvent(new Event("input", {bubbles: true}));
            }
        } else if (!event.shiftKey && !submit.disabled) {
            form.requestSubmit();
        }
    });
    function renderStock(row, data) {
        row.append(make("p", "vector-stock-stamp", __("З ERP · {0} · {1}", [data.checked_at, data.timezone])));
        const labels = {query: __("Пошук"), company: __("Компанія"), warehouse: __("Склад"), item_group: __("Група"), stock_state: __("Вид")};
        const states = {in_stock: __("є фізично"), free: __("є вільний залишок"), all: __("усі залишки"), production: __("виробнича потреба")};
        row.append(make("p", "vector-stock-scope", Object.entries(data.filters).filter(([, v]) => v)
            .map(([k, v]) => `${labels[k]}: ${k === "stock_state" ? states[v] : v}`).join(" · ")));
        const format = value => new Intl.NumberFormat(frappe.boot.lang.replaceAll("_", "-"), {maximumFractionDigits: 9}).format(value);
        data.rows.forEach(item => {
            const card = make("article", "vector-stock-card");
            const unit = __(item.stock_uom);
            const link = make("a", "vector-stock-name", item.item_name); link.href = "/desk/item/" + encodeURIComponent(item.item_code);
            card.append(link, make("p", "vector-stock-location", `${item.item_code} · ${item.company} · ${item.warehouse}`));
            const metrics = make("dl", "vector-stock-metrics");
            for (const [key, label] of [["actual_qty", __("Фізично")], ["reserved_stock", __("Фізичний резерв")], ["free_qty", __("Вільно від резервів")]]) {
                const cell = make("div", ""); cell.append(make("dt", "", label), make("dd", "", `${format(item[key])} ${unit}`)); metrics.append(cell);
            }
            card.append(metrics, make("p", "vector-stock-status", item.status));
            const details = make("details", "vector-stock-demand vector-disclosure"); details.append(make("summary", "", __("Потреби та очікувані закупівлі"), "package"));
            for (const [key, label] of [["production_demand", __("Виробничі замовлення")], ["planned_demand", __("Виробничі плани")],
                ["sales_demand", __("Замовлення покупців")], ["subcontract_demand", __("Субпідряд")], ["ordered_qty", __("Очікується за закупівлями")]]) {
                details.append(make("p", "", `${label}: ${format(item[key])} ${unit}`));
            }
            card.append(details); row.append(card);
        });
        row.append(make("p", "vector-stock-help", data.notice));
        if (data.has_more) {
            const more = make("button", "btn btn-default btn-sm vector-stock-more", __("Показати ще"), "plus"); more.type = "button";
            more.onclick = () => sendMessage("Показати ще", {mode: "availability", next_page: 1}, __("Показати ще")); row.append(more);
        }
        const refresh = make("button", "btn btn-default btn-sm vector-stock-refresh", __("Оновити ці залишки"), "refresh-cw"); refresh.type = "button";
        refresh.onclick = () => sendMessage("Оновити залишки", {mode: "availability", availability_filters: data.filters}, __("Оновити залишки"));
        row.append(refresh);
    }
    async function assistantPlan(message, extra, routingMode) {
        const direct = extra.mode || (mode.value === "draft" ? "draft" : null);
        if (direct) return {requests: [{message, ...extra, mode: direct}]};
        const response = await frappe.call({method: "warehouse_core.ai_chat.route", type: "POST",
            args: {message, previous_mode: routingMode, count_clarification: 1}, silent: true, error: () => {}});
        return response.message;
    }
    function remember(mode, result) {
        if (typeof result?.ok !== "boolean" || (result.ok && typeof result.text !== "string")) throw new Error("Invalid chat reply");
        if (result.reset_conversation) conversations.delete(mode);
        if (result.conversation_id) conversations.set(mode, result.conversation_id);
    }
    async function lookup(args) {
        const token = conversations.get(args.mode);
        try {
            const response = await frappe.call({method: "warehouse_core.ai_chat.send", type: "POST",
                args: {...args, ...(token ? {conversation_id: token} : {})}, silent: true, error: () => {}});
            const result = response.message;
            remember(args.mode, result);
            return result;
        } catch (error) {
            reportFailure("send", error, args.mode);
            return {ok: false, message: __("З’єднання перервано. Запит не повторювався автоматично.")};
        }
    }
    function renderSources(row, sources) {
        if (!sources?.length) return;
        const list = make("div", "vector-ai-sources");
        list.append(make("strong", "", __("Джерела")));
        sources.forEach((source, index) => {
            const link = make("a", "", `[${index + 1}] ${__("{0} · редакція {1}", [source.title, source.revision])}`);
            link.href = "/desk/knowledge-article/" + encodeURIComponent(source.name);
            list.append(link);
        });
        row.append(list);
    }
    async function sendMessage(message, extra = {}, caption = message) {
        const stockAction = extra.mode === "availability";
        const usage = !stockAction && /^\/(usage|help)$/i.test(message.trim());
        if (busy || !message || (!usage && (Date.now() < quotaResetAt || (!stockAction && mode.value === "draft" && !available)))) return;
        busy = true;
        log.querySelectorAll(".vector-ai-follow-up[open]").forEach(picker => { picker.open = false; });
        update();
        addMessage("user", caption);
        if (!stockAction) input.value = "";
        const pending = addMessage("pending", __("Готую відповідь…"));
        let question = message;
        const routingMode = previousMode;
        let failed = false;
        let operation = usage ? "usage" : "route";

        try {
            if (usage) {
                if (message.trim().toLowerCase() === "/help") {
                    addMessage("assistant", __("Vectoria uses the articles you can access to explain how to work in Vector ERP. You can also ask about stock. Use /usage to see how many questions you have left and when you can ask again."));
                    return;
                }
                const response = await frappe.call({method: "warehouse_core.ai_chat.usage", type: "POST", silent: true});
                if (typeof response.message?.text !== "string") throw new Error("Invalid usage response");
                for (const code of response.message.incidents || []) autoReport("usage", code);
                addMessage("assistant", response.message.text).dataset.private = "usage";
                return;
            }
            hasSentQuestion = true;
            const choice = message.trim().toLowerCase().replace(/[.!?]+$/u, "");
            if (clarificationSubject && !Object.keys(extra).length) {
                if (["залишки", "залишок", "наявність", "остатки", "остаток", "наличие", "stock"].includes(choice)) {
                    question = "залишки: " + clarificationSubject;
                }
                if (["характеристики", "база знань", "база знаний", "specifications"].includes(choice)) {
                    question = "знання: " + clarificationSubject + " — характеристики";
                }
            }
            const planned = await assistantPlan(question, extra, routingMode);
            if (planned.message) {
                addMessage("error", planned.message);
                return;
            }
            const {requests, clarification} = planned;
            if (!requests.length) {
                clarificationSubject = message;
                const row = addMessage("assistant", clarification);
                const choices = make("div", "vector-ai-choices");
                row.append(choices);
                for (const [label, prompt, glyph] of [[__("Залишок"), "залишки: " + message, "package-search"],
                    [__("Характеристики"), "знання: " + message + " — характеристики", "book-open"]]) {
                    const button = make("button", "btn btn-default btn-sm vector-ai-choice", label, glyph);
                    button.type = "button";
                    button.onclick = () => sendMessage(prompt, {}, label);
                    choices.append(button);
                }
                return;
            }
            clarificationSubject = null;
            let results;
            if (requests.length === 2) {
                operation = "combined";
                const context = Object.fromEntries(requests.filter(q => conversations.has(q.mode))
                    .map(q => [q.mode, conversations.get(q.mode)]));
                const response = await frappe.call({method: "warehouse_core.ai_chat.combined", type: "POST",
                    args: {message: question, previous_mode: routingMode, conversations: JSON.stringify(context)},
                    silent: true, error: () => {}});
                if (typeof response.message?.ok !== "boolean") throw new Error("Invalid combined reply");
                if (!response.message.ok) {
                    addMessage("error", response.message.message);
                    return;
                }
                results = response.message.results;
                if (results?.length !== requests.length) throw new Error("Missing combined reply");
                results.forEach((result, i) => remember(requests[i].mode, result));
            } else {
                operation = "send";
                results = [await lookup(requests[0])];
            }
            results.forEach((result, i) => autoReport(operation, result.incident, requests[i].mode));
            if (results.some(result => result.reset_conversation)) {
                log.replaceChildren();
                addMessage("user", message);
            }
            failed = results.some(result => !result.ok);
            const succeeded = results.some(result => result.ok);
            if (succeeded) previousMode = requests[results.findLastIndex(result => result.ok)].mode;
            const row = addMessage(succeeded ? "assistant" : "error", "");
            results.forEach((result, index) => {
                if (results.length > 1 || requests[index].mode === "knowledge") {
                    row.append(make("strong", "", requests[index].mode === "availability" ? __("Товари та залишки") : __("База знань")));
                }
                row.append(make("p", "vector-ai-text", result.ok ? result.text : result.message || __("Не вдалося отримати відповідь.")));
                if (!result.ok && result.contact_admin) {
                    row.append(outageReportButton(result, requests[index].mode, row.dataset.time));
                }
                if (result.ok) renderSources(row, result.sources);
            });
            const stock = results.find(result => result.ok && result.availability);
            if (stock) {
                log.querySelectorAll(".vector-stock-more").forEach(button => { button.dataset.expired = "true"; button.disabled = true; });
                renderStock(row, stock.availability);
            }
            log.scrollTop = row.offsetTop - log.offsetTop;
            if (!succeeded) void refreshStatus();
        } catch (error) {
            reportFailure(operation, error);
            addMessage("error", __("Не вдалося підготувати відповідь. Повторіть запит."));
        } finally {
            pending.remove();
            const row = log.lastElementChild;
            if (!failed && !row.classList.contains("is-error")) appendFollowUp(row);
            busy = false;
            update();
            if (!usage) void refreshQuota();
            if (!panel.hidden) input.focus();
        }
    }
    form.onsubmit = event => { event.preventDefault(); sendMessage(input.value.trim()); };
    stockSearch.onclick = () => {
        setFiltersExpanded(false);
        filterToggle.focus();
        return sendMessage("Пошук залишків за фільтрами", {
            mode: "availability",
            availability_filters: Object.fromEntries(Object.entries(controls).map(([key, field]) => [key, field.value]))
        }, __("Пошук залишків за фільтрами"));
    };
    syncMode();
    update();
})();
