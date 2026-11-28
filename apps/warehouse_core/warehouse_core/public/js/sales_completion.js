/* Informational only: preserve native permissions, stock and accounting. */
frappe.ui.form.on("Sales Order", {
  refresh(frm) {
    if (frm.doc.docstatus === 1) frappe.vector_order_profitability_actions(frm, frm.doc.name);
    if (frm.doc.docstatus === 1 && frappe.boot.vector_returns_enabled
        && frappe.user.has_role(["Stock User", "Stock Manager", "Accounts User", "Accounts Manager", "System Manager"])) {
      frappe.vector_add_inner_button(frm, __("Return Intake Queue"), "package-open", () => {
        frappe.set_route("query-report", "Return Intake Queue", {company: frm.doc.company, sales_order: frm.doc.name});
      });
    }
    if (frm.doc.docstatus === 1 && frappe.boot.vector_cod_enabled &&
        frappe.user.has_role(["Accounts User", "Accounts Manager", "System Manager"])) {
      frappe.vector_add_inner_button(frm, __("COD Reconciliation"), "list-checks", () => {
        frappe.set_route("query-report", "COD Reconciliation", {
          company: frm.doc.company, sales_order: frm.doc.name,
        });
      });
    }
    const field = frm.fields_dict.custom_completion_check;
    if (!field) return;
    const request = (frm.__completion_request || 0) + 1;
    frm.__completion_request = request;
    const name = frm.doc.name;
    const wrapper = field.$wrapper;
    if (frm.is_new() || frm.is_dirty()) {
      wrapper.text(__("Збережіть замовлення, щоб перевірити оплату та відвантаження."));
      return;
    }
    wrapper.text(__("Перевірка оплати, відвантаження та повернень…"));
    frappe.call({
      method: "warehouse_core.sales_completion.get_completion_check",
      args: { sales_order: name },
      callback(response) {
        if (frm.doc.name !== name || frm.__completion_request !== request || frm.is_dirty()) return;
        const state = response.message;
        if (!state) return;
        const escape = value => frappe.utils.escape_html(String(value ?? ""));
        wrapper.html(`
          <div class="alert alert-info">
            <strong>${frappe.utils.escape_html(__("Контроль виконання замовлення"))}</strong>
            <p>${escape(state.conclusion)}</p>
            <dl>
              <dt>${frappe.utils.escape_html(__("Відвантаження"))}</dt><dd>${escape(state.shipment)} (${escape(state.delivered_percent)}%)</dd>
              <dt>${frappe.utils.escape_html(__("Розрахунки"))}</dt><dd>${escape(state.payment)}</dd>
              <dt>${frappe.utils.escape_html(__("Повернення"))}</dt><dd>${escape(state.returns)}</dd>
            </dl>
            <p>${escape(state.note)}</p>
            ${state.native_completed ? `<p>${frappe.utils.escape_html(__("Стандартний статус цього документа означає відвантаження та виставлення рахунків; він не підтверджує отримання коштів."))}</p>` : ""}
            <button type="button" class="btn btn-default btn-sm">${frappe.utils.icon("refresh-cw", "sm", "", "", "mr-1", true)}${frappe.utils.escape_html(__("Оновити перевірку"))}</button>
          </div>`);
        wrapper.find("button").on("click", () => frm.reload_doc());
        if (state.native_completed) {
          frm.page.set_indicator(__("Відвантажено та виставлено рахунки"), "blue");
        }
      },
      error() {
        if (frm.doc.name === name && frm.__completion_request === request) {
          wrapper.text(__("Не вдалося перевірити виконання. Оновіть замовлення."));
        }
      }
    });
  }
});
