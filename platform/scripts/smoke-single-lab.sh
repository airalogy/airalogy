#!/usr/bin/env bash
set -euo pipefail

# Creates and removes two unique Compose projects. Never reuse a lab's .env or storage.
cd "$(dirname "$0")/.."
tag=${1:-ci-test}
[[ $tag =~ ^[a-zA-Z0-9_.-]+$ ]] || exit 2
work=$(mktemp -d)
name="airalogy-check-$(openssl rand -hex 8)"
export COMPOSE_PROJECT_NAME="$name"
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export POSTGRES_USER=airalogy POSTGRES_DB=airalogy2
export AIRALOGY_SECRET_KEY="$(openssl rand -hex 32)"
export AIRALOGY_AUTH_REQUIRED=true SERVER_PORT=127.0.0.1:0 WEB_PORT=127.0.0.1:0
cat > "$work/images.yaml" <<YAML
services:
  server:
    image: airalogy-server:$tag
  web:
    image: airalogy-web:$tag
  maintenance:
    image: airalogy-maintenance:$tag
YAML

lab_compose() {
  docker compose -f deploy/single-lab/docker-compose.yml -f "$work/images.yaml" \
    --env-file /dev/null --profile maintenance --profile nginx "$@"
}
restore_lab() { lab_compose -p "$name-restore" "$@"; }
cleanup() {
  lab_compose down --volumes --timeout 3 || true
  restore_lab down --volumes --timeout 3 || true
  docker volume rm "$name-backup" >/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
counts() {
  "$1" exec -T postgres psql -U airalogy -d airalogy2 -Atc \
    'SELECT (SELECT count(*) FROM core_protocol_versions), (SELECT count(*) FROM core_record_revisions),
            (SELECT count(*) FROM core_snapshots), (SELECT count(*) FROM core_artifacts)'
}

# An optional locally built prior image exercises upgrades through real writes.
# With one image, the same steps check migration idempotence on redeployment.
priorTag=${2:-$tag}
[[ $priorTag =~ ^[a-zA-Z0-9_.-]+$ ]] || exit 2
sed "s/airalogy-server:$tag$/airalogy-server:$priorTag/" "$work/images.yaml" > "$work/seed.yaml"
seed_lab() {
  docker compose -f deploy/single-lab/docker-compose.yml -f "$work/seed.yaml" \
    --env-file /dev/null --profile nginx "$@"
}
lab_compose config -q
seed_lab up -d --wait --no-build web
addr=$(lab_compose port web 80)
curl -fsS "http://$addr/" | grep -q 'id="app"'
curl -fsS "http://$addr/api/health" >/dev/null
curl -fsS "http://$addr/plugin-inventory.json" | grep -q '"pages"'
bun scripts/mcp-e2e-smoke.ts --base-url "http://$addr" --new-lab
before=$(counts lab_compose)
[[ $before =~ ^[1-9][0-9]*\|[1-9][0-9]*\|[1-9][0-9]*\|[1-9][0-9]*$ ]]
echo "Seeded protocols, revisions, snapshots and attachments $before"

# Exercise idempotent migrations and worker startup against persisted volumes.
lab_compose up -d --no-build --wait --force-recreate --no-deps server
[[ $(counts lab_compose) == "$before" ]]
addr=$(lab_compose port server 8000)
curl -fsS "http://$addr/plugin-inventory.json" | grep -q '"pages"'
echo "Server replacement $priorTag to $tag preserved all fixture counts"
lab_compose stop server
docker volume create "$name-backup" >/dev/null
lab_compose run --rm -T --no-deps -v "$name-backup:/backup" maintenance backup /backup/copy
lab_compose run --rm -T --no-deps -v "$name-backup:/backup:ro" maintenance verify /backup/copy
lab_compose start server
started=$SECONDS
restore_lab up -d --wait postgres
restore_lab run --rm -T --no-deps -v "$name-backup:/backup:ro" maintenance restore /backup/copy
restore_lab up -d --no-build --wait server
addr=$(restore_lab port server 8000)
curl -fsS "http://$addr/api/health" >/dev/null
curl -fsS "http://$addr/" | grep -q 'id="app"'
after=$(counts restore_lab)
[[ "$before" == "$after" ]]
echo "Independent Compose restore passed in $((SECONDS-started))s with counts $after"
