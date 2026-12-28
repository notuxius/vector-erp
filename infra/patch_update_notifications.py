"""Limit both new and previously queued Desk update notices to the owner's login."""
from pathlib import Path


path = Path("/home/frappe/frappe-bench/apps/frappe/frappe/utils/change_log.py")
source = path.read_text()
original = '''def has_app_update_notifications() -> bool:
\treturn bool(frappe.cache.sismember("changelog-update-user-set", frappe.session.user))'''
replacement = '''def _app_update_recipient() -> str | None:
\temail = "notuxius@gmail.com"
\t# As in warehouse_core.user_identity.before_login, a real account takes precedence.
\tif frappe.db.exists("User", email):
\t\treturn email
\tif os.environ.get("ADMIN_LOGIN_EMAIL", "").strip().casefold() == email:
\t\treturn "Administrator"


def has_app_update_notifications() -> bool:
\tuser = frappe.session.user
\treturn bool(frappe.cache.sismember("changelog-update-user-set", user)) and user == _app_update_recipient()'''
assert source.count(original) == 1, "Review the Desk update notification patch"
source = source.replace(original, replacement)

original = '''\tuser_list = [x.name for x in frappe.get_all("User", filters={"enabled": True})]
\tsystem_managers = [user for user in user_list if "System Manager" in frappe.get_roles(user)]
\tfrappe.cache.sadd("changelog-update-user-set", *system_managers)'''
replacement = '''\trecipient = _app_update_recipient()
\tfrappe.cache.delete_value("changelog-update-user-set")
\tif recipient:
\t\tfrappe.cache.sadd("changelog-update-user-set", recipient)'''
assert source.count(original) == 1, "Review the update recipient patch"
source = source.replace(original, replacement)

original = '''def show_update_popup():
\tif frappe.get_system_settings("disable_system_update_notification"):'''
replacement = '''def show_update_popup():
\tif not has_app_update_notifications() or frappe.get_system_settings("disable_system_update_notification"):'''
assert source.count(original) == 1, "Review the update popup permission patch"
path.write_text(source.replace(original, replacement))
