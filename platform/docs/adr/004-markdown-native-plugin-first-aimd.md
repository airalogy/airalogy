# ADR-004: Markdown-Native & Plugin-First AIMD 2.0 Grammar

- **Status**: Accepted — Amended by [ADR-005](005-prepare-commit-command-lifecycle.md) & [ADR-006](006-aimd-versioning-canonical-compilation-and-run-context.md) (2026-12-11)
- **Date**: 2026-12-11
- **Relates to**: [ADR-001](001-modular-monolith-contracts.md), [ADR-002](002-heading-steps-and-timer-plugin.md), [ADR-003](003-plugin-boundaries-secrets-and-widget-contracts.md), [ADR-005](005-prepare-commit-command-lifecycle.md), [ADR-006](006-aimd-versioning-canonical-compilation-and-run-context.md)

---

## Context

After adopting heading-attached steps (`## Title {#step:id}`) and moving domain tools into 5-in-1 plugins (ADR-002 / ADR-003), live dogfooding revealed three remaining authoring and UX friction points inherited from AIMD 1.x:

1. **Step vs. Check UI collision**: Heading steps defaulted to `checkable = true`, producing a checkbox on section headings directly competing with `{{check|...}}` QC gates (and falsely filling `Benchtop Progress` to `100%` before any measurements were entered).
2. **Reinventing native Markdown primitives**: GFM Markdown already provides native task-list checkboxes (`- [ ] ...`) and native pipe tables (`| Col A | Col B |`), yet AIMD 1.x forced verbose `{{check|id, title="...", required=true}}` and 180-character `{{var_table|id, subvars=[...]}}` directives.
3. **Inline schema clutter & fragmented plugin mounting**: Writing `{{var|equilibration_timer: airalogy.timer/countdown?, label="..."}}` mixed schema declarations into scientific prose and split plugin widgets across `{{var|...}}`, `{{var_table|...}}`, and ```` ```aimd-ext ````.

---

## Decision

Standardize **AIMD 2.0** around native CommonMark / GFM primitives + a single unified plugin-slot model, opted into explicitly via `aimd_version = "2.0"` in `protocol.toml` (`[protocol]`), while compiling to the **exact same `protocol.ir.json` (`ir_version = "1.0"`) contract**:

| Semantic Role | AIMD 2.0 Canonical Syntax (`aimd_version = "2.0"`) | Compiled IR Target |
| :--- | :--- | :--- |
| **Procedural Section (Step)** | `## 2. Spectrophotometry {#step:measure_nanodrop}` | `fields.steps[]` (`checkable=false` by default in `2.0`; contradictory `required check=false` rejected fail-closed) |
| **Explicit Human Sign-Off (Check)** | `- [ ] Elution buffer blank calibrated {#check:blank_calibrated required}` | `fields.checks[]` + `check_slot` (the **sole** checkbox interaction in the notebook; plain `- [ ]` without `{#check:...}` remains prose) |
| **Minimalist Inline Data Slot** | `- DNA Concentration: {{conc_ng_ul}}` (optional shorthand `{{conc_ng_ul: decimal}}`) | `fields.vars[]` + `var_slot` (auto-infers `label` from preceding `"Label:"` for minimalist `{{id}}` slots; full `type` / `params` declared in `protocol.toml` `[fields.<id>]`) |
| **Unified Fenced Plugin Block** | ```` ```airalogy.timer/countdown id="equilibration_timer" ```` (TOML body for `label`, `required`, `default`, and plugin `params`) | `fields.vars[]` + `var_slot` (for Type Plugins) or `fields.extension_blocks[]` + `extension_block_slot` (for Block Plugins) |
| **Native Markdown Data Table** | GFM pipe table followed by `{#table:reactions min_rows=1}` | `fields.vars[]` (`kind="table"`) + `var_table_slot` (rendered via AG Grid; column types optional inline or in `[fields.<id>.columns.<col>]`) |

### Amendments from Post-Review Audit (See ADR-006)

1. **Explicit Source Language Versioning (`aimd_version`)**:
   - Unversioned or `aimd_version = "1.0"` protocols preserve exact AIMD 1.0 semantics (heading steps default to `checkable = true`, legacy `{{var|...}}` never mutates labels via contextual inference, preserving identical `ir_digest` and `exports.tabular_contract` columns).
   - `aimd_version = "2.0"` enables Markdown-native AIMD 2.0 syntax and structural-default heading steps (`checkable = false`).
   - Source grammar version (`aimd_version`), IR contract version (`ir_version`), and scientific protocol version (`protocol.version`) evolve independently.
2. **Authoritative Compilation & IR-Verified Migration**:
   - CLI, API, and Authoring Preview share the single authoritative Python Kernel compiler with reproducible plugin type contracts (`TypeRegistry`).
   - Legacy `1.0 -> 2.0` modernization executes via structured parsing followed by mandatory pre/post-migration IR semantic comparison; any drift in field types, constraints, required checks, step checkability, assigner DAG, or export contracts aborts automatic conversion fail-closed.
3. **Kernel-Derived Readiness & Four Orthogonal Status Dimensions**:
   - Run Readiness derives directly from Kernel commit validation rules (including required table cell completion and strictly required sign-offs).
   - Record Lifecycle (`draft`/`committed`), Cryptographic Integrity (verified digests & chain), Run Readiness, and Explicit Assay Quality Verdicts (`params.role = "verdict"`) are strictly decoupled.
