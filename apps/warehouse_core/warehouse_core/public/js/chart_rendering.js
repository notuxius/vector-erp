// Frappe Charts temporarily swaps its SVG for a SMIL animation clone. A resize
// can redraw during that interval, before the library restores the original SVG.
(() => {
    const Chart = frappe.Chart;
    if (!Chart || Chart.vectorResizeSafe) return;

    function protect(chart) {
        const makeChartArea = chart.makeChartArea;
        if (!makeChartArea) return chart;
        chart.makeChartArea = function (...args) {
            if (this.svg && this.svg.parentNode !== this.container) {
                // The animation timer cannot restore a detached clone after resize.
                this.container.querySelectorAll(':scope > svg.frappe-chart').forEach(svg => svg.remove());
                this.svg = null;
            }
            return makeChartArea.apply(this, args);
        };
        return chart;
    }

    frappe.Chart = class extends Chart {
        static vectorResizeSafe = true;
        constructor(...args) {
            super(...args);
            protect(this);
        }
    };
    // Stock widgets use the newer factory, which bypasses frappe.Chart.
    const factory = frappe.ui.chart;
    frappe.ui.chart = Object.assign((...args) => protect(factory(...args)), factory);
    const make = frappe.utils.make_chart;
    frappe.utils.make_chart = (...args) => protect(make(...args));
})();
