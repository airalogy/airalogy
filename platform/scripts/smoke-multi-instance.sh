#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tag=${1:-ci-test}
[[ $tag =~ ^[a-zA-Z0-9_.-]+$ ]] || exit 2
work=$(mktemp -d)
export COMPOSE_PROJECT_NAME="airalogy-replicas-$(openssl rand -hex 8)"
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export POSTGRES_USER=airalogy POSTGRES_DB=airalogy2 WEB_PORT=127.0.0.1:0
export AIRALOGY_SECRET_KEY="$(openssl rand -hex 32)"
export AIRALOGY_SANDBOX_HMAC_SECRET="$(openssl rand -hex 32)"
# Only this disposable project opens direct, random loopback ports for testing.
cat > "$work/images.yaml" <<YAML
services:
  server:
    image: airalogy-server:$tag
    ports: !override ["127.0.0.1:0:8000"]
  web:
    image: airalogy-web:$tag
YAML
lab_compose() {
  docker compose -f deploy/single-lab/docker-compose.yml \
    -f deploy/single-lab/docker-compose.multi.yml -f "$work/images.yaml" \
    --env-file /dev/null "$@"
}
cleanup() {
  lab_compose down --volumes --timeout 3 || true
  rm -rf "$work"
}
trap cleanup EXIT
lab_compose config -q
lab_compose up -d --wait --wait-timeout 120 --no-build web
a="http://$(lab_compose port --index 1 server 8000)"
b="http://$(lab_compose port --index 2 server 8000)"
proxy="http://$(lab_compose port web 80)"
echo "PASS two healthy servers on shared PostgreSQL and storage"
lab_compose exec -T --index 2 --workdir /app/apps server bun - < scripts/worker-isolation-probe.ts

# A third server must exit on a mismatched mount or secret. Run startup only.
reject_replica() {
  local reason=$1 setting=$2
  if lab_compose run --rm --no-deps -T -e "$setting" server bun -e '
    import { createApp } from "./apps/server/dist/index.js";
    const app = createApp();
    await app.startup();
    await app.shutdown();
  ' >"$work/guard.log" 2>&1; then
    echo "Unexpected startup with mismatched $reason" >&2
    exit 1
  fi
  grep -Eq 'Missing shared storage|Replica storage or keys differ' "$work/guard.log"
  echo "PASS rejected mismatched $reason"
}
reject_replica storage AIRALOGY_DATA_DIR=/tmp/other-volume
reject_replica "sandbox secret" "AIRALOGY_SANDBOX_HMAC_SECRET=$(openssl rand -hex 32)"
reject_replica "master key" "AIRALOGY_SECRET_KEY=$(openssl rand -hex 32)"

probe() {
  bun scripts/multi-instance-probe.ts "$1" "$work/session" "$a" "$b" "$proxy"
}
stop_replica() {
  local id
  id=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
    --filter "label=com.docker.compose.service=server" --filter "label=com.docker.compose.container-number=$1")
  [[ $id =~ ^[0-9a-f]+$ ]]
  docker stop -t 2 "$id" >/dev/null
}
probe seed
# Stop the known owner of the live job and require the survivor to serve the
# same session, including reads that need the original filesystem contents.
stop_replica 1
probe failover
jobCount=$(lab_compose exec -T postgres psql -U airalogy -d airalogy2 -Atc \
  "SELECT count(*) FROM core_remote_jobs WHERE protocol_id='test.delay'")
[[ $jobCount == 1 ]]
lab_compose up -d --wait --no-build server
stop_replica 2
curl --retry 10 --retry-all-errors --retry-delay 1 -fsS "$proxy/api/health" >/dev/null
bun scripts/mcp-e2e-smoke.ts --base-url "$proxy" --new-lab
echo "PASS replaced failed replica and completed MCP through nginx with the other replica offline"
