app_name = "warehouse_core"
app_title = "Vector ERP"
app_publisher = "Vector ERP"
app_description = "Vector ERP stock, purchasing and sales"
app_email = "admin@example.test"
app_license = "MIT"
required_apps = ["erpnext"]
from warehouse_core.branding import VECTOR_LOGO as _VECTOR_LOGO
from warehouse_core.branding import MTECH_LOGO as _MTECH_LOGO

app_logo_url = _VECTOR_LOGO
# Render our logo in the initial HTML, before Desk JavaScript is loaded.
website_context = {"favicon": _MTECH_LOGO, "splash_image": _VECTOR_LOGO}
update_website_context = ["warehouse_core.splash.update_website_context"]
before_request = ["warehouse_core.website_localization.before_request"]
before_login = ["warehouse_core.user_identity.before_login"]
# Keep the internal package/module while consolidating its navigation in Vector ERP.
code_only_modules = {"Warehouse Core": ["Stock"]}
from hashlib import sha256 as _sha256
from pathlib import Path as _Path

# Plain app assets do not get Frappe's bundle hashes. Change the URL when the
# rendering adapter changes so existing browser sessions receive the new code.
_ui_version = _sha256((_Path(__file__).parent / "public/js/uk_ui.js").read_bytes()).hexdigest()[:12]
app_include_js = [f"/assets/warehouse_core/js/uk_ui.js?v={_ui_version}"]
_quantity_version = _sha256((_Path(__file__).parent / "public/js/quantity_display.js").read_bytes()).hexdigest()[:12]
_quantity_js = f"/assets/warehouse_core/js/quantity_display.js?v={_quantity_version}"
app_include_js.append(_quantity_js)
web_include_js = [_quantity_js]
# Keep essential navigation separate from onboarding display customization.
for _ui_asset in ("stock_access", "inner_button_icons", "module_preferences", "order_profitability", "interface_preferences", "chart_rendering", "table_column_fit", "grid_edit", "styled_tooltips", "support_feedback", "error_feedback", "filter_presets", "daily_workspace", "stock_workspace", "selling_workspace", "buying_workspace", "onboarding_labels", "navigation_logo", "tutorials", "user_navigation", "overview_pins", "dashboard_navigation", "navigation_localization", "navigation_resize", "navigation_mobile", "navigation_position", "dock_labels", "navigation_scroll", "navigation_sections", "layout_editor", "page_print", "page_appearance", "menu_pins", "dialog_navigation", "pos_navigation", "list_updates"):
    _asset_version = _sha256((_Path(__file__).parent / f"public/js/{_ui_asset}.js").read_bytes()).hexdigest()[:12]
    app_include_js.append(f"/assets/warehouse_core/js/{_ui_asset}.js?v={_asset_version}")
_tutorial_version = _sha256((_Path(__file__).parent / "public/js/tutorial_media.js").read_bytes()).hexdigest()[:12]
app_include_js.append(f"/assets/warehouse_core/js/tutorial_media.js?v={_tutorial_version}")
_navigation_version = _sha256((_Path(__file__).parent / "public/js/navigation_breadcrumbs.js").read_bytes()).hexdigest()[:12]
app_include_js.append(f"/assets/warehouse_core/js/navigation_breadcrumbs.js?v={_navigation_version}")
_navigation_css_version = _sha256((_Path(__file__).parent / "public/css/navigation_breadcrumbs.css").read_bytes()).hexdigest()[:12]
app_include_css = [f"/assets/warehouse_core/css/navigation_breadcrumbs.css?v={_navigation_css_version}"]
_dock_css_version = _sha256((_Path(__file__).parent / "public/css/dock_labels.css").read_bytes()).hexdigest()[:12]
app_include_css.append(f"/assets/warehouse_core/css/dock_labels.css?v={_dock_css_version}")
_position_css_version = _sha256((_Path(__file__).parent / "public/css/navigation_position.css").read_bytes()).hexdigest()[:12]
app_include_css.append(f"/assets/warehouse_core/css/navigation_position.css?v={_position_css_version}")
_dialog_css_version = _sha256((_Path(__file__).parent / "public/css/dialog_scrollbars.css").read_bytes()).hexdigest()[:12]
app_include_css.append(f"/assets/warehouse_core/css/dialog_scrollbars.css?v={_dialog_css_version}")
_preferences_css_version = _sha256((_Path(__file__).parent / "public/css/interface_preferences.css").read_bytes()).hexdigest()[:12]
app_include_css.append(f"/assets/warehouse_core/css/interface_preferences.css?v={_preferences_css_version}")
_layout_css_version = _sha256((_Path(__file__).parent / "public/css/layout_editor.css").read_bytes()).hexdigest()[:12]
app_include_css.append(f"/assets/warehouse_core/css/layout_editor.css?v={_layout_css_version}")
_guide_css_version = _sha256((_Path(__file__).parent / "public/css/tutorials.css").read_bytes()).hexdigest()[:12]
app_include_css.append(f"/assets/warehouse_core/css/tutorials.css?v={_guide_css_version}")
_stock_css_version = _sha256((_Path(__file__).parent / "public/css/stock_workspace.css").read_bytes()).hexdigest()[:12]
app_include_css.append(f"/assets/warehouse_core/css/stock_workspace.css?v={_stock_css_version}")
_print_css_version = _sha256((_Path(__file__).parent / "public/css/page_print.css").read_bytes()).hexdigest()[:12]
app_include_css.append(f"/assets/warehouse_core/css/page_print.css?v={_print_css_version}")
_pins_css_version = _sha256((_Path(__file__).parent / "public/css/menu_pins.css").read_bytes()).hexdigest()[:12]
app_include_css.append(f"/assets/warehouse_core/css/menu_pins.css?v={_pins_css_version}")

