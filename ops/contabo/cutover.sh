#!/usr/bin/env bash
set -euo pipefail
umask 077
r=/var/backups/vector-erp/${VERSION:?}
: "${TOOLS:?}"
cd /opt/vector-erp
exec 9>"$r/deploy.lock"
flock -n 9
test -f "$r/rehearsal-ok"
sha256sum -c --quiet "$r/before-images.sha256"
test "$(docker exec vector-erp-backend-1 printenv VECTOR_ERP_RELEASE)" = "$PREVIOUS"
test ! -f "$r/cutover.exit"
test ! -f "$r/production-ok"
sha256sum -c --quiet "$r/server-config.sha256"

dc() { docker compose --profile local-flow -f compose.yaml -f compose.override.yaml -f compose.ai-telegram.yaml "$@"; }
benchsite() { docker exec vector-erp-backend-1 bench --site frontend "$@"; }
workers=(frontend websocket flow-server scheduler queue-short queue-long telegram-ai-bridge)
signature() {
    benchsite mariadb -N -B -e 'select "Company",name from `tabCompany` order by name; select "Customer",name from `tabCustomer` order by name; select "Supplier",name from `tabSupplier` order by name; select "Warehouse",name from `tabWarehouse` order by name; select "Purchase Order",name from `tabPurchase Order` order by name; select "Delivery Note",name from `tabDelivery Note` order by name; select "Sales Invoice",name from `tabSales Invoice` order by name; select "Purchase Invoice",name from `tabPurchase Invoice` order by name; select "Stock Entry",name from `tabStock Entry` order by name; select "Serial No",name from `tabSerial No` order by name; select "Payment Entry",name from `tabPayment Entry` order by name; select "User",name from `tabUser` order by name; select name from `tabItem` order by name; select name from `tabSales Order` order by name; select name from `tabVectoria Feedback` order by name; select parent,parenttype,role from `tabHas Role` where parenttype in ("User","Role Profile") order by parent,parenttype,role;' | sha256sum
}
sqlite_snapshot() {
    local step="$1"
    docker exec vector-erp-ai-gateway-1 python -c "import sqlite3; source=sqlite3.connect('file:/data/ledger.sqlite3?mode=ro', uri=True); assert not source.execute(\"select 1 from requests where state='pending' limit 1\").fetchone(); source.backup(sqlite3.connect('/tmp/release-${VERSION}-$step.sqlite3'))"
    docker exec vector-erp-ai-gateway-1 cat "/tmp/release-${VERSION}-$step.sqlite3" > "$r/$step-ledger.sqlite3"
}
idle() {
    docker exec vector-erp-telegram-ai-bridge-1 python -c "import sqlite3; assert not sqlite3.connect('file:/data/bridge.sqlite3?mode=ro', uri=True).execute(\"select 1 from results where state='started' limit 1\").fetchone()" &&
    docker exec vector-erp-ai-gateway-1 python -c "import sqlite3; assert not sqlite3.connect('file:/data/ledger.sqlite3?mode=ro', uri=True).execute(\"select 1 from requests where state='pending' limit 1\").fetchone()"
}
guard() {
    docker exec -i vector-erp-ai-gateway-1 python - <<'PY'
import json, time, urllib.request
with urllib.request.urlopen('http://127.0.0.1:8091/status', timeout=5) as response:
    status = json.load(response)
alerts = status['notifications']
assert status['cutoff_percent'] == 95
assert status['alert_thresholds'] == alerts['thresholds'] == [75, 95]
assert alerts['enabled'] and alerts['configured'] and not alerts['tests_enabled'] and not alerts['worker_error']
assert alerts['last_receipt'] and alerts['delivered'] > 0
assert not status['enabled'] or status['pricing_valid_until'] > time.time()
print(json.dumps({k:status[k] for k in ['enabled','allowance_usd','cutoff_usd','flow_enabled']} | {'receipt':alerts['last_receipt']}))
PY
}
python3 - "$r" <<'PY'
import pathlib, sys, tarfile
r = pathlib.Path(sys.argv[1])
with tarfile.open(r/'before-source-and-config.tgz') as old, tarfile.open(r/'source.tar.gz') as new:
    baseline = {pathlib.Path(member.name): member for member in old if member.isfile()}
    for member in new:
        name = pathlib.Path(member.name)
        assert not name.is_symlink()
        if name in baseline:
            assert name.read_bytes() == old.extractfile(baseline[name]).read(), name
        else:
            assert not name.exists(), name
