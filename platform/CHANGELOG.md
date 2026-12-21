# Changelog

All notable changes to **Airalogy Platform 2.0** are documented in this file.

## [Unreleased]

### Added

- Sign in with email and password, manage sessions, and switch between labs with independent roles, plugins, AI models and credentials.
- Try fields and calculations on the Visual Canvas, paste rows for review and opt individual fields in or out of recent value suggestions.
- Use DeepSeek research and attachment skills from Co-Pilot, dictate a prompt or listen to a reply.
- Share focus with Co-Pilot or a paired external agent. Follow View can reveal a specific table cell, protocol step or field and report whether it appeared on screen.

### Changed

- Simplified Overview and project switching. The Tools launcher can move between the sidebar and top bar, with shortcuts for frequently used tools.
- AI settings open the relevant integration directly. Magpie and New API now start disabled by default.
- Web collaboration uses account invitations. Scoped keys for scripts and instruments live under Developer.

See the [December 17 development notes](docs/progress/2026-12-17.md) for the Mendel example lab, verification results and remaining work.

## [2.1.0-alpha.1] - 2026-12-12

Clean-slate architectural upgrade to **100% Strict Full-Stack TypeScript (Bun + pure ESM)** with multi-tier physical sandboxing and Next-Gen MCP orchestration ([ADR-008](docs/adr/008-clean-slate-fullstack-typescript-architecture.md)), while preserving 100% compatibility with all four canonical JSON Schema Draft 2020-12 contracts and golden RFC 8785 JCS SHA-256 fixtures.

### Added
- **True Isomorphic Kernel (`@airalogy/protocol-kernel`, `@airalogy/spec`)**: Zero `node:*` and zero DOM imports — Browser, CLI, and Server compile AIMD 1.0/2.0 + TOML and compute JCS SHA-256 digests identically; deleted the 725-line approximate `draftPreviewIr.ts` fallback in `web-shell`.
- **Multi-Tier Physical Sandbox (`@airalogy/sandbox`)**:
  - Tier 1: Zero-code declarative packs (`plugins/cn-demographics/plugin.manifest.json`).
  - Tier 2: QuickJS-WASM micro-sandbox (`QuickJsSandbox`) with hard CPU interrupt, heap memory caps, zero ambient host globals, supporting type validators, `ts-sandbox` assigners, and MCP `run_code`.
  - Tier 3: Supervised Bun child-process worker host (`BunPluginWorkerHost`) with scrubbed env, JSON-Lines IPC, timeout termination, and bidirectional `GuardedHostAdapter` RPC (`acme.example`).
  - Optional standalone zero-SDK scientific Python compute sidecar (`tools/python-worker/runner.py` + `PythonWorkerBridge`), verified end-to-end on `examples/dasgip-fermentation-2.0`.
- **Thin TS Server & Unified CLI (`@airalogy/server`, `@airalogy/cli`)**:
  - Hono server with dual-dialect PostgreSQL 16 + SQLite (`bun:sqlite` / `node:sqlite`), autonomous per-plugin SQL migrations + runtime SQL jail, `scrypt` auth/RBAC, AES-256-GCM project secrets, CAS artifacts, pure-JS `fflate` `.aira` archives, single-port static `web-shell` hosting, and `bun build --compile` single-binary target.
  - Next-Gen Streamable HTTP MCP Hub (`/api/mcp`, `2025-03-26`) with adaptive `?mode=on-demand`, bilingual `find_tools`, `call_tool`, and sandboxed QuickJS-WASM `run_code` batch orchestration.
  - Opaque-origin CSP iframe UI sandbox (`/_sandbox/plugin/:token/index.html`, zero `allow-same-origin`, `connect-src 'none'`) and per-slot Error Boundaries in `WidgetSlot.vue`.
- **Unified Single-Package TS Plugins**: Migrated all 16 plugins (`analysis`, `bio`, `bioprocess`, `cn-demographics`, `code`, `compat-v06`, `example`, `finance`, `inventory`, `knowledge`, `llm-reports`, `measure`, `meetings`, `quiz`, `timer`, `workflows`) to single TypeScript packages / zero-code packs.
- **Mechanical Guardrails & Agent Docs**: Expanded `@airalogy/guard-tests`, added `AGENTS.md`, `docs/subsystems/README.md`, `LESSONS.md`, and zero-dependency `scripts/mcp-e2e-smoke.ts`.

### Removed
- Purged the entire Python platform host (`pyproject.toml`, `uv.lock`, `packages/spec-python`, `packages/protocol-kernel` Python, `packages/extension-host` Python, `packages/plugin-sdk-python`, `apps/api`, `apps/cli` Python, `apps/runtime-worker`, `contract-tests/python`, and all plugin `pyproject.toml`/`*.py` backends).

