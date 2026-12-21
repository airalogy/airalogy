# Airalogy Platform 2.1 (`2.1.0-alpha.1`)

Airalogy 2.1 is a **100% strict full-stack TypeScript (Bun + pure ESM)** contract-first scientific protocol, electronic lab notebook (ELN), and AI-agent collaboration platform (see [ADR-008](docs/adr/008-clean-slate-fullstack-typescript-architecture.md)). Python exists **only** as an optional, zero-SDK scientific compute sidecar (`tools/python-worker/runner.py`) for user protocol scripts declaring `runtime = "python-worker"`.

Built around four language-neutral JSON Schema Draft 2020-12 contracts:

1. `spec/protocol.ir.schema.json` — Deterministic Protocol IR (`protocol.ir.json`) compiled identically in Browser, CLI, and Server via `@airalogy/protocol-kernel`.
2. `spec/record.envelope.schema.json` — Versioned Record Envelope distinguishing `draft` vs `committed`, keyed `data`/`steps`/`checks`/`derived`/`provenance`, and dual RFC 8785 JCS SHA-256 digests (`content_digest` + `revision_digest`).
3. `spec/plugin.manifest.schema.json` — Unified single-package TypeScript & zero-code declarative pack manifests (`L1`–`L3`) with multi-tier physical sandboxing (Tier-1 Zero-Code, Tier-2 QuickJS-WASM, Tier-3 Scrubbed Bun Worker IPC, Opaque-Origin CSP Iframe UI).
4. `spec/command.manifest.schema.json` — Unified `query`/`command` operation contract shared across Web UI, CLI, and Next-Gen Streamable HTTP MCP (`/api/mcp`, `2025-03-26`) with adaptive `find_tools`, sandboxed QuickJS-WASM `run_code` batching, hierarchical scoped tokens, and a Global Approval Inbox.

## Documentation & Agent Manuals

- [AGENTS.md](AGENTS.md) — AI Agent Operating Manual & Invariants
- [Airalogy 2.0 Design System & UI Constitution (`design.md`)](design.md) — Dieter Rams × Edward Tufte UI/UX principles, canonical tokens, 3-tier optical centering, and anti-dashboard guardrails
- [skills/airalogy/SKILL.md](skills/airalogy/SKILL.md) — Official External AI Agent Skill (MCP + CLI + Agent Visual Lens)
- [docs/subsystems/README.md](docs/subsystems/README.md) — Subsystems Index
- [LESSONS.md](LESSONS.md) — Hard-Won Engineering & Security Lessons
- [ADR-008: Clean-Slate Full-Stack TypeScript Architecture](docs/adr/008-clean-slate-fullstack-typescript-architecture.md)
- [CHANGELOG.md](CHANGELOG.md)
- [Docker Compose deployment with one or two application servers](deploy/single-lab/README.md)

## Repository Layout

```text
airalogy-platform-2.0/
├── .github/workflows/ci.yml   # Full-Stack TS + PG16 + Guard Tests + MCP E2E + Single Binary + Docker
├── spec/                      # Canonical JSON Schema Draft 2020-12 contracts
├── packages/
│   ├── spec/                  # Zero-I/O isomorphic Ajv validators, expr-v1 evaluator, JCS SHA-256
│   ├── protocol-kernel/       # Zero-I/O isomorphic AIMD/TOML compiler, RecordEngine, diff, compat, migrator
│   ├── plugin-sdk/            # Unified TypeScript Plugin SDK (manifests, builders, HostAdapter contracts)
│   ├── plugin-sdk-web/        # Shadow-DOM dom-mount-v1 + deterministic fallback SDK
│   ├── sandbox/               # Tier-2 QuickJS-WASM + Tier-3 Bun IPC Worker Host + PythonWorkerBridge
│   ├── extension-host/        # Topological DAG, Tier-1 zero-code packs, ADR-005 Prepare/Commit, ADR-007 Bridge
│   ├── web-shell/             # Pure Vue 3 ELN & Workbench (real browser kernel, Error Boundaries, CSP iframe)
│   └── guard-tests/           # Mechanical architecture, zero-Python-host, zero-coupling & fail-closed guards
├── plugins/                   # Bundled TypeScript plugins, release inventory and declarative packs
├── apps/
│   ├── server/                # Thin Hono + Bun/Node server (PostgreSQL 16 + SQLite, MCP Hub, .aira, embedded Web)
│   └── cli/                   # Unified `airalogy` CLI + `bun build --compile` single-binary target
├── tools/python-worker/       # Optional pure-stdlib zero-SDK scientific Python compute runner (`runner.py`)
├── deploy/single-lab/         # Production PostgreSQL 16 + Bun Server (+ optional Nginx) Docker Compose stack
├── scripts/                   # `sync-spec-schemas.mjs`, `mcp-e2e-smoke.ts`, `build-binary.sh`
└── contract-tests/            # Golden cross-language fixtures, determinism, & web bundle budget suites
```

