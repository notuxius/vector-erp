/* Domestic Nova Poshta workflows. API keys and carrier requests stay server-side. */
(() => {
    if (frappe.vector_nova_poshta_forms_loaded) return;
    frappe.vector_nova_poshta_forms_loaded = true;
    const method = "warehouse_core.nova_poshta.";
    const group = __("Нова пошта");
    const icon = name => frappe.utils.icon(name, "sm", "", "", "", true);
    const staff = () => ["Stock User", "Stock Manager", "System Manager"].some(role => frappe.user.has_role(role));
    const saved = frm => {
        if (frm.is_new() || frm.is_dirty()) {
            frappe.msgprint(__("Спочатку збережіть документ."));
            return false;
        }
        return true;
    };
    async function pick(frm, kind, title, fields, extra = {}) {
        if (!saved(frm)) return;
        let rows = [], page = 1, activeQuery = "";
        const context = frm.doctype === "Nova Poshta Settings" ? {company: frm.doc.company} : {delivery_note: frm.doc.delivery_note};
        const dialog = new frappe.ui.Dialog({title, fields: [
            {fieldname: "query", label: __("Пошук за назвою або номером"), fieldtype: "Data"},
            {fieldname: "search", label: __("Знайти"), fieldtype: "Button", icon: "search", click: () => search()},
            {fieldname: "choice", label: __("Результат"), fieldtype: "Select", options: [], reqd: 1},
            {fieldname: "pagination", fieldtype: "HTML"},
        ], primary_action_label: __("Вибрати"), primary_action: async values => {
            const row = rows.find(item => item.value === values.choice);
            if (!row) return;
            await frm.set_value(fields.ref, row.value);
            await frm.set_value(fields.label, row.label);
            if (fields.phone && row.phone) await frm.set_value(fields.phone, row.phone);
            for (const field of fields.clear || []) await frm.set_value(field, "");
            dialog.hide();
        }});
        const footer = dialog.fields_dict.pagination.$wrapper;
        footer.on("click", "[data-lookup-step]", function () {
            search(page + Number(this.dataset.lookupStep), activeQuery);
        });
        async function search(requestedPage = 1, query = dialog.get_value("query") || "") {
            const response = await frappe.call({method: method + "lookup", args: {
                ...context, ...extra, kind, page: requestedPage, query, include_paging: 1
            }, freeze: true});
            const {rows: results, has_more: hasMore} = response.message;
            page = requestedPage;
            activeQuery = query;
            rows = results;
            dialog.set_df_property("choice", "options", rows.map(row => ({value: row.value, label: frappe.utils.escape_html(row.label)})));
            dialog.set_value("choice", rows.length ? rows[0].value : "");
            dialog.get_primary_btn().prop("disabled", !rows.length);
            footer.html(page > 1 || hasMore
                ? `<nav class="d-flex align-items-center flex-wrap" style="gap:8px" aria-label="${frappe.utils.escape_html(__("Сторінки результатів"))}">
                    <button type="button" class="btn btn-default btn-sm" data-lookup-step="-1" ${page === 1 ? "disabled" : ""}>${icon("arrow-left")} ${frappe.utils.escape_html(__("Назад"))}</button>
                    <span role="status">${frappe.utils.escape_html(__("Сторінка"))} ${page} ${frappe.utils.escape_html(__("· Результатів на сторінці:"))} ${rows.length}</span>
                    <button type="button" class="btn btn-default btn-sm" data-lookup-step="1" ${hasMore ? "" : "disabled"}>${icon("arrow-right")} ${frappe.utils.escape_html(__("Далі"))}</button></nav>`
                : rows.length ? `<p class="text-muted mb-0" role="status">${frappe.utils.escape_html(__("Усього результатів:"))} ${rows.length}</p>`
                    : `<p class="text-center mb-0" role="status">${frappe.utils.escape_html(__("Нічого не знайдено. Уточніть пошук."))}</p>`);
        }
        dialog.get_primary_btn().prop("disabled", true).find(".es-button__label").before(icon("check"));
        dialog.show();
        if (kind === "senders" || kind === "contacts") await search();
    }
    function locationButtons(frm, prefix) {
        frappe.vector_add_inner_button(frm, __("Вибрати місто"), "map-pin", () => pick(frm, "cities", __("Місто"), {
            ref: prefix + "_city", label: prefix + "_city_name",
            clear: [prefix + "_warehouse", prefix + "_warehouse_name"]
        }), group);
        frappe.vector_add_inner_button(frm, __("Вибрати відділення"), "building-2", () => {
            if (!frm.doc[prefix + "_city"]) return frappe.msgprint(__("Спочатку виберіть місто та збережіть документ."));
            pick(frm, "warehouses", __("Відділення"), {
                ref: prefix + "_warehouse", label: prefix + "_warehouse_name"
            }, {city: frm.doc[prefix + "_city"]});
        }, group);
    }
    frappe.ui.form.on("Nova Poshta Settings", {refresh(frm) {
        if (!frappe.user.has_role("System Manager")) return;
        frm.set_intro(__("Збережіть компанію, API-ключ і прапорець «Увімкнено». Далі виберіть відправника, контакт, місто та відділення через меню «Нова пошта»."));
        frappe.vector_add_inner_button(frm, __("Вибрати відправника"), "user", () => pick(frm, "senders", __("Відправник"), {
            ref: "sender_ref", label: "sender_name", clear: ["sender_contact", "sender_contact_name", "sender_phone"]
        }), group);
        frappe.vector_add_inner_button(frm, __("Вибрати контакт"), "contact", () => {
            if (!frm.doc.sender_ref) return frappe.msgprint(__("Спочатку виберіть і збережіть відправника."));
            pick(frm, "contacts", __("Контакт відправника"), {
                ref: "sender_contact", label: "sender_contact_name", phone: "sender_phone"
            }, {counterparty: frm.doc.sender_ref});
        }, group);
        locationButtons(frm, "sender");
    }});
    frappe.ui.form.on("Delivery Note", {refresh(frm) {
        if (frm.is_new() || !staff() || !frm.perm[0]?.write) return;
        frappe.vector_add_inner_button(frm, __("Відправлення"), "truck", async () => {
            if (!saved(frm)) return;
            const result = await frappe.db.get_list("Nova Poshta Shipment", {
                filters: {delivery_note: frm.doc.name}, fields: ["name"], limit: 1
            });
            if (result.length) return frappe.set_route("Form", "Nova Poshta Shipment", result[0].name);
            if (frm.doc.docstatus === 2 || frm.doc.is_return || frm.doc.custom_nova_poshta_ttn)
                return frappe.msgprint(__("Select a saved delivery without a waybill. Returns and cancellations are excluded."));
            frappe.new_doc("Nova Poshta Shipment", {delivery_note: frm.doc.name, company: frm.doc.company,
                declared_value: frm.doc.currency === "UAH" ? frm.doc.grand_total : undefined});
        }, group);
        if (frm.doc.custom_nova_poshta_ttn && frm.doc.docstatus !== 2) {
            frappe.vector_add_inner_button(frm, __("Оновити статус ТТН"), "refresh-cw", async () => {
                if (!saved(frm)) return;
                await frappe.call({method: method + "refresh_tracking", args: {delivery_note: frm.doc.name}, freeze: true});
                await frm.reload_doc();
            }, group);
        }
    }});
    frappe.ui.form.on("Nova Poshta Shipment", {refresh(frm) {
        if (!staff()) return;
        if (frm.doc.state === "Draft") {
            frm.set_intro(__("Посилка по Україні, відділення → відділення, отримувач — фізична особа. Без післяплати, поштоматів і адресної доставки. Перевірте вагу та оголошену вартість у гривнях."));
            locationButtons(frm, "recipient");
            frappe.vector_add_inner_button(frm, __("Створити ТТН"), "file-plus", () => {
                if (!saved(frm)) return;
                const dialog = frappe.confirm(__("Створити справжню ТТН у кабінеті Нової пошти та передати дані отримувача?"), async () => {
                    const result = await frappe.call({method: method + "create_waybill", args: {name: frm.doc.name}, freeze: true,
                        freeze_message: __("Створення ТТН…")});
                    await frm.reload_doc();
                    if (result.message?.error) frappe.msgprint(result.message.error);
                });
                dialog.get_primary_btn().find(".es-button__label").before(icon("check"));
                dialog.get_secondary_btn().find(".es-button__label").before(icon("x"));
            }, group);
        } else if (frm.doc.state === "Uncertain") {
            frm.set_intro(__("Результат запиту невідомий. Повторне створення заблоковано. Адміністратор має перевірити кабінет Нової пошти та виконати звірку."), "orange");
            if (frappe.user.has_role("System Manager")) frappe.vector_add_inner_button(frm, __("Звірити з кабінетом"), "list-checks", () => {
                const dialog = new frappe.ui.Dialog({title: __("Звірка з Новою поштою"), fields: [
                    {fieldname: "waybill", label: __("ТТН із кабінету перевізника"), fieldtype: "Data"},
                    {fieldname: "confirmed_absent", label: __("Я перевірив кабінет: ТТН не створено"), fieldtype: "Check"}
                ], primary_action_label: __("Застосувати"), primary_action: async values => {
                    await frappe.call({method: method + "reconcile", args: {name: frm.doc.name, ...values}, freeze: true});
                    dialog.hide(); await frm.reload_doc();
                }});
                dialog.get_primary_btn().find(".es-button__label").before(icon("check"));
                dialog.show();
            }, group);
        } else {
            frm.set_intro(__("ТТН створено. Відстеження доступне у відвантаженні. Друк, зміни й скасування ТТН — у бізнес-кабінеті Нової пошти."));
        }
        if (frm.doc.delivery_note) frappe.vector_add_inner_button(frm, __("Відкрити відвантаження"), "truck",
            () => frappe.set_route("Form", "Delivery Note", frm.doc.delivery_note));
    }});
})();
