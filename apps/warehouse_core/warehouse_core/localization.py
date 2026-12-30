"""Build and audit the UI catalogs against the installed Frappe version.

Run explicitly with bench execute warehouse_core.localization.build, then copy
the generated catalogs and coverage report back into source control.
No network calls, business-data changes, or runtime translation services.
"""
import ast
import csv
import json
import re
from collections import Counter
from functools import cache
from pathlib import Path

import frappe
from babel.messages.jslexer import unquote_string
from babel.messages.pofile import read_po
from babel.messages.extract import extract_from_dir

ROOT = Path(__file__).parent
SOURCES = ROOT / "translation_sources"
PLACEHOLDER = re.compile(r"\{(?:\d+|[A-Za-z_]\w*)?(?:![rsa])?(?::[^{}]+)?\}|%(?:\([\w]+\))?[-+#0]*\d*(?:\.\d+)?[sdif](?![A-Za-z])")
HTML_TAG = re.compile(r"<(/?)(a|b|strong|em|i|u|br|p|div|span|code|pre|ul|li|ol|table|tr|td|th|h[1-6]|script|iframe|img|input|button)\b[^>]*>", re.I)
UI_MESSAGE = re.compile(r"""\b__\(\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')""")
LANGUAGES = ("uk", "ru")


def placeholders(text):
    return Counter(PLACEHOLDER.findall(text))


def markup(text):
    return Counter((match[0] if match[1].lower() not in {"br", "img", "input"} else "", match[1].lower())
                   for match in HTML_TAG.findall(text))


def normalize(text):
    """Match JS escaped literals and Frappe's CSV newline decoding at runtime."""
    text = text.replace("\r\n", "\n").replace(r"\n", "\n").replace(r"\t", "\t")
    return re.sub(r"\\u([0-9a-fA-F]{4})", lambda match: chr(int(match[1], 16)), text)


def read_catalog(path):
    with path.open("rb") as stream:
        return read_po(stream)


def key(source, context=None):
    source = normalize(source)
    return source + ":" + context if context else source


def flow_messages():
    """Flow's Vue island and shared chat components sit outside Frappe's main.pot."""
    repo = Path(frappe.get_app_path("frappe")).parent
    messages = set()
    for relative in ("flow/frontend/src", "flow/harness/ui/core/src"):
        directory = repo / relative
        assert directory.is_dir(), f"Review Flow translation sources: {relative}"
        for path in directory.rglob("*"):
            if path.suffix not in {".js", ".ts", ".vue"}:
                continue
            for match in UI_MESSAGE.finditer(path.read_text(encoding="utf-8")):
                source = unquote_string(match[1])
                if re.search(r"[a-zA-Z]", source):
                    messages.add(source)
    return messages


def source_messages(root):
    from frappe.gettext.translate import PYTHON_KEYWORDS, get_method_map

    return {(normalize(message), context) for filename, _, message, _, context in extract_from_dir(
        root, get_method_map("frappe"), keywords=PYTHON_KEYWORDS,
        directory_filter=lambda path: not Path(path).name.startswith((".", "_"))
        and Path(path).name not in {"test", "tests", "node_modules", "dist", "libs", "patches"},
    ) if isinstance(message, str) and not Path(filename).name.startswith(("test_", "test.", "verify"))}


@cache
def framework_messages():
    """Installed JS, forms and validations can be ahead of the bundled main.pot."""
    return {(source, context) for app in ("frappe", "erpnext")
            for source, context in source_messages(Path(frappe.get_app_path(app)))
            if re.search(r"[a-zA-Z]", source)}


def project_messages():
    messages = source_messages(ROOT)
    # Babel can skip calls inside nested JS templates, including aria-labels.
    # Keep the contexts it found for ordinary calls.
    extracted = {source for source, _ in messages}
    for path in ROOT.rglob("*.js"):
        for match in UI_MESSAGE.finditer(path.read_text(encoding="utf-8")):
            source = normalize(unquote_string(match[1]))
            if source and source not in extracted:
                messages.add((source, None))
    # Custom fields and navigation can be registered by Python rather than DocType JSON.
    for path in ROOT.glob("*.py"):
        if path.name.startswith(("test_", "verify")):
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Dict):
                fields = [(key.value, value) for key, value in zip(node.keys, node.values)
                          if isinstance(key, ast.Constant)]
            elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "dict":
                fields = [(entry.arg, entry.value) for entry in node.keywords]
            else:
                continue
            messages.update((normalize(value.value), None) for name, value in fields
                            if name == "label" and isinstance(value, ast.Constant)
                            and isinstance(value.value, str) and value.value)
    quick_inputs = json.loads((ROOT / "assistant_content/quick_inputs.json").read_text(encoding="utf-8"))
    for entry in quick_inputs:
        messages.update((entry[field], None) for field in ("label", "question"))
    messages.update((message, None) for message in json.loads(
        (SOURCES / "project_dynamic.json").read_text(encoding="utf-8")))
    return messages


