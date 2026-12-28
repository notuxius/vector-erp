"""Cover server prints and ERPNext displays that bypass the standard field formatter."""
from hashlib import sha256
from pathlib import Path


def replace(path, before, after):
    source = path.read_text()
    assert source.count(before) == 1, f"Review quantity formatting in {path}"
    path.write_text(source.replace(before, after))


replace(
    Path("apps/frappe/frappe/utils/formatters.py"),
    "\t\treturn fmt_money(value, precision=precision, currency=currency)",
    """\t\tfrom warehouse_core.quantity_display import trim_quantity

\t\ttext = fmt_money(value, precision=precision, currency=currency)
\t\treturn text if currency or df.options else trim_quantity(text, df)""",
)

root = Path("apps/erpnext/erpnext")
for name, call in (
    ("manufacturing/doctype/bom_creator/bom_creator.js", "format_number(value, null, Number.isInteger(value) ? 0 : 3)"),
    ("manufacturing/doctype/job_card/job_card.js", "format_number(value, null, qty_precision)"),
    ("stock/doctype/material_request/material_request.js", "format_number(invalid_qty.pending_qty)"),
    ("templates/includes/rfq.js", "format_number(me.qty, doc.number_format, 2)"),
):
    replace(root / name, call, call.replace("format_number", "frappe.vector_format_qty"))

replace(root / "manufacturing/doctype/plant_floor/stock_summary_template.html",
        'frappe.format(row.actual_qty, { fieldtype: "Float"})', 'frappe.vector_format_qty(row.actual_qty)')

# The serial/batch confirmation ships precompiled in the pinned base image.
bundle, = (root / "public/dist/js").glob("erpnext.bundle.*.js")
replace(bundle, "[format_number(i),format_number(this.qty)]",
        "[frappe.vector_format_qty(i),frappe.vector_format_qty(this.qty)]")

pos, = (root / "public/dist/js").glob("point-of-sale.bundle.*.js")
replace(pos, 'class="item-qty-total-value">0.00', 'class="item-qty-total-value">0')
replace(pos, 'm.toFixed(1)+"K"', 'Number(m.toFixed(1))+"K"')

# Frappe serves hashed assets with long-lived browser caching.
for asset in (bundle, pos):
    digest = sha256(asset.read_bytes()).hexdigest()[:12]
    name = f"{asset.name.split('.bundle.')[0]}.bundle.{digest}.js"
    replace(Path("assets/assets.json"), asset.name, name)
    asset.rename(asset.with_name(name))

for doctype, value in (
    ("material_request", "flt(pending.pending_qty)"),
    ("serial_and_batch_bundle", "abs(flt(self.total_qty))"),
    ("serial_and_batch_bundle", "abs(flt(qty))"),
):
    replace(root / f"stock/doctype/{doctype}/{doctype}.py",
            f'frappe.format_value({value}, "Float"',
            f'frappe.format_value({value}, {{"fieldtype": "Float", "fieldname": "qty"}}')
