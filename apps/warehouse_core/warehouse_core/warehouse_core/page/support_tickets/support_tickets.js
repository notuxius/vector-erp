frappe.pages["support-tickets"].on_page_load = function (wrapper) {
    const label = (en, uk) => frappe.boot.lang === "uk" ? uk : en;
    const page = frappe.ui.make_app_page({parent: wrapper, title: label("My support tickets", "Мої звернення"), single_column: true});
    const api = "warehouse_core.warehouse_core.doctype.vectoria_feedback.vectoria_feedback.";
    const labels = {Open: label("Open", "Нове"), "In Progress": label("In progress", "У роботі"), Resolved: label("Resolved", "Вирішено")};
    const statusIcons = {"": "list", Open: "circle-dot", "In Progress": "clock", Resolved: "circle-check"};
    const colors = {Open: "orange", "In Progress": "blue", Resolved: "green"};
    const escape = value => frappe.utils.escape_html(String(value ?? ""));
    const date = value => frappe.datetime.str_to_user(value);
    const icon = (name, spacing = "mr-1") => frappe.utils.icon(name, "sm", "", "", spacing, true);
    const $root = $('<div class="vector-support p-4">').appendTo(page.main);
    const pageSize = 50;
    const count = new Intl.NumberFormat(frappe.boot.lang);
    let status = "", start = 0, generation = 0;
    const refreshLabel = label("Refresh", "Оновити");
    page.set_secondary_action({label: refreshLabel, short_label: refreshLabel}, () => refresh(), "refresh-cw");
    const badge = value => `<span class="indicator-pill ${colors[value] || "gray"}" style="white-space:nowrap">${escape(labels[value] || value)}</span>`;

    async function openTicket(name, admin) {
        const {message: ticket} = await frappe.call({method: api + "ticket", type: "GET", args: {name}});
        const dialog = new frappe.ui.Dialog({title: ticket.name, fields: [
            {fieldname: "details", fieldtype: "HTML"},
            ...(admin ? [{fieldname: "status", fieldtype: "Select", label: label("Status", "Статус"),
                options: Object.entries(labels).map(([value, label]) => ({value, label})), default: ticket.status, reqd: 1}] : []),
        ], ...(admin ? {primary_action_label: label("Save status", "Зберегти статус"),
            async primary_action(values) {
                dialog.get_primary_btn().prop("disabled", true);
                try {
                    await frappe.call({method: api + "update_status", type: "POST", args: {name, status: values.status}});
                    dialog.hide();
                    await refresh();
                } finally { dialog.get_primary_btn().prop("disabled", false); }
            }} : {})});
        dialog.$wrapper.addClass("vector-support-dialog");
        dialog.fields_dict.details.$wrapper.html(`
            <p>${badge(ticket.status)} · ${escape(date(ticket.creation))}</p>
            ${admin ? `<p>${escape(ticket.reported_by)}</p>` : ""}
            <p><strong>${escape(ticket.category)}</strong></p>
            <div style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(ticket.message)}</div>
            ${ticket.attachments?.length ? `<h5 class="mt-3">${label("Attachments", "Вкладення")}</h5>
                <ul class="list-unstyled">${ticket.attachments.map(file => `<li class="text-break"><a href="/api/method/${api}download_attachment?name=${encodeURIComponent(file.name)}" download>${icon("download")}${escape(file.file_name)}</a></li>`).join("")}</ul>` : ""}
            ${ticket.context ? `<details class="vector-support-context" open>
                <summary>${icon("file-text", "")}${label("Submitted context", "Надісланий контекст")}${icon("chevron-down", "vector-support-disclosure")}</summary>
                <pre>${escape(ticket.context)}</pre></details>` : ""}
            ${admin && ticket.analysis ? `<h5 class="mt-3">${label("Internal analysis", "Внутрішній аналіз")}</h5><div style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(ticket.analysis)}</div>` : ""}`);
        if (admin) {
            dialog.fields_dict.status.$wrapper.find(".select-icon").attr("aria-hidden", "true").html(icon("chevron-down", ""));
            dialog.get_primary_btn().find(".es-button__label").before(icon("save", ""));
        }
        dialog.show();
    }

    async function refresh(ticketName, direction) {
        const request = ++generation;
        $root.attr("aria-busy", "true");
        try {
            const {message: data} = await frappe.call({method: api + "tickets", type: "GET", args: {status, start}});
            if (request !== generation) return;
            if (start && start >= data.total) {
                start = Math.floor(Math.max(0, data.total - 1) / pageSize) * pageSize;
                return await refresh(ticketName, direction);
            }
            const end = start + data.tickets.length;
            const total = count.format(data.total);
            const range = `${count.format(start + 1)}–${count.format(end)}`;
            const pager = data.total > pageSize
                ? `<nav class="d-flex align-items-center flex-wrap" style="gap:12px" aria-label="${label("Ticket pagination", "Сторінки звернень")}">
                    <button type="button" class="btn btn-default" data-page="previous" ${start === 0 ? "disabled" : ""}>${icon("arrow-left")}${label("Back", "Назад")}</button>
                    <span role="status">${label(`Tickets ${range} of ${total}`, `Звернення ${range} із ${total}`)}</span>
                    <button type="button" class="btn btn-default" data-page="next" ${end >= data.total ? "disabled" : ""}>${icon("arrow-right")}${label("Next", "Далі")}</button></nav>`
                : `<p class="text-muted mb-0" role="status">${label(`Total tickets: ${total}`, `Усього звернень: ${total}`)}</p>`;
            page.set_title(data.admin ? label("Support tickets", "Звернення в підтримку") : label("My support tickets", "Мої звернення"));
            $root.html(`<p class="text-muted">${data.admin
                ? label("All submitted tickets. Open a ticket to update its status.", "Усі надіслані звернення. Відкрийте звернення, щоб змінити статус.")
                : label("Your submitted tickets and their current statuses.", "Ваші надіслані звернення та їхні поточні статуси.")}</p>
                <div class="d-flex flex-wrap mb-4" style="gap:8px" aria-label="${label("Filter by status", "Фільтр за статусом")}">
                ${[["", label("All", "Усі"), Object.values(data.counts).reduce((a, b) => a + b, 0)],
                    ...Object.entries(labels).map(([key, value]) => [key, value, data.counts[key]])].map(([key, value, count]) =>
                    `<button type="button" class="btn ${status === key ? "btn-primary" : "btn-default"}" data-status="${key}" aria-pressed="${status === key}">${icon(statusIcons[key])}${value} · ${count}</button>`).join("")}</div>
                ${data.tickets.length ? `<div class="table-responsive" tabindex="0" role="region" aria-label="${label("Support tickets", "Звернення в підтримку")}"><table class="table"><thead><tr>
                    <th>${label("Ticket", "Звернення")}</th>${data.admin ? `<th>${label("Sender", "Відправник")}</th>` : ""}
                    <th>${label("Status", "Статус")}</th><th>${label("Submitted", "Надіслано")}</th><th>${label("Updated", "Оновлено")}</th>
                    </tr></thead><tbody>${data.tickets.map(ticket => `<tr data-ticket="${escape(ticket.name)}">
                    <td><button type="button" class="btn btn-link p-0">${icon("file-text")}${escape(ticket.name)}</button>
                        <div>${escape(ticket.category)}</div><div style="min-width:180px;max-width:480px;overflow-wrap:anywhere">${escape((ticket.message || label("Context submitted", "Надіслано контекст")).slice(0, 180))}</div></td>
                    ${data.admin ? `<td>${escape(ticket.reported_by)}</td>` : ""}<td>${badge(ticket.status)}</td>
                    <td class="text-nowrap">${escape(date(ticket.creation))}</td><td class="text-nowrap">${escape(date(ticket.modified))}</td></tr>`).join("")}</tbody></table></div>${pager}`
                    : `<p class="text-center py-4" role="status">${label("No tickets to show.", "Немає звернень для показу.")}</p>`}`);
            $root.find("[data-status]").on("click", function () { status = this.dataset.status; start = 0; refresh(); });
            $root.find("[data-ticket]").on("click", function () { openTicket(this.dataset.ticket, data.admin); });
            $root.find("[data-page]").on("click", function () {
                if ($root.attr("aria-busy") === "true") return;
                start += this.dataset.page === "next" ? pageSize : -pageSize;
                refresh(null, this.dataset.page);
            });
            if (direction) {
                const buttons = $root.find("[data-page]:enabled");
                (buttons.filter(`[data-page="${direction}"]`)[0] || buttons[0])?.focus({preventScroll: true});
            }
            if (ticketName) await openTicket(ticketName, data.admin);
        } catch (error) {
            if (request === generation) $root.html(`<p class="text-center py-4" role="alert">${label("Could not load tickets. Please refresh.", "Не вдалося завантажити звернення. Натисніть «Оновити».")}</p>`);
        } finally { if (request === generation) $root.removeAttr("aria-busy"); }
    }
    wrapper.refresh_support = () => {
        const options = frappe.route_options || {};
        frappe.route_options = null;
        status = Object.hasOwn(labels, options.status) ? options.status : "";
        start = 0;
        return refresh(options.ticket);
    };
};
frappe.pages["support-tickets"].on_page_show = wrapper => wrapper.refresh_support();