def audit(language="uk"):
    import erpnext
    from warehouse_core.branding import brand_catalog

    translations = {}
    current = {}
    rejected = []
    assert language in LANGUAGES
    catalogs = [("community", read_catalog(SOURCES / "community.uk.po"))] if language == "uk" else []
    for app in ("frappe", "erpnext"):
        locale = Path(frappe.get_app_path(app, "locale"))
        for message in read_catalog(locale / "main.pot"):
            if message.id:
                assert isinstance(message.id, str), "Plural messages need explicit handling"
                current[key(message.id, message.context)] = (message.id, message.context)
        catalogs.append((app, read_catalog(locale / f"{language}.po")))
    for origin, catalog in catalogs:
        for message in catalog:
            if not message.id or not message.string or message.fuzzy:
                continue
            assert isinstance(message.id, str) and isinstance(message.string, str)
            if placeholders(message.id) != placeholders(message.string):
                if language == "ru":
                    continue
                rejected.append({"origin": origin, "source": message.id, "translation": message.string})
                continue
            if language == "ru" and markup(message.id) != markup(message.string):
                continue
            translations[key(message.id, message.context)] = (
                message.id, message.string, message.context or "")
    seen = set()
    for category in ("overrides", "supplemental", "navigation", "configuration", "interfaces", "project", "completed"):
        path = SOURCES / f"{category}.{language}.csv"
        if not path.exists():
            continue
        with path.open(encoding="utf-8", newline="") as stream:
            for row in csv.reader(stream):
                if not row:
                    continue
                assert len(row) in (2, 3) and row[0] and row[1], row
                source, translated = normalize(row[0]), row[1]
                context = row[2] if len(row) == 3 else ""
                identifier = key(source, context)
                assert identifier not in seen, f"Duplicate override: {identifier}"
                assert placeholders(source) == placeholders(translated), f"Placeholder mismatch: {source}"
                seen.add(identifier)
                translations[identifier] = (source, translated, context)
    for filename in ("configuration.uk.csv", "interfaces.uk.csv"):
        with (SOURCES / filename).open(encoding="utf-8", newline="") as stream:
            for row in csv.reader(stream):
                if row:
                    source, context = normalize(row[0]), row[2] if len(row) == 3 else None
                    current[key(source, context)] = (source, context)
    current.update({key(source, context): (source, context) for source, context in framework_messages()})
    project = project_messages()
    current.update({key(source, context): (source, context) for source, context in project})
    preserved = set(json.loads((SOURCES / "keep_english.json").read_text(encoding="utf-8")))
    supplemental = json.loads((SOURCES / "supplemental_sources.json").read_text(encoding="utf-8"))
    for entry in supplemental:
        current[key(entry["source"])] = (normalize(entry["source"]), None)
    for source in json.loads((SOURCES / "navigation_sources.json").read_text(encoding="utf-8")):
        current[key(source)] = (normalize(source), None)
    flow = flow_messages()
    for source in flow:
        current[key(source)] = (normalize(source), None)
    # Upstream gettext omits chart empty states and standard report descriptions.
    for app in ("frappe", "erpnext"):
        root = Path(frappe.get_app_path(app))
        for folder, field in (("dashboard_chart", "empty_state_message"), ("report", "description")):
            for path in root.glob(f"*/{folder}/*/*.json"):
                source = json.loads(path.read_text(encoding="utf-8")).get(field)
                if source:
                    current[key(source)] = (normalize(source), None)
    english = brand_catalog(translations, current, language)
    # Contexts keep navigation inflection out of field labels and business data.
    with (SOURCES / "navigation_names.csv").open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            source = row["doctype"]
            for form in ("record", "list"):
                context = form.capitalize() + " name"
                identifier = key(source, context)
                current[identifier] = (source, context)
                assert identifier not in translations, f"Duplicate navigation label: {identifier}"
                for code, catalog in ((language, translations), ("en", english)):
                    label = row[f"{code}_{form}"]
                    assert label.strip(), f"Missing {code} navigation label: {identifier}"
                    catalog[identifier] = (source, label, context)
    missing = [(source, context) for identifier, (source, context) in current.items()
               if identifier not in translations and source not in preserved]
    report = {
        "current_messages": len(current),
        "translated_current_messages": sum(identifier in translations for identifier in current),
        "preserved_current_messages": sum(identifier not in translations and source in preserved
                                          for identifier, (source, _) in current.items()),
        "catalog_entries": len(translations),
        "missing": sorted({source for source, _ in missing}),
        "missing_contexts": sorted([source, context] for source, context in missing if context),
        "missing_project_messages": sorted({source for source, context in project if
                                            key(source, context) not in translations and source not in preserved}),
        "rejected_source_entries": rejected,
        "frappe_version": frappe.__version__,
        "erpnext_version": erpnext.__version__,
        "missing_flow_messages": sorted(source for source in flow
                                        if key(source) not in translations and source not in preserved),
    }
    english_project = SOURCES / "project.en.csv"
    if language == "uk" and english_project.exists():
        with english_project.open(encoding="utf-8", newline="") as stream:
            for source, translated in csv.reader(stream):
                english[key(source)] = (source, translated, "")
    if language == "uk":
        report["missing_english_messages"] = sorted({source for source, _ in project
            if re.search(r"[А-Яа-яІіЇїЄєҐґ]", source)
            and (key(source) not in english or english[key(source)][1] == source)})
    return translations, english, report


