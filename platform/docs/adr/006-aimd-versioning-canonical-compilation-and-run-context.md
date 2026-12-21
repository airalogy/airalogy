# ADR-006: AIMD Source Versioning, Authoritative Compilation, 4-Tuple Run Context & Orthogonal Status Model

- **Status**: Accepted (2026-12-11)
- **Date**: 2026-12-11
- **Relates to**: [ADR-001](001-modular-monolith-contracts.md), [ADR-002](002-heading-steps-and-timer-plugin.md), [ADR-004](004-markdown-native-plugin-first-aimd.md), [ADR-005](005-prepare-commit-command-lifecycle.md)

---

## Context

Cross-stack verification of the `AIMD -> IR -> Record` pipeline uncovered seven consistency gaps across authoring, compilation, execution, and archival display:

1. **Unpinned Run Context**: Loading a specific protocol version did not bind `protocol_version` and `ir_digest` on save, silently binding records to newer versions; switching projects while a Run form was mounted retained dirty form state across projects.
2. **Multi-Compiler Semantic Drift**: Headless CLI (`TypeRegistry()` core-only), Backend API (`ExtensionHost.active_type_registry()`), and Web Author Preview (`aimdNotebook.ts`) compiled the same protocol into different `exports.tabular_contract`s, column slugs (`Weight (kg)` -> `weight_kg` vs `weight`), and `ir_digest`s.
3. **Unversioned Source Grammar Mutation & Lossy Modernization**: Changing heading-step default checkability and contextual label inference without an `aimd_version` flag altered `ir_digest` and CSV contracts for existing AIMD 1.0 protocols while `check_ir_compatibility` still reported `compatible / patch`; client-side regex modernization dropped list-nested checks (`- - [ ] ...`), constraints, boolean literals, and existing `[fields.<id>]` types.
4. **Lost `auto_initial` User Overrides**: Frontend `userOverridden` state was never serialized into canonical `user_override` provenance entries with JCS `input_digest`, causing `RecordEngine` to overwrite user-edited values on draft save and commit.
5. **Domain Semantic Coupling & Readiness Drift in Web Shell**: Ordinary boolean outputs rendered as `PASS / FAIL`; committed records with zero QC rules showed `QC Passed`; draft records in archive views showed `Verified Experimental Record`; presence of a digest string showed `Tamper-proof signature verified`; Run Readiness miscounted empty `min_rows` table rows, optional checks, and contradictory `{#step:s required check=false}` steps; and `pending_approval` command responses displayed as saved records.

---

## Decisions

### 1. Three Independent Version Axes (`aimd_version` vs `ir_version` vs `protocol.version`)

Separate source syntax evolution from IR contract and scientific protocol SemVer:

- **`[protocol] aimd_version` (`"1.0"` | `"2.0"`, default `"1.0"` when omitted)**:
  - `"1.0"`: Strict pre-ADR-004 AIMD 1.0 grammar. Heading steps `{#step:id}` default to `checkable = true`; legacy `{{var|...}}` never infers `label` from surrounding prose; existing protocols compile to 100% identical `ir_digest` and CSV export contracts.
  - `"2.0"`: Markdown-native AIMD 2.0 grammar (minimalist `{{id}}` with `"Label:"` inference, GFM `- [ ] ... {#check:id}`, GFM `{#table:id}`, unified plugin fences, and `checkable = false` default on heading steps).
  - Contradictory `{#step:id required check=false}` (`required_check=true` with `checkable=false`) is rejected fail-closed at parse time and in `validate_protocol_ir` (Python & TypeScript).
- **`ir_version` (`"1.0"`)**: Canonical `protocol.ir.json` schema contract shared by both AIMD 1.0 and AIMD 2.0 sources.
- **`protocol.version` (SemVer)**: Domain protocol version; `check_ir_compatibility` now tracks `steps[].checkable`, `exports.tabular_contract` (`csv_compatible` + columns), and `fields.extension_blocks` so removed checkable steps or dropped CSV columns classify as `breaking / major`.

