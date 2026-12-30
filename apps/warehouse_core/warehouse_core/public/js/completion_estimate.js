// Recalculate scenarios locally. Reopening the dialog refreshes stock and operations.
(() => {
    if (frappe.vector_estimate_loaded) return;
    frappe.vector_estimate_loaded = true;

    const escape = value => frappe.utils.escape_html(String(value));
    const date = value => frappe.datetime.str_to_user(value);
    const number = value => value.toLocaleString(frappe.boot.lang, {maximumFractionDigits: 6});

    function materials(parts) {
        if (!parts.length) return escape(__("All required parts have been issued."));
        const labels = [__("Item"), __("Required Qty"), __("Available"), __("Shortage"), __("Ready by")];
        const qty = (value, uom) => frappe.vector_quantity_html(value, uom, number);
        return `<div class="table-responsive"><table class="table table-sm">
            <thead><tr>${labels.map(label => `<th scope="col">${escape(label)}</th>`).join("")}</tr></thead>
            <tbody>${parts.map(p => `<tr>
                <td>${escape(p.item)}<br><small class="text-muted">${escape(p.warehouse)}</small></td>
                <td>${qty(p.required, p.uom)}</td><td>${qty(p.available, p.uom)}</td>
                <td class="${p.shortage ? "text-warning" : ""}">${qty(p.shortage, p.uom)}</td>
                <td${p.shortage && !p.ready ? ' class="undated"' : ""}>${escape(!p.shortage ? __("In stock") : p.ready ? date(p.ready) : __("Date needed"))}</td>
            </tr>`).join("")}</tbody></table></div>`;
    }

    function show(data, sales) {
        const missing = data.parts.some(p => p.shortage && !p.ready);
        const holidays = new Set(data.holidays);
        const supplied = data.parts.reduce((last, p) => p.ready > last ? p.ready : last, data.today);
        const dialog = new frappe.ui.Dialog({
            title: sales ? __("Order readiness estimate") : __("Assembly time estimate"),
            size: "large",
            fields: [
                {fieldtype: "HTML", fieldname: "forecast"},
                {fieldtype: "Section Break"},
                {fieldtype: "Data", fieldname: "labor", label: __("Remaining person-hours"),
                    default: data.hours == null ? "" : String(data.hours),
                    description: data.hours == null ? __("Operation times are incomplete. Enter the total for the remaining work.")
                        : data.batches.length ? __("Based on remaining operations. Adjust for setup or machine time.")
                        : __("Include any time needed for packing.")},
                {fieldtype: "Column Break"},
                {fieldtype: "Data", fieldname: "people", label: __("Available workers"), default: "1"},
                {fieldtype: "Column Break"},
                {fieldtype: "Data", fieldname: "daily", label: __("Hours per worker per day"), default: "8"},
                {fieldtype: "Section Break"},
                {fieldtype: "Date", fieldname: "start", label: __("Team available from"), default: data.start},
                ...(missing ? [
                    {fieldtype: "Column Break"},
                    {fieldtype: "Date", fieldname: "arrival", label: __("Assumed date for all undated shortages")},
                ] : []),
                {fieldtype: "Section Break", label: __("Parts and stock")},
                {fieldtype: "HTML", fieldname: "parts"},
            ],
        });
        const f = dialog.fields_dict;
        const output = f.forecast.$wrapper.attr("aria-live", "polite");
        const note = holidays.size ? __("Monday to Friday, excluding company holidays.") : __("Monday to Friday.");
        const scope = sales && data.batches.length
            ? `<p>${escape(__("Includes remaining work on {0}.", [data.batches.join(", ")]))}</p>` : "";
        f.parts.$wrapper.html(`${scope}${materials(data.parts)}
            <small class="text-muted">${escape(note)} ${escape(__("Assumes the team can split the work and start when all parts are ready. Uses visible orders only. No stock or time is reserved."))}</small>`);

        function update() {
            const read = key => {
                const value = f[key].$input.val().trim().replace(",", ".");
                return /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
            };
            const labor = read("labor"), people = read("people"), daily = read("daily");
            const start = dialog.get_value("start"), arrival = missing && dialog.get_value("arrival");
            if (missing) f.parts.$wrapper.find(".undated").text(arrival && arrival >= data.today
                ? __("Assumed {0}", [date(arrival)]) : __("Date needed"));
            const warn = text => output.html(`<div class="text-warning">${escape(text)}</div>`);
            if (!Number.isSafeInteger(people) || people < 1 || !(daily > 0 && daily <= 24)) {
                return warn(__("Enter a whole number of workers above zero and up to 24 hours per person per day."));
            }
            if (!Number.isFinite(labor) || (labor === 0 && data.hours !== 0)) {
                return warn(__("Enter the remaining labor in person-hours."));
            }
            const hours = labor / people;
            const days = Math.ceil(Number((hours / daily).toPrecision(12)));
            if (days > 10000) return warn(__("Check the hours. The estimate exceeds 10,000 working days."));
            const duration = __("{0} h · Working days: {1}", [number(hours), number(days)]);
            if (!start || start < data.today || (arrival && arrival < data.today)) {
                return warn(__("Choose today or a later date for availability."));
            }
            if (missing && !arrival) {
                return warn(duration + " · " + __("Enter a date for missing parts to see the finish date."));
            }
            const first = [supplied, start, arrival || ""].sort().pop();
            const cursor = moment(first, "YYYY-MM-DD", true);
            if (!cursor.isValid()) return warn(__("Choose today or a later date for availability."));
            const working = () => cursor.isoWeekday() <= 5 && !holidays.has(cursor.format("YYYY-MM-DD"));
            if (days) while (!working()) cursor.add(1, "day");
            const begins = cursor.format("YYYY-MM-DD");
            for (let left = days - 1; left > 0;) {
                cursor.add(1, "day");
                if (working()) left--;
            }
            const finish = cursor.format("YYYY-MM-DD");
            const late = data.target && finish > data.target;
            const details = [__("Start: {0}", [date(begins)])];
            if (data.target) details.push(__("Target date: {0}", [date(data.target)]));
            if (late) details.push(__("Behind schedule"));
            const result = sales ? __("Ready to dispatch by {0}", [date(finish)]) : __("Assembly complete by {0}", [date(finish)]);
            output.html(`<strong class="${late ? "text-warning" : "text-success"}">${escape(result)}</strong>
                <div>${escape(duration)}</div>
                <small>${escape(details.join(" · "))}</small>`);
        }
        for (const key of ["labor", "people", "daily"]) {
            f[key].$input.attr("inputmode", key === "people" ? "numeric" : "decimal").on("input", update);
        }
        f.start.df.onchange = update;
        if (missing) f.arrival.df.onchange = update;
        dialog.show();
        update();
    }

    function refresh(frm) {
        const {doctype, name, docstatus, status} = frm.doc;
        if (frm.is_new() || docstatus === 2 || ["Closed", "Completed", "Stopped", "Cancelled", "On Hold"].includes(status)) return;
        frappe.vector_add_inner_button(frm, __("Estimate completion"), "timer", async () => {
            if (frm.is_dirty()) return frappe.msgprint(__("Save the order before estimating completion."));
            const {message} = await frappe.call({
                method: "warehouse_core.completion_estimate.get_inputs", type: "GET", args: {doctype, name}, freeze: true,
            });
            if (message.empty) return frappe.msgprint(__("There are no outstanding stock items to estimate."));
            show(message, doctype === "Sales Order");
        });
    }
    frappe.ui.form.on("Work Order", {refresh});
    frappe.ui.form.on("Sales Order", {refresh});
})();
