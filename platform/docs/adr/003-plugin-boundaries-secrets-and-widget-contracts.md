# ADR-003: True Plugin Boundaries, Project Secret Injection & 5-in-1 Contract Closure

- **Status**: Implemented
- **Date**: 2026-12-11
- **Relates to**: [ADR-001](001-modular-monolith-contracts.md), [ADR-002](002-heading-steps-and-timer-plugin.md)

---

## Context

A comprehensive post-migration audit of Airalogy Platform 2.0 revealed several residual v1.x architectural patterns where the four JSON Schema contracts (`protocol.ir`, `record.envelope`, `plugin.manifest`, `command.manifest`) were cleanly specified, but implementation shortcuts leaked domain logic back into Core or left declared extension hooks un-wired:

1. **Hardcoded domain plugin pages in `web-shell`**: `DomainPluginView.vue` (742 lines) hardcoded all UI state, forms, and command invocations for 5 independent plugins (`airalogy.analysis`, `airalogy.meetings`, `airalogy.knowledge`, third-party `acme.example`, and disposable `airalogy.compat-v06`), leaving `contributes.routes.web_routes` unused.
2. **Domain-specific remote job in Platform Core**: `apps/api/src/airalogy_api/remote_jobs.py` hardcoded DASGIP *E. coli* tryptophan fermentation curve labels, bioprocess engineering prompts, and OpenAI-compatible HTTP dispatch (`airalogy.llm/fermentation-report`), while `contributes.jobs` in `plugin.manifest.schema.json` was never bridged to `RemoteJobManager`.
3. **Runtime credentials inside scientific `record.data`**: Carrying over v1.x `IgnoreStr` habits, `examples/dasgip-fermentation-2.0/protocol.aimd` declared `{{var|api_key}}` as a record variable with `redact_external = true`. This creates an irreconcilable paradox: returning plaintext leaks API keys in `records.list` / `.aira` exports, whereas redacting `record.data` breaks the fail-closed RFC 8785 JCS SHA-256 `content_digest`.
4. **Unclosed 5-in-1 Type Plugin contracts**:
   - `var_table` cells bypassed `<WidgetSlot mode="compact">` and rendered raw `<input type="text|number">`.
   - `RecordDiffPanel.vue` bypassed `<WidgetSlot mode="diff">` and printed `JSON.stringify(...)`.
   - `extension_block` slots (e.g., future Quiz/Workflow blocks) were dropped by `AimdNotebookRenderer.vue` and unvalidated by `RecordEngine`.
   - Frontend `WidgetSlot` did not inject a `HostAdapter` (`uploadArtifact`, `getArtifactUrl`, `invokeCommand`).
   - Types marked `tabular_supported = true` (such as `airalogy.core/file-ref`, `airalogy.timer/countdown`, `acme.example/ph-reading`) had no `tabular_encode` / `tabular_decode` hooks, causing CSV batch imports to fail 100% of the time with `422`.
   - Third-party plugins declaring `trust_tier = "third_party_worker"` (`execution_mode = "uv_worker"`) still executed type validators directly in-process inside the FastAPI host process.

---

## Decisions

### 1. True Domain Plugin Frontend Isolation (`contributes.routes.web_routes`)
- `ExtensionHost.ui_bootstrap_payload()` exposes active plugins' `web_routes` (keyed by `menu_id` and `route_path` -> `entry_esm`, `contract: "dom-mount-v1"`).
- `packages/web-shell/vite.config.ts` provides a dynamic virtual loader (`virtual:airalogy-plugin-pages`) scanning `plugins/*/web` packages that export a `dom-mount-v1` page entrypoint (`mountPage(el, ctx)`), with **zero hardcoded plugin names** in `web-shell`.
- All 5 domain plugins (`plugins/analysis/web`, `plugins/meetings/web`, `plugins/knowledge/web`, `plugins/example/web`, `plugins/compat-v06/web`) own their own Shadow-DOM/DOM page UIs and declare `contributes.routes.web_routes` in their plugin manifests.
- `packages/web-shell/src/views/DomainPluginView.vue` shrinks to a pure generic plugin-page host (~70 lines) that mounts the resolved `entry_esm` and injects a `PluginPageContext` (`orgId`, `projectId`, `protocols`, `invokeCommand`, `uploadArtifact`, `notify`, `onChanged`).