_settings_version = _sha256((_Path(__file__).parent / "public/js/settings_ui.js").read_bytes()).hexdigest()[:12]
app_include_js.append(f"/assets/warehouse_core/js/settings_ui.js?v={_settings_version}")

_launcher_version = _sha256((_Path(__file__).parent / "public/js/ai_chat_launcher.js").read_bytes()).hexdigest()[:12]
app_include_js.append(f"/assets/warehouse_core/js/ai_chat_launcher.js?v={_launcher_version}")
_chat_css_version = _sha256((_Path(__file__).parent / "public/css/ai_chat.css").read_bytes()).hexdigest()[:12]
app_include_css.append(f"/assets/warehouse_core/css/ai_chat.css?v={_chat_css_version}")

extend_doctype_class = {"Request for Quotation": ["warehouse_core.purchase_mail.QuotationMail"]}

doctype_js = {
    "Payment Entry": "public/js/supplier_confirmation.js",
    "Request for Quotation": "public/js/quotation_mail.js",
    "Report": "public/js/report.js",
    "Purchase Order": ["public/js/purchase_customs.js", "public/js/purchase_progress.js"],
    "Delivery Note": ["public/js/nova_poshta.js", "public/js/return_delivery.js"],
    "Nova Poshta Settings": "public/js/nova_poshta.js",
    "Nova Poshta Shipment": "public/js/nova_poshta.js",
    "Sales Order": ["public/js/sales_completion.js", "public/js/completion_estimate.js"],
    "Domain Settings": "public/js/domain_settings.js",
    "Item": ["public/js/item_suppliers.js", "public/js/item_minimums.js"],
    "Item Variant Settings": "public/js/item_variant_settings.js",
    "POS Settings": "public/js/pos_settings.js",
    "POS Profile": "public/js/loyalty_profile.js",
    "Serial No": "public/js/serial_assemblies.js",
    "Work Order": ["public/js/material_planning.js", "public/js/completion_estimate.js"],
    "Sales Invoice": "public/js/payment_evidence.js",
}
_loyalty_pos_version = _sha256((_Path(__file__).parent / "public/js/loyalty_pos.js").read_bytes()).hexdigest()[:12]
app_include_js.append(f"/assets/warehouse_core/js/loyalty_pos.js?v={_loyalty_pos_version}")

after_install = ["warehouse_core.stock_access.install", "warehouse_core.install.apply", "warehouse_core.purchasing.accounting_access", "warehouse_core.purchase_mail.buyer_access", "warehouse_core.navigation.install_daily_sidebars"]
after_migrate = "warehouse_core.install.apply"
auth_hooks = ["warehouse_core.telegram_access.restrict_api", "warehouse_core.agent_access.restrict_api"]
flow_tools = ["warehouse_core.flow_tools.vector_module_records"]
scheduler_events = {"cron": {
    "* * * * *": ["warehouse_core.invoice_alerts.flush"],
    "*/5 * * * *": ["warehouse_core.commerce.enqueue_prom_sync"],
    "*/30 * * * *": ["warehouse_core.cod_reconciliation.enqueue_tracking",
                      "warehouse_core.incoming.refresh_incoming"],
    "0 9 * * *": ["warehouse_core.purchase_followup.remind_accounts"],
}}
extend_bootinfo = ["warehouse_core.field_rules.extend_bootinfo"]
boot_session = ["warehouse_core.stock_access.boot_session", "warehouse_core.branding.boot_session", "warehouse_core.user_identity.boot_session",
                "warehouse_core.ai_chat.boot_session", "warehouse_core.automation.boot_session",
                "warehouse_core.module_preferences.boot_session", "warehouse_core.quantity_display.boot_session"]
