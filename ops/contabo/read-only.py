"""Read-only application checks from the Contabo host."""
import json
import os
import re
import runpy
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


def check_realtime(opener, base):
    """Exercise Socket.IO authentication through the actual reverse proxy."""
    port = urllib.parse.urlsplit(base).port
    other_port = 8081 if port != 8081 else 8082
    endpoint = base + "/socket.io/?EIO=4&transport=polling"
    for host, origin, fetch_site, accepted in [
        (f"127.0.0.1:{port}", f"http://127.0.0.1:{port}", None, True),
        (f"localhost:{port}", f"http://localhost:{port}", None, True),
        (f"localhost:{port}", None, "same-origin", True),
        (f"localhost:{port}", None, "cross-site", False),
        (f"localhost:{port}", None, None, False),
        (f"localhost:{port}", "http://untrusted.example.test", "same-origin", False),
        (f"localhost:{port}", f"https://localhost:{port}", "same-origin", False),
        (f"localhost:{port}", f"http://localhost:{other_port}", "same-origin", False),
    ]:
        headers = {"Host": host, "Content-Type": "text/plain;charset=UTF-8"}
        if origin:
            headers["Origin"] = origin
        if fetch_site:
            headers["Sec-Fetch-Site"] = fetch_site

        def request(url, data=None):
            with opener.open(urllib.request.Request(url, data=data, headers=headers), timeout=15) as response:
                return response.read().decode()

        # The proxy rejects an explicit mismatched origin before Engine.IO.
        # Missing Origin still reaches the Socket.IO authentication middleware.
        if origin and not accepted:
            try:
                request(endpoint)
            except urllib.error.HTTPError as error:
                assert error.code == 403, f"Unexpected realtime status for {origin}: {error.code}"
                continue
            raise AssertionError(f"Proxy accepted an invalid realtime origin: {origin}")
        handshake = request(endpoint)
        assert handshake.startswith("0"), "Missing Engine.IO handshake"
        session_url = endpoint + "&sid=" + urllib.parse.quote(json.loads(handshake[1:])["sid"])
        try:
            request(session_url, b"40/frontend,")
            packets = request(session_url).split("\x1e")
            if accepted:
                assert any(packet.startswith("40/frontend,") for packet in packets), \
                    f"Local realtime authentication failed for {host}: {packets}"
            else:
                assert any(packet.startswith("44/frontend,") and "Invalid origin" in packet for packet in packets), \
                    "Realtime must reject mismatched origins"
        finally:
            request(session_url, b"1")


version=os.environ['VERSION']
session=runpy.run_path('/root/vector-erp-http-check.py')
client=session['client'];base=session['base']
def read(url, private=False):
    with (client.open if private else urllib.request.urlopen)(url,timeout=30) as response:
        assert response.status==200
        return response.read()
data=read(base+'/desk/operations-overview',True).decode()
boot=re.search(r'frappe\.boot = (.*?);\s*frappe\._messages',data,re.S)
assert boot and json.loads(boot.group(1))['versions']['warehouse_core']==version
versions=json.loads(read(base+'/api/method/frappe.utils.change_log.get_versions',True))['message']
assert versions['warehouse_core']['version']==version
print('Authenticated operations dashboard and About System version verified')
check_realtime(client,base)
print('Realtime accepts authorized requests and rejects invalid origins')
csrf=re.search(r'frappe\.csrf_token = "([^"]+)"',data)
assert csrf
client.addheaders.append(("X-Frappe-CSRF-Token", csrf[1]))
try:
    for name,filters,n in [('Review',{},5),('Daily Dispatch List',{'company':'MTech','include_overdue':1},9),('Order Readiness',{'company':'MTech'},16)]:
        q=urllib.parse.urlencode({'report_name':name,'filters':json.dumps(filters),'ignore_prepared_report':'1'})
        report=json.loads(read(base+'/api/method/frappe.desk.query_report.run?'+q,True))['message']
        assert len(report['columns'])==n and isinstance(report['result'],list),name
        print('Report passed:',name)
finally:
    client.open(base+'/api/method/logout',data=b'',timeout=30).close()
public='https://erp.mtech.com.ua'
assert json.loads(read(public+'/api/method/ping'))['message']=='pong'
try:
    read(public+'/api/method/frappe.auth.get_logged_user')
except urllib.error.HTTPError as error:
    assert error.code==403
else:
    raise AssertionError("Guest account check returned an authenticated response")
for path in ['css/interface_preferences.css','css/navigation_breadcrumbs.css','js/loyalty_pos.js','js/navigation_mobile.js','js/page_appearance.js']:
    assert read(public+'/assets/warehouse_core/'+path+'?v='+version)==Path('apps/warehouse_core/warehouse_core/public',path).read_bytes(),path
print("Public HTTPS and all five updated assets verified")
