"""Expose Frappe's dictionary to Studio and wire the editor's display strings."""
from html import escape
import json
from pathlib import Path
import re


frappe = Path("/home/frappe/frappe-bench/apps/frappe")
studio = frappe / "studio/frontend/src"


def replace(path, old, new):
    source = path.read_text(encoding="utf-8")
    assert source.count(old) == 1, f"Review Studio localization: {path.name}: {old}"
    path.write_text(source.replace(old, new), encoding="utf-8")


def translate(message, args=""):
    return f"$studioTranslate({json.dumps(message)}{args})"


def localized_attributes(match):
    attribute, message = match.groups()
    return f':{attribute}="{escape(translate(message), quote=True)}"'


def localize_template(path):
    source = path.read_text(encoding="utf-8")
    template, rest = source.split("\n</template>", 1)
    # Leave script code, routes, option values and user-provided content alone.
    template = re.sub(
        r'(?<![:\w-])(label|placeholder|description|text|aria-label)="([A-Z][^"\n]+)"',
        localized_attributes, template,
    )
    template = re.sub(
        r"""\b(label|description): '((?:\\'|[^'\n])+)'""",
        lambda m: f"{m[1]}: {escape(translate(m[2]), quote=True)}",
        template,
    )
    template = re.sub(
        r"""(?<=>)(\s*)([A-Z][^<>{}]+?)(\s*)(?=<)""",
        lambda m: f"{m[1]}{{{{ {translate(' '.join(m[2].split()))} }}}}{m[3]}",
        template,
    )
    path.write_text(template + "\n</template>" + rest, encoding="utf-8")


entry = frappe / "frappe/www/studio.html"
replace(entry, '<html lang="en">', '<html lang="{{ lang }}">')
replace(entry, "<title>Frappe Studio</title>", '<title>{{ _("Frappe Studio") }}</title>')
replace(entry, "{% if assets %}", """<script>window.translatedMessages = {{ messages | tojson }};</script>
		{% if assets %}""")
replace(
    frappe / "frappe/www/studio.py",
    'context.assets = get_editor_assets("index.html")',
    'context.assets = get_editor_assets("index.html")\n'
    '\tcontext.lang = frappe.local.lang\n'
    '\tfrom frappe.translate import get_messages_for_boot\n'
    '\tcontext.messages = get_messages_for_boot()',
)
replace(studio / "main.ts", "const studio = createApp(App)", """const studio = createApp(App)
studio.config.globalProperties.$studioTranslate = (message: string, args: unknown[] = []) => {
	const messages = window.translatedMessages as unknown as Record<string, string> | undefined
	return (messages?.[message] || message).replace(/\\{(\\d+)\\}/g, (match, index) =>
		args[index] == null ? match : String(args[index]),
	)
}""")
socket = studio / "runtime/socket.js"
replace(socket, 'import { socketio_port } from "../../../../../../sites/common_site_config.json"\n', "")
replace(socket, 'let { protocol, hostname, port } = window.location\n'
        '\tlet host = port ? `${hostname}:${socketio_port}` : hostname\n'
        '\tlet url = `${protocol}//${host}/${window.site_name}`',
        'const { origin, protocol, hostname } = window.location\n'
        '\tconst host = import.meta.env.DEV && window.socketio_port\n'
        '\t\t? `${protocol}//${hostname}:${window.socketio_port}` : origin\n'
        '\tconst url = `${host}/${window.site_name}`')

home = studio / "pages/Home.vue"
replace(home, "Created {{ timeAgo }}", "{{ " + translate("Created {0}", ", [timeAgo]") + " }}")
replace(studio / "pages/NotPermitted.vue", ">403: Permission Denied<",
        ">{{ " + translate("403: Permission Denied") + " }}<")
replace(
    studio / "pages/NotEditable.vue",
    '{{ app?.app_title || "This app" }} is a standard app and can only be edited in developer mode',
    "{{ " + translate("{0} is a standard app and can only be edited in developer mode.",
                       ', [app?.app_title || $studioTranslate("This app")]') + " }}",
)

for name in ("Home", "NotPermitted", "NotEditable", "StudioPage"):
    localize_template(studio / f"pages/{name}.vue")
for name in ("NotFound", "ErrorPage"):
    localize_template(studio / f"runtime/pages/{name}.vue")
for name in ("AppDialog", "AppExportSettings", "StudioToolbar", "PublishButton", "PageOptions",
             "PageMetaFields", "PagesPanel", "StudioLeftPanel", "StudioRightPanel"):
    localize_template(studio / f"components/{name}.vue")

# Translate ternaries at the display site, so their values cannot affect logic.
for file, expression in (
    ("components/AppDialog.vue", "isEditing ? 'Edit App' : 'New App'"),
    ("components/AppDialog.vue", "isEditing ? 'Update' : 'Create'"),
    ("runtime/pages/ErrorPage.vue", "showError ? 'Hide Error' : 'Show Error'"),
    ("components/StudioToolbar.vue",
     "store.activeApp?.is_standard ? 'App Export is enabled' : 'App Export Settings'"),
):
    localized = re.sub(r"'([^']+)'", lambda m: translate(m[1]), expression)
    replace(studio / file, expression, escape(localized, quote=True))

publish = studio / "components/PublishButton.vue"
for text in ("Publishing App...", "Publishing Page...", "Publish Page"):
    replace(publish, json.dumps(text), translate(text))

left_panel = studio / "components/StudioLeftPanel.vue"
replace(left_panel, ':text="tab.label"', ':text="$studioTranslate(tab.label)"')
replace(left_panel, ':icon="tab.icon"', ':icon="tab.icon" :aria-label="$studioTranslate(tab.label)"')
replace(left_panel, "{{ activeTab }}", "{{ $studioTranslate(activeTab) }}")
replace(studio / "components/StudioRightPanel.vue", "{{ tab }}", "{{ $studioTranslate(tab) }}")

for file, target, replacement in (
    ("runtime/pages/ErrorPage.vue", ':label="showError', ':icon="showError ? \'lucide-eye-off\' : \'lucide-eye\'" :label="showError'),
    ("pages/NotEditable.vue", '<Button variant="outline"', '<Button variant="outline" icon-left="lucide-arrow-left"'),
    ("pages/NotEditable.vue", '<Button v-if="app?.route"', '<Button v-if="app?.route" icon-left="lucide-arrow-up-right"'),
    ("components/AppDialog.vue", ':label="isEditing', ':icon-left="isEditing ? \'lucide-check\' : \'lucide-plus\'" :label="isEditing'),
    ("components/PublishButton.vue", 'variant="solid"\n\t\t\t:disabled',
     'variant="solid" icon-left="lucide-globe"\n\t\t\t:disabled'),
    ("components/StudioToolbar.vue", '@click="() => store.openPageInBrowser',
     'icon-left="lucide-eye" @click="() => store.openPageInBrowser'),
):
    replace(studio / file, target, replacement)
