"""Load Desk's versioned catalog before Frappe's synchronous translation calls."""
from pathlib import Path


root = Path("/home/frappe/frappe-bench/apps/frappe/frappe/www")


def replace(name, original, replacement):
    path = root / name
    source = path.read_text()
    assert source.count(original) == 1, f"Review Desk translation patch: {name}"
    path.write_text(source.replace(original, replacement))


replace("desk.py", "\treturn context", """\tfrom warehouse_core.desk_translations import prepare

\tprepare(context)
\treturn context""")
replace("desk.html", 'frappe._messages = frappe.boot["__messages"];',
        'frappe._messages = frappe.boot["__messages"] || {};')
replace("desk.html", "\t\t{%- for path in app_include_icons -%}", """\t\t{% if desk_translation_url %}
\t\t<script src="{{ desk_translation_url }}" onerror="
\t\t\tconst fallback = new window.URL(window.location.href);
\t\t\tfallback.searchParams.set('_vector_inline_translations', '1');
\t\t\twindow.location.replace(fallback);
\t\t"></script>
\t\t{% endif %}

\t\t{%- for path in app_include_icons -%}""")
