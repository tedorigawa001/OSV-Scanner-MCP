#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
  echo "Usage: bash scripts/smoke-offline-package.sh NEW_REPORT_DIRECTORY" >&2
  exit 2
fi

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
mkdir -- "$1"
reports=$(cd -- "$1" && pwd -P)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
work=$(cd -- "$work" && pwd -P)
node_version=24.18.0
image=node:$node_version-bookworm-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d
principal="$(id -u):$(id -g)"

python3 -I - "$work/database" <<'PY'
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile
import io
import json
import sys

database = Path(sys.argv[1])
objects = database / 'objects'
objects.mkdir(parents=True)
record = {
    'id': 'GHSA-35jh-r3h4-6jhm',
    'aliases': ['CVE-2021-23337'],
    'details': 'Synthetic advisory for the offline npm package smoke test.',
}
archive = io.BytesIO()
with ZipFile(archive, 'w') as z:
    z.writestr(record['id'] + '.json', json.dumps(record))
raw = archive.getvalue()
digest = sha256(raw).hexdigest()
(objects / (digest + '.zip')).write_bytes(raw)
(database / 'manifest.json').write_text(json.dumps({'schema': 1, 'databases': [{
    'ecosystem': 'npm', 'sha256': digest, 'bytes': len(raw),
    'downloaded_at': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
    'url': 'https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip',
}]}), encoding='utf8')
PY

# Only preparation sees the checkout or the registry. Build from copied source bytes so
# host build output, node_modules and caches cannot provide fallback inputs.
docker pull "$image"
docker run --rm -i --pull never --user "$principal" --env HOME=/tmp \
  --mount "type=bind,src=$repo,dst=/source,readonly" \
  --mount "type=bind,src=$work,dst=/work" --entrypoint /bin/sh "$image" -es <<'SH'
build=$(mktemp -d /tmp/package-build.XXXXXXXX)
cd /source
cp -R src scripts gradle .github package.json package-lock.json tsconfig.json tsconfig.build.json README.md LICENSE "$build"
cd "$build"
npm ci --ignore-scripts --no-audit --no-fund
node scripts/validate-offline-package.mjs prepare --fixture npm-smoke \
  --directory /work/kit --database-cache /work/database \
  --node "$(command -v node)" --npm-cli "$(command -v npm)"
SH

run_disconnected() {
  docker run --rm --pull never --network none --read-only --user "$principal" \
    --cap-drop ALL --security-opt no-new-privileges \
    --security-opt "seccomp=$repo/scripts/offline-package-linux-seccomp.json" \
    --tmpfs /tmp:rw,exec,nosuid,nodev,size=256m,mode=1777 -w /tmp \
    --mount "type=bind,src=$work/kit,dst=/kit,readonly" \
    --mount "type=bind,src=$reports,dst=/reports" \
    --entrypoint "/kit/runtimes/v$node_version/bin/node" "$image" \
    /kit/validate-offline-package.mjs run --kit /kit "$@"
}

run_disconnected --output /reports/success.json
status=0
run_disconnected --smoke-case missing-alias --output /reports/failure.json || status=$?
if [[ $status != 1 ]]; then
  echo "Expected status 1 for the missing lookup, got $status" >&2
  exit 1
fi

# An unrelated CLI crash can also exit 1. Require the actual structured MCP failure
# and the two completed lookups in the newly written report.
python3 -I - "$reports" "$work/database" "$repo/scripts/smoke-offline-package.sh" <<'PY'
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile
import json
import sys

reports = Path(sys.argv[1])
database = Path(sys.argv[2])
manifest = json.loads((database / 'manifest.json').read_text())
[db] = manifest['databases']
archive = database / 'objects' / (db['sha256'] + '.zip')
assert sha256(archive.read_bytes()).hexdigest() == db['sha256']
with ZipFile(archive) as z:
    [entry] = z.namelist()
    advisory = json.loads(z.read(entry))
expected_sha = sha256(advisory['details'].encode('utf8')).hexdigest()
script_sha = sha256(Path(sys.argv[3]).read_bytes()).hexdigest()
success, failure = (json.loads((reports / f'{name}.json').read_text()) for name in ('success', 'failure'))
for document in (success, failure):
    assert document['fixture'] == 'npm-smoke' and document['scanner'] is None
    assert document['sources']['scripts/smoke-offline-package.sh'] == script_sha
    assert document['database_manifest'] == manifest
    [result] = document['results']
    assert result['network_control'] == result['network_control_ipv6'] == 'EPERM'
    assert result['install'] == {'status': 0, 'offline': True, 'ignore_scripts': True, 'initially_empty': True}
    assert result['packed_files_verified'] == len(document['package']['files']) > 0
    assert result['session']['initialized']['serverInfo']['version'] == document['package']['version']
    assert 'explain_vulnerability' in result['session']['tools']
    offline = result['session']['offline_database']
    assert offline['mode'] == 'offline' and offline['network_requests'] is False
    assert offline['databases'] == [{key: db[key] for key in ('ecosystem', 'downloaded_at', 'sha256')}]

assert success['kit_manifest_sha256'] == failure['kit_manifest_sha256']
[passed], [failed] = success['results'], failure['results']
assert passed['status'] == 'verified' and failed['status'] == 'failed'
completed = passed['session']['explanations']
assert [(r['lookup'], r['matched_by'], r['requested_id']) for r in completed] == [
    ('first_id', 'id', 'GHSA-35jh-r3h4-6jhm'), ('repeat_id', 'id', 'GHSA-35jh-r3h4-6jhm'),
    ('alias', 'alias', 'CVE-2021-23337'),
]
assert all(r['id'] == advisory['id'] and r['details_sha256'] == expected_sha for r in completed)
history = failed['session']['explanations']
assert len(history) == 2
for observed, expected in zip(history, completed):
    assert {k: v for k, v in observed.items() if k != 'elapsed_ms'} == {k: v for k, v in expected.items() if k != 'elapsed_ms'}
assert 'explanation_failure' not in passed['session']
detail = failed['session']['explanation_failure']
assert detail['phase'] == 'explain_vulnerability' and detail['lookup'] == 'alias'
assert detail['requested_id'] == 'CVE-2099-99999' and detail['outcome'] == 'mcp_error'
assert detail['error_kind'] == 'vulnerability_not_found' and detail['server_shutdown'] == {'code': 143, 'signal': None}
print('Offline installation and MCP lookup passed; the missing alias saved a failure record and exited 1.')
PY
