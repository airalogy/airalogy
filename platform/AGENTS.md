# Airalogy Platform 2.1 — AI Agent Operating Manual (`AGENTS.md`)

Airalogy Platform 2.1 is a **100% strict full-stack TypeScript (Bun + pure ESM)** contract-first research platform (see [ADR-008](docs/adr/008-clean-slate-fullstack-typescript-architecture.md)). Python exists **only** as an optional, zero-SDK scientific compute sidecar (`../kernel/tools/python-worker/runner.py`) for user protocol scripts declaring `runtime = "python-worker"`.

Work from `platform/`. The [kernel workspace](../kernel/README.md) owns the shared packages, schemas, plugin catalog, example protocols and compute runner. Keep these sources in one place. Run `pnpm install --frozen-lockfile` from `platform/` to install both workspaces.

## 1. Architecture Map & Strict Boundaries

Read [docs/subsystems/README.md](docs/subsystems/README.md) before modifying cross-cutting modules, and **MUST read [design.md](design.md)** before creating or modifying any UI view, SDK control, or plugin web page (`packages/web-shell`, `../kernel/packages/plugin-sdk-web`, `../kernel/plugins/*/src/web`).

| Layer | Packages | Hard Mechanical Invariant (Enforced by `@airalogy/guard-tests` and `@airalogy/platform-guard-tests`) |
|---|---|---|
| **Contracts** | `../kernel/spec/*.schema.json`, `@airalogy/spec` | Zero `node:*` imports; embedded schemas match `../kernel/spec/*.schema.json` byte-for-byte (`pnpm sync:schemas`) |
| **Isomorphic Kernel** | `@airalogy/protocol-kernel` | Zero `node:*` and zero DOM imports; compiles AIMD/TOML & evaluates `expr-v1` identically in Browser, CLI, and Server |
| **Plugin SDK** | `@airalogy/plugin-sdk`, `@airalogy/plugin-sdk-web` | Typed manifest/operation/widget/page contracts (`dom-mount-v1`) |
| **Physical Sandbox** | `@airalogy/sandbox`, `../kernel/tools/python-worker/runner.py` | Tier-2 QuickJS-WASM (validators, `ts-sandbox`, MCP `run_code`), Tier-3 scrubbed Bun IPC worker (`third_party_worker`), zero-SDK Python compute runner |
| **Extension Host** | `@airalogy/extension-host` | Topological DAG, Tier-1 zero-code packs, ADR-005 Two-Phase Prepare/Commit, ADR-007 inter-plugin bridge |
| **Thin Server & CLI** | `@airalogy/server`, `@airalogy/cli` | Zero domain coupling; Hono + PostgreSQL 16 / SQLite; Multimodal Streamable HTTP MCP (`/api/mcp` with `find_tools`, `run_code`, & `ui__*` visual tools); Agent Visual Lens (`/api/visual/*`, `airalogy visual`); opaque-origin CSP iframe (`/_sandbox/plugin/*`) |
| **Web Shell** | `@airalogy/web-shell` | Pure Vue 3; core JS `< 512 kB`; zero React/Monaco/SeqViz; per-slot Error Boundaries; Shadow-DOM `window.__AIRALOGY_VISUAL__` & Topbar Agent Lens; zero hardcoded plugin imports; strict [design.md](design.md) Unigrid & Top-Layer contract (`designContract.test.ts`) |
| **Plugins (L1–L3)** | `../kernel/plugins/*` | Single unified TS package per plugin (or zero-code `plugin.manifest.json` pack); never import sibling plugin internals; Shadow DOM pages MUST use `AIRALOGY_DESIGN_TOKENS_CSS` / `CONTROL_PLANE_CSS` / `projectPage()` and `mountChoiceControl()` (zero visible `<select>`/`<datalist>` or foreign palettes) |

## 2. Fail-Closed vs. Fail-Open Discipline

- **Security, integrity, and schema boundaries ALWAYS fail closed**:
  - Invalid manifest / command schema / token grant / digest / revision chain / cross-schema SQL / untrusted worker timeout or OOM -> immediate typed rejection (`OperationError` / `SandboxViolationError`), zero partial writes.
  - Third-party plugins (`trust_tier = "third_party_worker"`) are forbidden from `execution_mode = "in_process_pure"` and must isolate UI via `sandbox_mode = "csp-iframe"` (no `allow-same-origin`).
- **UI rendering and non-critical previews fail gracefully**:
  - Missing Type Plugin widgets fall back deterministically via `fallback` spec (`text_template` / `file_card` / `json_tree`).
  - Crashing widget slots are trapped by `WidgetSlot.vue`'s per-slot Error Boundary without white-screening the protocol notebook.

## 3. Authoring & Modifying Plugins (AI-Agent Pyramid)

1. **80% Scenario / Vocabulary Plugins (L3)**: Prefer a **zero-code declarative pack** (`plugin.manifest.json` with `derivedType` inheriting `airalogy.core/enum`, `airalogy.measure/reading`, `airalogy.core/entity-ref`, etc.). Zero JS, zero attack surface, instant reload.
2. **15% Interactive / Stateful Plugins (L1/L2)**: Single TypeScript package under `../kernel/plugins/<slug>/` with `package.json`, `src/server.ts`, optional `src/web/index.ts` & `src/web/page.ts`, and `sqlMigrations` strictly scoped to `plugin_<slug>` (using `{{table:<name>}}`).
3. **5% Heavy Scientific Compute**: Put protocol-level NumPy/SciPy/Matplotlib scripts inside the protocol bundle (`workers/*.py`) invoked via `runtime = "python-worker"` — never add Python dependencies to the platform host.

## 4. Verification Commands

Run before declaring any task done:
```bash
pnpm sync:schemas        # Regenerate embedded JSON schemas if ../kernel/spec/*.schema.json changed
pnpm test:all            # Build all packages + plugins + web-shell, strict typecheck, contract tests, guard tests, unit/integration tests
pnpm eval:self           # Run PR-04 10-scenario BioPharma self-evaluation (milestone bits, zero Info-Move & security/UX guards)
bun scripts/mcp-e2e-smoke.ts --base-url http://127.0.0.1:8000
```

See [LESSONS.md](LESSONS.md) for hard-won runtime and security gotchas.
