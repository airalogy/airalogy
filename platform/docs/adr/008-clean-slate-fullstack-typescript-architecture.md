# ADR-008: Clean-Slate Full-Stack TypeScript Architecture & Multi-Tier Sandbox

- **Status**: Accepted & Implementing (2026-12-12)
- **Date**: 2026-12-12
- **Relates to**: [ADR-001](001-modular-monolith-contracts.md), [ADR-003](003-plugin-boundaries-secrets-and-widget-contracts.md), [ADR-005](005-prepare-commit-command-lifecycle.md), [ADR-006](006-aimd-versioning-canonical-compilation-and-run-context.md), [ADR-007](007-composable-layered-plugin-ecosystem.md)

---

## Context

After establishing the four language-neutral JSON Schema Draft 2020-12 contracts (`protocol.ir`, `record.envelope`, `plugin.manifest`, `command.manifest`) and the layered L0–L3 plugin ecosystem (ADR-001 through ADR-007), operating Airalogy 2.0 with a Python host (`FastAPI` + `SQLAlchemy` + `Alembic` + Python `protocol-kernel` / `extension-host`) alongside a TypeScript frontend (`Vue 3` + `plugin-sdk-web`) exposed structural friction under our core product assumptions:

1. **AI-Agent-First Development & Plugin Generation**: Dynamic typing in Python lets AI agents ship subtle key/type/null mismatches that surface only at runtime, while maintaining dual Python + TypeScript packages (`pyproject.toml` + `package.json`, `uv.lock` + `pnpm-lock.yaml`) doubles context fragmentation and error rates.
2. **Untrusted In-Process Plugin Execution**: Running third-party or AI-generated Python plugins inside the CPython host process cannot physically prevent escaping `GuardedHostAdapter` / `ScopedPluginStorage`.
3. **Multi-Compiler & Multi-Device Drift**: Lab benches, mobile PWAs, offline workstations, and desktop deployments cannot run CPython locally; keeping an approximate frontend compiler (`draftPreviewIr.ts`) alongside the Python kernel caused `ir_digest` and tabular contract drift (ADR-006).
4. **Scientific Python Scope Is Narrow**: An audit of all 16 official/example plugins showed zero scientific Python dependencies in host/plugin code; only protocol-level `python-worker` compute scripts (e.g., DASGIP Matplotlib fermentation kinetics) actually require Python scientific packages.

We also evaluated adding a Rust/WASM kernel layer and intentionally chose **zero Rust right now** to avoid re-introducing dual-language build/FFI maintenance overhead while achieving memory-isolated sandboxing via QuickJS-WASM (`quickjs-emscripten`) and single-binary distribution via Bun (`bun build --compile`).

---

## Decisions

### 1. Single Primary Language: Strict Full-Stack TypeScript (Bun + Pure ESM)

- **Pure Zero-I/O Isomorphic Core (`@airalogy/spec`, `@airalogy/protocol-kernel`)**:
  - Zero `node:*` or DOM-only dependencies; identical bytecode runs across Center Server, Browser/PWA, Web Worker, CLI, and Edge nodes.
  - Eliminates `draftPreviewIr.ts`, `packages/spec-python`, Python `protocol-kernel`, and dual-language validation drift permanently.
  - `@airalogy/spec` embeds compiled schemas directly so validation works in browsers and `bun build --compile` single binaries without filesystem lookups.
- **TypeScript Modular Monolith Host (`@airalogy/extension-host`, `apps/server`, `apps/cli`)**:
  - Built on **Bun** + **Hono** + **Drizzle ORM** (dual dialect: **PostgreSQL 16** with `plugin_<slug>` schema isolation for cloud/lab center servers; **SQLite (`bun:sqlite`)** for single-binary local lab boxes, offline edge nodes, and fast parallel integration tests).
  - Supports single-port embedded `web-shell` static asset serving (`airalogy serve`) as well as split Nginx/CDN deployment.
  - Compiles to standalone single-file binaries via `bun build --compile`.

### 2. Three-Tier Plugin & Sandbox Isolation Model (No Trust by Default)