## [2.0.0-alpha.1] - 2026-12-11

First internal lab trial release of **Airalogy Platform 2.0** (Modular Monolith + Four Canonical Contracts + Pure Vue 3 AIMD Electronic Lab Notebook).

### Added

- **Step 0 — Core Contracts & Cross-Language JCS Integrity**:
  - Authored 4 JSON Schema Draft 2020-12 contracts in `spec/`: `protocol.ir.schema.json`, `record.envelope.schema.json`, `plugin.manifest.schema.json`, and `command.manifest.schema.json`.
  - Built `airalogy-spec` (Python) and `@airalogy/spec` (TypeScript) with byte-for-byte identical RFC 8785 JCS SHA-256 hashing and golden + negative regression suites.
- **Step 1 — Headless Protocol Kernel, Isolated Python Worker & CLI**:
  - Built pure static AIMD + TOML compiler (`protocol-kernel`) with zero `exec_module(model.py)`, static AST entrypoint checks, deterministic Assigner DAG topological ordering, cross-language `expr-v1` AST evaluator (Python & TS parity), compatibility diffing, and dual-digest Record Envelope validation (`draft` vs `committed`).
  - Built isolated `SubprocessPythonWorkerClient` (`apps/runtime-worker`, Python `-I` isolation + `uv` lock-hashed env cache) and `airalogy2` CLI (`apps/cli`).
- **Step 2 — Thin Platform Core, Extension Host, MCP Gateway & Pure Vue 3 Shell**:
  - Built `airalogy-plugin-sdk`, `airalogy-host` (`ExtensionHost`, `CommandRouter`, hierarchical fine-grained token grant evaluator, Global Approval Inbox), FastAPI core (`apps/api`), content-addressed SHA-256 `LocalArtifactStore`, Streamable HTTP MCP gateway (`/api/mcp`, protocol `2025-03-26`), and official `airalogy.analysis` domain plugin.
- **Step 3 — 5-in-1 Isomorphic Plugins & Zero-Coupling Auto-Discovery**:
  - Added `importlib.metadata.entry_points(group="airalogy.plugins")` backend discovery and Vite `virtual:airalogy-plugin-widgets` frontend lazy-chunk discovery with CI-enforced zero domain coupling in core.
  - Shipped `airalogy.bio` (`airalogy.bio/dna-sequence`), `airalogy.code` (`airalogy.code/source-code`), and third-party vendor reference `acme.example` (`acme.example/ph-reading`), each rendering in Shadow DOM with mandatory deterministic fallback.
- **Step 4 — Disposable v0.6 Migration Plugin & Optional Domain Modules**:
  - Added strictly isolated `airalogy.compat-v06` (`kind: "compat"`) edge adapter (AST-only `.aira` translator + fail-closed SHA-1 -> JCS SHA-256 record upgrader) guarded by CI zero-1.x-leakage audits.
  - Added optional isolated-schema domain plugins `airalogy.meetings` (`plugin_meetings`) and `airalogy.knowledge` (`plugin_knowledge`).
- **Step 5a/5b — PostgreSQL Isolation, Motion-Upgraded ELN Workbench & AIMD Lab Notebook**:
  - Added Alembic migrations (`0001_core_initial`, `0002_auth_users_sessions`), real PostgreSQL isolated plugin schemas (`"plugin_<slug>"."documents"`) + SQL FK linter, and `deploy/single-lab/` Docker Compose production stack.
  - Built `AimdNotebookRenderer` (`preview` / `entry` / `archive` modes) directly consuming `ir.document.blocks` with outline TOC, callouts, flowing inline variable pills, live `expr-v1`, interactive step countdown timers, drag-reorderable `var_table`, live authoring split-pane preview, 14-point `motion-v` interaction system, and live lazy Shadow DOM plugin widgets with hot-toggle fallback.
- **Step 6 — Real User Auth/RBAC, Portable `.aira` Archives & Live PG16 Verification**:
  - Added `scrypt` password hashing, `HttpOnly` sessions (`core_users` / `core_sessions`), `admin`/`researcher`/`viewer` RBAC, and `AuthModal`.
  - Added portable native 2.0 `.aira` export & fail-closed import preserving byte-for-byte `ir_digest` and `content_digest` across projects/instances.
  - Verified Alembic migrations and physical multi-schema isolation live against PostgreSQL 16.
- **Step 7 — CI Quality Gates, Live External MCP Smoke & Alpha Trial Readiness**:
  - Added `.github/workflows/ci.yml` (live PostgreSQL 16 pytest + live external MCP smoke + TS/Web bundle guards + Docker image builds) and `scripts/mcp-e2e-smoke.py`.