override_whitelisted_methods = {
    "frappe.desk.query_report.run": "warehouse_core.report_fixes.run",
    "frappe.desk.doctype.custom_sidebar.custom_sidebar.get_sidebar_layer": "warehouse_core.navigation.sidebar_layer",
}
get_website_user_home_page = "warehouse_core.module_preferences.website_home"

from warehouse_core.operations import AUDITED_DOCTYPES as _AUDITED_DOCTYPES

doc_events = {doctype: {
    "on_submit": "warehouse_core.operations.record_operation",
    "on_cancel": "warehouse_core.operations.record_operation",
} for doctype in _AUDITED_DOCTYPES}
doc_events["*"] = {event: "warehouse_core.field_rules.validate" for event in ("validate", "before_update_after_submit")}
doc_events["Item"] = {"before_validate": ["warehouse_core.operations.prevent_negative_stock",
                                         "warehouse_core.operations.validate_machine"]}
doc_events["Stock Settings"] = {"before_validate": "warehouse_core.operations.prevent_negative_stock"}
doc_events.setdefault("Material Request", {})["before_submit"] = "warehouse_core.production_requests.validate_manual"
doc_events["Material Request"]["on_submit"] = "warehouse_core.purchase_followup.notify_buyers"
doc_events["Purchase Receipt"]["validate"] = "warehouse_core.incoming.validate_receipt"
doc_events["Maintenance Visit"]["validate"] = "warehouse_core.operations.validate_service"
doc_events["Delivery Note"]["validate"] = "warehouse_core.operations.validate_shipping"
doc_events["Delivery Note"]["before_update_after_submit"] = "warehouse_core.operations.validate_shipping"
doc_events["Delivery Note"]["before_cancel"] = "warehouse_core.nova_poshta.protect_delivery"
doc_events["Delivery Note"]["before_submit"] = ["warehouse_core.packing.before_submit", "warehouse_core.returns.before_submit"]
doc_events["Sales Invoice"]["before_submit"] = "warehouse_core.returns.before_submit"
doc_events["Sales Order"]["before_submit"] = "warehouse_core.commerce.before_submit"
for doctype in ("POS Invoice", "Sales Invoice"):
    events = doc_events.setdefault(doctype, {})
    for event in ("on_submit", "on_cancel"):
        callbacks = [events[event]] if event in events else []
        events[event] = callbacks + [f"warehouse_core.loyalty.{event}"]
for event in ("on_submit", "on_cancel"):
    doc_events["Delivery Note"][event] = [doc_events["Delivery Note"][event], "warehouse_core.packing.update_session"]

has_permission = {"Nova Poshta Shipment": "warehouse_core.warehouse_core.doctype.nova_poshta_shipment.nova_poshta_shipment.has_permission"}
permission_query_conditions = {"Nova Poshta Shipment": "warehouse_core.warehouse_core.doctype.nova_poshta_shipment.nova_poshta_shipment.permission_query"}
has_permission["Machine Assembly Installation"] = "warehouse_core.warehouse_core.doctype.machine_assembly_installation.machine_assembly_installation.has_permission"
permission_query_conditions["Machine Assembly Installation"] = "warehouse_core.warehouse_core.doctype.machine_assembly_installation.machine_assembly_installation.permission_query"
has_permission["Knowledge Article"] = "warehouse_core.knowledge.article_permission"
permission_query_conditions["Knowledge Article"] = "warehouse_core.knowledge.article_query"
has_permission["Knowledge Attachment"] = "warehouse_core.knowledge.attachment_permission"
permission_query_conditions["Knowledge Attachment"] = "warehouse_core.knowledge.attachment_query"
has_permission["Packing Session"] = "warehouse_core.packing.has_permission"
permission_query_conditions["Packing Session"] = "warehouse_core.packing.permission_query"
has_permission["Return Intake"] = "warehouse_core.returns.has_permission"
permission_query_conditions["Return Intake"] = "warehouse_core.returns.permission_query"
permission_query_conditions["Knowledge Access User"] = "warehouse_core.knowledge.access_user_query"
permission_query_conditions["Knowledge Access Role"] = "warehouse_core.knowledge.access_role_query"
doc_events["File"] = {"before_insert": "warehouse_core.knowledge.reject_standard_attachment",
                      "validate": "warehouse_core.knowledge.reject_standard_attachment"}