1. **Tier 1 — Zero-Code Declarative Packs (`L3` & Preset `L2`)**:
   - Pure `plugin.manifest.json` using `extends`, `preset_params`, `contributes.extensions`, and `expr-v1`.
   - Zero executable code, 100% static schema validation, zero attack surface, instant hot reload.
2. **Tier 2 — QuickJS-WASM Zero-Capability Micro-Sandbox (`@airalogy/sandbox`)**:
   - Pooled WASM-isolated QuickJS engine (`quickjs-emscripten`) with zero filesystem, zero network, zero env/import access, deterministic clock/math, hard memory limits (`64 MiB`), call-stack limits, and CPU wall/instruction interrupts (`50 ms` validators, `5 s` `ts-sandbox` assigners, `30 s` MCP `run_code`).
   - Executes untrusted/AI-generated type validators, tabular codecs, `ts-sandbox` protocol assigners, and MCP `run_code` scripts safely on both server and browser.
3. **Tier 3 — Supervised Out-of-Process Bun Worker Host & Opaque-Origin CSP UI Sandbox**:
   - Official `L0`/`L1` plugins run in-process behind `GuardedHostAdapter` (enforced by AST import-boundary guards).
   - Third-party / untrusted stateful plugins (`trust_tier = "third_party_worker"`, `execution_mode = "bun_worker"`) run in a supervised child Bun process over credit-backpressured JSON-Lines IPC (`wireLineMax` frame cap, per-call `AbortSignal` timeouts, zero DB credentials; all storage/plugin/secret calls proxied through `GuardedHostAdapter`).
   - Frontend UI uses two tiers: Shadow DOM `dom-mount-v1` + per-slot **Error Boundary** for trusted inline widgets, and opaque-origin CSP iframe sandboxing (`Content-Security-Policy: sandbox allow-scripts` **without** `allow-same-origin`, `connect-src 'none'`, per-session HMAC capability token + typed `postMessage` bridge) for untrusted domain plugin pages and AI-generated artifacts.

### 3. Unified Single-Package Plugin Format

- Every code plugin under `plugins/<name>/` consolidates into a single TypeScript package (`package.json` + `plugin.manifest.json` + `src/shared.ts`, `src/server.ts`, `src/web.ts`).
- Putting type `validator` and `tabularCodec` in `src/shared.ts` makes custom plugin validation and CSV cell decoding isomorphic across Server and Browser offline execution.
- Pure L3 packs (`plugins/cn-demographics/`) contain only `plugin.manifest.json` with zero build step and zero code.

### 4. Standalone Zero-SDK Python Scientific Compute Sidecar

- Python is completely removed from the platform host, CLI, and all 16 official/example plugins.
- Protocol assigners explicitly declaring `runtime.kind = "python-worker"` execute via a standalone ~220-line pure-stdlib `tools/python-worker/runner.py` spawned on demand under `uv run` with staged input/output `FileRef` directories and strict JSON-RPC framing.

### 5. Next-Gen Streamable HTTP MCP Hub (`find_tools` + `run_code`)

- Retains unified `command.manifest`, hierarchical fine-grained token grants, ADR-005 Two-Phase `Prepare / Commit`, and Global Approval Inbox.
- Adds adaptive **On-Demand Tool Discovery** (`find_tools` with bilingual CJK/English matching + `call_tool`, keeping high-frequency core operations tagged `alwaysLoad`) and **QuickJS-WASM Sandboxed `run_code`** batch orchestration (max 50 calls, concurrency 8, 40 KB output cap, enforcing every token grant and approval policy).

### 6. Fail-Closed vs. Fail-Open Discipline & Mechanical AI-Agent Guardrails

- **Fail-Closed**: Cryptographic digests (JCS SHA-256), token grants, unreadable configs/manifests, `Prepare / Commit` preconditions, `dry_run` mutation blocks, cross-schema SQL guards, and sandbox capability checks.
- **Fail-Open**: Non-critical UI widget/page rendering crashes (isolated Error Boundary + deterministic fallback) and optional telemetry/observers.
- **Mechanical Guard Suite (`packages/guard-tests`)**: Enforces AST dependency boundaries, zero `node:*`/DOM imports in `@airalogy/protocol-kernel`, API/CLI/MCP command parity, fail-closed parsing invariants, and strict `web-shell` core bundle size budgets on every CI run.
