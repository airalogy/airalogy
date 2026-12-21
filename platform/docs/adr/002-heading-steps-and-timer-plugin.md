# ADR-002: Heading-Attached Steps & Standalone Timer Plugin

- **Status**: Implemented (2026-12-11)
- **Date**: 2026-12-11
- **Relates to**: [ADR-001: Modular Monolith Architecture & Four Core Contracts](001-modular-monolith-contracts.md)

---

## Context

While dogfooding Airalogy 2.0 on real-world laboratory protocols (notably the Westlake Eppendorf DASGIP fermentation protocol migrated from v0.6) and reviewing the Protocol Notebook UI, two architectural debts inherited from Airalogy 1.x surfaced:

1. **Structural duplication between AIMD `{{step|...}}` and Markdown headings (`#` / `##` / `###`)**.
2. **Domain-specific timer hardcoding (`timer_seconds` + `StepTimerPill.vue`) leaking into the thin core kernel and `web-shell`**.

Both conflict with Airalogy 2.0's core goals: natural Markdown authoring ergonomics, a strictly thin domain-agnostic kernel, and auditable scientific records.

---

## Problem 1: AIMD `Step` Duplicates Markdown Headings

### Diagnosis

In legacy AIMD syntax, authors must write separate headings for document structure and separate `{{step|id, title="...", level=...}}` tags for executable steps:

- **Duplicate titles & hierarchy**: Markdown headings already define section titles, nesting depth (`#` / `##` / `###`), and document order. Repeating `title`, `parent_id`, and `ordinal` inside `{{step|...}}` forces double maintenance.
- **Broken section containment**: `{{step|...}}` is parsed as a standalone flat block rather than owning the prose, variables, and tables underneath it, causing visual clutter (a floating step card right under a heading saying almost the same thing).
- **Real-world author friction**: In the migrated DASGIP fermentation protocol (`examples/dasgip-fermentation-2.0`), authors wrote **12 Markdown headings** and **0 `{{step}}` directives**, leaving the `Steps & Checks` view completely empty because nobody wants to maintain two parallel outlines.

### Decision: Heading-Attached Steps

Adopt **Markdown heading attribute opt-in** (aligned with Pandoc / Markdown-it `{#...}` syntax) as the canonical way to declare executable steps in Airalogy 2.0:

```markdown
## Background & Equipment

Pure informational section — remains a normal Markdown heading (not a step).

## Inoculation & Bioreactor Setup {#step:inoculation required}

Record initial parameters: {{var|record_inoculum_amount}} mL.

### Prepare Feed Medium {#step:feed_prep}

Sub-step automatically inherits `parent_id = "inoculation"` and hierarchical `ordinal`.
```

Key design rules:

1. **Opt-in semantics**:
   - Plain Markdown headings (`## Background`) stay pure document organization and do **not** pollute `fields.steps[]`.
   - Headings carrying `{#step:<id>}` (with optional flags such as `required` / `check=false`) compile into `fields.steps[]` in `protocol.ir.json`.
2. **Single source of truth for metadata**:
   - Heading text becomes `step.title` (zero duplicated `title="..."`).
   - Heading nesting (`##` -> `###` -> `####`) automatically infers `parent_id` and canonical `ordinal`.
   - Each step owns the contiguous Markdown section until the next heading of equal or higher rank.
3. **Unified Notebook UI & Outline Sync**:
   - In `AimdNotebookRenderer.vue`, step-annotated headings render with an integrated left-hand completion checkbox, subtle step badge (`STEP 01`), optional `Required` indicator, and inline bench observation note toggle directly on the `<h2>`/`<h3>` header bar — eliminating redundant floating step cards.
   - The right-hand **Lab Notebook Outline** TOC syncs live completion states (showing green check indicators next to completed step headings) and lets operators navigate and track progress in one place.
4. **Clear separation from QC Gates & legacy compatibility**:
   - `{{check|...}}` is reserved strictly for formal **QC Gates / sign-off assertions** (e.g., sterility check, replicate CV < 2%), never confused with procedural sections.
   - Legacy `{{step|...}}` remains supported only for inline sub-actions inside list items and via `plugins/compat-v06` migration (with a deprecation warning/rewrite helper in v0.6 import).

