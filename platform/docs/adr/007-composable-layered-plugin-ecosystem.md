# ADR-007: Composable Layered Plugin Ecosystem (Type Inheritance, Extension Points & Sandboxed Inter-Plugin Bridge)

- **Status**: Accepted & Implementing (2026-12-12)
- **Date**: 2026-12-12
- **Relates to**: [ADR-001](001-modular-monolith-contracts.md), [ADR-003](003-plugin-boundaries-secrets-and-widget-contracts.md), [ADR-005](005-prepare-commit-command-lifecycle.md), [ADR-006](006-aimd-versioning-canonical-compilation-and-run-context.md)

---

## Context

After ADR-001 through ADR-006 separated business domains out of Platform Core, an audit of the 14 shipped plugins revealed a flat **star topology of 1:1 legacy silos** (`0` inter-plugin dependencies):

1. Every official plugin depended solely on `airalogy.core` (`official.py`), forcing vertical duplication across domains.
2. Static controlled vocabularies (`airalogy.cn-demographics`) had to ship full Python validator functions and Shadow DOM npm bundles duplicating `airalogy.core/enum`.
3. `airalogy.llm` hardcoded DASGIP *E. coli* tryptophan fermentation curve labels, prompts, and diagnostics directly inside the LLM runtime.
4. `airalogy.workflows` hardcoded `kind in ["manual", "protocol", "analysis"]` and `^airalogy\.core\/` scalar regexes, blocking both external step kinds and derived scalar types.
5. `airalogy.inventory` and `airalogy.knowledge` exposed zero protocol reference types (`entity-ref` lookup hardcoded `"protocols.list"`), and third-party instrument plugins (`acme.example`) had to rebuild measurement readings and calibration storage from scratch.
6. `ExtensionHost` lacked topological startup/shutdown ordering (alphabetical state restoration in `app.py` broke dependent disable ordering), type derivation resolution, declarative extension-point validation, and a sandboxed inter-plugin command bridge.

---

## Decisions

### 1. Three-Layer Composable Plugin Taxonomy (`manifest_version: 1`, Additive)

Classify plugins into explicit architectural layers (optional `layer` field on `plugin.manifest.schema.json`):

- **L0 `core` (`airalogy.core`)**: Derivable primitive & reference types (`enum`, `string`, `decimal`, `integer`, `file-ref`, `entity-ref`, `record-ref`) plus the core `airalogy.core/entity-providers` extension point.
- **L1 `foundation`**: Reusable scientific & platform capability bases exposing derivable types, services, and `extension_points` (`airalogy.measure`, `airalogy.llm`, `airalogy.workflows`, `airalogy.inventory`, `airalogy.code`, `airalogy.timer`).
- **L2 `domain`**: Vertical scientific/lab specializations composing L1 foundations (`airalogy.bioprocess`, `airalogy.bio`, `airalogy.analysis`, `airalogy.knowledge`, `airalogy.meetings`, `airalogy.quiz`, `airalogy.finance`, `acme.example`).
- **L3 `pack`**: Zero-code / low-code declarative preset packs (`airalogy.cn-demographics`) deriving types purely via `extends` + `preset_params` with zero frontend bundle and zero custom validator code.

### 2. Type Specialization (`extends` + `preset_params`) & Materialized Kernel Purity

- `type_contribution` in `spec/plugin.manifest.schema.json` uses Draft 2020-12 conditional validation: base types require the full 5-in-1 contract, while derived types declaring `extends: "<parent_type_uri>"` inherit `wire_value_schema`, `param_schema`, `validator`, `serializers`, `widgets`, and `fallback` with optional overrides and bound `preset_params`.
- `ExtensionHost.active_type_registry()` resolves the `extends` DAG topologically (cycle-checked, max depth 4) and materializes effective `CoreTypeDescriptor` objects (`base_type_uri`, `root_type_uri`, merged `preset_params`, effective `wire_schema`, chained validators, inherited tabular codecs).
- **Kernel Purity & `ir_digest` Reproducibility**: `protocol-kernel` never imports plugins; `TypeRegistry.export_type_contracts()` serializes materialized derived contracts so CLI, API, and `.aira` archives produce byte-for-byte identical `ir_digest`s.
- **Wire Tag & Reference Safety**:
  - Core-rooted derivations (`root_type_uri` in `airalogy.core/*`) preserve Kernel wire envelopes (`string`, `number`, `airalogy.core/file-ref`, `airalogy.core/entity-ref`, `airalogy.core/record-ref`) and narrow constraints from `preset_params`. `core_references.py` and both Python/TS `validate_record_envelope` verify both `root_type_uri` and wire `val.type_uri == "airalogy.core/file-ref"` so derived file types never bypass SHA-256 artifact integrity checks.
  - Plugin-object derivations rebind `properties.type_uri.const` to the derived `type_uri` (and re-stamp `tabular_decode` output) while chaining `[parent_validator, child_validator]`.

### 3. Hard vs. Optional Dependencies & Topological Lifecycle

- `dependencies.plugins[]` supports optional `"optional": true` (default `false`).
- Cross-plugin `contributes.types[].extends` requires a **hard** dependency (`optional: false`); cross-plugin `contributes.extensions[].point` requires an explicit dependency (`optional: false` or `optional: true`).
- `ExtensionHost` rejects dependency cycles fail-closed, auto-disables plugins with missing hard dependencies on discovery, and exposes topological ordering so `_restore_persisted_plugin_states()` disables in reverse topological order and enables in forward topological order.

### 4. Schema-Validated Extension Points & Sandboxed `ctx.host.plugins` Bridge

- Foundation plugins declare `extension_points` (`id: "<plugin_id>/<slug>"`, JSON Schema Draft 2020-12 `schema`). Upper plugins contribute JSON-serializable `contributes.extensions` (`point`, `id`, `data`) validated fail-closed by `ExtensionHost`. Raw cross-plugin Python callbacks are forbidden.
- `HostAdapter` / `GuardedHostAdapter` adds `ctx.host.extensions.list(point_id)` and `ctx.host.plugins.query(op_id, args)` / `execute(op_id, args)`:
  1. Caller must declare `"plugins:invoke"` in `permissions.host_adapter` and have a declared dependency or active extension-point relationship with target.
  2. Host evaluates `evaluate_token_access` against the end-user's token/session grant (zero privilege escalation).
  3. Target executes inside its own `GuardedHostAdapter` and isolated `ScopedPluginStorage` (`plugin_<target>`).
  4. `plugins.execute` is forbidden when `ctx.dry_run == True` (preserving ADR-005 Prepare/Commit guarantees), requires direct execution mode (never spawns hidden nested approval tickets), and guards against call cycles (max depth 4).

### 5. Frontend Zero-JS Widget Inheritance, Delegation & Entity Providers

- `WidgetRegistry` walks `extends` chains to mount ancestor widgets with merged `preset_params` (zero JS bundle required for preset packs) and injects `mountBaseWidget` into `ExtendedWidgetContext` for wrapper widgets.
- `ui_bootstrap_payload()` exposes active `extensions` and plugin dependency/extension metadata (`layer`, `dependencies`, `dependents`, `extension_points`).
- `airalogy.core/entity-ref` queries active `airalogy.core/entity-providers` dynamically, turning derived `*-ref` types (`airalogy.inventory/lot-ref`, `airalogy.knowledge/sop-ref`, etc.) into live searchable protocol pickers.