_customs = "warehouse_core.warehouse_core.doctype.customs_shipment.customs_shipment"
has_permission["Customs Shipment"] = _customs + ".has_permission"
permission_query_conditions["Customs Shipment"] = _customs + ".permission_query"
doc_events["Purchase Order"]["before_cancel"] = _customs + ".before_cancel_order"
doc_events["File"]["validate"] = [doc_events["File"]["validate"], _customs + ".check_attachment",
                               "warehouse_core.purchasing.check_upload"]
for event in ("validate", "before_update_after_submit"):
    doc_events["Purchase Order"][event] = "warehouse_core.purchasing.validate_order"
doc_events["DocShare"] = {"before_insert": "warehouse_core.knowledge.reject_share",
                          "validate": "warehouse_core.knowledge.reject_share"}

for doctype in ("Sales Order", "Purchase Order"):
    for event in ("validate", "before_update_after_submit"):
        _current = doc_events[doctype].get(event)
        doc_events[doctype][event] = ["warehouse_core.order_workflow.validate"] + ([_current] if _current else [])

for doctype in ("Delivery Note", "Purchase Receipt", "Sales Invoice", "Purchase Invoice"):
    _current = doc_events[doctype].get("before_submit", [])
    doc_events[doctype]["before_submit"] = (_current if isinstance(_current, list) else [_current]) + [
        "warehouse_core.order_workflow.check_movement"]
doc_events["Delivery Note"]["before_update_after_submit"] = [
    "warehouse_core.operations.validate_shipping", "warehouse_core.order_workflow.check_movement"]
doc_events["Payment Entry"]["before_submit"] = "warehouse_core.order_workflow.check_payment"
for doctype in ("Delivery Note", "Purchase Receipt", "Sales Invoice"):
    _current = doc_events[doctype]["on_submit"]
    doc_events[doctype]["on_submit"] = (_current if isinstance(_current, list) else [_current]) + [
        "warehouse_core.order_workflow.reopen"]
for doctype in ("Payment Entry", "Delivery Note", "Purchase Receipt"):
    _current = doc_events[doctype]["on_cancel"]
    doc_events[doctype]["on_cancel"] = (_current if isinstance(_current, list) else [_current]) + [
        "warehouse_core.order_workflow.reopen"]

doc_events["Item"]["on_trash"] = "warehouse_core.stock_access.check_item_delete"
has_permission["Stock Entry"] = "warehouse_core.stock_access.entry_permission"
has_permission["Delivery Note"] = "warehouse_core.stock_access.delivery_permission"
permission_query_conditions["Stock Entry"] = "warehouse_core.stock_access.entry_query"
doc_events["Stock Entry"]["validate"] = "warehouse_core.stock_access.check_entry_edit"
for doctype in ("Stock Entry", "Stock Reconciliation"):
    doc_events[doctype]["before_update_after_submit"] = "warehouse_core.stock_access.check_posting"
for doctype in ("Stock Entry", "Stock Reconciliation", "Delivery Note", "Purchase Receipt", "Sales Order"):
    for event in ("before_submit", "before_cancel"):
        _existing = doc_events[doctype].get(event, [])
        doc_events[doctype][event] = ["warehouse_core.stock_access.check_posting"] + (
            _existing if isinstance(_existing, list) else [_existing])

for doctype in ("Quotation", "Sales Order", "Delivery Note", "Sales Invoice", "POS Invoice",
                "Supplier Quotation", "Purchase Order", "Purchase Receipt", "Purchase Invoice",
                "Subcontracting Receipt", "Payment Entry", "Journal Entry"):
    events = doc_events.setdefault(doctype, {})
    for event in ("onload", "before_print"):
        events[event] = "warehouse_core.money_words.refresh"
    _existing = events.get("before_update_after_submit", [])
    events["before_update_after_submit"] = ["warehouse_core.money_words.restore_submitted"] + (
        _existing if isinstance(_existing, list) else [_existing])
