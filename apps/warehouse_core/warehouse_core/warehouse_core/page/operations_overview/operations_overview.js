frappe.pages["operations-overview"].on_page_load = function (wrapper) {
    const page = frappe.ui.make_app_page({ parent: wrapper, title: __("Dashboard"), single_column: true });
    const $root = $('<div class="vector-overview">').appendTo(page.main);
    const escape = value => frappe.utils.escape_html(String(value ?? ""));
    const icon = name => frappe.utils.icon(name, "sm", "", "", "mr-1", true);
    let requestId = 0;
    let selectedMonths = 6;
    let overviewData;
    let loadingOverview = false;
    let chartInstances = [];
    $(wrapper).addClass("vector-overview-page");
    const periodLabel = months => months === 3 ? __("3 місяці") : __("{0} місяців", [months]);
    const periodMenu = new frappe.ui.Dropdown({
        button: { label: __("Період графіків"), icon: "calendar", css_class: "vo-period-button" },
        align: "end",
        options: () => [{ group: __("Період графіків"), options: [3, 6, 12].map(months => ({
            label: periodLabel(months), selected: selectedMonths === months,
            icon_right: selectedMonths === months ? "check" : undefined,
            css_class: "vo-period-choice",
            onclick: () => {
                if (selectedMonths === months) return;
                selectedMonths = months;
                updatePeriodButton();
                refresh(true);
            },
        })) }],
        on_open() {
            document.querySelectorAll(".es-menu .vo-period-choice").forEach(row => {
                row.setAttribute("role", "menuitemradio");
                row.setAttribute("aria-checked", String(row.getAttribute("data-state") === "checked"));
            });
        },
    });
    periodMenu.$trigger.insertAfter(page.vector_appearance.$trigger);
    function updatePeriodButton() {
        periodMenu.$trigger.find(".es-button__label").html(
            `<span class="vo-period-caption">${frappe.utils.escape_html(__("Період графіків:"))} </span>${selectedMonths} ${frappe.utils.escape_html(__("міс."))}`);
        periodMenu.$trigger.attr("aria-label", __("Період графіків: {0}", [periodLabel(selectedMonths)]));
    }
    updatePeriodButton();
    const chartKeys = { sales: "sales", accounting: "payments", purchasing: "purchases", stock: "stock" };
    const destroyCharts = () => { chartInstances.forEach(chart => chart.destroy()); chartInstances = []; };
    const locale = frappe.boot.lang.replaceAll("_", "-");
    const money = (value, currency) => new Intl.NumberFormat(locale, {
        style: "currency", currency, maximumFractionDigits: 2,
    }).format(value);
    const chartLabels = chart => chart.labels.map(value => {
        if (chart.key === "stock") return __(value, null, "Warehouse");
        const [year, month] = value.split("-").map(Number);
        return new Intl.DateTimeFormat(locale, { month: "short", year: "2-digit" }).format(new Date(year, month - 1, 1));
    });
    function chartMarkup(chart, currency) {
        if (!chart) return "";
        const labels = chartLabels(chart);
        return `<figure class="vo-chart" data-chart="${escape(chart.key)}">
            <figcaption><strong>${escape(chart.title)}</strong><span>${escape(currency)}</span></figcaption>
            <p class="vo-chart-description">${escape(chart.description)}</p>
            ${chart.has_data ? `<div class="vo-chart-canvas" role="img" aria-label="${escape(__("{0}. {1}. Точні значення — у таблиці нижче.", [chart.title, currency]))}"></div>`
                : `<div class="vo-chart-empty" role="status">${chart.key === "stock" ? __("Немає запасів із ненульовою вартістю.") : __("За цей період немає проведених документів.")}</div>`}
            <div class="vo-chart-totals">${chart.datasets.map((dataset, i) => `<span><i style="background:${escape(chart.colors[i])}" aria-hidden="true"></i>${escape(dataset.name)}: <b>${escape(money(dataset.values.reduce((sum, value) => sum + value, 0), currency))}</b></span>`).join("")}</div>
            <details class="vo-chart-data vector-disclosure"><summary>${frappe.utils.escape_html(__("Дані графіка"))}</summary><div class="vo-chart-table"><table data-layout-table="${escape(chart.key)}">
                <thead><tr><th scope="col">${chart.key === "stock" ? __("Склад") : __("Місяць")}</th>${chart.datasets.map(dataset => `<th scope="col">${escape(dataset.name)} (${escape(currency)})</th>`).join("")}</tr></thead>
                <tbody>${labels.map((label, index) => `<tr><th scope="row">${escape(label)}</th>${chart.datasets.map(dataset => `<td>${escape(money(dataset.values[index], currency))}</td>`).join("")}</tr>`).join("")}</tbody>
            </table></div></details></figure>`;
    }
    const listUrl = (doctype, filters = {}) => {
        const query = new URLSearchParams(Object.entries(filters).map(([key, value]) =>
            [key, Array.isArray(value) ? JSON.stringify(value) : value]));
        return `/desk/${frappe.router.slug(doctype)}?${query}`;
    };
    function render(data) {
        const view = frappe.vector_overview_navigation.capture();
        destroyCharts();
        const chartData = data.chart_data;
        const charts = chartData?.charts || [];
        const sections = data.sections.filter(section => data.cards.some(card => card.section === section.key)
            || charts.some(chart => chart.key === chartKeys[section.key]));
        const showSupport = Boolean(data.support_counts);
        $root.html(`
            ${data.tables.length || showSupport ? `<section id="vo-attention" tabindex="-1" aria-labelledby="vo-attention-heading">
                <h3 class="vo-section-heading" id="vo-attention-heading">${frappe.utils.escape_html(__("Потребує уваги"))}</h3>
                <p class="vo-status">${escape(!data.tables.length ? __("Звернення в підтримку") : showSupport
                    ? __("Прострочені замовлення та невирішені звернення в підтримку. У списках замовлень — до 6 найдавніших записів.")
                    : __("Прострочені замовлення. У списках замовлень — до 6 найдавніших записів."))}</p>
                <div class="vo-tables">
                ${data.tables.map(table => `<article class="vo-panel">
                    <div class="vo-panel-heading"><h3>${escape(table.label)}</h3>
                    <a href="${escape(listUrl(table.doctype, table.filters))}">${frappe.utils.escape_html(__("Усі записи →"))}</a></div>
                    ${table.rows.length ? `<div class="vo-records">${table.rows.map(row => {
                        const dateValue = row.delivery_date || row.schedule_date;
                        return `<a class="vo-record" href="/desk/${frappe.router.slug(table.doctype)}/${encodeURIComponent(row.name)}">
                            <div><strong>${escape(row.customer_name || row.supplier_name)}</strong>
                            <span>${escape(row.name)}</span></div>
                            <time>${dateValue ? escape(frappe.datetime.str_to_user(dateValue.split(" ")[0])) : __("Без дати")}</time>
                        </a>`;
                    }).join("")}</div>` : `<div class="vo-empty"><span class="vo-empty-icon" aria-hidden="true">✓</span>
                        ${table.doctype === "Sales Order" ? __("Прострочених відвантажень немає") : __("Прострочених надходжень немає")}</div>`}
                </article>`).join("")}
                ${showSupport ? `<article class="vo-panel" id="vo-support">
                    <div class="vo-panel-heading"><h3>${frappe.utils.escape_html(__("Звернення в підтримку"))}</h3>
                        <a href="/desk/support-tickets">${icon("list")}${frappe.utils.escape_html(__("Усі звернення"))}</a></div>
                    <div class="vo-metrics" aria-label="${frappe.utils.escape_html(__("Звернення за статусом"))}">
                        ${[["Open", __("Нові"), "circle-dot"], ["In Progress", __("У роботі"), "clock"]].map(([status, label, glyph]) =>
                            `<a class="vo-metric" href="/desk/support-tickets?status=${encodeURIComponent(status)}">
                                <span class="vo-metric-label"><span>${icon(glyph)}${label}</span> <span aria-hidden="true">↗</span></span>
                                <strong data-support-status="${status}">${escape(data.support_counts[status])}</strong></a>`).join("")}
                    </div>
                    <p class="vo-support-caption">${frappe.utils.escape_html(__("До 6 найновіших невирішених звернень усіх користувачів"))}</p>
                    ${data.support_tickets.length ? `<div class="vo-records">${data.support_tickets.map(ticket =>
                        `<a class="vo-record" href="/desk/support-tickets?ticket=${encodeURIComponent(ticket.name)}">
                            <div><strong>${escape((ticket.message || ticket.category).slice(0, 180))}</strong>
                                <span>${icon("file-text")}${escape(ticket.name)} · ${escape(frappe.datetime.str_to_user(ticket.creation))}</span></div>
                            <span class="indicator-pill ${ticket.status === "Open" ? "orange" : "blue"}">${ticket.status === "Open" ? __("Нове") : __("У роботі")}</span>
                        </a>`).join("")}</div>` : `<div class="vo-empty">${frappe.utils.escape_html(__("Невирішених звернень немає"))}</div>`}
                </article>` : ""}
                </div>
            </section>` : ""}
            <div class="vo-status" role="status">${frappe.utils.escape_html(__("Оновлено:"))} ${escape(frappe.datetime.str_to_user(data.updated_at))} ${frappe.utils.escape_html(__("· Дані в межах вашого доступу"))}</div>
            ${chartData ? `<p class="vo-chart-range">${frappe.utils.escape_html(__("Графіки:"))} ${escape(frappe.datetime.str_to_user(chartData.start))} — ${escape(frappe.datetime.str_to_user(chartData.end))}${frappe.utils.escape_html(__(". Запаси — поточний стан."))}</p>` : ""}
            ${data.chartError ? `<p class="vo-chart-notice" role="status">${frappe.utils.escape_html(__("Не вдалося завантажити графіки. Спробуйте оновити дані."))}</p>`
                : chartData?.message ? `<p class="vo-chart-notice" role="status">${escape(chartData.message)}</p>`
                : !chartData ? `<p class="vo-chart-notice" role="status">${frappe.utils.escape_html(__("Завантаження графіків…"))}</p>` : ""}
            <section class="vo-domains" aria-label="${frappe.utils.escape_html(__("Огляд напрямів"))}">
                ${sections.map(section => `<article class="vo-panel vo-domain vo-${escape(section.color)}" data-section="${escape(section.key)}" id="vo-${escape(section.key)}" tabindex="-1" aria-label="${escape(section.label)}">
                    <div class="vo-panel-heading"><h3>${escape(section.label)}</h3>
                        <a href="/desk/${escape(section.workspace)}">${frappe.utils.escape_html(__("Відкрити розділ →"))}</a></div>
                    <div class="vo-metrics" aria-label="${escape(section.label)}">
                ${data.cards.filter(card => card.section === section.key).map(card => `<a class="vo-metric" href="${escape(listUrl(card.doctype, card.filters))}">
                    <span class="vo-metric-label">${escape(card.label)} <span aria-hidden="true">↗</span></span>
                    <strong>${escape(Number(card.value).toLocaleString(locale))}</strong>
                    <span class="vo-description">${escape(card.description)}</span>
                </a>`).join("")}</div>${chartMarkup(charts.find(chart => chart.key === chartKeys[section.key]), chartData?.currency)}</article>`).join("")}
            </section>
            ${!data.cards.length ? `<p class="vo-empty">${frappe.utils.escape_html(__("Для вашої ролі немає доступних операційних показників."))}</p>` : ""}
            ${data.links.length ? `<section class="vo-panel vo-shortcuts" id="vo-shortcuts" tabindex="-1" aria-label="${frappe.utils.escape_html(__("Швидкий доступ"))}"><div class="vo-panel-heading"><h3>${frappe.utils.escape_html(__("Швидкий доступ"))}</h3></div>
                <div class="vo-links">${data.links.map(link => {
                    const href = link.kind === "DocType" ? listUrl(link.target)
                        : `/desk/query-report/${encodeURIComponent(link.target)}`;
                    return `<a href="${escape(href)}"><strong>${escape(link.label)} <span aria-hidden="true">↗</span></strong>
                        <span>${escape(link.description)}</span></a>`;
                }).join("")}</div>
            </section>` : ""}`);
        for (const chart of charts) {
            const host = $root.find(`[data-chart="${chart.key}"] .vo-chart-canvas`)[0];
            if (!host) continue;
            const labels = chartLabels(chart);
            // Frappe Charts writes SVG labels as HTML; escape names from business records.
            const displayLabels = labels.map(label => escape(label.length > 22 ? label.slice(0, 20) + "…" : label));
            chartInstances.push(frappe.utils.make_chart(host, {
                type: chart.type, height: 240, animate: false, disableEntryAnimation: true, colors: chart.colors,
                data: { labels: displayLabels, datasets: chart.datasets },
                barOptions: { spaceRatio: 0.35 },
                axisOptions: { xIsSeries: chart.key !== "stock", shortenYAxisNumbers: 1 },
                tooltipOptions: {
                    formatTooltipX: label => escape(labels[displayLabels.indexOf(label)] || label),
                    formatTooltipY: value => escape(money(value, chartData.currency)),
                },
            }));
        }
        frappe.vector_overview_navigation.mount($root[0], {...data, sections}, view);
    }
    async function refresh(chartsOnly = false) {
        if (chartsOnly && (loadingOverview || !overviewData)) return;
        const current = ++requestId;
        loadingOverview = !chartsOnly;
        let waitingForCards = !chartsOnly;
        let updatePeriod = false;
        $root.attr("aria-busy", "true");
        if (!$root.children().length) $root.html(`<p class="vo-empty" role="status">${frappe.utils.escape_html(__("Завантаження огляду…"))}</p>`);
        else if (!chartsOnly) $root.find('.vo-status[role="status"]').text(__("Оновлення даних…"));
        try {
            if (!chartsOnly) {
                const {message} = await frappe.call({
                    method: "warehouse_core.dashboard.get_overview",
                    args: {include_charts: 0},
                });
                if (current !== requestId) return;
                overviewData = {...message, chart_data: overviewData?.chart_data};
                render(overviewData);
                waitingForCards = false;
            }
            const previous = overviewData.chart_data;
            const {message: chartData} = await frappe.call({
                method: "warehouse_core.dashboard.get_overview_charts",
                args: {months: selectedMonths, include_stock: Number(!chartsOnly || !previous)},
            });
            if (current !== requestId) return;
            const stock = chartsOnly && previous?.currency === chartData.currency
                && previous?.charts.find(chart => chart.key === "stock");
            if (stock) chartData.charts.push(stock);
            overviewData.chart_data = chartData;
            overviewData.chartError = false;
            updatePeriod = chartData.months !== selectedMonths;
            if (!updatePeriod) render(overviewData);
        } catch (error) {
            if (current !== requestId) return;
            if (waitingForCards) {
                overviewData = null;
                destroyCharts();
                $root.html(`<div class="vo-empty" role="alert">${frappe.utils.escape_html(__("Не вдалося завантажити огляд. Спробуйте оновити дані."))}</div>`);
                frappe.vector_overview_navigation.mount($root[0], null);
            } else {
                overviewData.chartError = true;
                render(overviewData);
            }
        } finally {
            if (current === requestId) {
                loadingOverview = false;
                if (updatePeriod) refresh(true);
                else $root.attr("aria-busy", "false");
            }
        }
    }
    page.set_primary_action(__("Оновити"), () => refresh(), "refresh-cw").attr("aria-label", __("Оновити"));
    wrapper.refresh_overview = refresh;
    $(wrapper).on("hide.vectorCharts", () => {
        periodMenu.close("owner");
        ++requestId;
        overviewData = null;
        loadingOverview = false;
        destroyCharts();
        frappe.vector_overview_navigation.detach();
    });
};

frappe.pages["operations-overview"].on_page_show = function (wrapper) {
    if (!frappe.get_route()[0]) {
        frappe.set_route("operations-overview");
        return;
    }
    wrapper.refresh_overview();
};
