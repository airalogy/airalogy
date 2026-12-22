# Airalogy 2.1 Docker Compose deployment

Minimal 2-container full-stack TypeScript (Bun) deployment (plus optional `nginx` profile):

- `postgres` (`postgres:16-alpine`): Stores `core_*` tables and isolates each stateful Domain Plugin inside its own physical PostgreSQL schema (`plugin_analysis`, `plugin_inventory`, `plugin_workflows`, `plugin_finance`, `plugin_measure`, `plugin_meetings`, `plugin_knowledge`, `plugin_acme_example`).
- `server`: Bun 1.3 + Hono TS-Native Server + Extension Host + QuickJS-WASM / Bun Worker Sandbox + `/api/mcp` Streamable HTTP Hub + `/_sandbox/plugin/*` CSP Iframe Host + single-port embedded pure Vue 3 Web Shell.
- `web` (optional `--profile nginx`): Dedicated Nginx reverse proxy serving static Web Shell assets and proxying `/api/*`, `/api/mcp`, `/_sandbox/*`, `/_plugin_proxy/*`, and `/llm-gateway/*`.
- `magpie` (optional `--profile magpie`): Dedicated [Magpie](https://github.com/yetone/magpie) LLM Gateway sidecar (`serve --web=0.0.0.0:3430`) managed by the built-in `airalogy.magpie` plugin (`../kernel/plugins/magpie`), with its native Web UI seamlessly embedded for Org Admins via `/_plugin_proxy/airalogy.magpie/` and automatically discovered by Airalogy's unified `AI Gateway`.
- `new-api` (optional `--profile new-api`): Dedicated [New API](https://github.com/QuantumNous/new-api) LLM Gateway & Token Hub sidecar managed by the built-in `airalogy.new-api` plugin (`../kernel/plugins/new-api`), coexisting cleanly alongside Magpie so teams can pick either or both per project.

## Quick Start

Run these commands in `platform/` with the [kernel workspace](../../../kernel/) alongside it. Compose uses the repository root as the build context. The [Dockerfile](Dockerfile) builds the server, maintenance tools and optional web image from the same sources. Its [ignore file](Dockerfile.dockerignore) limits the context to the two workspaces and excludes local dependencies and credentials.

```bash
cp deploy/single-lab/.env.example deploy/single-lab/.env
# Replace POSTGRES_PASSWORD and AIRALOGY_SECRET_KEY in deploy/single-lab/.env
docker compose -f deploy/single-lab/docker-compose.yml --env-file deploy/single-lab/.env up -d --build
```

Open `http://localhost:8000` in your browser, or connect an external MCP agent to `http://localhost:8000/api/mcp`.

## Two application servers

Use Docker Compose 2.24.4 or later for the overlay. Check the host kernel against
the [worker requirements](../../README.md#worker-isolation) before deployment.
The overlay starts two servers on one Docker host. Both use PostgreSQL 16 and
the same storage volume at `/data/airalogy`. Only nginx publishes a port.
The host, proxy, primary database and volume remain single points of failure.

For a fresh installation, copy the example environment file as above. Set a strong
database password. Generate two independent values with `openssl rand -hex 32` for
`AIRALOGY_SECRET_KEY` and `AIRALOGY_SANDBOX_HMAC_SECRET`. Set `AIRALOGY_PUBLIC_URL`
to the public nginx origin, for example `http://localhost:8080`. Protect the file
and keep both secrets in the recovery plan. Use the same release on both replicas.

```bash
replica_compose() {
  docker compose -f deploy/single-lab/docker-compose.yml \
    -f deploy/single-lab/docker-compose.multi.yml \
    --env-file deploy/single-lab/.env "$@"
}
replica_compose config -q
replica_compose up -d --build --wait web
replica_compose ps
curl -fsS http://127.0.0.1:8080/api/health
```

For an existing lab, back up first and stop all writers. Retain the original
environment master key. A file-backed deployment needs a planned key migration
before enabling the overlay. The first startup sets `AIRALOGY_MULTI_INSTANCE=1`
through Compose and binds the database to the two keys and a random marker in
`storage/blobs/.replica-id`. Other servers refuse mismatched keys, an absent marker
or single-instance mode. Keep the overlay even when temporarily scaling to one server.
Keep the same shared mount path. A copy of the volume can contain the same marker.

Database locks serialize migrations and plugin activation. Sessions, login limits,
job leases and a per-lab event log are shared. SSE clients can resume with
`Last-Event-ID`. At least the latest 2,048 events remain available once the log
reaches that size. A client behind the retained window gets a refresh notification.
[Nginx](https://nginx.org/en/docs/http/ngx_http_upstream_module.html) refreshes Docker
DNS and uses session affinity. Live visual captures, paired browser tabs and
in-process agent conversations may need to reconnect or pair again after failover.

Run `bash scripts/smoke-multi-instance.sh ci-test` after building the local CI images.
The test uses a separate project with random loopback ports and disposable volumes.
It stops the owner of a running job, checks its lease and the existing session on the
survivor, then stops the other server and runs the MCP suite through nginx.

## Enabling Magpie or New API (Native Single Binary First, Docker Optional)

Both `airalogy.magpie` and `airalogy.new-api` are transport-agnostic HTTP plugins and support three modes interchangeably:

1. **Single-machine / Local (Recommended, Zero Docker)**: Install the native Go binary (`magpie` or `new-api`) into `~/.local/bin/` (or set `AIRALOGY_MAGPIE_BIN` / `AIRALOGY_NEW_API_BIN`), then click **一键启动本地服务** inside `#magpie` or `#new-api` (or call `magpie.start_local` / `new_api.start_local`). Persistent state stays isolated under `${AIRALOGY_DATA_DIR:-.airalogy-data}/sidecars/`.
2. **Remote / Shared Gateway**: Point `internal_url` (or `AIRALOGY_MAGPIE_URL` / `AIRALOGY_NEW_API_URL`) at an existing lab/team server — zero local processes needed.
3. **Team Docker Compose Deployment**: Use the optional `--profile magpie` / `--profile new-api` profiles below.

### Docker Compose: Magpie AI Gateway Sidecar

```bash
# Set a 32-char hex MAGPIE_WEB_KEY and AIRALOGY_MAGPIE_WEB_URL=http://magpie:3430 in .env first:
docker compose -f deploy/single-lab/docker-compose.yml --env-file deploy/single-lab/.env --profile magpie up -d
# Create an Admin + Key-Issuer key inside Magpie for Airalogy's control plane:
docker compose -f deploy/single-lab/docker-compose.yml exec magpie magpie gateway-key add airalogy-control
docker compose -f deploy/single-lab/docker-compose.yml exec magpie magpie gateway-key admin <KEY_ID> any
docker compose -f deploy/single-lab/docker-compose.yml exec magpie magpie gateway-key issuer <KEY_ID> on
# Set AIRALOGY_MAGPIE_URL=http://magpie:3425 and AIRALOGY_MAGPIE_ADMIN_KEY=<KEY> in .env, then restart server:
docker compose -f deploy/single-lab/docker-compose.yml --env-file deploy/single-lab/.env up -d server
```

Org Admins can then use the **authentic native Magpie Web UI** directly inside Airalogy's `Magpie` tab (proxied securely via `/_plugin_proxy/airalogy.magpie/` without exposing `MAGPIE_WEB_KEY` to the browser), and Airalogy's unified `AI Gateway` automatically routes AI requests through Magpie with zero per-project binding.

## Enabling the New API Sidecar (Alternative or Coexisting AI Gateway)

```bash
docker compose -f deploy/single-lab/docker-compose.yml --env-file deploy/single-lab/.env --profile new-api up -d
# Open http://localhost:3000 (or Airalogy's `New API` tab), finish initial setup, create a Personal Access Token (PAT),
# then set AIRALOGY_NEW_API_URL=http://new-api:3000, AIRALOGY_NEW_API_PUBLIC_URL=http://localhost:3000,
# and AIRALOGY_NEW_API_ACCESS_TOKEN=<PAT> in .env and restart server:
docker compose -f deploy/single-lab/docker-compose.yml --env-file deploy/single-lab/.env up -d server
```

## Offline lab backup and recovery

Back up the database, attachment blobs, published protocol bundles and pending approval files together.
Drain jobs and stop every writer, including other servers and import scripts. Keep PostgreSQL running.
The maintenance tool locks the lab tables during capture. Filesystem changes outside the server still
require a maintenance window. Back up sidecar data and deployment configuration separately.

Use two protected locations outside the live data volume. Keep the recovery key separate from the
archive. When the server uses `AIRALOGY_SECRET_KEY`, supply the same secret to maintenance and to the
restored server through the deployment secret store. The tool then records only its fingerprint and
does not create a key file. File-backed labs need the separate key file shown below.

### Capture and check a copy

Run from the repository root with the same Compose project and environment as the live lab.
Replace the two example paths with mounted, access-controlled destinations.
For two servers use `lab_compose() { replica_compose --profile maintenance "$@"; }`
instead of the function below. Stop both replicas and preserve the storage marker.

```bash
archive=/mnt/lab-backups
escrow=/mnt/lab-key-escrow
stamp=$(date -u +%Y%m%d-%H%M%S)
lab_compose() {
  docker compose -f deploy/single-lab/docker-compose.yml \
    --env-file deploy/single-lab/.env --profile maintenance "$@"
}
lab_compose build maintenance
lab_compose stop server
lab_compose run --rm --no-deps -v "$archive:/backup" -v "$escrow:/keys" \
  maintenance backup "/backup/$stamp" "/keys/$stamp.key"
lab_compose run --rm --no-deps -v "$archive:/backup:ro" \
  maintenance verify "/backup/$stamp"
lab_compose start server
```

Check each exit code. On failure, retain the last verified copy and restart the original server
after resolving any storage problems. Save the timestamp and counts. Protect the entire archive
as confidential data. SHA-256 checks detect missing or changed files. Only restore copies from trusted
storage with a separately protected manifest.

### Restore into an empty lab

Use a fresh Compose project name on an isolated host, the same release and a compatible PostgreSQL
version. Set `archive`, `escrow`, `stamp` and `lab_compose` as above using the saved timestamp.
Create only the database before restoring. Starting the server would initialize the empty volumes.

```bash
restore_lab() { lab_compose -p "restore-$stamp" "$@"; }
restore_lab up -d --wait postgres
restore_lab run --rm --no-deps --build \
  -v "$archive:/backup:ro" -v "$escrow:/keys:ro" \
  maintenance restore "/backup/$stamp" "/keys/$stamp.key"
# Continue only after restore exits successfully and the counts match.
SERVER_PORT=18000 restore_lab up -d --build --wait server
curl -fsS http://127.0.0.1:18000/api/health
```

For a two-server restore keep both original keys and use
`WEB_PORT=18000 restore_lab up -d --build --wait web` for the startup step above.

Restore checks the key and file inventory, rebases protocol paths, checks database references and
snapshot digests, and reports `restoreMs`. If it fails, keep the original lab intact and retry with
a fresh destination. Before switching traffic, sign in and open attachments, a protocol, a snapshot
and a pending approval. Test encrypted settings without contacting external services. Record the
elapsed time including these checks. Repeat on an independent host regularly and after upgrades.

### Local SQLite

With the server stopped and the workspace built, use the same three commands with Bun. Leave
`AIRALOGY_DATABASE_URL` unset for the default SQLite path. Choose a new destination data directory.

```bash
unset AIRALOGY_DATABASE_URL
tool=apps/server/dist/maintenance.js
AIRALOGY_DATA_DIR=/srv/lab bun "$tool" backup "$archive/$stamp" "$escrow/$stamp.key"
bun "$tool" verify "$archive/$stamp"
AIRALOGY_DATA_DIR=/srv/recovered bun "$tool" restore "$archive/$stamp" "$escrow/$stamp.key"
```

### After a restart or upgrade

An expired remote job becomes `failed` with `error_code=job_interrupted`. The submitter listed in
`recovery_owner` should check external results before authorizing a new attempt. Redacted inputs
are never replayed automatically. A live runner renews its lease every five seconds. Allow a full
15-second lease plus a sweep for a lost runner to be detected.

New recorded timestamps use milliseconds and a sequence for ties. Older records keep their original
precision. A historical read in a conflicting legacy plugin interval returns `history_uncertain`.
Keep the original evidence and consult the source records for that interval.
