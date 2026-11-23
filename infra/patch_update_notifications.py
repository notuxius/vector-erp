"""Check current admin access even when an update was already queued."""
from pathlib import Path


path = Path("/home/frappe/frappe-bench/apps/frappe/frappe/utils/change_log.py")
source = path.read_text()
original = '''def has_app_update_notifications() -> bool:
\treturn bool(frappe.cache.sismember("changelog-update-user-set", frappe.session.user))'''
replacement = '''def _is_app_update_admin() -> bool:
\tuser = frappe.session.user
\treturn user == "Administrator" or "System Manager" in frappe.get_roles(user)


def has_app_update_notifications() -> bool:
\treturn _is_app_update_admin() and bool(
\t\tfrappe.cache.sismember("changelog-update-user-set", frappe.session.user)
\t)'''
assert source.count(original) == 1, "Review the Desk update notification patch"
source = source.replace(original, replacement)

original = '''def show_update_popup():
\tif frappe.get_system_settings("disable_system_update_notification"):'''
replacement = '''def show_update_popup():
\tif not _is_app_update_admin() or frappe.get_system_settings("disable_system_update_notification"):'''
assert source.count(original) == 1, "Review the update popup permission patch"
path.write_text(source.replace(original, replacement))