def write_catalog(language, translations):
    with (ROOT / "translations" / f"{language}.csv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        for identifier in sorted(translations):
            source, translated, context = translations[identifier]
            source = normalize(source)
            assert placeholders(source) == placeholders(translated), source
            assert markup(source) == markup(translated), f"HTML tag mismatch: {source}"
            writer.writerow((source, translated, context) if context else (source, translated))


def build():
    reports = {}
    for language in LANGUAGES:
        translations, english, report = audit(language)
        check_gaps(report, coverage(language))
        write_catalog(language, translations)
        if language == "uk":
            write_catalog("en", english)
        coverage_path(language).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        reports[language] = {k: len(v) if isinstance(v, list) else v for k, v in report.items()}
    return reports


def coverage_path(language):
    return SOURCES / ("coverage.json" if language == "uk" else "coverage.ru.json")


def coverage(language="uk"):
    path = coverage_path(language)
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"missing": []}


def translation_gaps(report=None, baseline=None, language="uk"):
    """List every uncovered source added since the last reviewed catalog."""
    report = report if report is not None else audit(language)[2]
    baseline = baseline if baseline is not None else coverage(language)
    return sorted(set(report["missing"]) - set(baseline["missing"]))


def check_gaps(report, baseline):
    new_missing = translation_gaps(report, baseline)
    assert not new_missing, f"New untranslated messages: {new_missing[:30]}"
    assert not report["missing_flow_messages"], f"Untranslated Flow labels: {report['missing_flow_messages'][:30]}"
    assert not report["missing_project_messages"], f"Untranslated ERP labels: {report['missing_project_messages'][:30]}"
    assert not report.get("missing_english_messages"), f"Missing English labels: {report['missing_english_messages'][:30]}"
    assert not report["rejected_source_entries"], "Source entries require review"


def verify_upgrade():
    """Require locale review on upgrades and reject new untranslated catalog entries."""
    modules = frappe.get_all("Module Def", filters={"app_name": ["in", ["frappe", "erpnext", "warehouse_core"]]},
                             pluck="name")
    types = frappe.get_all("DocType", filters={"module": ["in", modules], "custom": 0, "istable": 0, "issingle": 0},
                           pluck="name")
    with (SOURCES / "navigation_names.csv").open(encoding="utf-8", newline="") as stream:
        missing = set(types) - {row["doctype"] for row in csv.DictReader(stream)}
    assert not missing, f"Add record and list names for: {sorted(missing)}"
    return {language: verify_catalog(language) for language in LANGUAGES}


def verify_catalog(language):
    translations, english, report = audit(language)
    baseline = coverage(language)
    check_gaps(report, baseline)
    for app in ("frappe", "erpnext"):
        version = f"{app}_version"
        assert report[version] == baseline.get(version), f"Review new {app} pages, then regenerate {language} catalogs"
    catalogs = {language: translations}
    if language == "uk":
        catalogs["en"] = english
    for code, expected in catalogs.items():
        with (ROOT / "translations" / f"{code}.csv").open(encoding="utf-8", newline="") as stream:
            packaged = {key(row[0], row[2] if len(row) == 3 else None): row[1] for row in csv.reader(stream) if row}
        assert packaged == {identifier: row[1] for identifier, row in expected.items()}, f"Regenerate the packaged {code} catalog"
    return {"audited_messages": report["current_messages"], "missing_audited_messages": len(report["missing"])}


def verify(language="uk"):
    """Check the actual site dictionary, including context and cached values."""
    from frappe.translate import get_all_translations

    assert language in LANGUAGES
    actual = get_all_translations(language)
    seen = set()
    with (ROOT / "translations" / f"{language}.csv").open(encoding="utf-8", newline="") as stream:
        for row in csv.reader(stream):
            if not row:
                continue
            source, translated = row[:2]
            identifier = key(source, row[2] if len(row) == 3 else None)
            assert identifier not in seen, f"Duplicate translation: {identifier}"
            assert placeholders(source) == placeholders(translated), source
            assert markup(source) == markup(translated), source
            assert actual.get(identifier) == translated.replace(r"\n", "\n").strip(), f"Site translation mismatch: {identifier}"
            seen.add(identifier)
    return {"verified_translations": len(seen), "language": language, **verify_catalog(language)}
