#!/usr/bin/env bash
set -euo pipefail
umask 077
r=/var/backups/vector-erp/${VERSION:?}
: "${TOOLS:?}"
cd /opt/vector-erp
exec 9>"$r/deploy.lock"
flock -n 9

test ! -f "$r/preflight-ok"
test ! -f "$r/before-source-and-config.tgz"
sha256sum .env .env.local .env.ai-telegram .env.telegram compose.override.yaml > "$r/server-config.sha256"
python3 - "$r" <<'PY'
import hashlib, json, os, sys, tarfile
from pathlib import Path
r = Path(sys.argv[1])
def entries(path):
    files = {}
    with tarfile.open(path) as archive:
        for entry in archive:
            name = Path(entry.name)
            assert entry.isfile() and not name.is_absolute() and '..' not in name.parts and entry.name not in files
            files[entry.name] = hashlib.sha256(archive.extractfile(entry).read()).digest()
    return files
old = entries(r.parent / os.environ['PREVIOUS'] / 'source.tar.gz')
new = entries(r / 'source.tar.gz')
release = json.loads((r / 'release.json').read_text())
fingerprint = hashlib.sha256()
for name, digest in sorted(new.items()):
    fingerprint.update(name.encode() + b'\0' + digest)
assert fingerprint.hexdigest() == release['source']
assert release['version'] == os.environ['VERSION']
for name in old.keys() - new.keys():
    path = Path(name)
    assert not path.is_symlink() and path.is_file() and hashlib.sha256(path.read_bytes()).digest() == old[name], 'Server-only change in removed file'
(r / 'removed.json').write_text(json.dumps(sorted(old.keys() - new.keys())))
for name, digest in sorted(new.items()):
    path = Path(name)
    live = hashlib.sha256(path.read_bytes()).digest() if path.is_file() else None
    assert not any(p.is_symlink() for p in (path, *path.parents)) and live in (old.get(name), digest), f'Server-only change: {name}'
print('Verified the candidate source fingerprint and confirmed the VPS has no conflicting source changes.')
PY
tar czf "$r/before-source-and-config.tgz" .
for image in vector-erp vector-erp-ai-gateway vector-erp-telegram-ai-bridge; do
    docker tag "$image:0.1.0" "$image:before-${VERSION}"
done
docker image save --platform linux/amd64 -o "$r/before-images.tar" vector-erp:before-${VERSION} vector-erp-ai-gateway:before-${VERSION} vector-erp-telegram-ai-bridge:before-${VERSION}
sha256sum "$r/before-images.tar" > "$r/before-images.sha256"
docker exec vector-erp-backend-1 bench --site frontend backup --with-files --backup-path /tmp/pre-release-${VERSION} > "$r/backup.log"
docker cp vector-erp-backend-1:/tmp/pre-release-${VERSION} "$r/site"
test "$(find "$r/site" -type f | wc -l)" -ge 4
for pair in 'ai-gateway ledger' 'telegram-ai-bridge bridge'; do
    read -r service database <<< "$pair"
    docker exec "vector-erp-$service-1" python -c "import sqlite3; source=sqlite3.connect('file:/data/$database.sqlite3?mode=ro',uri=True); source.backup(sqlite3.connect('/tmp/pre-release-${VERSION}-$database.sqlite3'))"
    docker exec "vector-erp-$service-1" cat "/tmp/pre-release-${VERSION}-$database.sqlite3" > "$r/before-$database.sqlite3"
    test -s "$r/before-$database.sqlite3"
done
docker exec -i vector-erp-ai-gateway-1 python - > "$r/guard-preflight.json" <<'PY'
import json, time, urllib.request
with urllib.request.urlopen('http://127.0.0.1:8091/status', timeout=5) as response:
    status = json.load(response)
alerts = status['notifications']
assert status['cutoff_percent'] == 95
assert status['alert_thresholds'] == alerts['thresholds'] == [75, 95]
assert alerts['enabled'] and alerts['configured'] and not alerts['tests_enabled'] and not alerts['worker_error']
assert alerts['last_receipt'] and alerts['delivered'] > 0
assert not status['enabled'] or status['pricing_valid_until'] > time.time()
print(json.dumps({'enabled': status['enabled'], 'can_request': status['can_request'], 'flow_enabled': status['flow_enabled'],
                  'budget':status['allowance_usd'], 'cutoff':status['cutoff_usd'], 'receipt':alerts['last_receipt']}))
PY
gzip -t "$r"/site/*database.sql.gz
for part in "$r"/site/*.tar; do tar tf "$part" >/dev/null; done
python3 - "$r" <<'PY'
import sys,sqlite3
for name in ('ledger','bridge'):
    with sqlite3.connect('file:'+sys.argv[1]+'/before-'+name+'.sqlite3?mode=ro',uri=True) as c:
        assert c.execute('pragma integrity_check').fetchone()==('ok',)
PY
touch "$r/preflight-ok"
echo 'Production source and configuration preflight, rollback tags, site backup, and persistent ledgers verified.'