### 2. Single Authoritative Compiler & IR-Equivalence-Gated Migration

- **Plugin-Aware Deterministic `TypeRegistry` Across CLI & API**:
  - `discover_entrypoint_type_registry()` loads installed `airalogy.plugins` type descriptors and versions deterministically in both `airalogy2` CLI and `ExtensionHost`, and `TypeRegistry.export_type_contracts()` / `from_type_contracts()` allows pinning exact plugin type contracts as reproducible compiler inputs.
  - CLI and API produce byte-for-byte identical `protocol.ir.json` and `ir_digest` for all protocols and templates.
- **Authoritative Authoring Preview (`protocols.compile_preview`) & Verified Migration (`protocols.modernize_aimd`)**:
  - Add read-only query `protocols.compile_preview` so the Authoring Workbench renders live previews from the authoritative Python compiler without creating approval tickets.
  - Add structured `migrate_aimd_to_v2()` in `airalogy_kernel` (exposed via `protocols.modernize_aimd` and `airalogy2 modernize`) that parses legacy directives structurally, merges `[fields.<id>]` types/defaults/constraints losslessly, and **compares pre- and post-migration IR semantics** (vars, table columns, constraints, steps, checks, assigners, and tabular exports), aborting conversion fail-closed if any semantic drift occurs.

### 3. Pinned 4-Tuple Run Context & Strict State Isolation

Every Run session, worker evaluation, remote job submission, draft save, commit, and revision operation binds and verifies:

```text
RunContext = (project_id, protocol_id, protocol_version, ir_digest)
```

- Backend commands (`records.import_batch`, `records.evaluate`, `records.revise`, `jobs.submit`) accept `protocol_version` and `expected_ir_digest`, rejecting mismatches fail-closed with `409 protocol_context_mismatch`.
- Frontend `useRunSession` isolates form state strictly by `RunContext`; changing any of the four identifiers immediately resets dirty form state and cancels in-flight polling.

### 4. End-to-End `user_override` Provenance Preservation

- Editing any `auto_initial` (or overridable `manual`) field in Web Shell records a canonical `provenance` entry (`source: "user_override"`, `assigner_id`, `execution_id`, `input_digest` via RFC 8785 `sha256Jcs`, `stale: false`) across both record-level fields and row-scoped table cells, and restores `userOverridden` flags when resuming drafts or revising records.
- `RecordEngine.evaluate_assigners` preserves `user_override` values across draft and committed lifecycles and normalizes shorthand override provenance entries deterministically.

### 5. Four Orthogonal Status Dimensions & Typed Command Outcomes

Web Shell and `AimdNotebookRenderer` strictly decouple:

1. **Record Lifecycle**: `draft` vs `committed` vs `voided` (drafts never display `"VERIFIED RESULT"` or `"Verified Experimental Record"`).
2. **Data Integrity**: Cryptographic RFC 8785 JCS `content_digest` + `revision_digest` + `chain_verified` verification status (`verified` | `unverified` | `failed`), never inferred merely from a non-empty hash string.
3. **Run Readiness**: Derived directly from Kernel commit validation rules (validating required table `min_rows` and per-row required non-derived columns, counting only `required=true` checks and `checkable && required_check` steps, and flagging stale provenance).
4. **Assay Quality Verdict**: Only boolean fields explicitly declaring `params.role = "verdict"` (or `params.verdict = true`) render `PASS / FAIL` or drive `QC Passed / Needs Attention`; ordinary boolean fields render `true / false` and protocols without verdict rules never display `QC Passed`.

All frontend command callers consume an explicit discriminated union (`status: "executed" | "pending_approval"`), surfacing pending review tickets accurately without claiming records were persisted.

### 6. Modular Notebook Composable Architecture

Decompose `AimdNotebookRenderer.vue` into six focused composables under `packages/web-shell/src/composables/`:
`useRunSession`, `useRecordEvaluation`, `useRecordValidation`, `useAssignerExecution`, `useArtifactManager`, and `useRecordSubmission`.
