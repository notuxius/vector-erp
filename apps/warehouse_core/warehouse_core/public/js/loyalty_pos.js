/* Keep the card on the current native POS invoice, including a saved draft. */
(() => {
    if (!frappe.boot.module_sidebars.Selling) return;
    const method = "warehouse_core.loyalty.lookup";
    const cardField = "custom_vector_loyalty_card";
    const label = () => __("Scan Loyalty Card");
    let observer;

    function openLookup(pos) {
        const frm = pos.frm;
        const invoice = frm?.doc;
        if (!invoice || invoice.is_return || invoice.docstatus || !invoice.customer) {
            frappe.show_alert({ message: __("Select a customer on an open POS sale to scan a card."), indicator: "orange" });
            return;
        }
        const customer = invoice.customer;
        const dialog = new frappe.ui.Dialog({
            title: label(),
            fields: [
                { fieldname: "code", fieldtype: "Data", label: __("Loyalty Card Code"), reqd: 1, default: invoice[cardField] },
                { fieldname: "details", fieldtype: "HTML" },
            ],
        });
        const current = () => frm.doc === invoice && invoice.customer === customer && !invoice.docstatus
            && frappe.get_route()?.[0] === "point-of-sale";
        const setPrimary = (caption, icon, action) => {
            dialog.set_primary_action(caption, action);
            dialog.get_primary_btn().prepend(frappe.utils.icon(icon, "sm", "", "", "", true));
        };
        async function scan({ code }) {
            const button = dialog.get_primary_btn().prop("disabled", true);
            try {
                const data = await frappe.xcall(method, { code, pos_profile: invoice.pos_profile, customer }, "POST");
                if (!current() || !dialog.is_visible) {
                    dialog.hide();
                    return;
                }
                const balance = frappe.format(data.balance, { fieldtype: "Currency", options: "UAH" });
                const details = dialog.fields_dict.details.$wrapper.empty();
                $("<p>").text(data.customer_name).appendTo(details);
                $("<p>").text(__("Available Bonuses") + " · " + balance).appendTo(details);
                $("<p>").text(__("Loyalty Tier") + " · " + data.tier + " · " + data.rate + "%").appendTo(details);
                setPrimary(__("Apply Loyalty Card"), "check", async () => {
                    if (current() && dialog.get_value("code") === code) {
                        await frm.set_value(cardField, data.code);
                        dialog.hide();
                        frappe.show_alert({ message: __("Loyalty card attached to the sale."), indicator: "green" });
                    } else if (current()) {
                        const values = dialog.get_values();
                        if (values) await scan(values);
                    } else {
                        dialog.hide();
                    }
                });
            } finally {
                button.prop("disabled", false);
            }
        }
        setPrimary(__("Look Up Card"), "search", scan);
        if (invoice[cardField]) {
            dialog.set_secondary_action_label(__("Remove Loyalty Card"));
            dialog.set_secondary_action(async () => {
                if (current()) await frm.set_value(cardField, null);
                dialog.hide();
            });
            dialog.get_secondary_btn().prepend(frappe.utils.icon("x", "sm", "", "", "", true));
        }
        dialog.show();
        dialog.fields_dict.code.$input.trigger("focus").trigger("select");
    }

    function mount() {
        const pos = window.cur_pos;
        if (!pos?.settings?.custom_vector_loyalty_pilot || !pos.$components_wrapper?.[0]?.isConnected
            || pos.page.wrapper.find(".vector-pos-loyalty").length) return;
        frappe.vector_add_inner_button(pos.page, label(), "qr-code", () => openLookup(pos))
            .addClass("vector-pos-loyalty");
    }

    function watchRoute() {
        observer?.disconnect();
        if (frappe.get_route()?.[0] !== "point-of-sale") return;
        const container = document.getElementById("page-point-of-sale") || document.getElementById("body");
        if (!container) return;
        observer = new MutationObserver(mount);
        observer.observe(container, { childList: true, subtree: true });
        mount();
    }

    frappe.router.on("change", watchRoute);
    $(watchRoute);
})();