PY
while read -r image tag digest; do
    test "$(docker image inspect --platform linux/amd64 -f '{{.Id}}' "$tag")" = "$digest"
    test "$(docker image inspect --platform linux/amd64 -f '{{.Id}}' "$image:0.1.0")" = "$(docker image inspect --platform linux/amd64 -f '{{.Id}}' "$image:before-${VERSION}")"
done < "$r/tags"
guard > "$r/guard-before.json"

cd "$r"
sha256sum --check --quiet transport.sha256
cd /opt/vector-erp
phase=preparing
recover() {
    local status=$?
    if (( status != 0 )); then
        printf 'Deployment stopped during %s with exit %d.\n' "$phase" "$status" >&2
        case "$phase" in
            draining|switching)
                set +e
                if [[ "$phase" = switching ]]; then
                    tar -xzf "$r/before-source-and-config.tgz" --no-same-owner
                    while read -r image tag digest; do
                        docker tag "$image:before-${VERSION}" "$image:0.1.0"
                    done < "$r/tags"
                    dc up -d --no-deps --no-build --pull never --force-recreate backend ai-gateway
                fi
                dc up -d --no-deps --no-build --pull never "${workers[@]}"
                benchsite set-maintenance-mode off
                benchsite clear-cache
                docker kill --signal=HUP vector-erp-backend-1 >/dev/null
                curl -fsS --retry 10 --retry-all-errors --retry-delay 2 http://127.0.0.1:8080/api/method/ping
                ;;
        esac
    fi
    printf '%s\n' "$status" > "$r/cutover.exit"
}
trap recover EXIT

for i in {1..60}; do if idle; then break; fi; sleep 2; done
idle
docker exec -i vector-erp-backend-1 env/bin/python - <<'PY'
import json
for path in ('sites/common_site_config.json', 'sites/frontend/site_config.json'):
    conf = json.load(open(path))
    assert str(conf.get('maintenance_mode', 0)) not in ('1', 'True', 'true'), 'Existing maintenance in progress'
    assert str(conf.get('warehouse_demo', 0)) not in ('1', 'True', 'true'), 'Not a production site'
PY
phase=draining
benchsite set-maintenance-mode on
docker stop --signal SIGINT --timeout 60 vector-erp-scheduler-1 >/dev/null
dc stop -t 60 flow-server
for i in {1..60}; do if idle; then break; fi; sleep 2; done
idle
docker stop --signal SIGINT --timeout 30 vector-erp-telegram-ai-bridge-1 >/dev/null
dc stop -t 240 queue-short queue-long
sqlite_snapshot quiescent
docker cp vector-erp-telegram-ai-bridge-1:/data/bridge.sqlite3 "$r/bridge-quiescent.sqlite3"
docker run --rm --pull=never --network none --volumes-from vector-erp-telegram-ai-bridge-1:ro \
    --read-only --tmpfs /tmp --entrypoint python vector-erp-telegram-ai-bridge:before-${VERSION} \
    -c "import sqlite3; assert not sqlite3.connect('file:/data/bridge.sqlite3?mode=ro',uri=True).execute(\"select 1 from results where state='started' limit 1\").fetchone()"
