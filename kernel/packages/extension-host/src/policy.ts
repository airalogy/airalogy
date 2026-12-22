/**
 * Agentic Capability & Verification Governance (ACVG) Policy Engine (ADR-001 / ADR-008 / ADR-009).
 *
 * Core invariants (Fail-Closed, Actor-Symmetric):
 *   1. Five-level access lattice: none < read < write_review < write_verified < write_direct.
 *   2. Monotonic attenuation: derived vouchers compute exact lattice meet (Cap_parent ⊓ Request),
 *      preserving `lineage_root` and strictly incrementing `hop_depth`.
 *   3. Fact-gated autonomy: `write_verified` auto-commits clean verified operations and seamlessly
 *      downgrades soft anomalies (`qc_warnings`, `provenance_overrides`, `breaking_compat_changes`)
 *      or matching `airalogy.core/commit-gates` to `pending_approval`.
 *   4. Zero species discrimination: `actor_kind` is audit telemetry only; independent verification
 *      is enforced via causal lineage orthogonality (`verifier.lineage_root !== proposer.lineage_root`).
 */

import { OperationError } from "@airalogy/plugin-sdk";
import {
  validateTokenGrant,
  type BoundaryExplanation,
  type CommitGateRule,
  type CommitObligations,
  type PrepareVerificationReport,
  type ResourceConstraints,
} from "@airalogy/spec";

export const ACCESS_RANK: Record<string, number> = {
  none: 0,
  read: 1,
  write_review: 2,
  write_verified: 3,
  write_direct: 4,
};

export const RISK_RANK: Record<string, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const RANK_TO_ACCESS: Record<number, string> = {
  0: "none",
  1: "read",
  2: "write_review",
  3: "write_verified",
  4: "write_direct",
};

const RANK_TO_RISK: Record<number, string> = {
  0: "none",
  1: "low",
  2: "medium",
  3: "high",
  4: "critical",
};

export interface AccessDecision {
  readonly mode: "read" | "review" | "verified_auto" | "direct";
  readonly grantedLevel: string;
  readonly effectiveRiskCeiling: string;
  readonly escalationReasons: string[];
  readonly requiredAttestationScope: string | null;
  readonly requiresIndependentAttestation: boolean;
  readonly requireEvidenceRefs: boolean;
}

export interface EvaluateAccessOptions {
  orgId: string;
  projectId?: string | null;
  protocolId?: string | null;
  projectDirectCeiling?: string;
  commitCount?: number;
  now?: Date;
}

export interface VerificationSignalSummary {
  readonly hasEscalations: boolean;
  readonly reasons: string[];
  readonly signalCodes: string[];
  readonly protocolTags: string[];
}

export interface CommitGateMatchResult {
  readonly matchedGates: Array<{
    id: string;
    title: string;
    plugin_id: string;
    required_attestation_scope?: string;
  }>;
  readonly requiresReview: boolean;
  readonly requiresIndependentAttestation: boolean;
  readonly requiredAttestationScopes: string[];
  readonly requireEvidenceRefs: boolean;
  readonly requireNaturalPersonLegalSig: boolean;
}

export interface AccessExplanation {
  readonly allowed: boolean;
  readonly mode: "denied" | "read" | "review" | "verified_auto" | "direct";
  readonly operation_id: string;
  readonly resource_domain: string;
  readonly granted_level: string;
  readonly required_access: string;
  readonly effective_risk_ceiling: string;
  readonly lineage_root: string;
  readonly can_attest_facts: string[];
  readonly escalation_reasons: string[];
  readonly matched_commit_gates: CommitGateMatchResult["matchedGates"];
  readonly boundary: BoundaryExplanation | null;
}

export function resolveLineageRoot(
  grant: Record<string, unknown> | null | undefined,
  fallbackActorId?: string | null,
): string {
  if (grant && typeof grant.lineage_root === "string" && grant.lineage_root.trim()) {
    return grant.lineage_root.trim();
  }
  if (grant && typeof grant.token_id === "string" && grant.token_id.trim()) {
    return `lin_tok_${grant.token_id.trim()}`;
  }
  if (fallbackActorId && fallbackActorId.trim()) {
    return `lin_actor_${fallbackActorId.trim()}`;
  }
  return "lin_anonymous";
}

