# ADR-009: Agentic Capability & Verification Governance (ACVG)

- **Status**: Accepted & Implementing (2026-12-14)
- **Date**: 2026-12-14
- **Relates to**: [ADR-001](001-modular-monolith-contracts.md), [ADR-005](005-prepare-commit-command-lifecycle.md), [ADR-007](007-composable-layered-plugin-ecosystem.md), [ADR-008](008-clean-slate-fullstack-typescript-architecture.md)

---

## Context

Legacy laboratory software models permissions through static enterprise IAM constructs: 3-level organizational unit trees (`department`, `research_group`, `core_facility`, `committee`), 3-level project inheritance trees, inheritance breakpoint flags, and 7 hardcoded human roles (`Project manager`, `Protocol editor`, `Contributor`, `Recorder`, `Viewer`). That approach clashes fundamentally with Airalogy Platform 2.1's immutable, plugin-first, agentic architecture:

1. **Category Error**: Fluid scientific workflows (blind core-facility sample runs, external collaboration, automated instruments, multi-agent scientific discovery) are task-scoped flows, not static HR hierarchies.
2. **Mutability Bias**: Defensive role proliferation exists to guard destructive `UPDATE`/`DELETE` tables. In Airalogy 2.1, immutable SemVer Protocol IRs, append-only hash-chained Record Revisions, and ADR-005 Two-Phase `Prepare / Commit` make proposals non-destructive by construction.
3. **Binary 403 vs. Approval Fatigue**: Static roles force a choice between blocking automation with `403` or flooding human PIs with hundreds of routine approval tickets.
4. **Anthropocentric Role Discrimination**: Hardcoding species-level rules (`actor_kind === "human"`) prevents independent Auditor/Steward Agents from participating in 7×24 Self-Driving Labs while offering no factual guarantee against careless human self-approval.

---

## Decisions

### 1. Actor Symmetry & Fact-Over-Role Governance

- **Zero Species Caste in Kernel**: Humans (`usr_*`), independent AI Agents (`agt_*`), instruments (`inst_*`), and task guests (`guest_*`) are symmetric `Principals`. `actor_kind` is descriptive audit provenance only — never a hardcoded privilege check in the Platform Kernel.
- **Facts Govern Commits**: Whether a prepared mutation commits automatically or pauses for independent verification is governed by verifiable facts across three layers:
  1. **Deterministic Contract Facts**: Schema validity, JCS SHA-256 `bound_digest`, optimistic revision chain integrity, artifact SHA-256 verification (fail-closed `422` / `409` for all actors).
  2. **Empirical Verification Facts (`PrepareVerificationReport`)**: Soft QC alerts (`qc_warnings`), manual Assigner overrides (`provenance_overrides`), breaking protocol compatibility changes (`breaking_compat_changes`), and domain signals (`custom_signals`).
  3. **Causal Independence & Factual Attestation (`FactAttestation`)**: When independent verification is required, any authorized Principal — human or independent Agent — whose causal lineage root is orthogonal (`verifier.lineage_root !== proposer.lineage_root`) may submit a digest-bound `FactAttestation` (verdict, rationale, and optional `evidence_refs`) to unlock Phase 2 `Commit`.

### 2. Minimal L0 Kernel Primitives (Zero Org Trees, Zero Project Trees)

- **Flat Project Visibility (`open` | `restricted`)**:
  - `open` (default): Workspace members may read, simulate, and submit `Prepare` proposals; external guests cannot see the project without an explicit voucher.
  - `restricted`: Strictly invisible (fail-closed across project listings, cross-project warehouse queries, artifacts, and MCP) to anyone except explicit project principals (`core_project_principals`) or holders of an explicit voucher scoped to that project.
  - Optional `restricted_protocols[]` isolates confidential SOPs within an `open` project without multi-level inheritance breakpoint trees.
- **Actor-Symmetric Project Principals (`core_project_principals`)**:
  - Only two project responsibilities: `steward` (maintains project governance policy, issues handoffs, attests facts) and `participant` (collaborates with `write_verified` default autonomy). Both humans and independent agents may hold either responsibility.

### 3. Universal Capability Envelope & Monotonic Attenuation

- Extend `TokenGrantEnvelope` (backward compatible with `grant_version: 1` and additive `grant_version: 2`) with:
  - `write_verified` access level (`none < read < write_review < write_verified < write_direct`): auto-commits clean, verified low/medium-risk work and automatically escalates soft anomalies to `pending_approval`.
  - `principal_id`, `lineage_root`, `can_attest_facts[]` for actor-symmetric causal independence.
  - `resource_constraints`: `protocol_ids[]`, `operation_allowlist[]`, `isolation_mode: "none" | "self_submitted_only"` (blind sample handoff), and `pinned_batch_id`.
  - `lifecycle`: `max_commits` and `auto_revoke_on_exhaustion` for consumption-bounded task vouchers.
- **Monotonic Attenuation Law**: Every derived voucher (`attenuateCapability(parent, requested)`) computes the lattice meet $\text{Cap}_{\text{child}} = \text{Cap}_{\text{parent}} \sqcap \text{Requested}$, strictly narrowing scope, domains, risk ceiling, TTL, constraints, and inheriting `parent.lineage_root` while incrementing `hop_depth`.

### 4. Composable Commit Gates (`airalogy.core/commit-gates`)

- Domain and compliance plugins register declarative factual gates via `airalogy.core/commit-gates` (`operations`, `domains`, `risk_levels`, `signal_codes`, `require_independent_attestation`, `required_attestation_scope`, `require_evidence_refs`, and optional legal-statute `require_natural_person_legal_sig` for regulated clinical/FDA environments).
- Core remains 100% decoupled from finance rules, ethics committees, core-facility workflows, and enterprise HR/SSO directories.

### 5. Unified Command-First Governance & Zero-Admin UX

- Governance itself is exposed via standard `CommandManifest` / MCP operations (`access.explain`, `projects.update_governance`, `projects.list_principals`, `projects.upsert_principal`, `projects.remove_principal`, `capabilities.issue_handoff`, `capabilities.request_jit`, `approvals.list`, `approvals.attest_and_commit`).
- Every access boundary error emits a structured `BoundaryExplanation` (`details.boundary`) with exact remediation and JIT elevation hints.
