# Airalogy Platform `2.0.0-alpha.1` — Internal Lab Trial Guide & Release Checklist

## 1. Quickstart (Single-Lab Docker Compose Production Stack)

Requires Docker Engine `>= 24` with Compose v2:

```bash
cd deploy/single-lab
cp .env.example .env
# Edit POSTGRES_PASSWORD to a strong random secret
docker compose up -d --build
```

- Web Shell UI: `http://localhost:8080`
- Built-in MCP Streamable HTTP endpoint: `http://localhost:8080/api/mcp`
- Database: PostgreSQL 16 (`core_*` tables in `public` + physically isolated `plugin_analysis`, `plugin_meetings`, `plugin_knowledge`, `plugin_acme_example` schemas with zero cross-schema foreign keys).
- Production defaults enforce `AIRALOGY_AUTH_REQUIRED=true`.

## 2. Local Development Quickstart

```bash
# 1. Install dependencies
uv sync --all-packages
pnpm install
pnpm build:spec && pnpm build:plugins

# 2. Run Alembic core migrations & start FastAPI backend
mkdir -p .airalogy-data
(cd apps/api && AIRALOGY_DATA_DIR="$(pwd)/../../.airalogy-data" uv run alembic upgrade head)
AIRALOGY_DATA_DIR="$(pwd)/.airalogy-data" uv run uvicorn airalogy_api.app:app --host 127.0.0.1 --port 8000

# 3. Start Pure Vue 3 Web Shell (in a second terminal)
pnpm --filter @airalogy/web-shell dev -- --host 127.0.0.1 --port 5173
```

## 3. Built-In Trial Accounts & RBAC Roles

On a fresh database, two trial accounts are seeded automatically (change passwords or register real accounts via the topbar `Sign In` modal before exposing to a shared network):

| Email | Initial Password | Role | Capabilities |
| :--- | :--- | :--- | :--- |
| `admin@demo.lab` | `airalogy2026` | `admin` | Full workspace control, approvals, tokens, archives, and live plugin hot-toggle |
| `viewer@demo.lab` | `viewer2026` | `viewer` | Strictly read-only queries, notebook archive viewing, and `.aira` export (`403` on writes) |

New self-registered accounts default to `researcher` (full protocols/records/archives/tokens access; cannot disable system plugins).

## 4. Connecting External AI Agents via MCP (`2025-03-26`)

1. Sign in as `admin` or `researcher`, open **External AI & Tokens**, and issue a single hierarchical scoped Bearer token (e.g., `org: write_direct`, `protocols: write_direct`, `records: write_direct`, `plugin:airalogy.analysis: write_review`).
2. Copy the generated JSON snippet into Antigravity, Claude Code, or Codex CLI:

```json
{
  "mcpServers": {
    "airalogy-2.0": {
      "url": "http://127.0.0.1:8000/api/mcp",
      "headers": {
        "Authorization": "Bearer aira2_<your_scoped_token>"
      }
    }
  }
}
```

3. Verify the full 7-stage external agent workflow automatically using the bundled smoke runner:

```bash
uv run python scripts/mcp-e2e-smoke.py --base-url http://127.0.0.1:8000
```

## 5. Portable `.aira` Backups & Optional v0.6 Legacy Migration

- **Native 2.0 Export / Import**: Click `Export .aira` on any protocol in **Protocols** (or under **Records -> Batch Import & Snapshots**) to package protocol source, compiled IR, records, and SHA-256 blobs. Importing into another project verifies every artifact SHA-256 and preserves identical `ir_digest` and portable `content_digest`.
- **Migrating from 1.x / v0.6**: Use the **Legacy Import** sidebar item (provided by optional plugin `airalogy.compat-v06`) to statically translate legacy `.aira` archives without executing `model.py`. Once migration is complete, disable `airalogy.compat-v06` in **Plugins** to remove all legacy tooling from UI and MCP.

## 6. Release Gate Verification Checklist (`2.0.0-alpha.1`)

- [x] `uv run pytest -v` passes 100% including live PostgreSQL 16 multi-schema isolation & Alembic `0001 -> 0002` roundtrip
- [x] Zero 1.x legacy leakage in core (`test_zero_legacy_v1_leakage_in_core`)
- [x] Zero domain plugin coupling in core (`test_zero_domain_coupling_in_kernel_host_api_and_web_shell`)
- [x] `pnpm test:all` passes 7/7 typechecks, 17/17 Vitest tests, and pure Vue 3 bundle guard (zero React/Monaco/SeqViz)
- [x] `scripts/mcp-e2e-smoke.py` passes all 7 live HTTP stages against running server
- [x] `deploy/single-lab/Dockerfile.api` and `Dockerfile.web` build cleanly & `docker compose config` passes

## 7. Known Alpha Boundaries (Planned for Beta / GA)

- Local filesystem content-addressed blob storage (`LocalArtifactStore`); S3/MinIO object store adapter planned for multi-node deployments.
- Asynchronous `remote-job` queue backend (Redis/Celery or Postgres `SKIP LOCKED` worker) planned after single-lab alpha feedback.
- Per-project user invitation & SSO/OIDC federation planned for multi-lab production rollouts.