export function canPrincipalAttest(
  grant: Record<string, unknown> | null | undefined,
  requiredScopes: ReadonlyArray<string>,
): boolean {
  if (!grant) return false;
  const scopes = Array.isArray(grant.can_attest_facts)
    ? (grant.can_attest_facts as string[])
    : [];
  if (scopes.includes("*")) return true;
  if (requiredScopes.length === 0) {
    // Any explicit attestation scope or write_direct/write_verified org steward covers generic verification
    if (scopes.length > 0) return true;
    const orgAccess = String(grant.organization_access ?? "none");
    return (ACCESS_RANK[orgAccess] ?? 0) >= ACCESS_RANK.write_direct!;
  }
  return requiredScopes.every((req) => scopes.includes(req));
}

function minAccessLevel(a: string, b: string): string {
  const rank = Math.min(ACCESS_RANK[a] ?? 0, ACCESS_RANK[b] ?? 0);
  return RANK_TO_ACCESS[rank] ?? "none";
}

function minRiskLevel(a: string, b: string): string {
  const rank = Math.min(RISK_RANK[a] ?? 0, RISK_RANK[b] ?? 0);
  return RANK_TO_RISK[rank] ?? "none";
}

function throwBoundary(
  code: string,
  message: string,
  statusCode: number,
  boundary: BoundaryExplanation,
  extraDetails?: Record<string, unknown>,
): never {
  throw new OperationError(code, message, {
    statusCode,
    details: {
      ...(extraDetails ?? {}),
      boundary,
    },
  });
}

