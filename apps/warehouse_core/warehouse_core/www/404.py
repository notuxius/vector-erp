import frappe

no_cache = True


def get_context(context):
    context.http_status_code = 404
    # The theme belongs to the current session. Prevent reuse after a theme or user change.
    frappe.local.response_headers["Cache-Control"] = "no-store"
    user = frappe.session.user
    theme = "Automatic" if user == "Guest" else frappe.get_cached_value("User", user, "desk_theme")
    context.theme_mode = {"Dark": "dark", "Automatic": "automatic"}.get(theme, "light")