### 2. Dynamic `contributes.jobs` & Standalone `plugins/llm-reports`
- `PluginDefinition` supports `job_handlers: dict[str, JobHandler]`, and `RemoteJobManager` resolves handlers dynamically from enabled plugins in `ExtensionHost` (plus core diagnostics). Disabling a plugin immediately prevents submission of its `job_type`s.
- All DASGIP fermentation kinetics and multimodal LLM report logic (`airalogy.llm/fermentation-report`) is extracted from `apps/api/src/airalogy_api/remote_jobs.py` into a standalone official plugin `plugins/llm-reports` (`airalogy.llm`).

### 3. Host/Project Secret Store (Zero Credentials in `record.data`)
- Add persistent `core_project_secrets` table (Alembic migration `0004_project_secrets.py`) with write-only management commands (`secrets.set`, `secrets.list_keys`, `secrets.delete`). Secret values are never returned over HTTP/MCP or exported in `.aira` archives.
- `RemoteJobManager` injects the target project's configured secrets (e.g., `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`) into `JobExecutionContext.secrets` at execution time.
- Remove `api_key`, `base_url`, and `model_name` variables from `examples/dasgip-fermentation-2.0/protocol.aimd` and `protocol.toml`. Scientific records strictly store scientific data and parameters, preserving tamper-evident portable JCS SHA-256 digests without credential leakage.

### 4. End-to-End 5-in-1 Widget, Extension Block, Tabular Codec & Worker Isolation Closure
- **Frontend `HostAdapter` & Core Widgets**: Extend `WidgetMountContext` with optional `host` (`uploadArtifact`, `getArtifactUrl`, `invokeCommand`). Upgrade `coreWidgets.ts` with proper `<select>` for `airalogy.core/enum`, structured editors for `entity-ref` / `record-ref` / `json-object`, and interactive upload/preview for `file-ref`.
- **4-Mode Widget Integration**:
  - `AimdNotebookRenderer.vue` mounts `<WidgetSlot mode="compact">` inside `var_table` cells for enum/boolean/object/plugin columns, and renders `extension_block` slots via `WidgetSlot` / deterministic fallback while persisting `extension_data` on submit.
  - `RecordDiffPanel.vue` mounts `<WidgetSlot mode="diff">` for typed data and derived field diffs.
- **Extension Block Validation**: `ExtensionHost` exposes active `block_validators` to `RecordEngine` so `record.extension_data` is validated fail-closed on commit.
- **Symmetric Tabular Codecs**: `CoreTypeDescriptor` supports `tabular_encode` and `tabular_decode` functions. `core_plugin.py` delegates CSV coercion to `TypeRegistry.decode_tabular()`, and `compiler.py` enforces that only scalar core types or types with a registered `tabular_decode` codec are marked `csv_compatible`.
- **Subprocess Worker Enforcement for `third_party_worker` Validators**: `ExtensionHost.active_type_registry()` wraps `third_party_worker` type validators (`execution_mode: "uv_worker"`) in a subprocess JSON-RPC runner (`airalogy_worker`) so third-party validation code never runs in-process inside the FastAPI host!

### 5. Expanded Architectural Guardrail Tests
- Extend `test_zero_domain_coupling_in_kernel_host_api_and_web_shell()` to scan `packages/web-shell/src` (excluding starter templates) and `apps/api/src` to permanently forbid domain plugin IDs, fermentation strings, or third-party identifiers from leaking back into Platform Core or Web Shell.
