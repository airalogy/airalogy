#!/usr/bin/env bash
set -euo pipefail

# Only the executable travels into the empty directory. Fixtures are inputs.
root=$(cd "$(dirname "$0")/.." && pwd)
fixtures="$root/../kernel/contract-tests/fixtures"
work=$(mktemp -d)
pid=
cleanup() {
  if [[ -n $pid ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT
cp "${1:-$root/dist/airalogy}" "$work/airalogy"
cd "$work"
unset AIRALOGY_WEB_DIST_DIR AIRALOGY_PLUGIN_DIRS AIRALOGY_DATABASE_URL
export AIRALOGY_DATA_DIR="$work/data"
./airalogy --help | grep -i 'API-only'
./airalogy compile "$fixtures/sources/pcr-sample-qc" -o compiled.json
node --input-type=module - "$fixtures/pcr-sample-qc/protocol.ir.json" <<'JS'
import { readFileSync } from "node:fs";
import { deepStrictEqual } from "node:assert";
const read = path => JSON.parse(readFileSync(path, "utf8"));
deepStrictEqual(read("compiled.json"), read(process.argv[2]));
JS
./airalogy validate-record compiled.json "$fixtures/pcr-sample-qc/record.committed.json"
./airalogy serve --host 127.0.0.1 --port 0 >server.log 2>&1 &
pid=$!
for _ in {1..30}; do
  grep -q 'listening on' server.log && break
  kill -0 "$pid" || { tail -15 server.log; exit 1; }
  sleep 1
done
url=$(sed -nE 's|.*listening on (http://127.0.0.1:[0-9]+).*|\1|p' server.log)
test -n "$url"
curl -fsS "$url/api/health" >/dev/null
curl -fsS "$url/" | grep -q '"mode":"api-only"'
echo 'Standalone CLI, golden protocol, record validation and API-only server passed'
