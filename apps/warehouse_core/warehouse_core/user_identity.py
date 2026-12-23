"""Sign-in and display names for existing Frappe accounts."""
import os


def before_login(login_manager):
    import frappe
    from frappe.core.doctype.user.user import User

    email = os.environ.get("ADMIN_LOGIN_EMAIL", "").strip()
    login = frappe.form_dict.get("usr")
    if not email or login is None:
        return
    if not isinstance(login, str):
        login_manager.fail("Invalid login credentials")

    # Use Frappe's own matching rules for names, usernames and mobile numbers.
    # Never redirect an existing user's login to the built-in account.
    login = login.strip()
    user = User.find_by_credentials(login, "", validate_password=False)
    if user and user.name == "Administrator":
        login_manager.fail("Invalid login credentials", user=user.name)
    if not user and login.casefold() == email.casefold():
        # Frappe still verifies the password and any second factor.
        frappe.form_dict["usr"] = "Administrator"


def boot_session(bootinfo):
    import frappe

    user = bootinfo.get("user")
    if user and user.get("name") == frappe.session.user:
        user["middle_name"] = frappe.db.get_value("User", frappe.session.user, "middle_name") or ""
