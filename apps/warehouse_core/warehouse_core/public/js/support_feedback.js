// Desk support is available even when the assistant is paused or hidden.
(() => {
    if (frappe.vector_feedback) return;
    const feedbackApi = "warehouse_core.warehouse_core.doctype.vectoria_feedback.vectoria_feedback.";
    const section = () => location.pathname.split("/").slice(0, 3).join("/");
    const icon = (name, spacing = "mr-1") => frappe.utils.icon(name, "sm", "", "", spacing, true);
    const label = __("Написати в підтримку");

    function feedbackRequestId() {
        return [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, "0")).join("");
    }

    function open({initialMessage = "", details = [], onSent, onError} = {}) {
        const context = [
            __("Сторінка: {0}", [section()]),
            __("Час (UTC): {0} · Екран: {1} · З’єднання браузера: {2}", [
                new Date().toISOString(), window.innerWidth + "x" + window.innerHeight,
                navigator.onLine ? __("Connected") : __("Connection Lost"),
            ]),
            ...details,
        ].filter(Boolean).join("\n");
        const requestId = feedbackRequestId();
        const files = [];
        const extensions = ".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.log,.csv,.docx,.xlsx,.zip".split(",");
        const dialog = new frappe.ui.Dialog({
            title: label,
            fields: [
                {fieldname: "message", fieldtype: "Small Text", label: __("Повідомлення (необов’язково)"),
                    default: initialMessage},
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
                    onError?.(error);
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
                onSent?.();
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
                const row = document.createElement("li");
                row.className = "d-flex align-items-center mt-1";
                const remove = document.createElement("button");
                remove.className = "btn btn-default btn-sm ml-2";
                remove.innerHTML = icon("x", "");
                remove.type = "button";
                remove.setAttribute("aria-label", __("Видалити файл {0}", [file.name]));
                remove.onclick = () => {
                    files.splice(index, 1);
                    fileStatus.textContent = "";
                    showFiles();
                    (fileList.querySelectorAll("button")[index] || choose).focus();
                };
                const name = document.createElement("span");
                name.className = "text-break";
                name.textContent = file.name;
                row.append(name, remove);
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

    frappe.vector_feedback = {open, section, api: feedbackApi, requestId: feedbackRequestId};
    const launcher = document.createElement("button");
    launcher.id = "vector-feedback-launcher";
    launcher.className = "vector-desk-launcher";
    launcher.type = "button";
    launcher.setAttribute("aria-label", label);
    launcher.setAttribute("aria-haspopup", "dialog");
    launcher.innerHTML = frappe.utils.icon("headset", "lg", "", "", "", true);
    launcher.onclick = () => open();
    document.body.append(launcher);
    frappe.vector_tooltip(launcher, label);
})();