export function evaluateTokenAccess(
  grant: Record<string, unknown>,
  operation: Record<string, unknown>,
  options: EvaluateAccessOptions,
): AccessDecision {
  const issues = validateTokenGrant(grant);
  if (issues.length > 0) {
    throwBoundary(
      "invalid_token_grant",
      "Capability grant envelope failed contract validation.",
      401,
      {
        code: "invalid_token_grant",
        reason: issues.map((i) => `${i.path}: ${i.message}`).join("; "),
        operation_id: String(operation.id ?? ""),
      },
      { issues: issues.map((i) => i.message) },
    );
  }

  const currentTime = options.now ?? new Date();
  const expiresAt = new Date(String(grant.expires_at));
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= currentTime.getTime()) {
    throwBoundary("token_expired", "Scoped capability voucher has expired.", 401, {
      code: "token_expired",
      reason: `Voucher expired at ${String(grant.expires_at)}.`,
      operation_id: String(operation.id ?? ""),
      suggested_action: "Request a renewed capability voucher or re-authenticate.",
    });
  }

  const opId = String(operation.id);
  const targetLevel = String(operation.target_level);
  const domain = String(operation.resource_domain);
  const minAccess = String(operation.minimum_access);

  if (grant.organization_id !== options.orgId) {
    throwBoundary(
      "insufficient_scope",
      "Capability is not authorized for the target organization.",
      403,
      {
        code: "organization_mismatch",
        reason: `Capability is scoped to '${String(grant.organization_id)}', not '${options.orgId}'.`,
        operation_id: opId,
        resource_domain: domain,
      },
      { organization_id: options.orgId },
    );
  }

  // Enforce optional task/handoff resource_constraints (Fail-Closed)
  const constraints = (grant.resource_constraints as ResourceConstraints | undefined) ?? undefined;
  if (constraints?.operation_allowlist && constraints.operation_allowlist.length > 0) {
    if (!constraints.operation_allowlist.includes(opId)) {
      throwBoundary(
        "insufficient_scope",
        `Capability voucher restricts operations to ${JSON.stringify(constraints.operation_allowlist)}; '${opId}' is not permitted.`,
        403,
        {
          code: "operation_not_in_allowlist",
          reason: `Operation '${opId}' is outside this voucher's operation_allowlist.`,
          operation_id: opId,
          resource_domain: domain,
          project_id: options.projectId ?? null,
          suggested_action: "Use an allowed operation or request an expanded capability voucher.",
        },
        { operation_id: opId, allowed_operations: constraints.operation_allowlist },
      );
    }
  }

  if (
    constraints?.protocol_ids &&
    constraints.protocol_ids.length > 0 &&
    options.protocolId &&
    !constraints.protocol_ids.includes(options.protocolId)
  ) {
    throwBoundary(
      "insufficient_scope",
      `Capability voucher is restricted to protocols ${JSON.stringify(constraints.protocol_ids)}; '${options.protocolId}' is not authorized.`,
      403,
      {
        code: "protocol_out_of_scope",
        reason: `Protocol '${options.protocolId}' is outside this voucher's protocol_ids constraint.`,
        operation_id: opId,
        resource_domain: domain,
        project_id: options.projectId ?? null,
        protocol_id: options.protocolId,
        suggested_action: "Target an authorized protocol or request a protocol-scoped handoff.",
      },
      { protocol_id: options.protocolId, allowed_protocols: constraints.protocol_ids },
    );
  }

  // Enforce consumption-bounded voucher lifecycle (`max_commits`)
  const lifecycle = grant.lifecycle as { max_commits?: number } | undefined;
  if (
    operation.kind === "command" &&
    typeof lifecycle?.max_commits === "number" &&
    (options.commitCount ?? 0) >= lifecycle.max_commits
  ) {
    throwBoundary(
      "voucher_exhausted",
      `Capability voucher has reached its commit limit (${lifecycle.max_commits}/${lifecycle.max_commits}).`,
      403,
      {
        code: "voucher_exhausted",
        reason: `Voucher commit quota (${lifecycle.max_commits}) has been exhausted.`,
        operation_id: opId,
        resource_domain: domain,
        project_id: options.projectId ?? null,
        suggested_action: "Request a fresh handoff voucher from a project steward.",
      },
      { max_commits: lifecycle.max_commits, commits_used: options.commitCount ?? 0 },
    );
  }

  const domainGrants = (grant.domain_grants as Record<string, string> | undefined) ?? {};

  let grantedLevel: string;
  if (targetLevel === "organization") {
    const orgLevel = String(grant.organization_access);
    grantedLevel = domain in domainGrants ? domainGrants[domain]! : orgLevel;
  } else if (targetLevel === "project") {
    if (!options.projectId) {
      throw new OperationError(
        "missing_project_id",
        `Operation '${opId}' requires a project_id.`,
        { statusCode: 400 },
      );
    }
    const scope = grant.project_scope as { mode: string; project_ids?: string[] };
    if (scope.mode === "none") {
      throwBoundary(
        "insufficient_scope",
        "Capability has no project-level scope.",
        403,
        {
          code: "no_project_scope",
          reason: "Capability envelope has project_scope.mode = 'none'.",
          operation_id: opId,
          resource_domain: domain,
          project_id: options.projectId,
          jit_requestable: operation.kind === "query",
          suggested_action: "Request a JIT project-scoped read capability or handoff voucher.",
        },
        { project_id: options.projectId, resource_domain: domain },
      );
    }
    if (scope.mode === "selected" && !(scope.project_ids ?? []).includes(options.projectId)) {
      throwBoundary(
        "insufficient_scope",
        `Capability is not authorized for project '${options.projectId}'.`,
        403,
        {
          code: "project_out_of_scope",
          reason: `Project '${options.projectId}' is not included in this capability's project_scope.`,
          operation_id: opId,
          resource_domain: domain,
          project_id: options.projectId,
          jit_requestable: true,
          suggested_action: `Request temporary JIT access to project '${options.projectId}'.`,
        },
        { project_id: options.projectId, resource_domain: domain },
      );
    }
    grantedLevel = domainGrants[domain] ?? "none";
  } else {
    grantedLevel = domainGrants[domain] ?? "none";
  }

  if ((ACCESS_RANK[grantedLevel] ?? -1) < (ACCESS_RANK[minAccess] ?? 99)) {
    throwBoundary(
      "insufficient_scope",
      `Operation '${opId}' requires '${minAccess}' on domain '${domain}', but capability has '${grantedLevel}'.`,
      403,
      {
        code: "insufficient_domain_access",
        reason: `Domain '${domain}' requires '${minAccess}', granted '${grantedLevel}'.`,
        operation_id: opId,
        resource_domain: domain,
        project_id: options.projectId ?? null,
        required_access: minAccess,
        granted_access: grantedLevel,
        jit_requestable: operation.kind === "query" || grantedLevel === "read",
        suggested_action:
          operation.kind === "command" && grantedLevel === "read"
            ? "Request write_review or write_verified capability for this domain."
            : "Request a scoped capability covering this domain.",
      },
      {
        operation_id: opId,
        resource_domain: domain,
        required_access: minAccess,
        granted_access: grantedLevel,
      },
    );
  }

  for (const reqDomain of (operation.required_domain_reads as string[] | undefined) ?? []) {
    const reqLevel = domainGrants[reqDomain] ?? "none";
    if ((ACCESS_RANK[reqLevel] ?? -1) < ACCESS_RANK.read!) {
      throwBoundary(
        "insufficient_scope",
        `Operation '${opId}' requires read access on domain '${reqDomain}'.`,
        403,
        {
          code: "missing_required_domain_read",
          reason: `Cross-domain prerequisite '${reqDomain}' requires at least 'read' access.`,
          operation_id: opId,
          resource_domain: reqDomain,
          project_id: options.projectId ?? null,
          required_access: "read",
          granted_access: reqLevel,
          jit_requestable: true,
        },
        {
          operation_id: opId,
          required_domain_read: reqDomain,
          granted_access: reqLevel,
        },
      );
    }
  }

  if (operation.kind === "query") {
    return {
      mode: "read",
      grantedLevel,
      effectiveRiskCeiling: "none",
      escalationReasons: [],
      requiredAttestationScope: null,
      requiresIndependentAttestation: false,
      requireEvidenceRefs: false,
    };
  }

  const policy = operation.mutation_policy as {
    risk_level: string;
    direct_execution_allowed: boolean;
    commit_obligations?: CommitObligations;
  };
  const opRisk = policy.risk_level;
  const obligations = policy.commit_obligations;
  const tokenCeiling = String(grant.direct_risk_ceiling);
  const projectDirectCeiling = options.projectDirectCeiling ?? "medium";
  const effectiveCeilingRank = Math.min(
    RISK_RANK[tokenCeiling] ?? 0,
    RISK_RANK[projectDirectCeiling] ?? 0,
  );
  const effectiveCeiling = RANK_TO_RISK[effectiveCeilingRank] ?? "none";

  // Actor-neutral factual obligation: requires independent attestation from orthogonal lineage
  if (obligations?.requires_independent_attestation) {
    return {
      mode: "review",
      grantedLevel,
      effectiveRiskCeiling: effectiveCeiling,
      escalationReasons: ["independent_attestation_required"],
      requiredAttestationScope: obligations.attestation_scope ?? domain,
      requiresIndependentAttestation: true,
      requireEvidenceRefs: Boolean(obligations.require_evidence_refs),
    };
  }

  const escalationReasons: string[] = [];
  if (!policy.direct_execution_allowed) {
    escalationReasons.push("direct_execution_disallowed");
  }
  if ((RISK_RANK[opRisk] ?? 99) > effectiveCeilingRank) {
    escalationReasons.push(`risk_exceeds_ceiling:${opRisk}>${effectiveCeiling}`);
  }

  if (escalationReasons.length === 0) {
    if (grantedLevel === "write_direct") {
      return {
        mode: "direct",
        grantedLevel,
        effectiveRiskCeiling: effectiveCeiling,
        escalationReasons: [],
        requiredAttestationScope: null,
        requiresIndependentAttestation: false,
        requireEvidenceRefs: Boolean(obligations?.require_evidence_refs),
      };
    }
    if (grantedLevel === "write_verified") {
      return {
        mode: "verified_auto",
        grantedLevel,
        effectiveRiskCeiling: effectiveCeiling,
        escalationReasons: [],
        requiredAttestationScope: obligations?.attestation_scope ?? domain,
        requiresIndependentAttestation: false,
        requireEvidenceRefs: Boolean(obligations?.require_evidence_refs),
      };
    }
  }

  if (grantedLevel === "write_review") {
    escalationReasons.push("write_review_grant");
  }

  return {
    mode: "review",
    grantedLevel,
    effectiveRiskCeiling: effectiveCeiling,
    escalationReasons,
    requiredAttestationScope: obligations?.attestation_scope ?? domain,
    requiresIndependentAttestation: false,
    requireEvidenceRefs: Boolean(obligations?.require_evidence_refs),
  };
}