---

## Problem 2: Hardcoded Timer Violates Thin-Core Architecture

### Diagnosis

During Step 5b, `timer_seconds` was carried over into `spec/protocol.ir.schema.json` (`step_def`), `packages/protocol-kernel/src/airalogy_kernel/aimd_parser.py`, `packages/web-shell/src/utils/aimdNotebook.ts`, `packages/web-shell/src/views/ProtocolsView.vue`, and `packages/web-shell/src/components/StepTimerPill.vue`.

This creates two architectural violations:

1. **Core bloat / domain leakage**: A countdown timer is a wet-lab execution aid, not a universal protocol primitive (dry-lab bioinformatics, clinical questionnaires, and material characterization protocols do not need timers built into the IR schema or core UI shell). By the same logic, core would eventually accumulate PCR ramps, shakers, incubators, and calculators.
2. **Unaudited ephemeral state**: `StepTimerPill.vue` keeps countdown state purely in ephemeral browser component memory. When a researcher actually incubates for 65 minutes instead of the target 60 minutes, the real elapsed time and timestamps are lost and never sealed into the record's RFC 8785 JCS SHA-256 integrity hash.

### Decision: Remove Timer from Core & Extract to Standalone Isomorphic Plugin (`plugins/timer`)

1. **Purify the core contract & `web-shell`**:
   - Remove `timer_seconds` from `spec/protocol.ir.schema.json` (`step_def`).
   - Remove `timer` / `timer_seconds` parsing from `packages/protocol-kernel/src/airalogy_kernel/aimd_parser.py` and `packages/web-shell/src/utils/aimdNotebook.ts`.
   - Delete `packages/web-shell/src/components/StepTimerPill.vue` and remove its hardcoded mounting in `AimdNotebookRenderer.vue` and `ProtocolsView.vue`.
   - Update contract fixtures (`contract-tests/fixtures/`) and starter templates (`packages/web-shell/src/templates.ts`) accordingly.

2. **Deliver timers as an optional 5-in-1 Type Plugin (`plugins/timer`)**:
   - **Plugin ID / Type URI**: `airalogy.timer/countdown` (and optionally `airalogy.timer/stopwatch`), registered via the standard `airalogy.plugins` Python entry point and lazy ESM `dom-mount-v1` Shadow DOM widget.
   - **Protocol usage** (declarative variable in AIMD + TOML):
     ```markdown
     ### Thermal Cycling {#step:thermal_cycling required}
     Incubation timer: {{var|cycling_timer}}
     ```
     ```toml
     [vars.cycling_timer]
     type = "airalogy.timer/countdown"
     default = { target_seconds = 3600 }
     ```
   - **Auditable persisted data in `record.data`**:
     ```json
     {
       "target_seconds": 3600,
       "elapsed_seconds": 3612,
       "started_at": "2026-12-11T14:00:00Z",
       "completed_at": "2026-12-11T15:00:12Z"
     }
     ```
     Because the timer value lives in `record.data`, actual incubation duration and deviation from target are automatically sealed by `integrity.content_digest` (RFC 8785 JCS SHA-256), diffable across revisions, and exportable in `.aira` archives and tabular/MCP views.
   - **Mandatory deterministic fallback**: If `plugins/timer` is disabled or uninstalled in a workspace, `web-shell` automatically renders the registered JSON/field fallback showing `target_seconds` / `elapsed_seconds` without breaking protocol viewing or record auditing.

---

## Codebase Impact Map (For Implementation)

### Core Schema & Contract Fixtures
- `spec/protocol.ir.schema.json` (remove `timer_seconds` from `step_def`; verify heading-attached step metadata fields such as `heading_level` / `source_syntax` if needed)
- `contract-tests/fixtures/sources/pcr-reaction-setup/protocol.aimd`
- `contract-tests/fixtures/sources/pcr-sample-qc/protocol.aimd`
- `contract-tests/fixtures/pcr-reaction-setup/protocol.ir.json`
- `contract-tests/fixtures/pcr-sample-qc/protocol.ir.json`
- `contract-tests/fixtures/invalid/ir.unsorted-edges.json`

