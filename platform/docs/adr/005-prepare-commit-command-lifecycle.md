# ADR-005: Two-Phase Prepare / Commit Command Execution Lifecycle

- **Status**: Accepted (2026-12-11)
- **Date**: 2026-12-11
- **Relates to**: [ADR-001](001-modular-monolith-contracts.md), [ADR-004](004-markdown-native-plugin-first-aimd.md)

---

## Context

In the initial `CommandRouter` implementation (`packages/extension-host/src/airalogy_host/router.py`), operations with preview support registered two independent callbacks (`preview_handler` and `handler`), both of which invoked full evaluation pipelines (such as `_prepare_batch_envelopes()` and `_prepare_revision_envelope()`):

1. **Duplicate worker execution & orphaned artifacts on direct commit**:
   - During headless/direct execution, `CommandRouter` called `preview_handler(ctx, args)` to obtain `bound_digest` and then immediately called `handler(ctx, args)`.
   - When an isolated `python-worker` Assigner staged output files (`stage_output_bytes`), each invocation minted a fresh ULID `artifact_id` (`art_...`).
   - Direct submission therefore executed the worker twice, persisted two artifacts to `core_artifacts` while referencing only the second in the saved record, and wrote an audit `bound_digest` (from the first run) that disagreed with the committed record's `content_digest` (from the second run).
2. **Systematic `409 preview_digest_mismatch` on approval execution**:
   - When an operation entered `pending_approval` (`dry_run=true` or `decision.mode == "review"`), approving and executing the ticket re-ran `preview_handler(ctx, saved_args)` to re-verify `bound_digest` before calling `handler(ctx, saved_args)`.
   - Any operation producing new `artifact_id`s (or sealing non-deterministic runtime metadata) generated a different `content_digest` on re-preview, failing 100% of approval executions with `409 preview_digest_mismatch`.
3. **Premature side effects in review mode**:
   - Checking `args.get("dry_run")` instead of `ctx.dry_run` caused `decision.mode == "review"` previews in strict projects to write artifacts to `core_artifacts` prior to human approval.

---

## Decision

Introduce a first-class **Two-Phase `Prepare / Commit` Execution Model** in `airalogy-plugin-sdk`, `CommandRouter`, `OperationStore`, and `airalogy.core`:

```text
Phase 1: Prepare (Pure / Staged Only — Zero Durable Core Mutations)
  ├── Resolve & verify pinned context (project_id, protocol_id, protocol_version, expected_ir_digest)
  ├── Execute Assigner DAG (expr-v1 + isolated python-worker) EXACTLY ONCE
  ├── Stage produced artifact bytes into isolated operation staging (`staging/<operation_id>/<artifact_id>`)
  ├── Seal & validate immutable Record Envelope(s) / Protocol IR
  └── Produce immutable PrepareResult { summary, bound_digest, prepared_payload, diff, details }

Phase 2: Commit (Deterministic Persistence of Prepared Bundle)
  ├── Re-verify prepared_payload cryptographic integrity against ticket.bound_digest (fail-closed 409)
  ├── Verify concurrency & uniqueness preconditions (parent_revision_digest optimistic lock, version uniqueness, snapshot drift)
  ├── Promote staged artifact blobs into Content-Addressed ArtifactStore preserving exact artifact_id & sha256
  ├── Persist exact sealed Record Envelope(s) / Protocol IR row(s)
  └── Clean up operation staging directory and emit audit event with matching bound_digest
```

### Key Invariants

1. **Single Evaluation Guarantee**:
   - Direct execution runs `Prepare -> Commit` back-to-back in one invocation; `python-worker` executes **once**, producing **one** set of artifact IDs, and `core_operations.bound_digest == core_audit_events.payload.payload_digest == committed content_digest`.
   - Approval execution (`pending_approval -> approved -> executed`) runs `Prepare` during preview/submission, persists `prepared_payload_json` on `core_operations` (Alembic revision `0005_prepared_operations`), and runs **only `Commit`** upon approval.
2. **Zero Unapproved Durable Writes**:
   - During `Prepare`, worker-generated blobs reside strictly in `storage_dir/staging/<operation_id>/` and are invisible to `/api/artifacts/*` and `core_artifacts` until `Commit` succeeds. Rejecting an approval ticket purges its staging directory.
3. **Fail-Closed Precondition & Tamper Verification on Commit**:
   - `Commit` recomputes the canonical RFC 8785 JCS digest of `prepared_payload` and verifies it equals `bound_digest` (raising `409 preview_digest_mismatch` if tampered or corrupted).
   - Concurrent state mutations between `Prepare` and `Commit` (e.g., another revision committed to the same `record_id`, duplicate `protocol@version` published, or underlying records modified before `records.create_snapshot`) are rejected fail-closed with `409`.
4. **Backward Compatibility for Stateless Domain Plugin Commands**:
   - `PluginDefinition` retains `handlers` and `preview_handlers` alongside `prepare_handlers` and `commit_handlers` so simple domain plugin document commands continue working without boilerplate.