export function evaluateVerificationSignals(
  verification: PrepareVerificationReport | null | undefined,
): VerificationSignalSummary {
  if (!verification) {
    return { hasEscalations: false, reasons: [], signalCodes: [], protocolTags: [] };
  }
  const reasons: string[] = [];
  const signalCodes: string[] = [];

  for (const w of verification.qc_warnings ?? []) {
    const code = w.code || "qc_warning";
    signalCodes.push(code);
    reasons.push(`qc_warning:${w.field ? `${w.field}:${code}` : code}`);
  }
  for (const field of verification.provenance_overrides ?? []) {
    signalCodes.push("provenance_override");
    reasons.push(`provenance_override:${field}`);
  }
  for (const ch of verification.breaking_compat_changes ?? []) {
    signalCodes.push("compat_breaking");
    reasons.push(`compat_breaking:${ch}`);
  }
  for (const sig of verification.custom_signals ?? []) {
    const code = sig.code || "custom_signal";
    signalCodes.push(code);
    reasons.push(`signal:${code}`);
  }

  return {
    hasEscalations: reasons.length > 0,
    reasons,
    signalCodes: [...new Set(signalCodes)],
    protocolTags: [...new Set(verification.protocol_tags ?? [])],
  };
}

export function evaluateCommitGates(
  gateEntries: ReadonlyArray<{ id: string; plugin_id: string; data: Record<string, unknown> }>,
  context: {
    operationId: string;
    resourceDomain: string;
    riskLevel: string;
    signalCodes?: ReadonlyArray<string>;
    protocolTags?: ReadonlyArray<string>;
  },
): CommitGateMatchResult {
  const matchedGates: CommitGateMatchResult["matchedGates"] = [];
  let requiresReview = false;
  let requiresIndependentAttestation = false;
  let requireEvidenceRefs = false;
  let requireNaturalPersonLegalSig = false;
  const scopeSet = new Set<string>();

  const sigSet = new Set(context.signalCodes ?? []);
  const tagSet = new Set(context.protocolTags ?? []);

  for (const entry of gateEntries) {
    const rule = entry.data as unknown as CommitGateRule;
    if (rule.operations && rule.operations.length > 0 && !rule.operations.includes(context.operationId)) {
      continue;
    }
    if (rule.domains && rule.domains.length > 0 && !rule.domains.includes(context.resourceDomain)) {
      continue;
    }
    if (rule.risk_levels && rule.risk_levels.length > 0 && !rule.risk_levels.includes(context.riskLevel as never)) {
      continue;
    }
    if (rule.signal_codes && rule.signal_codes.length > 0) {
      if (!rule.signal_codes.some((sc) => sigSet.has(sc))) continue;
    }
    if (rule.protocol_tags && rule.protocol_tags.length > 0) {
      if (!rule.protocol_tags.some((t) => tagSet.has(t))) continue;
    }

    matchedGates.push({
      id: entry.id,
      title: String(rule.title ?? entry.id),
      plugin_id: entry.plugin_id,
      ...(rule.required_attestation_scope
        ? { required_attestation_scope: rule.required_attestation_scope }
        : {}),
    });
    requiresReview = true;
    if (rule.require_independent_attestation) requiresIndependentAttestation = true;
    if (rule.required_attestation_scope) scopeSet.add(rule.required_attestation_scope);
    if (rule.require_evidence_refs) requireEvidenceRefs = true;
    if (rule.require_natural_person_legal_sig) requireNaturalPersonLegalSig = true;
  }

  return {
    matchedGates,
    requiresReview,
    requiresIndependentAttestation,
    requiredAttestationScopes: [...scopeSet],
    requireEvidenceRefs,
    requireNaturalPersonLegalSig,
  };
}

