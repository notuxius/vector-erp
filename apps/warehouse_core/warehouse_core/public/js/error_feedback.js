// Frappe appends each msgprint to the same dialog until it is dismissed.
(() => {
    const original = frappe.msgprint;
    const feedback = "/api/method/" + frappe.vector_feedback.api;
    const icon = name => frappe.utils.icon(name, "sm", "", "", "mr-1", true);
    const {section} = frappe.vector_feedback;
    const notices = new WeakMap();
    let failedRequest;

    // Remove the one-time language override before Desk interprets it as a list filter.
    const refresh = history.state?.vectorRefresh;
    if (refresh) history.replaceState(refresh.state, "", refresh.url);

    // A different session can change the account language while this tab is open.
    $(() => frappe.realtime.on("version-update", () => {
        const label = __("Refresh");
        const button = frappe.msg_dialog.set_primary_action(label, () => {
            const url = new URL(location.href);
            url.searchParams.set("_lang", frappe.boot.lang);
            history.replaceState({vectorRefresh: {state: history.state, url: location.href}}, "", url);
            location.reload();
        });
        frappe.ui.button.dress(button, {label, icon: "refresh-cw", variant: "solid"});
    }));

    // Frappe clears the shared dialog's text but keeps the previous notice's controls.
    function resetActions(clear = false) {
        const dialog = frappe.msg_dialog;
        if (!dialog || (!clear && dialog.msg_area[0].hasChildNodes())) return;
        dialog.get_close_btn().show();
        dialog.get_secondary_btn().addClass("hide").off("click");
        dialog.footer.addClass("hide");
    }

    function feedbackRow(dialog) {
        const row = $('<div class="vector-error-feedback mt-3">').appendTo(dialog.msg_area)[0];
        const status = $('<div role="status">').appendTo(row)[0];
        const actions = $('<div class="vector-error-feedback-actions">').appendTo(row)[0];
        const button = $('<button type="button" class="btn btn-default btn-sm">').appendTo(actions)[0];
        function showReceived(receipt, alreadyReceived = false) {
            $(button).text(__("Оновити")).prepend(icon("refresh-cw"));
            button.onclick = () => location.reload();
            button.hidden = false;
            button.disabled = false;
            status.classList.add("text-success");
            status.textContent = (alreadyReceived
                ? __("✓ Підтримка вже отримала це звернення.")
                : __("✓ Підтримка отримала ваше звернення."))
                + (receipt ? " " + receipt : "");
            if (!row.querySelector(".vector-support-link")) {
                $("<a>", {class: "btn btn-default btn-sm vector-support-link", href: "/desk/support-tickets",
                    text: __("Перейти до моїх звернень")})
                    .prepend(icon("clipboard-list")).appendTo(actions).on("click", () => dialog.hide());
            }
        }
        return {row, button, status, showReceived};
    }

    frappe.vector_feedback_received = (receipt, message = "") => {
        resetActions();
        const dialog = original({message: frappe.utils.escape_html(message), indicator: "green"});
        feedbackRow(dialog).showReceived(receipt);
    };

    // Capture only the method and correlation ID, never the request body or query string.
    $.ajaxPrefilter((options, _, xhr) => {
        const method = options.url.match(/^\/api\/(?:v[12]\/)?method\/([\w.]+)(?:\?|$)/)?.[1];
        if (!method) return;
        const page = section();
        xhr.fail(() => {
            failedRequest = {page, http: xhr.status, method, trace: xhr.getResponseHeader("X-Frappe-Request-Id")};
            queueMicrotask(() => { failedRequest = null; });
        });
    });

    window.msgprint = frappe.msgprint = function (msg, title, minimizable, reRoute) {
        const data = typeof msg === "string"
            ? (msg.startsWith("{") ? JSON.parse(msg) : {message: msg, title})
            : msg;
        if (data?.alert || data?.toast) return original.apply(this, arguments);
        resetActions(data?.clear);
        if (!data?.message || typeof data.message !== "string" || data.primary_action || data.secondary_action) {
            return original.apply(this, arguments);
        }

        const isError = failedRequest || data.raise_exception || data.indicator === "red" ||
            data.message === __("Internal Server Error") || data.message === __("Request Timed Out");
        if (!isError) {
            if (data.re_route || reRoute) return original.apply(this, arguments);
            // Track rendered nodes so clearing, replacing or closing a message removes its key.
            const key = JSON.stringify([data.title || "", data.indicator || "blue", data.message.trim()]);
            const area = frappe.msg_dialog?.msg_area[0];
            if (!data.clear && area && Array.from(area.childNodes).some(node => notices.get(node) === key)) {
                return frappe.msg_dialog;
            }
            const dialog = original.apply(this, arguments);
            const node = dialog.msg_area[0].lastChild;
            if (node) notices.set(node, key);
            return dialog;
        }

        const request = failedRequest;
        const page = request?.page || section();
        const operation = request ? `HTTP ${request.http} · ${request.method}` : "";
        const key = JSON.stringify([data.title || "", data.message.trim(), page, operation]);
        const existing = !data.clear && frappe.msg_dialog?.msg_area?.children(".vector-error-feedback")
            .toArray().find(row => row.errorKey === key);
        if (existing) {
            existing.occurrences++;
            return frappe.msg_dialog;
        }
        const dialog = original.apply(this, arguments);
        const {row, button, status, showReceived} = feedbackRow(dialog);
        row.errorKey = key;
        row.occurrences = 1;
        const template = document.createElement("template");
        template.innerHTML = data.message;
        const message = template.content.textContent.trim().slice(0, 4000) || __("Error");
        const context = [new Date().toISOString(), page, operation, request?.trace].filter(Boolean);
        const requestId = frappe.vector_feedback.requestId();
        button.hidden = button.disabled = true;
        status.textContent = __("Перевіряємо стан звернення…");
        fetch(feedback + "error_received", {method: "POST", signal: AbortSignal.timeout(3000),
            headers: {"X-Frappe-CSRF-Token": frappe.csrf_token}, body: new URLSearchParams({message, page, request: operation})})
            .then(async response => response.ok && (await response.json()).message)
            .catch(() => null) // Submission checks the queue again if this lookup fails.
            .then(receipt => {
                if (receipt) {
                    showReceived(typeof receipt === "string" ? receipt : "", true);
                    return;
                }
                status.textContent = "";
                $(button).text(__("Повідомити підтримку")).prepend(icon("triangle-alert"));
                button.hidden = button.disabled = false;
            });
        button.onclick = async () => {
            if (button.disabled) return;
            button.disabled = true;
            status.textContent = __("Надсилання…");
            const body = new URLSearchParams({category: "Помилка", message, request_id: requestId,
                context: [...context, `× ${row.occurrences}`].join("\n").slice(0, 8000)});
            let delay = 2000;
            let retrying = false;
            while (true) {
                let wait = delay;
                try {
                    // Bypass Desk's error dialog if the feedback request itself fails.
                    const response = await fetch(feedback + "submit", {method: "POST", body, signal: AbortSignal.timeout(15000),
                        headers: {"X-Frappe-CSRF-Token": frappe.csrf_token}});
                    if (response.redirected || (response.status >= 400 && response.status < 500 &&
                        ![408, 429].includes(response.status))) {
                        status.textContent = __("ERP відхилила звернення.");
                        button.disabled = false;
                        return;
                    }
                    if (response.ok) {
                        const {message: receipt} = await response.json();
                        if (typeof receipt === "string" && receipt.trim()) {
                            showReceived(receipt);
                            return;
                        }
                    } else if (response.status === 429 || response.status === 503) {
                        const seconds = Number(response.headers.get("Retry-After"));
                        if (Number.isFinite(seconds)) wait = Math.max(wait, seconds * 1000);
                    }
                } catch {
                    // A lost response may follow a successful insert. Reuse the same request ID.
                }
                status.textContent = retrying
                    ? __("✓ Надішлемо звернення автоматично, щойно відновиться зв’язок.")
                    : __("Повторюємо надсилання автоматично…");
                retrying = true;
                await new Promise(resolve => setTimeout(resolve, wait));
                delay = Math.min(delay * 2, 60000);
            }
        };
        return dialog;
    };
})();
