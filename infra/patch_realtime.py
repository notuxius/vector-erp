"""Keep the Flow browser socket on the same public origin as Desk."""
from pathlib import Path

path = Path("/home/frappe/frappe-bench/apps/frappe/flow/frontend/src/api/socket.js")
source = path.read_text()
original = 'const origin = port ? `${protocol}//${hostname}:${socketio_port}` : `${protocol}//${hostname}`;'
assert source.count(original) == 1, "Review the Flow realtime URL patch against this Frappe version"
path.write_text(source.replace(original, "const origin = window.location.origin;")
                .replace("{ protocol, hostname, port }", "{ hostname }")
                .replace("{ site_name, socketio_port }", "{ site_name }"))
