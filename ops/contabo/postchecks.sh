#!/usr/bin/env bash
set -euo pipefail
umask 077
r=/var/backups/vector-erp/${VERSION:?}
: "${TOOLS:?}"
cd /opt/vector-erp
test -e "$r/production-ok"
test "$(cat "$r/cutover.exit")" = 0
sha256sum --check --quiet "$r/server-config.sha256"
cmp "$r/before-records.sha256" "$r/after-records.sha256"
python3 - "$r" <<'PY'
from pathlib import Path
import json,sys,subprocess as sp,tarfile
root=Path(sys.argv[1]); rel=json.loads((root/'release.json').read_text())
def docker(*args):
 return sp.check_output(['docker',*args],text=True).strip()
with tarfile.open(root/'source.tar.gz') as t:
 entries=[m for m in t if m.isfile()]
 assert all(Path(m.name).read_bytes()==t.extractfile(m).read() for m in entries)
print("Installed files verified:",len(entries))
for s in ['db','redis-cache','redis-queue','frontend','backend','scheduler','queue-short','queue-long','websocket','flow-server','ai-gateway','telegram-ai-bridge']:
 name='vector-erp-'+s+'-1'
 state=json.loads(docker('inspect','-f','{{json .State}}',name))
 assert state['Running'] and not state['OOMKilled'] and not state['Restarting'] and state.get('Health',{}).get('Status','healthy')=='healthy',s
 if s not in ('db','redis-cache','redis-queue'):
  tag='vector-erp-'+s if s in ('ai-gateway','telegram-ai-bridge') else 'vector-erp'
  assert docker('inspect','-f','{{.ImageManifestDescriptor.Digest}}',name)==rel['images'][tag],s
  assert docker('inspect','-f','{{.RestartCount}}',name)=='0',s
print('12 required services running, 9 deployed containers match approved platform digests, dependencies healthy.')
PY
docker exec -i vector-erp-backend-1 env/bin/python - <<'PY'
from pathlib import Path
import json
c={}
for f in ['sites/common_site_config.json','sites/frontend/site_config.json']: c.update(json.load(open(f)))
for k in ('warehouse_demo','maintenance_mode','pause_scheduler','disable_scheduler'):
 assert str(c.get(k,0)) not in ('True','true','1'),k
print("Production mode, maintenance off, scheduler enabled")
PY
docker exec vector-erp-backend-1 bench --site frontend doctor > "$r/doctor.log"
grep -E 'Workers online: [2-9]' "$r/doctor.log"
docker exec vector-erp-backend-1 bench flow-server status |grep '^flow server running on '
docker exec -i vector-erp-telegram-ai-bridge-1 python - <<'PY'
import socket,sqlite3
with socket.create_connection(('127.0.0.1',8092),5): pass
b=sqlite3.connect('file:/data/bridge.sqlite3?mode=ro',uri=True)
assert b.execute('pragma quick_check').fetchone()==('ok',)
print("Bridge listener and durable queue healthy")
PY
docker exec -i vector-erp-ai-gateway-1 python - <<'PY'
import urllib.request,json,time,sqlite3
s=json.load(urllib.request.urlopen('http://127.0.0.1:8091/status',timeout=6))
a=s['notifications']
assert s['allowance_usd']>0 and s['cutoff_percent']==95 and s['alert_thresholds']==a['thresholds']==[75,95]
assert a['enabled'] and a['configured'] and not a['tests_enabled'] and not a['worker_error'] and a['delivered']>0 and a['last_receipt']
assert not s['enabled'] or s['pricing_valid_until']>time.time()
assert sqlite3.connect('file:/data/ledger.sqlite3?mode=ro',uri=True).execute('pragma quick_check').fetchone()==('ok',)
print("Guard verified, alerts 75/95%, cutoff 95%, queued",a['pending'],"delivered",a['delivered'],"existing receipt",a['last_receipt'],"tests enabled",a['tests_enabled'],"AI available",s['can_request'])
PY
python3 "$TOOLS/read-only.py"
echo 'Post-deployment checks passed.'
