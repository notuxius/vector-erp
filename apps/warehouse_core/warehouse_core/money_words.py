"""Amount-in-words formatting for Frappe, including previously saved documents."""
import csv
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from functools import cache
from pathlib import Path

import frappe
from babel import Locale
from babel.numbers import get_currency_name, get_currency_precision
from num2words import num2words


# CLDR supplies inflected currency names but not the numeral's gender or subunits.
_FEMININE = frozenset("""
    AOA BAM BDT BWP CZK DKK ERN HNL HRK IDR INR ISK JPY LKR MOP MRO MRU MUR MVR
    MWK NGN NIO NOK NPR PGK PKR SCR SEK STD STN TOP TRY UAH WST ZMW
""".split())


@cache
def _fraction_names():
    # Each cell has one invariant name or the singular, few (Slavic), plural forms.
    path = Path(__file__).with_name("translation_sources") / "currency_fractions.csv"
    with path.open(encoding="utf-8", newline="") as stream:
        return {row["fraction"].casefold(): row for row in csv.DictReader(stream)}


def _fraction_name(unit, count, lang):
    # Some ERPNext currency records include reference marks, e.g. Rappen[K].
    row = _fraction_names().get((unit or "").partition("[")[0].strip().casefold())
    if not row:
        return None
    forms = row[lang].split("/")
    plural = Locale.parse(lang).plural_form(count)
    return forms[{"one": 0, "few": 1}.get(plural, -1)] if len(forms) > 1 else forms[0]


def money_in_words(number, currency, fraction_currency, lang):
    try:
        value = Decimal(str(number))
    except InvalidOperation:
        return ""
    if not value.is_finite() or value < 0:
        return ""

    currency = currency or frappe.utils.get_defaults().get("currency", "INR")
    settings = frappe.db.get_value("Currency", currency, ["fraction", "fraction_units", "symbol"], cache=True)
    unit, units, symbol = settings or (None, 10 ** get_currency_precision(currency), None)
    # The bundled legacy KZ record represents the Angolan kwanza.
    if currency == "KZ" and symbol == "AOA":
        currency = "AOA"
    units = max(1, units or 0)
    # Round once, including carry into the whole amount and non-decimal subdivisions.
    whole, minor = divmod(int((value * units).to_integral_value(rounding=ROUND_HALF_UP)), units)
    gender = {}
    if lang != "en" and (currency in _FEMININE or (lang == "ru" and currency in ("KPW", "KRW"))):
        gender["gender"] = "feminine" if lang == "uk" else "f"
    words = num2words(whole, lang=lang, **gender)
    result = words.capitalize() + " " + get_currency_name(currency, count=whole, locale=lang)

    # Omit obsolete zero subunits (e.g. Japanese sen), but preserve recorded fractions.
    if units > 1 and (minor or get_currency_precision(currency) or units == 5):
        name = _fraction_name(fraction_currency or unit, minor, lang)
        digits = str(minor).zfill(len(str(units - 1)))
        result += " and " if lang == "en" else " "
        result += f"{digits} {name}" if name else f"{digits}/{units}"
    return result + "."


def refresh(doc, method, *args, **kwargs):
    """Use the active Desk or print language without writing to the database."""
    if doc.doctype == "Journal Entry":
        if doc.total_amount_in_words and doc.total_amount_currency:
            doc.total_amount_in_words = frappe.utils.money_in_words(doc.total_amount, doc.total_amount_currency)
    elif doc.doctype == "Subcontracting Receipt":
        if doc.in_words:
            from erpnext import get_company_currency

            doc.in_words = frappe.utils.money_in_words(abs(doc.total), get_company_currency(doc.company))
    elif doc.get("in_words") or doc.get("base_in_words"):
        # Reuse ERPNext's rules for rounded totals, company currency and payment direction.
        doc.set_total_in_words()


def restore_submitted(doc, method):
    """Desk posts the displayed language back, but submitted totals are immutable."""
    previous = doc.get_doc_before_save()
    if previous:
        for field in ("in_words", "base_in_words", "total_amount_in_words"):
            if doc.meta.has_field(field):
                doc.set(field, previous.get(field))