export interface AttenuateCapabilityRequest {
  token_id: string;
  organization_id?: string;
  organization_access?: string;
  project_scope?: { mode: "none" | "all_in_org" } | { mode: "selected"; project_ids: string[] };
  domain_grants?: Record<string, string>;
  direct_risk_ceiling?: string;
  expires_at: string;
  principal_id?: string;
  issued_by?: string;
  actor_kind?: string;
  ephemeral?: boolean;
  parent_run_id?: string | null;
  can_attest_facts?: string[];
  resource_constraints?: ResourceConstraints;
  lifecycle?: { max_commits?: number; auto_revoke_on_exhaustion?: boolean };
}

/**
 * Monotonic Attenuation Law (Cap_child = Cap_parent ⊓ Requested).
 * Guarantees a derived capability NEVER exceeds its parent in scope, domain access,
 * risk ceiling, TTL, attestation scopes, or commit quota, and ALWAYS inherits `lineage_root`.
 */
export function attenuateCapability(
  parentGrant: Record<string, unknown>,
  request: AttenuateCapabilityRequest,
  options?: { maxHopDepth?: number; independentLineageRoot?: string | null; now?: Date },
): Record<string, unknown> {
  const parentIssues = validateTokenGrant(parentGrant);
  if (parentIssues.length > 0) {
    throw new OperationError("invalid_token_grant", "Parent capability grant is invalid.", {
      statusCode: 401,
    });
  }

  const now = options?.now ?? new Date();
  const parentExp = new Date(String(parentGrant.expires_at));
  if (Number.isNaN(parentExp.getTime()) || parentExp.getTime() <= now.getTime()) {
    throw new OperationError("token_expired", "Parent capability has expired.", {
      statusCode: 401,
    });
  }

  const orgId = String(parentGrant.organization_id);
  if (request.organization_id && request.organization_id !== orgId) {
    throw new OperationError(
      "insufficient_scope",
      `Cannot attenuate capability across organizations ('${orgId}' -> '${request.organization_id}').`,
      { statusCode: 403 },
    );
  }

  const maxHopDepth = options?.maxHopDepth ?? 2;
  const parentHop = Number(parentGrant.hop_depth ?? 0);
  const nextHop = options?.independentLineageRoot ? 0 : parentHop + 1;
  if (!options?.independentLineageRoot && nextHop > maxHopDepth) {
    throw new OperationError(
      "agent_hop_depth_exceeded",
      `Capability delegation hop depth (${nextHop}) exceeds maximum (${maxHopDepth}).`,
      { statusCode: 403, details: { hop_depth: nextHop, max_hop_depth: maxHopDepth } },
    );
  }

  // 1. Intersect project scope
  const parentScope = parentGrant.project_scope as
    | { mode: "none" | "all_in_org" }
    | { mode: "selected"; project_ids: string[] };
  const reqScope = request.project_scope ?? parentScope;

  let finalScope: { mode: "none" | "all_in_org" } | { mode: "selected"; project_ids: string[] };
  if (reqScope.mode === "none" || parentScope.mode === "none") {
    finalScope = { mode: "none" };
  } else if (parentScope.mode === "all_in_org") {
    finalScope =
      reqScope.mode === "selected"
        ? { mode: "selected", project_ids: [...new Set(reqScope.project_ids)] }
        : { mode: "all_in_org" };
  } else if (parentScope.mode === "selected") {
    const parentSet = new Set<string>(parentScope.project_ids);
    if (reqScope.mode === "selected") {
      const intersected = [...new Set<string>(reqScope.project_ids)].filter((id) => parentSet.has(id));
      if (intersected.length === 0) {
        throw new OperationError(
          "insufficient_scope",
          "Requested project_ids have no overlap with parent capability scope.",
          { statusCode: 403 },
        );
      }
      finalScope = { mode: "selected", project_ids: intersected };
    } else {
      finalScope = { mode: "selected", project_ids: [...parentSet] };
    }
  } else {
    finalScope = { mode: "none" };
  }

  // 2. Intersect organization access & domain grants
  const parentOrgAccess = String(parentGrant.organization_access ?? "none");
  const finalOrgAccess = minAccessLevel(parentOrgAccess, request.organization_access ?? parentOrgAccess);

  const parentDomains = (parentGrant.domain_grants as Record<string, string> | undefined) ?? {};
  const reqDomains = request.domain_grants ?? parentDomains;
  const finalDomains: Record<string, string> = {};
  for (const [dom, reqLvl] of Object.entries(reqDomains)) {
    const parentLvl =
      dom in parentDomains
        ? parentDomains[dom]!
        : dom === "org"
          ? parentOrgAccess
          : "none";
    finalDomains[dom] = minAccessLevel(parentLvl, reqLvl);
  }

  // 3. Intersect risk ceiling
  const parentCeiling = String(parentGrant.direct_risk_ceiling ?? "none");
  const finalCeiling = minRiskLevel(parentCeiling, request.direct_risk_ceiling ?? parentCeiling);

  // 4. Intersect TTL
  const reqExp = new Date(request.expires_at);
  if (Number.isNaN(reqExp.getTime()) || reqExp.getTime() <= now.getTime()) {
    throw new OperationError("invalid_input", "Requested expires_at must be a valid future ISO timestamp.", {
      statusCode: 422,
    });
  }
  const finalExpMs = Math.min(parentExp.getTime(), reqExp.getTime());
  const finalExpiresAt = new Date(finalExpMs).toISOString().replace(/\.\d{3}Z$/, "Z");

  // 5. Intersect attestation scopes
  const parentAttest = Array.isArray(parentGrant.can_attest_facts)
    ? (parentGrant.can_attest_facts as string[])
    : [];
  let finalAttest: string[] | undefined;
  if (request.can_attest_facts && request.can_attest_facts.length > 0) {
    if (parentAttest.includes("*")) {
      finalAttest = [...new Set(request.can_attest_facts)];
    } else {
      const pSet = new Set(parentAttest);
      finalAttest = [...new Set(request.can_attest_facts)].filter((s) => pSet.has(s));
    }
  }

  // 6. Intersect resource_constraints monotonically
  const parentCons = (parentGrant.resource_constraints as ResourceConstraints | undefined) ?? undefined;
  const reqCons = request.resource_constraints;
  let finalCons: ResourceConstraints | undefined;
  if (parentCons || reqCons) {
    const merged: ResourceConstraints = {};
    // protocol_ids intersection
    if (parentCons?.protocol_ids && reqCons?.protocol_ids) {
      const pSet = new Set(parentCons.protocol_ids);
      const inter = reqCons.protocol_ids.filter((id) => pSet.has(id));
      if (inter.length === 0) {
        throw new OperationError(
          "insufficient_scope",
          "Requested protocol_ids have no overlap with parent capability constraints.",
          { statusCode: 403 },
        );
      }
      merged.protocol_ids = [...new Set(inter)];
    } else if (parentCons?.protocol_ids) {
      merged.protocol_ids = [...parentCons.protocol_ids];
    } else if (reqCons?.protocol_ids && reqCons.protocol_ids.length > 0) {
      merged.protocol_ids = [...new Set(reqCons.protocol_ids)];
    }

    // operation_allowlist intersection
    if (parentCons?.operation_allowlist && reqCons?.operation_allowlist) {
      const pSet = new Set(parentCons.operation_allowlist);
      const inter = reqCons.operation_allowlist.filter((op) => pSet.has(op));
      if (inter.length === 0) {
        throw new OperationError(
          "insufficient_scope",
          "Requested operation_allowlist has no overlap with parent capability constraints.",
          { statusCode: 403 },
        );
      }
      merged.operation_allowlist = [...new Set(inter)];
    } else if (parentCons?.operation_allowlist) {
      merged.operation_allowlist = [...parentCons.operation_allowlist];
    } else if (reqCons?.operation_allowlist && reqCons.operation_allowlist.length > 0) {
      merged.operation_allowlist = [...new Set(reqCons.operation_allowlist)];
    }

    // isolation_mode monotonic tightening (self_submitted_only cannot relax to none)
    if (parentCons?.isolation_mode === "self_submitted_only" || reqCons?.isolation_mode === "self_submitted_only") {
      merged.isolation_mode = "self_submitted_only";
    } else if (reqCons?.isolation_mode === "none") {
      merged.isolation_mode = "none";
    }

    // pinned_batch_id cannot be relaxed/changed once set
    if (parentCons?.pinned_batch_id) {
      if (reqCons?.pinned_batch_id && reqCons.pinned_batch_id !== parentCons.pinned_batch_id) {
        throw new OperationError(
          "insufficient_scope",
          "Cannot re-pin batch_id to a different value than parent capability.",
          { statusCode: 403 },
        );
      }
      merged.pinned_batch_id = parentCons.pinned_batch_id;
    } else if (reqCons?.pinned_batch_id) {
      merged.pinned_batch_id = reqCons.pinned_batch_id;
    }

    if (Object.keys(merged).length > 0) {
      finalCons = merged;
    }
  }

  // 7. Intersect max_commits lifecycle
  const parentLife = parentGrant.lifecycle as { max_commits?: number; auto_revoke_on_exhaustion?: boolean } | undefined;
  const reqLife = request.lifecycle;
  let finalLife: { max_commits?: number; auto_revoke_on_exhaustion?: boolean } | undefined;
  if (parentLife || reqLife) {
    const maxCommits =
      typeof parentLife?.max_commits === "number" && typeof reqLife?.max_commits === "number"
        ? Math.min(parentLife.max_commits, reqLife.max_commits)
        : (parentLife?.max_commits ?? reqLife?.max_commits);
    finalLife = {
      ...(typeof maxCommits === "number" ? { max_commits: maxCommits } : {}),
      auto_revoke_on_exhaustion:
        parentLife?.auto_revoke_on_exhaustion === true ||
        (reqLife?.auto_revoke_on_exhaustion ?? parentLife?.auto_revoke_on_exhaustion ?? true),
    };
  }

  const lineageRoot = options?.independentLineageRoot ?? resolveLineageRoot(parentGrant);

  const derived: Record<string, unknown> = {
    grant_version: 2,
    token_id: request.token_id,
    organization_id: orgId,
    organization_access: finalOrgAccess,
    project_scope: finalScope,
    domain_grants: finalDomains,
    direct_risk_ceiling: finalCeiling,
    expires_at: finalExpiresAt,
    lineage_root: lineageRoot,
    parent_token_id: String(parentGrant.token_id ?? "") || null,
    hop_depth: nextHop,
    ...(request.principal_id ? { principal_id: request.principal_id } : {}),
    ...(request.issued_by ? { issued_by: request.issued_by } : {}),
    ...(request.actor_kind ? { actor_kind: request.actor_kind } : {}),
    ...(request.ephemeral !== undefined ? { ephemeral: request.ephemeral } : {}),
    ...(request.parent_run_id !== undefined ? { parent_run_id: request.parent_run_id } : {}),
    ...(finalAttest && finalAttest.length > 0 ? { can_attest_facts: finalAttest } : {}),
    ...(finalCons ? { resource_constraints: finalCons } : {}),
    ...(finalLife ? { lifecycle: finalLife } : {}),
  };

  const outIssues = validateTokenGrant(derived);
  if (outIssues.length > 0) {
    throw new OperationError(
      "invalid_token_grant",
      `Attenuated capability failed schema validation: ${outIssues[0]!.path}: ${outIssues[0]!.message}`,
      { statusCode: 422 },
    );
  }
  return derived;
}

