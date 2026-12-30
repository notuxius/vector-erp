// Live tutorials observe Desk. Only the user can change a document or confirm a transaction.
(() => {
    const visible = selector => $(selector).filter(":visible").first()[0];
    const modal = () => $(".modal.show:visible").last()[0];
    const page = selector => $(".page-container:visible").find(selector).filter(":visible").first()[0];
    const primary = () => modal() ? $(modal()).find(".modal-footer .btn-modal-primary:visible").first()[0] : page(".page-head .primary-action");
    const control = key => () => visible('.frappe-control[data-fieldname="' + key + '"]');
    const cell = key => () => page('.frappe-control[data-fieldname="items"] .grid-body .grid-static-col[data-fieldname="' + key + '"]');
    const button = (selector, label) => () => $(selector).filter(":visible").toArray()
        .find(el => el.innerText.trim() === label || el.getAttribute("aria-label") === label);
    const homeButton = label => button(".vs-actions button", label);
    const route = () => frappe.get_route() || [];
    const form = type => route()[0] === "Form" && route()[1] === type;
    const doc = () => window.cur_frm?.doc;
    const row = () => doc()?.items?.[0];
    const step = (text, target, ready, example, start) => ({text, target, ready, example, start});
    const field = (name, text, example, start) => step(text, control(name), el => {
        const value = modal() ? $(el).find("input, select").val() : doc()?.[name];
        return !!String(value ?? "").trim();
    }, example, start);
    const item = step(__("Choose the product in the first row. Check the code against the document."), cell("item_code"), () => !!row()?.item_code, "ITEM-001");
    const qty = step(__("Enter the actual quantity in this row. Repeat for the other products."), cell("qty"), () => row()?.qty > 0, "6");
    const draftAction = () => !modal() && route()[0] === "Form" && doc()?.docstatus === 0 ? primary() : null;
    const save = step(__("Check every row and save the draft. Resolve any validation errors before continuing."), draftAction,
        () => !modal() && route()[0] === "Form" && doc() && !doc().__islocal && !doc().__unsaved);
    const post = step(__("Submit only after review. Confirm in the dialog if authorized. Posting changes real records."), () => !doc()?.__islocal && !doc()?.__unsaved && draftAction() || null);
    const tab = (key, text) => step(text, () => page('.vb-tabs [data-view="' + key + '"]'), el => el?.ariaPressed === "true");
    const stock = ["Workspaces", "Stock"], buying = ["Workspaces", "Buying"];
    const formStart = type => () => form(type) && doc()?.doctype === type &&
        (doc().docstatus === 0 || (type === "Purchase Order" && doc().docstatus === 1));
    const flows = [];
    function add(id, name, icon, allowed, entry, steps) {
        if (allowed) flows.push({id, name, icon, entry, steps});
    }
    const can = type => frappe.model.can_create(type);
    const read = type => frappe.model.can_read(type);
    const posting = frappe.boot.vector_posting || {};
    const stockStaff = posting.warehouse && can("Stock Entry");
    const buyer = read("Purchase Order") && can("Purchase Order") && read("Stock Minimum") && read("Bin");
    const receipt = can("Purchase Receipt");
    const sales = can("Sales Order");
    const account = can("Payment Entry") && read("Payment Entry") && read("Purchase Order");
    const issue = ["production-issue"], requests = ["production-requests"];
    const list = type => ["List", type];
    const newDoc = (type, text) => step(text, () => route()[0] === "List" && route()[1] === type ? primary() : null, () => form(type));
    const transferHeading = () => page('[data-home-key="Stock Entry"] h3 a') ||
        visible('.body-sidebar a[href*="stock_entry_type=Material"]');
    add("find", __("Where are transfers?"), "search", read("Stock Entry") && posting.warehouse, stock, [
        step(__("Open Transfers on Stock → Home or in the sidebar. The heading opens the list. The plus sign creates a transfer."), transferHeading,
            () => route()[0] === "List" && route()[1] === "Stock Entry"),
        step(__("Check the Material Transfer filter and open a document by number. For parts requested by production, use Issue to production instead."), () => page(".filter-selector, .list-row-container")),
    ]);
    add("transfer", __("Transfer between warehouses"), "arrow-left-right", stockStaff, stock, [
        step(__("Select Transfer stock on Stock → Home. The type is set to Material Transfer."), homeButton(__("Transfer stock")),
            () => form("Stock Entry") && doc()?.stock_entry_type === "Material Transfer"),
        step(__("In the first row, choose the warehouse the goods leave."), cell("s_warehouse"), () => !!row()?.s_warehouse, "A", () => form("Stock Entry") && doc()?.docstatus === 0 && doc().stock_entry_type === "Material Transfer"),
        step(__("Choose a different destination warehouse in the same row."), cell("t_warehouse"), () => !!row()?.t_warehouse && row().s_warehouse !== row().t_warehouse, "B"),
        item, qty, save, post,
    ]);
    add("item", __("Create a product"), "package-plus", can("Item"), list("Item"), [
        step(__("Search by code or name first. If there is no match, click Add Item."), () => route()[1] === "Item" && !modal() ? primary() : null, () => !!control("item_code")() && (!!modal() || form("Item"))),
        field("item_code", __("Enter a unique product code from your catalogue."), "TRAIN-6204", formStart("Item")),
        field("item_name", __("Enter a descriptive name including the model or size."), __("Bearing 6204")),
        field("item_group", __("Choose the product group from the suggestions."), __("Spare parts")),
        field("stock_uom", __("Confirm the stock unit. Keep stock tracking enabled for physical goods."), __("Nos")),
        step(__("Check the code, name and unit, then save the product once."), () => modal() ? invoice("item_code")() && primary() : draftAction()),
    ]);
    add("sales", __("Create a sales order"), "shopping-cart", sales, list("Sales Order"), [
        newDoc("Sales Order", __("Click Add Sales Order to open a blank order.")),
        field("customer", __("Choose the customer. Verify the company before entering products."), "Demo", formStart("Sales Order")),
        field("delivery_date", __("Choose the promised delivery date from the calendar."), "31.12.2027"),
        item, qty,
        step(__("Check the unit price, currency and order total. Add any other rows."), cell("rate"), () => row()?.rate >= 0, "120"),
        save, post,
    ]);
    add("receipt", __("Receive goods against an order"), "package-check", receipt && read("Purchase Order"), buying, [
        tab("receipts", __("In Buying, open Expected receipts. Check the supplier, order and waybill.")),
        step(__("Choose Receive goods for the matching order. For a parcel, enter the quantities received and prepare the receipt."), () => modal() ? control("quantity_0")() : button(".vector-buying tbody button", __("Receive goods"))() || page(".vector-buying tbody a"), formStart("Purchase Receipt")),
        step(__("Check the product and receiving warehouse. Use the order or waybill to verify each line."), cell("warehouse"), () => !!row()?.warehouse, "B", formStart("Purchase Receipt")),
        step(__("Enter only the quantity accepted. A partial receipt leaves the rest outstanding. Record discrepancies on the order."), cell("qty"), () => row()?.qty > 0, "6"),
        save, post,
    ]);
    const invoice = key => () => modal()?.querySelector('.frappe-control[data-fieldname="' + key + '"]');
    const checked = () => page('.vector-buying tbody input:checked');
    const compare = () => checked()?.closest("td").querySelector("button");
    add("buyer", __("Purchasing manager · from demand to payment"), "shopping-cart", buyer, buying, [
        tab("needs", __("Open Replenishment in Buying. Ask warehouse staff to create any missing product.")),
        step(__("Choose any stock and availability below minimum. Filter by supplier category or country, for example Ukraine. Check incoming goods and drafts."), () => page(".vector-buying .vs-filters"), null, __("Ukraine")),
        step(__("Tick the products to order. Check the suggested quantities. If none are available, review your filters and minimums."), () => checked() || page(".vector-buying tbody input"), checked, "TRAIN-BUY-BEARING"),
        step(__("Compare suppliers for the selected item. Check contacts, prices and lead times, agree terms and obtain an invoice. Close the comparison."), () => invoice("vendors")() || compare()),
        step(__("Click Upload invoice, check for existing drafts and choose the supplier’s file."), homeButton(__("Upload invoice")), invoice("number")),
        field("supplier", __("Choose the supplier on the original invoice."), "Demo"),
        field("number", __("Enter the invoice number exactly as printed. Check the currency and payment details."), "INV-6204"),
        step(__("Check delivery and payment dates, quantities and prices against the invoice. Fill in missing values and save the draft with the invoice."), () => invoice("number")() ? primary() : null, formStart("Purchase Order")),
        step(__("Review the attached file. For receipt before payment, set deferred payment and the due date. Save changes and submit the order."), control("custom_supplier_bill"), () => form("Purchase Order") && doc()?.docstatus === 1, null, formStart("Purchase Order")),
        step(__("Select Send for payment once. Deferred orders enter the payment queue automatically on submission. Track progress in Buying → Order status."),
            () => doc()?.custom_deferred ? page(".vb-progress dl") : button(".vb-progress button", __("Send for payment"))(),
            () => form("Purchase Order") && (doc()?.custom_sent_to_accounts || (doc()?.docstatus === 1 && doc()?.custom_deferred))),
        step(__("Check payment, receipts and accounting here. With automatic status, full payment, receipt and resolution of discrepancies complete the order. Otherwise the stockkeeper completes it."), () => page(".vb-progress dl")),
    ]);
    add("payment", __("Accounting · record supplier payment"), "wallet", account, buying, [
        tab("payments", __("Open Payment queue. Match the invoice and order, check the due date, balance and duplicate warnings.")),
        step(__("After the bank transfer, choose Record payment for the correct order. For deferred payment, first post the supplier invoice after receipt."), button(".vector-buying tbody button", __("Record payment")), formStart("Payment Entry")),
        step(__("Check the bank account, paid amount, reference and date. Verify allocation to the order or posted invoice and attach proof of payment."), control("paid_amount"), () => doc()?.paid_amount > 0, "720", formStart("Payment Entry")),
        save, post,
    ]);
    add("dispatch", __("Pack and dispatch an order"), "truck", posting.warehouse && read("Packing Session") && can("Delivery Note"), stock, [
        step(__("Click Dispatch on Stock → Home to open the daily queue."), homeButton(__("Dispatch")), () => route()[1] === "Daily Dispatch List"),
        step(__("Check the date and warehouse. In the packing column, open the session for the correct order. Scroll right if necessary."), () => page("[data-packing-order]"), formStart("Packing Session"), "DISPATCH-SO-001", () => route()[1] === "Daily Dispatch List"),
        step(__("Scan each barcode or serial number. Check packed quantities and the remaining balance before preparing the delivery draft."), () => invoice("code")() || button(".page-head button", __("Scan Package Items"))() || page('[data-layout-table="packing"]'), () => !!doc()?.delivery_note || doc()?.status === "Ready to Dispatch", "6204001", formStart("Packing Session")),
        step(__("Prepare the delivery draft or open the existing delivery note. Check VAT with accounting."), () => button(".page-head button", doc()?.delivery_note ? __("Open Delivery Note") : __("Prepare Delivery Draft"))(), formStart("Delivery Note")),
        step(__("Check the quantities and payment terms. Wait for full prepayment if required. Enter the waybill unless this is customer pickup, then save."), () => control("custom_nova_poshta_ttn")() || control("items")(), null, "20400000000000", formStart("Delivery Note")),
        post,
    ]);
    const canRequest = posting.production && read("Work Order") && read("Material Request") &&
        can("Material Request") && frappe.model.can_submit("Material Request");
    const newRequest = step(__("In Manufacturing → Issue requests, check existing requests and select New issue request."),
        () => route()[0] === "production-requests" && !modal() ? primary() : null, () => visible(".vpr-modes"));
    const sendRequest = step(__("Send to warehouse submits the request immediately. Check the register for quantities requested, issued and still outstanding."),
        () => visible(".vpr-modes") && primary());
    add("request", __("Request parts for a work order"), "clipboard-list", canRequest, requests, [
        newRequest,
        step(__("Choose By work order and select an open order. For repairs, use the separate tutorial without a work order."),
            () => visible(".vpr-order select") || visible(".vpr-modes button"), () => visible(".vpr-order select")?.value, "WO-6204"),
        step(__("Check both warehouses. Enter the quantities needed now. Use zero to leave a part out."),
            () => visible(".modal .vp-request input"), null, "10"),
        sendRequest,
    ]);
    const manual = key => visible('.vpr-manual input[data-fieldname="' + key + '"]');
    const reason = () => visible(".vpr-purpose input");
    add("repair", __("Request parts without a work order"), "wrench", canRequest, requests, [
        newRequest,
        step(__("Select Without a work order for a repair or a one-off issue."),
            () => visible(".vpr-modes button:last-child"), reason),
        step(__("Describe what needs repairing so the stockkeeper can identify the request."),
            reason, el => el?.value.trim(), __("Machine repair")),
        step(__("Choose the warehouse that holds the parts."),
            () => manual("source"), el => el?.value.trim(), "A"),
        step(__("Choose a different warehouse to receive the parts."),
            () => manual("target"), el => el?.value.trim() && el.value !== manual("source")?.value, "B"),
        step(__("Select the first part by code or name."),
            () => manual("part"), el => el?.value.trim(), "TRAIN-ISSUE-6204"),
        step(__("Enter a positive quantity. Use Add part for other items. Check each item appears only once."),
            () => visible(".vpr-part input[inputmode=decimal]"), el => Number(el?.value.replace(",", ".")) > 0, "6"),
        sendRequest,
    ]);
    const lines = () => $(".page-container:visible .vp-request:visible input[inputmode=decimal]").toArray();
    const selectedPart = () => lines().find(el => {
        const raw = el.value.trim().replace(",", ".");
        return /^\d*\.?\d+$/.test(raw) && Number(raw) > 0 && Number(raw) <= Number(el.dataset.remaining);
    });
    add("issue", __("Warehouse · issue parts to production"), "package-check", stockStaff && frappe.model.can_submit("Stock Entry"), issue, [
        step(__("Find the request and check both warehouses. For missing parts, select Create purchase request and review the quantities before sending."), () => page(".vp-issues input[type=search]"), null, "TRAIN-ISSUE-6204"),
        step(__("Use Fill from available stock or enter quantities manually. Check the amounts before confirming. Issuing 6 of 10 leaves 4."), () => selectedPart() || lines()[0], selectedPart, "6"),
        step(__("Click Issue parts on that request. Check the quantities in the confirmation window."), () => selectedPart()?.closest(".vp-request").querySelector("footer button:last-child"), invoice("parts")),
        step(__("Confirm only when handing over the parts. This moves real stock. Completed requests leave the queue."), () => invoice("parts")() && primary()),
    ]);
    const title = __("Interactive tutorials");
    const here = __("Guide me on this page");
    const practice = __("Practice with examples");
    const live = __("Guide me in the ERP");
    const pause = __("Pause tutorial");
    const exit = __("Exit tutorial");
    const next = __("Далі");
    const done = __("Finish tutorial");
    const key = "vector.tutorial." + frappe.session.user;
    const current = flow => flow.steps.findIndex(s => s.start?.());
    const atEntry = flow => flow.entry.every((name, i) => route()[i] === name);
    const relevant = () => flows.filter(flow => atEntry(flow) || current(flow) >= 0 ||
        (route()[1] === "Selling" && flow.id === "sales") ||
        (route()[1] === "Manufacturing" && ["request", "repair"].includes(flow.id)) ||
        (route()[1] === "Stock" && ["issue", "receipt", "item"].includes(flow.id)));
    const action = (root, label, icon, onclick, variant = "ghost") =>
        frappe.ui.button({label, icon, onclick, variant}).appendTo(root);
    const iconAction = (root, label, icon, onclick) => {
        const btn = frappe.ui.button({icon, onclick, variant: "ghost", attrs: {"aria-label": label}}).appendTo(root);
        frappe.vector_tooltip(btn[0], label);
    };
    // Each task starts on the corresponding illustrated page. Long workflows
    // switch references at the step where the document or responsibility changes.
    const guidePages = {
        find: [64], transfer: [64, 67], item: [57], sales: [68],
        receipt: [50, 50, 50, 52, 50], buyer: [47, 47, 47, 47, 48, 48, 48, 48, 54, 54, 51],
        payment: [49], dispatch: [69, 69, 69, 69, 56], request: [61, 62],
        repair: [66], issue: [59, 60],
    };
    function guideLink(flow, index, root) {
        const pages = guidePages[flow.id];
        const number = pages[Math.min(index, pages.length - 1)];
        const label = __("Open the guide on page {0} in a new tab", [number]);
        const link = $('<a class="vt-guide" target="_blank" rel="noopener">')
            .attr({"aria-label": label, href: frappe.vector_tutorials.guide + "#page=" + number})
            .append(frappe.utils.icon("book-open", "sm"), document.createTextNode("PDF · " + number)).appendTo(root);
        frappe.vector_tooltip(link[0], label);
    }
    function status(flow, index, root) {
        const row = $('<div class="vt-status">').appendTo(root);
        $("<strong>").text(__("Tutorial step {0} of {1}", [index + 1, flow.steps.length])).appendTo(row);
        guideLink(flow, index, row);
        $('<div class="vt-track" aria-hidden="true">').append($("<div>").css("width", (index + 1) * 100 / flow.steps.length + "%")).appendTo(root);
    }
    let stop;
    function show(local = false) {
        stop?.(true);
        if (frappe.is_mobile()) frappe.app.sidebar.close();
        const dialog = new frappe.ui.Dialog({title: local ? here : title, fields: [{fieldtype: "HTML", fieldname: "tutorials"}]});
        const root = dialog.fields_dict.tutorials.$wrapper.addClass("vt-list");
        const choices = local ? relevant() : flows;
        const [id, index] = (sessionStorage.getItem(key) || "").split("/");
        const saved = choices.find(flow => flow.id === id && flow.steps[index]);
        const resume = saved && action(root, __("Resume tutorial") + " · " + saved.name,
            "play", () => { dialog.hide(); run(saved, Number(index)); }, "subtle");
        const mode = $('<div class="vt-mode">').appendTo(root);
        const hint = $("<p>").appendTo(root);
        const list = $('<div class="vt-choices">').appendTo(root);
        const select = simulate => {
            resume?.toggle(!simulate);
            mode.children().each((i, el) => el.setAttribute("aria-pressed", String(!!i === simulate)));
            hint.text(simulate
                ? __("Rehearse with sample values here. Nothing is sent or saved.")
                : __("Follow the highlights on real pages. You control all edits and confirmations."));
            list.empty();
            if (!choices.length) $("<p>").text(__("No tutorials are available for your permissions here.")).appendTo(list);
            for (const flow of choices) {
                const module = {item: "Stock", sales: "Selling", receipt: "Buying", buyer: "Buying", payment: "Buying", request: "Manufacturing", repair: "Manufacturing"}[flow.id] || "Stock";
                const disabled = !simulate && current(flow) < 0 && !atEntry(flow)
                    && frappe.boot.vector_modules?.find(m => m.key === module && !m.enabled);
                const btn = action(list, flow.name, flow.icon, () => {
                    if (simulate) return rehearse(flow, root, dialog);
                    if (disabled) return frappe.msgprint(__("Enable this module in My Settings → Modules first.") + " " + frappe.utils.escape_html(disabled.caption));
                    dialog.hide();
                    const offset = current(flow);
                    if (offset < 0 && !atEntry(flow)) frappe.set_route(...flow.entry);
                    run(flow, Math.max(0, offset));
                });
                btn.attr("data-tutorial", flow.id).append(frappe.utils.icon("chevron-right", "sm"));
            }
        };
        action(mode, live, "mouse-pointer-click", () => select(false));
        action(mode, practice, "graduation-cap", () => select(true));
        select(false);
        dialog.show();
    }

    // Practice stays inside a dialog and never mounts a document or invokes a business API.
    function rehearse(flow, root, dialog) {
        dialog.set_title(practice);
        let index = 0;
        function render() {
            const {text, example} = flow.steps[index];
            root.empty();
            $("<strong>").text(flow.name).appendTo(root);
            status(flow, index, root);
            const partial = flow.id === "issue" && index === 1;
            $("<p>").text(partial ? __("The request is for 10 parts. Try issuing 6, then change the quantity to see how many remain.") : text).appendTo(root);
            let input;
            if (example) {
                const label = $("<label>").text(partial ? __("Issue now") : __("Type the example") + " · " + example).appendTo(root);
                input = $('<input class="form-control" autocomplete="off">').appendTo(label);
                input.trigger("focus");
            }
            const feedback = input && $('<div class="vt-feedback" role="status">').appendTo(root);
            const nav = $('<div class="vt-nav">').appendTo(root);
            action(nav, __("Back"), "arrow-left", () => { index--; render(); }).prop("disabled", !index);
            const last = index === flow.steps.length - 1;
            const advance = action(nav, last ? done : next, last ? "check" : "arrow-right", () => {
                if (last) dialog.hide();
                else { index++; render(); }
            }, "solid");
            if (input) {
                advance.prop("disabled", true);
                input.on("input", () => {
                    const value = input.val().trim();
                    const ok = partial ? /^(?:[1-9]|10)$/.test(value) : value === example;
                    advance.prop("disabled", !ok);
                    input.attr("aria-invalid", String(!!value && !ok));
                    if (!value) feedback.empty();
                    else if (partial) feedback.text(ok
                        ? __("Issued {0} of 10. Remaining quantity is {1}.", [value, 10 - Number(value)])
                        : __("Enter a whole number from 1 to 10."));
                    else feedback.text(ok ? __("Correct. You can continue.")
                        : __("Check the example above the field."));
                });
            }
        }
        render();
    }

    function run(flow, index) {
        stop?.();
        const shade = $('<div class="vt-spot" aria-hidden="true">').appendTo(document.body);
        const card = $('<aside class="vt-card" role="region" tabindex="-1">').attr("aria-label", title).appendTo(document.body);
        const bar = $('<div class="vt-bar">').appendTo(card);
        $("<strong>").text(flow.name).appendTo(bar);
        iconAction(bar, pause, "pause", () => {
            clearInterval(timer);
            clear();
            card.addClass("vt-paused").removeClass("vt-top vt-left").empty().appendTo(document.body);
            action(card, __("Resume tutorial"), "play", () => run(flow, index));
            iconAction(card, exit, "x", () => stop());
        });
        iconAction(bar, exit, "x", () => stop());
        const info = $('<div aria-live="polite">').appendTo(card);
        const progress = $("<div>").appendTo(info);
        const body = $("<p>").appendTo(info);
        const note = $('<div class="vt-note">').appendTo(card);
        const nav = $('<div class="vt-nav">').appendTo(card);
        let active, target, timer, advance, initial, since, last, auto;
        function clear() {
            shade.hide();
            target?.classList.remove("vt-focus");
            target = null;
        }
        stop = keep => {
            clearInterval(timer);
            clear();
            shade.remove();
            card.remove();
            if (!keep) sessionStorage.removeItem(key);
            stop = null;
        };
        function move(delta) {
            clear();
            index += delta;
            active = flow.steps[index];
            last = index === flow.steps.length - 1;
            sessionStorage.setItem(key, flow.id + "/" + index);
            since = Date.now();
            initial = undefined;
            auto = delta >= 0;
            status(flow, index, progress.empty());
            body.text(active.text);
            note.empty();
            nav.empty();
            action(nav, __("Back"), "arrow-left", () => move(-1)).prop("disabled", index === 0);
            if (!last) action(nav, __("Skip"), "skip-forward", () => move(1));
            advance = action(nav, last ? done : next, last ? "check" : "arrow-right", () => last ? stop() : move(1), "solid");
            update();
        }
        function update() {
            const inScope = atEntry(flow) || current(flow) >= 0 ||
                (flow.id === "find" && route()[1] === "Stock Entry");
            const el = inScope ? active.target() : null;
            if (el !== target) {
                clear();
                target = el;
                if (el) {
                    el.classList.add("vt-focus");
                    el.scrollIntoView({block: "center", inline: "nearest", behavior: "instant"});
                }
            }
            const ready = !active.ready || (inScope && !!active.ready(el));
            advance.prop("disabled", !ready);
            if (initial === undefined && (el || ready)) initial = ready;
            if (el && !ready) initial = false;
            // Let users confirm prefilled values and finish typing before moving focus.
            if (active.ready && auto && !last && initial === false && ready &&
                !(target?.contains(document.activeElement) && document.activeElement.matches('input:not([type="checkbox"]),textarea')) && Date.now() - since > 350) return move(1);
            const missing = !el && Date.now() - since > 1800 && !last;
            const hint = missing ? __("Check the page, filters and permissions. If the control is hidden, restore it or skip this step.")
                : active.example ? __("Example") + " · " + active.example : "";
            if (note.text() !== hint) note.text(hint);
            const parent = modal() || document.body;
            if (card[0].parentNode !== parent) $(parent).append(shade, card);
            const box = el?.getBoundingClientRect();
            // An open, pointer-transparent spotlight keeps table editors and links usable.
            if (box && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth) {
                shade.css({display: "block", top: box.top - 6, left: box.left - 6,
                    width: box.width + 12, height: box.height + 12});
            } else shade.hide();
            const height = card[0].offsetHeight;
            const top = box && box.bottom + height + 26 > innerHeight && box.top > height + 20;
            card.toggleClass("vt-top", !!top);
            card.toggleClass("vt-left", !!box && !top && box.right > innerWidth - card.outerWidth() - 22 &&
                box.bottom > innerHeight - height - 26 && box.left > card.outerWidth() + 22);
        }
        move(0);
        timer = setInterval(update, 220);
    }
    frappe.vector_tutorials = {
        show, title, here, available: () => relevant().length > 0,
        guide: "/api/method/warehouse_core.workspace_guide.open_guide?_lang=" + encodeURIComponent(frappe.boot.lang || "en"),
    };
})();
