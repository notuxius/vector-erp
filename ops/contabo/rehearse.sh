#!/usr/bin/env bash
set -euo pipefail
umask 077
r=/var/backups/vector-erp/${VERSION:?}
: "${TOOLS:?}"
cd "$r"
exec 9>deploy.lock
flock -n 9
test -f preflight-ok
python3 - <<'PY' > tags
import json, os, subprocess
release = json.load(open('release.json'))
assert release['version'] == os.environ['VERSION']
assert set(release['images']) == {'vector-erp', 'vector-erp-ai-gateway', 'vector-erp-telegram-ai-bridge'}
for name, digest in release['images'].items():
    tag = name + ':tested-' + release['version']
    actual = subprocess.check_output(['docker','image','inspect','--platform','linux/amd64','-f','{{.Id}}',tag], text=True).strip()
    assert actual == digest, tag
    print(name, tag, digest)
PY
printf 'All three container digests match the approved candidate.\n'
mkdir -p offline-source
tar -xzf source.tar.gz --no-same-owner -C offline-source
for service in ai_gateway telegram_ai_bridge; do
    key="${service//_/-}"
    docker run --rm --pull=never --network none --read-only --tmpfs /tmp --user 0:0 --entrypoint python \
        -v "$PWD/offline-source:/verify:ro" "vector-erp-$key:tested-${VERSION}" \
        -m unittest discover -s "/verify/services/$service" > "$service-offline-tests.log" 2>&1
    grep -E 'Ran [0-9]+ tests|^OK' "$service-offline-tests.log"
done
bash "$TOOLS/verify-copy.sh" > verify-copy.log 2>&1
grep -qx 'Restored copy passed transaction and feedback checks' verify-copy.log
touch rehearsal-ok
echo 'Migration and transaction tests passed on a restored copy.'
