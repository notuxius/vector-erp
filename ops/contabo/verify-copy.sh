set -euo pipefail
umask 077
r=/var/backups/vector-erp/${VERSION:?}
: "${TOOLS:?}"
cd /opt/vector-erp
net=vector-verify-${VERSION}
cache=vector-verify-redis-${VERSION}
db=vector-verify-db-${VERSION}
docker network create --internal "$net" >/dev/null
cleanup() {
    for svc in "$cache" "$db"; do
        if [[ $(docker inspect --format '{{index .Config.Labels "vector.release.check"}}' "$svc" 2>/dev/null || :) = ${VERSION} ]]; then docker rm -fv "$svc" >/dev/null; fi
    done
    docker network rm "$net" >/dev/null
    rm -f "$r/check-db.env"
}
trap cleanup EXIT
printf 'MYSQL_ROOT_PASSWORD=%s\n' "$(openssl rand -hex 26)" > "$r/check-db.env"
docker run -d --pull=never --label vector.release.check=${VERSION} --name "$cache" --network "$net" redis:6.2-alpine >/dev/null
docker run -d --pull=never --label vector.release.check=${VERSION} --name "$db" --network "$net" --network-alias db --env-file "$r/check-db.env" mariadb:11.8 --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci --skip-character-set-client-handshake >/dev/null
for i in {1..60}; do if docker exec "$db" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1; then break; fi; sleep 2; done
docker exec "$db" healthcheck.sh --connect --innodb_initialized
docker run -i --rm --pull=never --name vector-verify-${VERSION} --network "$net" --env-file "$r/check-db.env" -e "VERIFY_CACHE=$cache" -e "VERSION=$VERSION" --mount "type=bind,src=$r/site,dst=/restore,readonly" --mount type=volume,src=vector-erp_sites,dst=/original-sites,readonly --entrypoint bash vector-erp:tested-${VERSION} -se <<'CHECK'
set -euo pipefail
site=release-${VERSION}.invalid
cp /original-sites/apps.txt sites/apps.txt
python - <<'PY'
import json,os
conf=json.load(open('/original-sites/common_site_config.json'))
for k in ('redis_cache','redis_queue','redis_socketio'): conf[k]='redis://'+os.environ['VERIFY_CACHE']+':6379'
conf.update(db_host='db',db_port=3306,pause_scheduler=1,mute_emails=1,disable_email_queue=1)
json.dump(conf,open('sites/common_site_config.json','w'))
PY
bench new-site "$site" --source-sql /restore/*-database.sql.gz --db-root-password "$MYSQL_ROOT_PASSWORD" --admin-password "$(openssl rand -hex 28)" --mariadb-user-host-login-scope='%'
trap 'bench drop-site "$site" --db-root-password "$MYSQL_ROOT_PASSWORD" --force --no-backup' EXIT
tar xf /restore/*-frontend-files.tar --strip-components=2 --no-same-owner -C "sites/$site"
tar xf /restore/*-frontend-private-files.tar --strip-components=2 --no-same-owner -C "sites/$site"
bench --site "$site" set-config warehouse_demo 1
snapshot() {
    bench --site "$site" mariadb -N -B -e 'select "Company",name from `tabCompany`; select "Item",name from `tabItem`; select "Sales Order",name from `tabSales Order`; select "Vectoria Feedback",name from `tabVectoria Feedback`; select "Has Role",parenttype,parent,role from `tabHas Role`;' | LC_ALL=C sort
}
snapshot > /tmp/before-records
bench --site "$site" migrate
snapshot > /tmp/after-records
python - <<'PY'
from collections import Counter
from pathlib import Path
def load(filename):
    return Counter(tuple(row.split("\t")) for row in Path(filename).read_text().splitlines())
before, after = load("/tmp/before-records"), load("/tmp/after-records")
for label, changes in (("Removed", before - after), ("Added", after - before)):
    for row, count in sorted(changes.items()):
        if row[0] == "Has Role" and row[1] not in ("User","Role Profile"):
            print(label, count, *row)
        else:
            print(label, count, *row[:2] if row[0] == "Has Role" else row[:1])
is_business_or_assignment = lambda row: row[0] != "Has Role" or row[1] in ("User","Role Profile")
assert not any(is_business_or_assignment(row) for row in (before-after) | (after-before)), "Business identities or assigned user/profile roles changed"
print("Existing business records, user role assignments and role profiles match.")
PY
bench --site "$site" execute warehouse_core.demo.seed
bench --site "$site" execute warehouse_core.localization.verify_upgrade
bench --site "$site" execute warehouse_core.verify.run
bench --site "$site" execute warehouse_core.verify_knowledge_extraction.run
bench --site "$site" execute warehouse_core.verify_feedback.run
bench --site "$site" execute warehouse_core.navigation.verify
bench --site "$site" execute warehouse_core.verify_dashboard.run
bench --site "$site" execute warehouse_core.verify_automation.run
bench --site "$site" execute warehouse_core.verify_packing.run
bench --site "$site" execute warehouse_core.verify_cod_reconciliation.run
bench --site "$site" execute warehouse_core.verify_returns.run
bench --site "$site" execute warehouse_core.verify_loyalty.run
bench --site "$site" execute warehouse_core.verify_client.run
bench --site "$site" execute warehouse_core.report_fixes.verify
CHECK
echo 'Restored copy passed transaction and feedback checks'