### Protocol Kernel & Compat Plugin
- `packages/protocol-kernel/src/airalogy_kernel/aimd_parser.py` (parse `## Title {#step:id ...}`, auto-derive `parent_id` & `ordinal`, drop `timer_seconds`)
- `plugins/compat-v06/` (translate legacy v0.6 `{{step|...}}` / `timer` metadata cleanly without polluting 2.0 core)

### Web Shell & Templates
- `packages/web-shell/src/components/StepTimerPill.vue` (delete)
- `packages/web-shell/src/components/AimdNotebookRenderer.vue` (render heading-attached step controls + Outline TOC check sync; remove `StepTimerPill`)
- `packages/web-shell/src/utils/aimdNotebook.ts` (parse `{#step:...}` heading attributes; remove `timer_seconds`)
- `packages/web-shell/src/views/ProtocolsView.vue` (remove `s.timer_seconds` badge)
- `packages/web-shell/src/templates.ts` (update starter templates to `{#step:...}` + `airalogy.timer/countdown`)
- `packages/web-shell/tests/web-shell.test.ts` (update step fixtures and add heading-step tests)

### New Standalone Plugin
- `plugins/timer/` (Python package + TypeScript `dom-mount-v1` Shadow DOM widget, schema, validator, MCP/tabular codec, fallback descriptor, and unit/contract tests)

### Tests & Smoke Scripts
- `scripts/mcp-e2e-smoke.py`
- `apps/api/tests/test_step4_compat_and_domains.py`
- `apps/api/tests/test_step6_auth_archives_and_pg.py`

---

## Session Handoff & Next Implementation Checklist

### 1. Pending Clean Commit (Verified Work Sitting in Working Tree)
Before starting ADR-002 changes, review and commit the already-verified work currently in `git status`:
- **Route 1A**: Record draft resume, `rev 2+` hash chain verification, optimistic locking (`409 revision_conflict`), and `_row_id` semantic diff (`record_diff.py`, `RecordDiffPanel.vue`, `RecordsView.vue`).
- **Route 1B**: Async `remote-job` state machine (`core_remote_jobs`, Alembic `0003_remote_jobs.py`, `remote_jobs.py`, `jobs.*` manifest operations) and 2-stage DASGIP `get_output -> get_report` pipeline.
- **Protocols UI/UX Overhaul & Full-Site Responsive Layout**: Grouped Protocol Library Directory -> 48px single-row Distraction-Free Reader, nested inline Markdown + native `<details>`, 3-tier adaptive sidebar (`>1120px` / `761–1120px` icon rail / `<=760px` off-canvas drawer), and CSS Container Queries (`page`, `reader`, `eln-shell`, `eln-paper`, `drawer`, `hero`).
- All checks already verified green (`uv run pytest`: 34 passed / 1 skipped; `pnpm test:all`: 7/7 typechecks + 19/19 Vitest + Vite build; live browser multi-viewport E2E passed with 0 console/HTTP errors).

### 2. Implement ADR-002
1. Purify `spec/protocol.ir.schema.json`, `protocol-kernel`, fixtures, and `web-shell` (remove `timer_seconds` & `StepTimerPill.vue`).
2. Add Heading-Attached Steps (`## Title {#step:id required}`) in `aimd_parser.py`, `aimdNotebook.ts`, and `AimdNotebookRenderer.vue` with Outline TOC sync.
3. Build and register optional 5-in-1 isomorphic plugin `plugins/timer` (`airalogy.timer/countdown`).
4. Run full contract + pytest + web-shell + browser verification.

### 3. Remaining Post-Alpha.1 Roadmap Backlog
- Protocol multi-version diff UI (compare `v1.0.0` vs `v2.1.0` IR fields & Assigner DAG).
- S3 / MinIO object store adapter for CAS artifacts.
- Project-level RBAC / OIDC SSO integration.
- Containerized `container` runtime profile for untrusted multi-tenant workers.
- Cut `v2.0.0-alpha.2` after ADR-002 + Route 1 land.