## Quick Start & Verification

```bash
# Install and run full build + strict typecheck + all 7 test suites
pnpm install
pnpm test:all

# Start single-port server (API + MCP + embedded Web UI) on SQLite
bun apps/server/dist/main.js

# Run live external 7-stage MCP E2E smoke test (including find_tools & QuickJS run_code)
# Only on a disposable instance. Creates a temporary lab and sample records.
bun scripts/mcp-e2e-smoke.ts --base-url http://127.0.0.1:8000 --new-lab

# Build the standalone CLI and API server
pnpm build:binary
```

## Choosing a distribution

The single binary compiles protocols, validates records and can serve an authenticated API.
With no Web Shell present, `GET /` reports `api-only`. To serve built assets, specify
`airalogy serve --web-dir /path/to/web-shell/dist`. For a complete workspace with matching
plugins, Bun workers, Web Shell and maintenance tools, use the
[single-lab Compose stack](deploy/single-lab/README.md). The optional Python runner needs
its own runtime and scientific dependencies.

Run `bash scripts/smoke-binary.sh ./dist/airalogy` to check the binary in an empty directory.
For a deployment rehearsal, build the three local images as shown in
[CI](.github/workflows/ci.yml), then run `bash scripts/smoke-single-lab.sh ci-test`.
Pass a previous local server image tag as a second argument to exercise an upgrade.
The script creates two temporary Compose projects and removes their volumes on exit.
Use [the two-server overlay](deploy/single-lab/README.md#two-application-servers) to run
two Bun processes behind nginx with shared PostgreSQL and storage. Run
`bash scripts/smoke-multi-instance.sh ci-test` to exercise simultaneous startup, cross-server
writes and event replay, Linux worker isolation and loss of either server.

### Plugin releases

Only reviewed code packages listed in [plugins/bundled.json](plugins/bundled.json)
can run in process. Keep their manifest IDs and versions in sync with the inventory
and rebuild both server and Web images together. CI compares bundled contributions
with the emitted `plugin-inventory.json`. An incompatible page shows a reload prompt.
Incompatible widgets use their declared fallback.

`AIRALOGY_PLUGIN_DIRS` replaces the default search path with a comma-separated list.
Include the absolute release plugin directory to retain bundled plugins. Extra
directories accept declarative packs or data-only worker registrations. A worker
needs a valid manifest, matching commands and a local Bun entry point. See the
[worker registration example](plugins/example/src/worker.registration.json).
The bundled example includes reviewed migrations and native type metadata, which
external directories cannot register. Worker UI pages use an opaque CSP iframe.

### Worker isolation

Keep installation directories under release control. Each third-party worker receives
a private, read-only snapshot of its entry point and the optional `workerFiles` list
from its registration. List dependencies relative to the entry point directory.
Use plain JS, TS, JSON or WASM files, at most 256 additional files and 32 MiB total.
Bundle dependencies ahead of time. Links, parent traversal and automatic package
installation are rejected. The host mediates storage and artifact operations over RPC.

Linux workers require x86-64 or ARM64, [Landlock](https://docs.kernel.org/userspace-api/landlock.html)
ABI 3 or newer and `libseccomp.so.2`. The runtime image supplies the library. The host
kernel must permit both policies. The launcher restricts file access to the snapshot
and runtime dependencies and applies a [seccomp](https://man7.org/linux/man-pages/man2/seccomp.2.html)
system call allowlist before importing plugin code. Workers cannot open network sockets
or write files directly. For local macOS development the launcher requires the deprecated
[`sandbox-exec`](https://manp.gs/mac/1/sandbox-exec) utility and a deny-by-default profile.

If the sandbox cannot start, the server refuses the worker. Environment filtering,
timeouts, frame limits and memory checks remain active. These controls apply to
`third_party_worker` code. Protocol Python jobs and reviewed in-process extensions
have separate trust boundaries. Installation remains an operator action.
