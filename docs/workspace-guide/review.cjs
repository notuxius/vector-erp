// Gate releases on reviewing changes to the parts of Desk covered by the guide.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../../apps/warehouse_core/warehouse_core");
const manifest = path.join(__dirname, "reviewed.json");
const scripts = [
    "user_navigation",
    "tutorials",
    "navigation_resize",
    "navigation_localization",
    "navigation_breadcrumbs",
    "navigation_mobile",
    "navigation_sections",
    "navigation_position",
    "layout_editor",
    "page_appearance",
    "filter_presets",
    "overview_pins",
    "module_preferences",
    "menu_pins",
    "table_column_fit",
    "grid_edit",
    "page_print",
    "daily_workspace",
    "quantity_display",
    "stock_workspace",
    "stock_access",
    "selling_workspace",
    "buying_workspace",
    "item_minimums",
    "purchase_progress",
    "sales_completion",
    "nova_poshta",
    "interface_preferences",
];
const styles = ["tutorials", "layout_editor", "menu_pins", "navigation_position", "page_print", "stock_workspace", "interface_preferences"];
const digest = (data) => createHash("sha256").update(data).digest("hex");
const text = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");

function snapshot() {
    const result = {"build.py": digest(text(path.join(__dirname, "build.py")))};
    const labels = new Set([
        "Help",
        "Edit Sidebar",
        "My Settings",
        "Print",
        "Print Format",
        "Get PDF",
        "More",
        "Reset to Standard",
        "Just for me",
        "Light",
        "Dark",
        "Automatic",
        "Compact",
        "Full Width",
        "Icons only",
        "Hide completely",
        "Stock",
        "Dashboard",
        "Item Name",
        "Supplier",
        "Item",
        "Sales Order",
        "Purchase Receipt",
        "Item Attributes",
        "Tax",
        "Details",
        "UOM",
        "Allow Sales",
    ]);
    for (const file of [
        ...scripts.map((name) => "js/" + name + ".js"),
        ...styles.map((name) => "css/" + name + ".css"),
    ]) {
        const source = text(path.join(root, "public", file));
        result[file] = digest(source);
        for (const [, key] of source.matchAll(/__\("([^"]+)"/g)) labels.add(key);
    }
    const dispatch = "warehouse_core/report/daily_dispatch_list/daily_dispatch_list";
    const issue = "warehouse_core/page/production_issue/production_issue";
    const requests = "warehouse_core/page/production_requests/production_requests";
    for (const file of [dispatch + ".js", dispatch + ".py", issue + ".js", issue + ".css", issue + ".json", "production_issues.py",
        requests + ".js", requests + ".css", requests + ".json", "production_requests.py"]) {
        const source = text(path.join(root, file));
        result[file] = digest(source);
        for (const [, key] of source.matchAll(/_{1,2}\("([^"]+)"/g)) labels.add(key);
    }
    for (const lang of ["uk", "en", "ru"]) {
        const copy = text(path.join(__dirname, lang + ".txt"));
        const pdf = readFileSync(path.join(root, "guides", "Vector-ERP-personalization-" + lang + ".pdf"));
        assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
        const rows = text(path.join(root, "translations", lang + ".csv")).split("\n");
        // Ignore catalog changes in unrelated modules.
        result[lang + ".csv"] = digest(
            rows
                .filter((row) => labels.has(row.split(",", 1)[0]))
                .sort()
                .join("\n"),
        );
        result[lang + ".txt"] = digest(copy);
        result[lang + ".pdf"] = digest(pdf);
    }
    return result;
}

function checkReview() {
    const reviewed = JSON.parse(text(manifest));
    const current = snapshot();
    const changed = [...new Set([...Object.keys(current), ...Object.keys(reviewed)])].filter(
        (key) => reviewed[key] !== current[key],
    );
    assert(
        !changed.length,
        "Review the workspace guide in UK/EN/RU. Changed: " +
            changed.join(", ") +
            ". See docs/workspace-guide/README.md.",
    );
}

if (require.main === module) {
    if (process.argv[2] === "--record") {
        const current = snapshot();
        if (existsSync(manifest)) {
            const old = JSON.parse(text(manifest));
            for (const lang of ["uk", "en", "ru"]) {
                if (old[lang + ".txt"] !== current[lang + ".txt"])
                    assert(
                        old[lang + ".pdf"] !== current[lang + ".pdf"],
                        "Rebuild the " + lang + " PDF first.",
                    );
            }
        }
        writeFileSync(manifest, JSON.stringify(current, null, 2) + "\n");
    }
    checkReview();
}
module.exports = { checkReview };
