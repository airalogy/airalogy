# ADR-001: Modular Monolith Architecture & Four Core Contracts

- **Status**: Accepted
- **Date**: 2026-12-11
- **Context**: See [ADR-000 v1.x Diagnosis](000-v1-diagnosis/).

## Decision Summary

Airalogy 2.0 starts fresh as a **thin-kernel modular monolith** in a single monorepo (publishing independent Python and TypeScript packages):

1. **Single Declarative Protocol Source (`protocol.aimd` + `protocol.toml`)**:
   - Hand-written `model.py` validation and unsandboxed `exec_module` are removed.
   - A static compiler produces canonical `protocol.ir.json` whose `ir_digest` is an RFC 8785 (JCS) SHA-256 digest.
   - All downstream consumers (JSON Schema, UI slots, Assigner DAG, CSV/JSONL templates, MCP schemas) derive exclusively from `protocol.ir.json`.
   - Read-only Python/TypeScript types may be code-generated from `protocol.ir.json` for IDE assistance.

2. **Three-Tier Type System & `<plugin_id>/<type_name>` URIs**:
   - Core kernel retains only primitive and parameterized core types (e.g., `airalogy.core/file-ref`, `airalogy.core/entity-ref`, `airalogy.core/code`).
   - Dual-track `airalogy_type` vs `airalogy_built_in_type` is eliminated permanently.
   - `var_table` rows require stable `_row_id` identifiers and support both `row`-scoped and `record`-scoped Assigners.
   - Non-core AIMD syntax (such as Quiz or Workflows) is modeled as plugin-owned `extension_blocks`.

3. **Unified Deterministic Assigner DAG & Isolated Runtimes**:
   - Global mutable `AssignerBase` class state is abolished in favor of per-protocol `AssignerRegistry` instances.
   - Every Assigner node, input list, output list, and DAG edge list is canonically sorted before serialization and hashing (eliminating `BUG-001` cross-`PYTHONHASHSEED` drift).
   - Lightweight reactive formulas compile into a cross-language constrained expression AST (`expr-v1`) evaluated identically in Python and TypeScript.
   - Complex computations execute in isolated `python-worker` (`uv` virtualenvs cached by dependency lock SHA-256) or `remote-job` workers; the host API process forbids heavy scientific/LLM packages.

4. **Record Envelope with `draft`/`committed` Semantics & Dual SHA-256 Integrity**:
   - `data`, `steps`, `checks`, `derived`, `extension_data`, and `provenance` are keyed by stable IDs/paths.
   - Read-only formula outputs reside in `derived`; overridable initial suggestions reside in `data` with explicit `provenance` (`source`, `assigner_id`, `input_digest`, `stale`).
   - `integrity.content_digest` hashes the portable scientific payload via RFC 8785 JCS SHA-256 (stable across `.aira` exports/imports).
   - `integrity.revision_digest` chains `parent_revision_digest`, `content_digest`, `provenance`, and `audit` for tamper-evident history.
   - Digest validation is strictly fail-closed (`^sha256:[0-9a-f]{64}$`).

5. **Unified Double-Layer Plugin Manifest & Hard Isolation Boundaries**:
   - Type Plugins deliver 5-in-1 capabilities (Schema, Validator, MCP/Tabular Serializers, `dom-mount-v1` 4-mode Widgets, mandatory deterministic Fallback).
   - Domain Plugins own isolated PostgreSQL schemas (`plugin_<slug>.*`) with independent Alembic migration tables; cross-schema foreign keys and direct writes to `core` tables are prohibited.
   - Frontend `web-shell` stays pure Vue 3 with zero React/Monaco bundle dependencies; heavy widgets load lazily via ESM `mount(el, ctx)` chunks.

6. **Unified `query`/`command` Manifest & Hierarchical Fine-Grained Token Grants**:
   - Web, CLI, and MCP share one operation manifest.
   - A single scoped token may grant hierarchical access across an organization and selected/all projects, with per-domain access levels (`none` | `read` | `write_review` | `write_direct`).
   - Human approval vs headless direct execution is decided uniformly by Host policy (`token_level × project_policy × command.risk_level`), routing pending approvals to a single Global Approval Inbox.
   - Complex/domain types participate in MCP and batch import/export via plugin-declared `mcp_policy` and `tabular_codec` rather than blanket `422` rejection.