signature > "$r/before-records.sha256"
benchsite backup --with-files --backup-path /tmp/cutover-${VERSION} > "$r/cutover-backup.log"
docker cp vector-erp-backend-1:/tmp/cutover-${VERSION} "$r/cutover-site"
test "$(find "$r/cutover-site" -type f | wc -l)" -ge 4
gzip -t "$r"/cutover-site/*-database.sql.gz
for part in "$r"/cutover-site/*.tar; do tar tf "$part" >/dev/null; done
test -s "$r/bridge-quiescent.sqlite3"
echo 'Maintenance is active, workers are drained, and the final database and files backup is complete.'

phase=switching
python3 - "$r" <<'PY'
import json,sys,tarfile
from pathlib import Path
root=Path(sys.argv[1])
with tarfile.open(root/'before-source-and-config.tgz') as previous:
    for name in json.loads((root/'removed.json').read_text()):
        path=Path(name)
        assert not path.is_absolute() and '..' not in path.parts and not any(x.is_symlink() for x in (path,*path.parents))
        assert previous.extractfile('./'+name).read() == path.read_bytes()
        path.unlink()
PY
tar -xzf "$r/source.tar.gz" --no-same-owner --no-same-permissions
python3 - "$r/source.tar.gz" <<'PY'
from pathlib import Path
import tarfile,sys
with tarfile.open(sys.argv[1]) as t:
    for m in t:
        assert m.isfile() and Path(m.name).read_bytes()==t.extractfile(m).read(),m.name
print('Release source files match the approved bundle.')
PY
while read -r image tag digest; do docker tag "$tag" "$image:0.1.0"; done < "$r/tags"
dc up -d --no-deps --no-build --pull never --force-recreate backend ai-gateway

phase=migrating
benchsite migrate > "$r/migrate.log" 2>&1
benchsite list-apps | tee "$r/installed-apps.log"
awk -v v="$VERSION" '$1 == "warehouse_core" && $2 == v { found=1 } END { exit !found }' "$r/installed-apps.log"
benchsite execute warehouse_core.localization.verify_upgrade > "$r/localization.log"
signature > "$r/after-records.sha256"
cmp "$r/before-records.sha256" "$r/after-records.sha256"
for i in {1..20}; do
    if guard > "$r/guard-after.json" 2>"$r/guard-check.log"; then break; fi
    sleep 2
done
guard > "$r/guard-after.json"
sqlite_snapshot after
python3 - "$r" <<'PY'
import json, sqlite3, sys
from pathlib import Path
r=Path(sys.argv[1])
before = json.loads((r/'guard-before.json').read_text())
after = json.loads((r/'guard-after.json').read_text())
assert before == after, 'Guard policy or existing receipt changed'
with sqlite3.connect(r/'after-ledger.sqlite3') as db:
    db.execute('attach database ? as old', (str(r/'quiescent-ledger.sqlite3'),))
    for table in ('requests','request_incidents','events','telegram_alerts','policy'):
        assert not db.execute(f'select * from old.{table} except select * from main.{table} limit 1').fetchone(), table
print('Verified existing records, role assignments, spending ledger, cutoff and Telegram receipt.')
PY
sha256sum -c --quiet "$r/server-config.sha256"
dc up -d --no-deps --no-build --pull never --force-recreate "${workers[@]}"
while read -r image tag digest; do
    case "$image" in
        vector-erp) services=(backend frontend websocket flow-server scheduler queue-short queue-long);;
        vector-erp-ai-gateway) services=(ai-gateway);;
        vector-erp-telegram-ai-bridge) services=(telegram-ai-bridge);;
    esac
    for service in "${services[@]}"; do
        test "$(docker inspect -f '{{.ImageManifestDescriptor.Digest}} {{.State.Running}}' "vector-erp-$service-1")" = "$digest true"
    done
done < "$r/tags"
for i in {1..20}; do
    if docker exec vector-erp-backend-1 bench flow-server status 2>/dev/null | grep -q '^flow server running on '; then break; fi
    sleep 2
done
docker exec vector-erp-backend-1 bench flow-server status | grep '^flow server running on '
benchsite clear-cache
benchsite set-maintenance-mode off
phase=production-checks
docker kill --signal=HUP vector-erp-backend-1 >/dev/null
curl -fsS --retry 12 --retry-all-errors --retry-delay 2 http://127.0.0.1:8080/api/method/ping
python3 - <<'PY'
import json, runpy, os
checks = runpy.run_path('/root/vector-erp-http-check.py')
with checks['client'].open(checks['base'] + '/api/method/frappe.utils.change_log.get_versions', timeout=30) as response:
    versions = json.load(response)['message']
assert versions['warehouse_core']['version'] == os.environ['VERSION']
print('Authenticated About System release verified.')
PY
while read -r image tag digest; do docker tag "$tag" "$image:v${VERSION}"; done < "$r/tags"
touch "$r/production-ok"
echo "Vector ERP $VERSION is running in production."