export function explainAccess(
  grant: Record<string, unknown>,
  operation: Record<string, unknown>,
  options: EvaluateAccessOptions & {
    commitGates?: ReadonlyArray<{ id: string; plugin_id: string; data: Record<string, unknown> }>;
    protocolTags?: ReadonlyArray<string>;
  },
): AccessExplanation {
  const opId = String(operation.id);
  const domain = String(operation.resource_domain);
  const minAccess = String(operation.minimum_access);
  const lineageRoot = resolveLineageRoot(grant);
  const canAttest = Array.isArray(grant.can_attest_facts) ? (grant.can_attest_facts as string[]) : [];

  const gateMatch =
    operation.kind === "command" && options.commitGates
      ? evaluateCommitGates(options.commitGates, {
          operationId: opId,
          resourceDomain: domain,
          riskLevel: String((operation.mutation_policy as Record<string, unknown> | undefined)?.risk_level ?? "medium"),
          protocolTags: options.protocolTags,
        })
      : {
          matchedGates: [],
          requiresReview: false,
          requiresIndependentAttestation: false,
          requiredAttestationScopes: [],
          requireEvidenceRefs: false,
          requireNaturalPersonLegalSig: false,
        };

  try {
    const dec = evaluateTokenAccess(grant, operation, options);
    const effectiveMode =
      operation.kind === "command" && gateMatch.requiresReview ? "review" : dec.mode;
    const reasons = [...dec.escalationReasons];
    for (const g of gateMatch.matchedGates) {
      reasons.push(`commit_gate:${g.id}`);
    }
    return {
      allowed: true,
      mode: effectiveMode,
      operation_id: opId,
      resource_domain: domain,
      granted_level: dec.grantedLevel,
      required_access: minAccess,
      effective_risk_ceiling: dec.effectiveRiskCeiling,
      lineage_root: lineageRoot,
      can_attest_facts: canAttest,
      escalation_reasons: [...new Set(reasons)],
      matched_commit_gates: gateMatch.matchedGates,
      boundary: null,
    };
  } catch (err) {
    const boundary =
      err instanceof OperationError && err.details?.boundary
        ? (err.details.boundary as BoundaryExplanation)
        : {
            code: err instanceof OperationError ? err.code : "access_denied",
            reason: err instanceof Error ? err.message : String(err),
            operation_id: opId,
            resource_domain: domain,
          };
    return {
      allowed: false,
      mode: "denied",
      operation_id: opId,
      resource_domain: domain,
      granted_level: String(boundary.granted_access ?? "none"),
      required_access: minAccess,
      effective_risk_ceiling: "none",
      lineage_root: lineageRoot,
      can_attest_facts: canAttest,
      escalation_reasons: [boundary.code],
      matched_commit_gates: gateMatch.matchedGates,
      boundary,
    };
  }
}
