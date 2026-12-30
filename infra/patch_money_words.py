"""Route Frappe's public helper (also used by Jinja) through Vector's locales."""
from pathlib import Path

path = Path("apps/frappe/frappe/utils/data.py")
source = path.read_text()
marker = '\t"""Return string in words with currency and fraction currency."""\n'
assert source.count(marker) == 1, "Review Frappe money_in_words integration"
path.write_text(source.replace(marker, marker + '''\tlang = (frappe.local.lang or "en").split("-")[0]
\tif lang in ("uk", "en", "ru"):
\t\tfrom warehouse_core.money_words import money_in_words as localized_money

\t\treturn localized_money(number, main_currency, fraction_currency, lang)

'''))
