"""Load Desk's versioned catalog before Frappe's synchronous translation calls."""
from pathlib import Path


root = Path("/home/frappe/frappe-bench/apps/frappe/frappe/www")


def replace(name, original, replacement):
    path = root / name
    source = path.read_text()
    assert source.count(original) == 1, f"Review Desk translation patch: {name}"
    path.write_text(source.replace(original, replacement))


# Boot contains already translated sidebars. A page language override must
# neither read nor replace the user's cached navigation in another language.
replace("../sessions.py", '\tif not getattr(frappe.conf, "disable_session_cache", None):',
        '''\toverride = frappe.form_dict.get("_lang") and frappe.local.lang != frappe.translate.get_user_lang()
\tif not override and not getattr(frappe.conf, "disable_session_cache", None):''')
replace("../sessions.py", '\t\tfrappe.cache.hset("bootinfo", frappe.session.user, bootinfo)',
        '''\t\tif not override:
\t\t\tfrappe.cache.hset("bootinfo", frappe.session.user, bootinfo)''')
replace("../boot.py", "\tfrappe.set_user_lang(frappe.session.user)",
        '''\tif not frappe.form_dict.get("_lang"):
\t\tfrappe.set_user_lang(frappe.session.user)''')
replace("../sessions.py", 'bootinfo["lang"] = frappe.translate.get_user_lang()',
        'bootinfo["lang"] = frappe.local.lang')

# Desk forwards its language override to list requests. Frappe has already
# resolved the locale by the time these parameters reach DatabaseQuery.
replace("../desk/reportview.py", 'DISALLOWED_PARAMS = ("cmd",',
        'DISALLOWED_PARAMS = ("_lang", "cmd",')

replace("desk.py", "\treturn context", """\tfrom warehouse_core.desk_translations import prepare

\tprepare(context)
\treturn context""")
replace("desk.html", """\t\t{% for include in app_include_css -%}
\t\t{{ include_style(include) }}
\t\t{%- endfor -%}""", '\t\t{% include "templates/includes/desk_styles.html" %}')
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
