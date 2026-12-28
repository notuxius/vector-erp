"""Keep concurrent, best-effort activity updates from aborting a MariaDB session."""
from pathlib import Path

path = Path("apps/frappe/frappe/sessions.py")
source = path.read_text()
before = """\t\tfor field, value in values.items():
\t\t\tquery = query.set(user_doctype[field], value)
\t\tquery.run()

\t\tif run_notifications:"""
after = """\t\tfor field, value in values.items():
\t\t\tquery = query.set(user_doctype[field], value)
\t\tif frappe.db.db_type == "mariadb":
\t\t\t# MariaDB 11.8 rolls back the entire transaction (including the session
\t\t\t# and savepoint) on error 1020. Only these activity fields may use
\t\t\t# the current row when another session has updated it since our read.
\t\t\tsql, params = query.walk()
\t\t\tfrappe.db.sql("SET STATEMENT innodb_snapshot_isolation=0 FOR " + sql, params)
\t\telse:
\t\t\tquery.run()

\t\tif run_notifications:"""
assert source.count(before) == 1, "Review Frappe session metadata handling"
path.write_text(source.replace(before, after))
