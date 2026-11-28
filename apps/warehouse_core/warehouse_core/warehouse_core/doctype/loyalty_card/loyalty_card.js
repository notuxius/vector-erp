frappe.ui.form.on("Loyalty Card", {
    refresh(frm) {
        if (frm.is_new()) return;
        frappe.vector_add_inner_button(frm, __("Preview Loyalty Card"), "qr-code", async () => {
            const data = await frappe.xcall("warehouse_core.loyalty.preview", { card: frm.doc.name }, "POST");
            const dialog = new frappe.ui.Dialog({ title: __("Preview Loyalty Card"),
                fields: [{ fieldname: "preview", fieldtype: "HTML" }],
            });
            const panel = $("<div>", { class: "text-center" }).appendTo(dialog.fields_dict.preview.$wrapper);
            $("<p>", { class: "text-muted" }).text(data.program).appendTo(panel);
            $("<h2>").text(data.customer_name).appendTo(panel);
            const size = data.qr.length * 5;
            const canvas = $("<canvas>", {
                width: size, height: size, class: "mw-100 h-auto", role: "img", "aria-label": __("Loyalty Card Code"),
            }).appendTo(panel)[0];
            const context = canvas.getContext("2d");
            context.fillStyle = "#fff";
            context.fillRect(0, 0, size, size);
            context.fillStyle = "#000";
            data.qr.forEach((row, y) => [...row].forEach((cell, x) => {
                if (cell === "1") context.fillRect(x * 5, y * 5, 5, 5);
            }));
            $("<p>", { class: "text-monospace" }).text(data.code).appendTo(panel);
            const balance = frappe.format(data.balance, { fieldtype: "Currency", options: "UAH" });
            $("<p>").text(__("Available Bonuses") + " · " + balance).appendTo(panel);
            $("<p>").text(__("Loyalty Tier") + " · " + data.tier + " · " + data.rate + "%").appendTo(panel);
            dialog.show();
        });
    },
});
