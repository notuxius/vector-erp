// Use Desk's print views for records and reports. Other pages print their current contents.
(() => {
    // Report previews and their printouts use a separate document from Desk.
    frappe.boot.print_css += `
        .print-format .print-grid { border-collapse: collapse; }
        .print-format .print-grid, .print-format .print-grid th, .print-format .print-grid td {
            border-color: #aeb9c3;
        }
        .print-format .print-grid th {
            color: #334155;
            font-weight: 600;
        }
        /* Numeric headers have a utility class and numeric values have inline alignment. */
        .print-format .print-grid th, .print-format .print-grid td, .print-format .print-grid td > span > div {
            text-align: start !important;
        }`;

    const formats = {
        "Sales Order": "Vector Payment Request",
        "Sales Invoice": "Vector Sales Invoice",
        "Delivery Note": "Vector Delivery Note",
    };

    function printFormat(frm) {
        const format = formats[frm?.doctype];
        if (format && frm.doc && !(frm.doctype === "Sales Invoice" && frm.doc.is_return)
            && frappe.meta.get_print_formats(frm.doctype).includes(format)) return format;
    }

    function printDocument(frm) {
        if (frm.is_dirty()) return frappe.msgprint(__("Save the document."));
        const format = printFormat(frm);
        if (!format) return frm.print_doc();
        const params = new URLSearchParams({
            doctype: frm.doctype, name: frm.doc.name, format, _lang: frm.doc.language || frappe.boot.lang,
        });
        if (!window.open("/printview?" + params)) frappe.msgprint(__("Please enable pop-ups in your browser"));
    }

    // Virtual lists only mount a few rows. Reuse the list formatter for every loaded record.
    function listTable(list) {
        const table = $("<table><thead><tr></tr></thead><tbody></tbody></table>");
        const columns = [];
        list.$result.find(".list-header-subject .list-row-col[data-fieldname]").each((i, header) => {
            if (header.matches(".hide, [data-vector-layout-hidden]")) return;
            columns.push(list.columns[header.dataset.vectorColumnIndex ?? i]);
            $("<th>").text(header.textContent.trim()).appendTo(table.find("thead tr"));
        });
        const cell = document.createElement("template");
        for (const doc of list.data) {
            const line = $("<tr>").appendTo(table.find("tbody"));
            for (const column of columns) {
                cell.innerHTML = list.get_column_html(column, doc);
                const percent = cell.content.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow");
                $("<td>").text(percent == null ? cell.content.textContent.trim() : percent + "%").appendTo(line);
            }
        }
        return table;
    }

    function clearSheet() {
        $(".vector-print-sheet").remove();
    }
    window.addEventListener("afterprint", clearSheet);

    function printPage(page, lookup, list) {
        clearSheet();
        const sheet = $('<section class="vector-print-sheet">');
        const details = [__("Printed on {0}", [new Date().toLocaleString(document.documentElement.lang)])];
        let table;
        if (lookup.length) {
            const query = lookup.find("input[type=search]").val().trim();
            if (query) details.push(query);
            lookup.find("select option:selected").each((_, option) => details.push(option.text));
            table = lookup.find(".vs-results table").clone();
            table.find("[data-vector-layout-hidden], button, input[type=checkbox]").remove();
            table.find("a").removeAttr("href");
        } else if (list) {
            table = listTable(list);
        }
        if (table) details.push(__("Records shown: {0}", [table.find("tbody tr").length]));
        $("<h1>").text(lookup.find("h2").text() || page.wrapper.find(".desktop-navbar-title").text() || page.title)
            .appendTo(sheet);
        $("<p>").text(details.join(" · ")).appendTo(sheet);
        if (table) sheet.append(table);
        sheet.prependTo(page.wrapper);
        window.print();
    }

    function action(page) {
        if (frappe.get_current_page() !== page) return;
        const [view, name, mode] = frappe.get_route();
        if (view === "Form") {
            const frm = page.wrapper[0].frm;
            if (frm?.doc && frm.perm?.[0] && !frm.is_new() && frappe.model.can_print_doc(frm)) {
                return () => printDocument(frm);
            }
            return;
        }
        if (view === "query-report") {
            const report = frappe.query_report;
            if (report?.report_name === name && report.data?.length && frappe.model.can_print(report.report_doc?.ref_doctype)) {
                return () => report.open_print_view();
            }
            return;
        }
        if (["List", "Tree"].includes(view) && !frappe.model.can_print(name)) return;
        if (view === "List" && mode === "Report") {
            const report = window.cur_list;
            if (report?.page !== page || !report.data?.length) return;
            return report.menu_items?.find(item => item.label === __("Print"))?.action;
        }
        const lookup = page.main.find(".vector-lookup:not([hidden], [data-vector-layout-hidden])");
        if (lookup.length && (!frappe.model.can_print(lookup.hasClass("vector-stock") ? "Stock Ledger Entry" :
            lookup.hasClass("vector-buying") ? lookup.attr("data-print-doctype") : "Sales Order")
            || !lookup.find('.vs-results[aria-busy="false"] tbody tr').length)) return;
        if (view === "List" && mode === "List") {
            const list = window.cur_list;
            if (list?.page !== page || !list.data?.length) return;
            return () => printPage(page, lookup, list);
        }
        return () => printPage(page, lookup);
    }

    frappe.vector_print_button = page => {
        const label = __("Print");
        // Keep the native print handlers and keyboard shortcuts on both previews.
        if (["print", "report-print"].includes(page.wrapper.attr("data-page-route"))) {
            page.btn_primary.addClass("vector-preview-print").attr("aria-label", label);
            frappe.vector_tooltip(page.btn_primary[0], label);
            return $();
        }
        const button = frappe.ui.button({
            icon: "printer", css_class: "vector-print-button", attrs: {"aria-label": label},
        });
        // All apps rebuilds its navbar with jQuery.empty(), which removes jQuery handlers.
        button[0].addEventListener("click", () => action(page)?.());
        frappe.vector_tooltip(button[0], label);
        page.vector_print_format = () => printFormat(page.wrapper[0].frm);
        page.vector_print = button;
        return button;
    };

    function refresh() {
        const page = frappe.get_current_page();
        page?.vector_print?.prop("disabled", !action(page));
    }
    // Lists, filters and reports can replace their results without changing the route.
    const observer = new MutationObserver(refresh);
    $(document).on("form-refresh.vectorPrint", refresh).on("page-change.vectorPrint", () => {
        clearSheet();
        observer.disconnect();
        const page = frappe.get_current_page();
        if (page?.main?.length && ["Workspaces", "List", "query-report"].includes(frappe.get_route()[0])) {
            observer.observe(page.main[0], {childList: true, subtree: true, attributeFilter: ["aria-busy", "hidden"]});
        }
        refresh();
    });
})();
