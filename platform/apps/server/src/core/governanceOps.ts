/**
 * Agentic Capability & Verification Governance (ACVG) Operations for `airalogy.core` (ADR-009).
 *
 * Exposes project visibility, actor-symmetric principals (humans, independent agents, instruments),
 * blind task handoff vouchers, JIT capability requests, access explanation, and actor-symmetric
 * fact attestation & commit uniformly across Web, CLI, and Streamable HTTP MCP.
 */

import { createHash, randomBytes } from "node:crypto";
import {
  attenuateCapability,
  canPrincipalAttest,
  explainAccess,
  resolveLineageRoot,
  type CommandRouter,
  type ExtensionHost,
} from "@airalogy/extension-host";
import {
  newUlidId,
  OperationError,
  utcNowIso,
  type OperationContext,
  type OperationHandler,
  type PreviewHandler,
} from "@airalogy/plugin-sdk";
import { sha256Jcs, type FactAttestation, type ResourceConstraints } from "@airalogy/spec";
import type { Database } from "../db.js";

export interface GovernanceOpsDeps {
  db: Database;
  host: ExtensionHost;
  getRouter: () => CommandRouter;
  getTokenCommitCount?: (tokenId: string) => Promise<number>;
  onVoucherCommit?: (tokenId: string) => Promise<void>;
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function isProjectStewardOrCustodian(
  db: Database,
  ctx: OperationContext,
  projectId: string,
): Promise<boolean> {
  const grant = ctx.grant;
  if (grant && canPrincipalAttest(grant, ["*"])) {
    // Workspace custodian or wildcard steward capability
    const scope = grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
    if (
      scope?.mode === "all_in_org" ||
      (scope?.mode === "selected" && (scope.project_ids ?? []).includes(projectId))
    ) {
      return true;
    }
  }
  const candidates = [ctx.principalId, ctx.actorId].filter(
    (x): x is string => typeof x === "string" && x.length > 0,
  );
  if (candidates.length === 0) return false;
  const rows = await db.queryAll<{ principal_id: string; stewardship: string }>(
    `SELECT principal_id, stewardship FROM core_project_principals
     WHERE org_id = :org_id AND project_id = :pid`,
    { org_id: ctx.orgId, pid: projectId },
  );
  return rows.some((r) => candidates.includes(r.principal_id) && r.stewardship === "steward");
}

function projectVisibleInGrant(grant: Record<string, unknown> | undefined, projectId: string | null): boolean {
  if (!projectId) return true;
  if (!grant) return true;
  const scope = grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
  if (!scope || scope.mode === "none") return false;
  if (scope.mode === "all_in_org") return true;
  return (scope.project_ids ?? []).includes(projectId);
}

export function buildGovernancePrecheckHandlers(deps: GovernanceOpsDeps): Record<string, PreviewHandler> {
  const { db, getRouter } = deps;
  return {
    "approvals.attest_and_commit": async (ctx, args) => {
      const router = getRouter();
      const opId = String(args.operation_id);
      const verdict = args.verdict === "rejected" ? "rejected" : "verified";
      const ticket = await router.store.getOperation(opId);
      if (!ticket || ticket.org_id !== ctx.orgId) {
        throw new OperationError("operation_not_found", `Operation '${opId}' not found.`, {
          statusCode: 404,
        });
      }
      const ticketProjectId = typeof ticket.project_id === "string" ? ticket.project_id : null;
      if (!projectVisibleInGrant(ctx.grant, ticketProjectId)) {
        throw new OperationError(
          "insufficient_scope",
          `Verifier is not authorized for project '${String(ticketProjectId)}'.`,
          { statusCode: 403 },
        );
      }
      const ticketDomain = String(ticket.resource_domain ?? "org");
      const canAttest =
        (ctx.grant && canPrincipalAttest(ctx.grant, [ticketDomain])) ||
        (ticketProjectId ? await isProjectStewardOrCustodian(db, ctx, ticketProjectId) : false);
      const callerIds = new Set(
        [ctx.actorId, ctx.principalId].filter((x): x is string => typeof x === "string" && x.length > 0),
      );
      const isOwnProposal = callerIds.has(String(ticket.actor_id ?? ""));
      if (verdict === "rejected" ? !canAttest && !isOwnProposal : !canAttest) {
        throw new OperationError(
          "insufficient_attestation_scope",
          `Principal '${ctx.principalId ?? ctx.actorId}' lacks attestation capability for domain '${ticketDomain}'.`,
          {
            statusCode: 403,
            details: {
              required_scope: ticketDomain,
              granted_can_attest_facts: ctx.grant?.can_attest_facts ?? [],
            },
          },
        );
      }
      return {
        summary: `Attest (${verdict}) operation ${opId}`,
        bound_digest: sha256Jcs(args),
        diff: {},
        details: { operation_id: opId, verdict },
      };
    },
  };
}

export function buildGovernanceOperations(deps: GovernanceOpsDeps): Record<string, OperationHandler> {
  const { db, host, getRouter, getTokenCommitCount, onVoucherCommit } = deps;

  const requireProject = async (orgId: string, projectId: string) => {
    const row = await db.queryOne<{
      id: string;
      org_id: string;
      slug: string;
      name: string;
      direct_risk_ceiling: string;
      visibility: string;
      restricted_protocols_json: string;
    }>("SELECT * FROM core_projects WHERE id = :id AND org_id = :org_id", {
      id: projectId,
      org_id: orgId,
    });
    if (!row) {
      throw new OperationError("project_not_found", `Project '${projectId}' not found.`, {
        statusCode: 404,
      });
    }
    return row;
  };

  const requireSteward = async (ctx: OperationContext, projectId: string): Promise<void> => {
    const ok = await isProjectStewardOrCustodian(db, ctx, projectId);
    if (!ok) {
      throw new OperationError(
        "steward_required",
        `Project steward capability is required to modify governance for project '${projectId}'.`,
        {
          statusCode: 403,
          details: {
            project_id: projectId,
            boundary: {
              code: "steward_required",
              reason: `Caller '${ctx.principalId ?? ctx.actorId}' is not a steward of project '${projectId}'.`,
              project_id: projectId,
              suggested_action: "Ask a project steward (human or authorized steward agent) to perform this update.",
            },
          },
        },
      );
    }
  };

  type HandoffAttenuationCheck = {
    dimension: "scope" | "access" | "quota" | "ttl" | "isolation" | "delegation" | "attenuation";
    label: string;
    status: "pass" | "clamped" | "blocked";
    requested: string;
    effective: string;
    parent_ceiling: string | null;
    reason: string;
  };

  const PRESET_LABELS: Record<string, string> = {
    blind_sample_run: "Blind Sample Submission",
    co_author_propose: "Collaborator Proposal",
    peer_review_readonly: "Read-Only Review",
    custom: "Custom External Pass",
  };

  const evaluateHandoffAttenuation = async (
    ctx: OperationContext,
    proj: { id: string; name: string; direct_risk_ceiling: string },
    args: Record<string, unknown>,
    opts?: { tokenId?: string; strict?: boolean },
  ) => {
    if (!ctx.grant) {
      throw new OperationError("invalid_token_grant", "Missing caller capability envelope.", {
        statusCode: 401,
      });
    }

    const preset = String(args.preset ?? "blind_sample_run");
    const name = String(args.name ?? `Handoff (${PRESET_LABELS[preset] ?? preset})`).trim();
    const rawHours = Number(args.expires_in_hours ?? 168);
    const expiresInHours = Math.min(24 * 90, Math.max(1, Number.isFinite(rawHours) ? Math.floor(rawHours) : 168));
    const nowMs = Date.now();
    const reqExpMs = nowMs + expiresInHours * 3_600_000;
    const reqExpiresAt = new Date(reqExpMs).toISOString().replace(/\.\d{3}Z$/, "Z");
    const tokenId = opts?.tokenId ?? newUlidId("cap");
    const protocolIds = Array.isArray(args.protocol_ids)
      ? [...new Set((args.protocol_ids as unknown[]).map((p) => String(p).trim()).filter(Boolean))]
      : undefined;
    const pinnedBatchId =
      typeof args.pinned_batch_id === "string" && args.pinned_batch_id.trim()
        ? args.pinned_batch_id.trim()
        : null;
    const maxCommits =
      typeof args.max_commits === "number" && Number.isFinite(args.max_commits)
        ? Math.max(1, Math.floor(args.max_commits))
        : undefined;
    const autoRevokeOnExhaustion =
      typeof args.auto_revoke_on_exhaustion === "boolean"
        ? args.auto_revoke_on_exhaustion
        : true;

    let domainGrants: Record<string, string>;
    let constraints: ResourceConstraints | undefined;
    let directCeiling = String(args.direct_risk_ceiling ?? "medium");

    if (preset === "blind_sample_run") {
      domainGrants = {
        org: "read",
        protocols: "read",
        records: String(args.record_access ?? "write_verified"),
        ...(args.domain_grants && typeof args.domain_grants === "object"
          ? (args.domain_grants as Record<string, string>)
          : {}),
      };
      constraints = {
        ...(protocolIds && protocolIds.length > 0 ? { protocol_ids: protocolIds } : {}),
        operation_allowlist: [
          "protocols.list",
          "protocols.get",
          "records.list",
          "records.preview_batch",
          "records.evaluate",
          "records.import_batch",
          "records.revise",
          "access.explain",
        ],
        isolation_mode: "self_submitted_only",
        ...(pinnedBatchId ? { pinned_batch_id: pinnedBatchId } : {}),
      };
    } else if (preset === "co_author_propose") {
      domainGrants = {
        org: "read",
        protocols: "write_review",
        records: "write_review",
        ...(args.domain_grants && typeof args.domain_grants === "object"
          ? (args.domain_grants as Record<string, string>)
          : {}),
      };
      directCeiling = "none";
      constraints =
        protocolIds && protocolIds.length > 0
          ? { protocol_ids: protocolIds, isolation_mode: "none" }
          : undefined;
    } else if (preset === "peer_review_readonly") {
      domainGrants = {
        org: "read",
        protocols: "read",
        records: "read",
        ...(args.domain_grants && typeof args.domain_grants === "object"
          ? (args.domain_grants as Record<string, string>)
          : {}),
      };
      directCeiling = "none";
      constraints =
        protocolIds && protocolIds.length > 0 ? { protocol_ids: protocolIds } : undefined;
    } else {
      domainGrants =
        args.domain_grants && typeof args.domain_grants === "object"
          ? (args.domain_grants as Record<string, string>)
          : { org: "read", protocols: "read", records: "write_review" };
      const isolationMode =
        args.isolation_mode === "self_submitted_only" ? "self_submitted_only" : "none";
      constraints =
        (protocolIds && protocolIds.length > 0) ||
        isolationMode === "self_submitted_only" ||
        pinnedBatchId
          ? {
              ...(protocolIds && protocolIds.length > 0 ? { protocol_ids: protocolIds } : {}),
              isolation_mode: isolationMode,
              ...(pinnedBatchId ? { pinned_batch_id: pinnedBatchId } : {}),
            }
          : undefined;
    }

    const handoffActorKind = String(args.actor_kind ?? "handoff_guest");
    const handoffPrincipalId =
      typeof args.principal_id === "string" && args.principal_id.trim()
        ? args.principal_id.trim()
        : `voucher:${tokenId}`;

    // Respect remaining quota if the caller itself holds a consumption-bounded voucher
    const parentLife = ctx.grant.lifecycle as { max_commits?: number } | undefined;
    let parentRemainingCommits: number | null =
      typeof parentLife?.max_commits === "number" ? parentLife.max_commits : null;
    if (parentRemainingCommits !== null && deps.getTokenCommitCount && typeof ctx.grant.token_id === "string") {
      const used = await deps.getTokenCommitCount(ctx.grant.token_id);
      parentRemainingCommits = Math.max(0, parentRemainingCommits - used);
    }

    const effectiveRequestedCommits =
      maxCommits !== undefined && parentRemainingCommits !== null
        ? Math.min(maxCommits, Math.max(1, parentRemainingCommits))
        : maxCommits;

    if (parentRemainingCommits === 0 && (maxCommits !== undefined || domainGrants.records !== "read")) {
      const err = new OperationError(
        "insufficient_scope",
        "Caller voucher has no remaining submission quota to delegate.",
        { statusCode: 403 },
      );
      if (opts?.strict) throw err;
      return {
        allowed: false,
        has_clamps: false,
        preset,
        name,
        protocolIds,
        grant: null as Record<string, unknown> | null,
        checks: [
          {
            dimension: "quota" as const,
            label: "Submission quota",
            status: "blocked" as const,
            requested: maxCommits ? `${maxCommits} submissions` : "Write access",
            effective: "0 remaining",
            parent_ceiling: "0 remaining",
            reason: err.message,
          },
        ],
        human_contract: null,
      };
    }

    let grant: Record<string, unknown>;
    try {
      grant = attenuateCapability(
        ctx.grant,
        {
          token_id: tokenId,
          organization_id: ctx.orgId,
          organization_access: "read",
          project_scope: { mode: "selected", project_ids: [proj.id] },
          domain_grants: domainGrants,
          direct_risk_ceiling: directCeiling,
          expires_at: reqExpiresAt,
          principal_id: handoffPrincipalId,
          issued_by: ctx.actorId,
          actor_kind: handoffActorKind,
          ...(Array.isArray(args.can_attest_facts)
            ? { can_attest_facts: (args.can_attest_facts as unknown[]).map(String) }
            : {}),
          ...(constraints ? { resource_constraints: constraints } : {}),
          ...(effectiveRequestedCommits
            ? {
                lifecycle: {
                  max_commits: effectiveRequestedCommits,
                  auto_revoke_on_exhaustion: autoRevokeOnExhaustion,
                },
              }
            : {}),
        },
        {
          // Standalone external handoff recipients operate under a fresh lineage root unless derived from an agent run
          independentLineageRoot:
            ctx.actorKind === "human" && !ctx.grant.ephemeral ? `lin_handoff_${tokenId}` : null,
          now: new Date(nowMs),
        },
      );
    } catch (err) {
      if (opts?.strict || !(err instanceof OperationError)) throw err;
      return {
        allowed: false,
        has_clamps: false,
        preset,
        name,
        protocolIds,
        grant: null as Record<string, unknown> | null,
        checks: [
          {
            dimension: "attenuation" as const,
            label: "Parent capability check",
            status: "blocked" as const,
            requested: `${PRESET_LABELS[preset] ?? preset} on ${proj.name}`,
            effective: "Blocked",
            parent_ceiling: null,
            reason: err.message,
          },
        ],
        human_contract: null,
      };
    }

    const effDomains = (grant.domain_grants as Record<string, string> | undefined) ?? {};
    const effCons = (grant.resource_constraints as ResourceConstraints | undefined) ?? {};
    const effLife = (grant.lifecycle as { max_commits?: number } | undefined) ?? {};
    const effExpIso = String(grant.expires_at ?? reqExpiresAt);
    const effExpMs = Date.parse(effExpIso);
    const effHours = Number.isFinite(effExpMs)
      ? Math.max(1, Math.round((effExpMs - nowMs) / 3_600_000))
      : expiresInHours;
    const parentCons = (ctx.grant.resource_constraints as ResourceConstraints | undefined) ?? {};
    const parentDomains = (ctx.grant.domain_grants as Record<string, string> | undefined) ?? {};
    const parentExpMs = Date.parse(String(ctx.grant.expires_at ?? ""));
    const parentRemainingHours = Number.isFinite(parentExpMs)
      ? Math.max(1, Math.floor((parentExpMs - nowMs) / 3_600_000))
      : null;

    const reqRecords = domainGrants.records ?? "none";
    const effRecords = effDomains.records ?? "none";
    const reqIsolation =
      preset === "blind_sample_run"
        ? "self_submitted_only"
        : args.isolation_mode === "self_submitted_only"
          ? "self_submitted_only"
          : "none";
    const effIsolation = effCons.isolation_mode === "self_submitted_only" ? "self_submitted_only" : "none";
    const effProtocolIds = effCons.protocol_ids ?? [];
    const effMaxCommits = typeof effLife.max_commits === "number" ? effLife.max_commits : null;

    const checks: HandoffAttenuationCheck[] = [
      {
        dimension: "scope",
        label: "Project & protocol scope",
        status:
          protocolIds && protocolIds.length > 0 && effProtocolIds.length < protocolIds.length
            ? "clamped"
            : !protocolIds?.length && effProtocolIds.length > 0
              ? "clamped"
              : "pass",
        requested:
          protocolIds && protocolIds.length > 0
            ? `${proj.name} (${protocolIds.join(", ")})`
            : `${proj.name} (all protocols)`,
        effective:
          effProtocolIds.length > 0
            ? `${proj.name} (${effProtocolIds.join(", ")})`
            : `${proj.name} (all protocols)`,
        parent_ceiling: parentCons.protocol_ids?.length ? parentCons.protocol_ids.join(", ") : null,
        reason:
          effProtocolIds.length > 0
            ? `Restricted to ${effProtocolIds.length} pinned protocol(s) inside ${proj.name}.`
            : `Scoped strictly to ${proj.name}; other projects remain hidden.`,
      },
      {
        dimension: "access",
        label: "Record write access",
        status: effRecords !== reqRecords ? "clamped" : "pass",
        requested: reqRecords,
        effective: effRecords,
        parent_ceiling: parentDomains.records ?? null,
        reason:
          effRecords !== reqRecords
            ? `Requested '${reqRecords}' reduced to your effective '${effRecords}' ceiling.`
            : `Matches requested '${effRecords}' record permission.`,
      },
      {
        dimension: "isolation",
        label: "Data visibility (blind mode)",
        status: reqIsolation === "none" && effIsolation === "self_submitted_only" ? "clamped" : "pass",
        requested: reqIsolation === "self_submitted_only" ? "Blind (own submissions only)" : "Project records visible",
        effective: effIsolation === "self_submitted_only" ? "Blind (own submissions only)" : "Project records visible",
        parent_ceiling: parentCons.isolation_mode === "self_submitted_only" ? "Blind only" : null,
        reason:
          effIsolation === "self_submitted_only"
            ? reqIsolation === "none"
              ? "Your current pass is blind-isolated; sub-passes cannot view other records."
              : "Recipient can only view records submitted with this pass."
            : "Recipient can view existing records within the allowed protocol scope.",
      },
      {
        dimension: "ttl",
        label: "Expiration window",
        status: Number.isFinite(effExpMs) && effExpMs < reqExpMs - 60_000 ? "clamped" : "pass",
        requested: `${expiresInHours}h`,
        effective: `${effHours}h`,
        parent_ceiling: parentRemainingHours !== null ? `${parentRemainingHours}h remaining` : null,
        reason:
          Number.isFinite(effExpMs) && effExpMs < reqExpMs - 60_000
            ? `Requested ${expiresInHours}h capped to your active session/pass expiry (${effHours}h).`
            : `Automatically expires in ${effHours}h (${effExpIso}).`,
      },
    ];

    if (maxCommits !== undefined || effMaxCommits !== null || parentRemainingCommits !== null) {
      const clampedQuota =
        maxCommits !== undefined && effMaxCommits !== null && effMaxCommits < maxCommits;
      checks.push({
        dimension: "quota",
        label: "Submission quota",
        status: clampedQuota ? "clamped" : "pass",
        requested: maxCommits !== undefined ? `${maxCommits} submission(s)` : "Unlimited",
        effective: effMaxCommits !== null ? `${effMaxCommits} submission(s)` : "Unlimited",
        parent_ceiling: parentRemainingCommits !== null ? `${parentRemainingCommits} remaining` : null,
        reason: clampedQuota
          ? `Requested ${maxCommits} capped to remaining parent quota (${effMaxCommits}).`
          : effMaxCommits !== null
            ? `Auto-revokes once ${effMaxCommits} submission(s) are used.`
            : "No per-pass submission cap set.",
      });
    }

    checks.push({
      dimension: "delegation",
      label: "Re-delegation",
      status: "pass",
      requested: "Disabled",
      effective: "Disabled",
      parent_ceiling: null,
      reason: "External pass holders cannot mint further passes or modify project permissions.",
    });

    const escalationRule =
      effRecords === "write_verified" || effRecords === "write_direct"
        ? "Clean validated submissions save automatically; QC warnings or anomalies route to Approval Inbox."
        : effRecords === "write_review"
          ? "Every submitted change waits in Approval Inbox before entering the project ledger."
          : "Read-only inspection; recipient cannot create or modify records.";

    const bullets = [
      effIsolation === "self_submitted_only"
        ? "Only reads records submitted with this pass; all other project history is hidden."
        : "Can inspect existing project records within the scoped protocol(s).",
      effProtocolIds.length > 0
        ? `Locked to ${effProtocolIds.join(", ")} inside ${proj.name}; no access to other projects.`
        : `Scoped strictly to ${proj.name}; no access to other projects or protocols outside this project.`,
      escalationRule,
      "Re-delegation and permission changes are disabled.",
    ];

    return {
      allowed: true,
      has_clamps: checks.some((c) => c.status === "clamped"),
      preset,
      name,
      protocolIds,
      grant,
      checks,
      human_contract: {
        preset,
        preset_label: PRESET_LABELS[preset] ?? preset,
        name,
        project_id: proj.id,
        project_name: proj.name,
        protocol_ids: effProtocolIds,
        record_access: effRecords,
        direct_risk_ceiling: String(grant.direct_risk_ceiling ?? proj.direct_risk_ceiling),
        max_commits: effMaxCommits,
        expires_at: effExpIso,
        effective_hours: effHours,
        blind_isolation: effIsolation === "self_submitted_only",
        escalation_rule: escalationRule,
        can_redelegate: false,
        bullets,
      },
    };
  };

  return {
    "access.explain": async (ctx, args) => {
      const opId = String(args.operation_id);
      const resolved = host.resolveOperationEntry(opId);
      const projectId =
        typeof args.project_id === "string" && args.project_id.trim()
          ? args.project_id.trim()
          : ctx.projectId;
      const protocolId =
        typeof args.protocol_id === "string" && args.protocol_id.trim()
          ? args.protocol_id.trim()
          : null;
      const protocolTags = Array.isArray(args.protocol_tags)
        ? (args.protocol_tags as string[]).map(String)
        : [];

      let projectDirectCeiling = "medium";
      let projectVisibility: string | null = null;
      if (projectId) {
        const proj = await db.queryOne<{ direct_risk_ceiling: string; visibility: string }>(
          "SELECT direct_risk_ceiling, visibility FROM core_projects WHERE id = :id AND org_id = :org_id",
          { id: projectId, org_id: ctx.orgId },
        );
        if (proj) {
          projectDirectCeiling = proj.direct_risk_ceiling;
          projectVisibility = proj.visibility ?? "open";
        }
      }

      const grant = ctx.grant;
      if (!grant) {
        throw new OperationError("invalid_token_grant", "Missing caller capability envelope.", {
          statusCode: 401,
        });
      }
      const tokenId = typeof grant.token_id === "string" ? grant.token_id : "";
      const commitCount =
        tokenId && getTokenCommitCount ? await getTokenCommitCount(tokenId) : 0;
      const commitGates = host.extensionRegistryView().list("airalogy.core/commit-gates");

      const explanation = explainAccess(grant, resolved.spec, {
        orgId: ctx.orgId,
        projectId,
        protocolId,
        projectDirectCeiling,
        commitCount,
        commitGates,
        protocolTags,
      });

      return {
        ...explanation,
        project_id: projectId,
        project_visibility: projectVisibility,
        project_direct_risk_ceiling: projectDirectCeiling,
      };
    },

    "projects.update_governance": async (ctx, args) => {
      const projectId = String(args.project_id);
      const proj = await requireProject(ctx.orgId, projectId);
      await requireSteward(ctx, projectId);

      const nextVisibility =
        args.visibility === "open" || args.visibility === "restricted"
          ? String(args.visibility)
          : proj.visibility || "open";
      const nextCeiling =
        typeof args.direct_risk_ceiling === "string" &&
        ["none", "low", "medium", "high"].includes(args.direct_risk_ceiling)
          ? args.direct_risk_ceiling
          : proj.direct_risk_ceiling;
      const nextRestrictedProtocols = Array.isArray(args.restricted_protocols)
        ? [...new Set((args.restricted_protocols as unknown[]).map((p) => String(p).trim()).filter(Boolean))]
        : parseJsonSafe<string[]>(proj.restricted_protocols_json, []);

      // Ensure at least one steward exists before making a project restricted so it is never orphaned
      if (nextVisibility === "restricted") {
        const stewards = await db.queryAll<{ id: string }>(
          `SELECT id FROM core_project_principals
           WHERE org_id = :org_id AND project_id = :pid AND stewardship = 'steward'`,
          { org_id: ctx.orgId, pid: projectId },
        );
        if (stewards.length === 0) {
          const prinId = ctx.principalId ?? ctx.actorId;
          const lin = ctx.lineageRoot ?? resolveLineageRoot(ctx.grant, ctx.actorId);
          await db.execute(
            `INSERT INTO core_project_principals
              (id, org_id, project_id, principal_id, principal_kind, display_name, stewardship,
               lineage_root, can_attest_facts_json, domain_overrides_json, direct_risk_ceiling, added_by, created_at)
             VALUES
              (:id, :org_id, :project_id, :principal_id, :principal_kind, :display_name, 'steward',
               :lineage_root, :can_attest, '{}', 'high', :added_by, :created_at)
             ON CONFLICT (project_id, principal_id) DO UPDATE SET stewardship = 'steward'`,
            {
              id: newUlidId("ppr"),
              org_id: ctx.orgId,
              project_id: projectId,
              principal_id: prinId,
              principal_kind: ctx.actorKind ?? "human",
              display_name: ctx.actorId,
              lineage_root: lin,
              can_attest: JSON.stringify(["*"]),
              added_by: ctx.actorId,
              created_at: utcNowIso(),
            },
          );
        }
      }

      await db.execute(
        `UPDATE core_projects
         SET visibility = :vis, direct_risk_ceiling = :ceil, restricted_protocols_json = :rprot
         WHERE id = :id AND org_id = :org_id`,
        {
          vis: nextVisibility,
          ceil: nextCeiling,
          rprot: JSON.stringify(nextRestrictedProtocols),
          id: projectId,
          org_id: ctx.orgId,
        },
      );

      return {
        project_id: projectId,
        visibility: nextVisibility,
        direct_risk_ceiling: nextCeiling,
        restricted_protocols: nextRestrictedProtocols,
      };
    },

    "projects.list_principals": async (ctx, args) => {
      const projectId = String(args.project_id);
      const proj = await requireProject(ctx.orgId, projectId);
      const rows = await db.queryAll<{
        id: string;
        principal_id: string;
        principal_kind: string;
        display_name: string;
        stewardship: string;
        lineage_root: string;
        can_attest_facts_json: string;
        domain_overrides_json: string;
        direct_risk_ceiling: string;
        added_by: string;
        created_at: string;
      }>(
        `SELECT * FROM core_project_principals
         WHERE org_id = :org_id AND project_id = :pid
         ORDER BY stewardship DESC, created_at ASC`,
        { org_id: ctx.orgId, pid: projectId },
      );

      return {
        project_id: projectId,
        visibility: proj.visibility || "open",
        direct_risk_ceiling: proj.direct_risk_ceiling,
        restricted_protocols: parseJsonSafe<string[]>(proj.restricted_protocols_json, []),
        items: rows.map((r) => ({
          id: r.id,
          principal_id: r.principal_id,
          principal_kind: r.principal_kind,
          display_name: r.display_name,
          stewardship: r.stewardship,
          lineage_root: r.lineage_root,
          can_attest_facts: parseJsonSafe<string[]>(r.can_attest_facts_json, []),
          domain_overrides: parseJsonSafe<Record<string, string>>(r.domain_overrides_json, {}),
          direct_risk_ceiling: r.direct_risk_ceiling,
          added_by: r.added_by,
          created_at: r.created_at,
        })),
      };
    },

    "projects.upsert_principal": async (ctx, args) => {
      const projectId = String(args.project_id);
      await requireProject(ctx.orgId, projectId);
      await requireSteward(ctx, projectId);

      const principalId = String(args.principal_id).trim();
      const principalKind = String(args.principal_kind ?? "human");
      const displayName = String(args.display_name ?? principalId).trim();
      const stewardship = args.stewardship === "steward" ? "steward" : "participant";
      const lineageRoot =
        typeof args.lineage_root === "string" && args.lineage_root.trim()
          ? args.lineage_root.trim()
          : principalKind === "human"
            ? `lin_user_${principalId}`
            : `lin_prin_${principalId}`;
      const canAttest = Array.isArray(args.can_attest_facts)
        ? [...new Set((args.can_attest_facts as unknown[]).map((x) => String(x).trim()).filter(Boolean))]
        : stewardship === "steward"
          ? ["*"]
          : [];
      const domainOverrides =
        args.domain_overrides && typeof args.domain_overrides === "object" && !Array.isArray(args.domain_overrides)
          ? (args.domain_overrides as Record<string, string>)
          : {};
      const riskCeiling =
        typeof args.direct_risk_ceiling === "string" &&
        ["none", "low", "medium", "high"].includes(args.direct_risk_ceiling)
          ? args.direct_risk_ceiling
          : stewardship === "steward"
            ? "high"
            : "medium";
      const now = utcNowIso();
      const rowId = newUlidId("ppr");

      await db.execute(
        `INSERT INTO core_project_principals
          (id, org_id, project_id, principal_id, principal_kind, display_name, stewardship,
           lineage_root, can_attest_facts_json, domain_overrides_json, direct_risk_ceiling, added_by, created_at)
         VALUES
          (:id, :org_id, :project_id, :principal_id, :principal_kind, :display_name, :stewardship,
           :lineage_root, :can_attest, :domain_overrides, :ceiling, :added_by, :created_at)
         ON CONFLICT (project_id, principal_id) DO UPDATE SET
           principal_kind = EXCLUDED.principal_kind,
           display_name = EXCLUDED.display_name,
           stewardship = EXCLUDED.stewardship,
           lineage_root = EXCLUDED.lineage_root,
           can_attest_facts_json = EXCLUDED.can_attest_facts_json,
           domain_overrides_json = EXCLUDED.domain_overrides_json,
           direct_risk_ceiling = EXCLUDED.direct_risk_ceiling`,
        {
          id: rowId,
          org_id: ctx.orgId,
          project_id: projectId,
          principal_id: principalId,
          principal_kind: principalKind,
          display_name: displayName,
          stewardship,
          lineage_root: lineageRoot,
          can_attest: JSON.stringify(canAttest),
          domain_overrides: JSON.stringify(domainOverrides),
          ceiling: riskCeiling,
          added_by: ctx.actorId,
          created_at: now,
        },
      );

      let issuedToken: Record<string, unknown> | null = null;
      if (Boolean(args.issue_independent_token) && ctx.grant) {
        // Provision an independent principal capability with its own orthogonal lineage_root
        // (enabling independent Auditor/Steward Agents & Instruments in Self-Driving Labs)
        const tokenId = newUlidId("cap");
        const ttlDays = Math.min(90, Math.max(1, Number(args.token_ttl_days ?? 30)));
        const expiresAt = new Date(Date.now() + ttlDays * 86_400_000)
          .toISOString()
          .replace(/\.\d{3}Z$/, "Z");
        const baseAccess = stewardship === "steward" ? "write_direct" : "write_verified";
        const domainGrants: Record<string, string> = {};
        for (const d of host.activeDomains()) {
          const domId = String(d.domain_id);
          domainGrants[domId] = domainOverrides[domId] ?? baseAccess;
        }
        const attenuated = attenuateCapability(
          ctx.grant,
          {
            token_id: tokenId,
            organization_id: ctx.orgId,
            organization_access: stewardship === "steward" ? "write_direct" : "read",
            project_scope: { mode: "selected", project_ids: [projectId] },
            domain_grants: domainGrants,
            direct_risk_ceiling: riskCeiling,
            expires_at: expiresAt,
            principal_id: principalId,
            issued_by: ctx.actorId,
            actor_kind: principalKind,
            can_attest_facts: canAttest,
          },
          { independentLineageRoot: lineageRoot },
        );
        const rawSecret = `aira2_cap_${randomBytes(32).toString("base64url")}`;
        const secretHash = `sha256:${createHash("sha256").update(rawSecret, "utf8").digest("hex")}`;
        await db.execute(
          `INSERT INTO core_scoped_tokens
            (token_id, org_id, name, secret_sha256, grant_json, voucher_kind, commits_used, created_by, created_at)
           VALUES
            (:token_id, :org_id, :name, :secret_sha256, :grant_json, 'agent_principal', 0, :created_by, :created_at)`,
          {
            token_id: tokenId,
            org_id: ctx.orgId,
            name: `${displayName} (${stewardship})`,
            secret_sha256: secretHash,
            grant_json: JSON.stringify(attenuated),
            created_by: ctx.actorId,
            created_at: now,
          },
        );
        issuedToken = {
          token_id: tokenId,
          bearer_token: rawSecret,
          lineage_root: lineageRoot,
          grant: attenuated,
        };
      }

      return {
        project_id: projectId,
        principal_id: principalId,
        principal_kind: principalKind,
        display_name: displayName,
        stewardship,
        lineage_root: lineageRoot,
        can_attest_facts: canAttest,
        domain_overrides: domainOverrides,
        direct_risk_ceiling: riskCeiling,
        ...(issuedToken ? { issued_token: issuedToken } : {}),
      };
    },

    "projects.remove_principal": async (ctx, args) => {
      const projectId = String(args.project_id);
      const proj = await requireProject(ctx.orgId, projectId);
      await requireSteward(ctx, projectId);

      const principalId = String(args.principal_id).trim();
      if (proj.visibility === "restricted") {
        const remainingStewards = await db.queryAll<{ principal_id: string }>(
          `SELECT principal_id FROM core_project_principals
           WHERE org_id = :org_id AND project_id = :pid AND stewardship = 'steward' AND principal_id != :prin`,
          { org_id: ctx.orgId, pid: projectId, prin: principalId },
        );
        if (remainingStewards.length === 0) {
          throw new OperationError(
            "cannot_remove_last_steward",
            "Cannot remove the last steward of a restricted project. Assign another steward or switch visibility to 'open' first.",
            { statusCode: 409 },
          );
        }
      }

      const deleted = await db.execute(
        `DELETE FROM core_project_principals
         WHERE org_id = :org_id AND project_id = :pid AND principal_id = :prin`,
        { org_id: ctx.orgId, pid: projectId, prin: principalId },
      );
      return {
        project_id: projectId,
        principal_id: principalId,
        removed: deleted > 0,
      };
    },

    "capabilities.preview_handoff": async (ctx, args) => {
      const projectId = String(args.project_id);
      const proj = await requireProject(ctx.orgId, projectId);
      const evaluated = await evaluateHandoffAttenuation(ctx, proj, args, { strict: false });
      return {
        allowed: evaluated.allowed,
        has_clamps: evaluated.has_clamps,
        preset: evaluated.preset,
        name: evaluated.name,
        checks: evaluated.checks,
        human_contract: evaluated.human_contract,
        effective_grant: evaluated.grant,
      };
    },

    "capabilities.issue_handoff": async (ctx, args) => {
      const projectId = String(args.project_id);
      const proj = await requireProject(ctx.orgId, projectId);
      const tokenId = newUlidId("cap");
      const evaluated = await evaluateHandoffAttenuation(ctx, proj, args, {
        tokenId,
        strict: true,
      });
      const { grant, preset, name, protocolIds } = evaluated;
      if (!grant) {
        throw new OperationError("insufficient_scope", "Unable to issue attenuated handoff grant.", {
          statusCode: 403,
        });
      }

      const webLink = args.account_link === true;
      const rawSecret = (webLink ? "invite_" : "aira2_cap_") + randomBytes(32).toString("base64url");
      const secretHash = (webLink ? "invite:" : "sha256:") + createHash("sha256").update(rawSecret).digest("hex");
      const now = utcNowIso();

      await db.execute(
        `INSERT INTO core_scoped_tokens
          (token_id, org_id, name, secret_sha256, grant_json, voucher_kind, commits_used, created_by, created_at)
         VALUES
          (:token_id, :org_id, :name, :secret_sha256, :grant_json, 'handoff', 0, :created_by, :created_at)`,
        {
          token_id: tokenId,
          org_id: ctx.orgId,
          name,
          secret_sha256: secretHash,
          grant_json: JSON.stringify(grant),
          created_by: ctx.actorId,
          created_at: now,
        },
      );

      const protoQuery =
        protocolIds && protocolIds.length === 1
          ? `&protocol=${encodeURIComponent(protocolIds[0]!)}`
          : "";
      return {
        token_id: tokenId,
        voucher_kind: "handoff",
        preset,
        name,
        ...(!webLink ? { bearer_token: rawSecret } : {}),
        deep_link: `#records?project=${encodeURIComponent(projectId)}${protoQuery}&pass=${encodeURIComponent(rawSecret)}`,
        grant,
      };
    },

    "capabilities.request_jit": async (ctx, args) => {
      const targetProjectId = String(args.target_project_id);
      await requireProject(ctx.orgId, targetProjectId);
      if (!ctx.grant) {
        throw new OperationError("invalid_token_grant", "Missing caller capability envelope.", {
          statusCode: 401,
        });
      }

      const ttlMinutes = Math.min(60, Math.max(1, Number(args.ttl_minutes ?? 15)));
      const expiresAt = new Date(Date.now() + ttlMinutes * 60_000)
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
      const mode = args.access === "write_review" ? "write_review" : "read";
      const requestedDomains = Array.isArray(args.domains) && args.domains.length > 0
        ? (args.domains as unknown[]).map(String)
        : ["org", "protocols", "records"];
      const domainGrants: Record<string, string> = {};
      for (const d of requestedDomains) {
        domainGrants[d] = d === "org" ? "read" : mode;
      }

      const tokenId = newUlidId("cap");
      const grant = attenuateCapability(ctx.grant, {
        token_id: tokenId,
        organization_id: ctx.orgId,
        organization_access: "read",
        project_scope: { mode: "selected", project_ids: [targetProjectId] },
        domain_grants: domainGrants,
        direct_risk_ceiling: "none",
        expires_at: expiresAt,
        principal_id: ctx.principalId ?? ctx.actorId,
        issued_by: ctx.actorId,
        actor_kind: ctx.actorKind ?? "human",
        ephemeral: true,
      });

      const rawSecret = `aira2_jit_${randomBytes(24).toString("base64url")}`;
      const secretHash = `sha256:${createHash("sha256").update(rawSecret, "utf8").digest("hex")}`;
      const now = utcNowIso();

      await db.execute(
        `INSERT INTO core_scoped_tokens
          (token_id, org_id, name, secret_sha256, grant_json, voucher_kind, commits_used, created_by, created_at)
         VALUES
          (:token_id, :org_id, :name, :secret_sha256, :grant_json, 'jit', 0, :created_by, :created_at)`,
        {
          token_id: tokenId,
          org_id: ctx.orgId,
          name: `JIT ${mode} (${targetProjectId})`,
          secret_sha256: secretHash,
          grant_json: JSON.stringify(grant),
          created_by: ctx.actorId,
          created_at: now,
        },
      );

      return {
        token_id: tokenId,
        voucher_kind: "jit",
        bearer_token: rawSecret,
        expires_at: expiresAt,
        grant,
      };
    },

    "approvals.list": async (ctx, args) => {
      const router = getRouter();
      const statusParam = typeof args.status === "string" ? args.status : "pending_approval";
      const projectIdFilter =
        typeof args.project_id === "string" && args.project_id.trim()
          ? args.project_id.trim()
          : null;
      const all = await router.store.listOperations({
        status: statusParam === "all" ? null : statusParam,
        orgId: ctx.orgId,
        projectId: projectIdFilter,
      });
      const visible = all.filter((item) =>
        projectVisibleInGrant(ctx.grant, typeof item.project_id === "string" ? item.project_id : null),
      );
      return {
        items: visible,
        count: visible.length,
      };
    },

    "approvals.refresh_preview": async (ctx, args) => {
      const router = getRouter();
      const opId = String(args.operation_id);
      if (!ctx.grant) {
        throw new OperationError("invalid_token_grant", "Missing caller capability envelope.", {
          statusCode: 401,
        });
      }
      const ticket = await router.store.getOperation(opId);
      if (!ticket || ticket.org_id !== ctx.orgId) {
        throw new OperationError("operation_not_found", `Operation '${opId}' not found.`, {
          statusCode: 404,
        });
      }
      const ticketProjectId = typeof ticket.project_id === "string" ? ticket.project_id : null;
      if (!projectVisibleInGrant(ctx.grant, ticketProjectId)) {
        throw new OperationError(
          "insufficient_scope",
          `Caller is not authorized for project '${String(ticketProjectId)}'.`,
          { statusCode: 403 },
        );
      }
      let projectCeiling = "medium";
      if (ticketProjectId) {
        const proj = await db.queryOne<{ direct_risk_ceiling: string }>(
          "SELECT direct_risk_ceiling FROM core_projects WHERE id = :id AND org_id = :org_id",
          { id: ticketProjectId, org_id: ctx.orgId },
        );
        if (proj) projectCeiling = proj.direct_risk_ceiling;
      }
      return router.refreshOperationPreview(opId, {
        actorId: ctx.principalId ?? ctx.actorId,
        orgId: ctx.orgId,
        grant: ctx.grant,
        sourceChannel: ctx.sourceChannel,
        projectDirectCeiling: projectCeiling,
      });
    },

    "approvals.attest_and_commit": async (ctx, args) => {
      const router = getRouter();
      const opId = String(args.operation_id);
      const verdict = args.verdict === "rejected" ? "rejected" : "verified";
      const summary = String(args.summary ?? "").trim();
      const ticket = await router.store.getOperation(opId);
      if (!ticket || ticket.org_id !== ctx.orgId) {
        throw new OperationError("operation_not_found", `Operation '${opId}' not found.`, {
          statusCode: 404,
        });
      }
      const ticketProjectId = typeof ticket.project_id === "string" ? ticket.project_id : null;
      if (!projectVisibleInGrant(ctx.grant, ticketProjectId)) {
        throw new OperationError(
          "insufficient_scope",
          `Verifier is not authorized for project '${String(ticketProjectId)}'.`,
          { statusCode: 403 },
        );
      }

      // Actor-symmetric verification: verify attestation capability for this ticket's domain/project
      const ticketDomain = String(ticket.resource_domain ?? "org");
      const canAttest =
        (ctx.grant && canPrincipalAttest(ctx.grant, [ticketDomain])) ||
        (ticketProjectId ? await isProjectStewardOrCustodian(db, ctx, ticketProjectId) : false);
      const callerIds = new Set(
        [ctx.actorId, ctx.principalId].filter((x): x is string => typeof x === "string" && x.length > 0),
      );
      const isOwnProposal = callerIds.has(String(ticket.actor_id ?? ""));

      if (verdict === "rejected") {
        if (!canAttest && !isOwnProposal) {
          throw new OperationError(
            "insufficient_attestation_scope",
            `Principal '${ctx.principalId ?? ctx.actorId}' lacks attestation capability to reject operations in domain '${ticketDomain}'.`,
            {
              statusCode: 403,
              details: {
                required_scope: ticketDomain,
                granted_can_attest_facts: ctx.grant?.can_attest_facts ?? [],
              },
            },
          );
        }
        const rejected = await router.rejectOperation(opId, {
          approverId: ctx.principalId ?? ctx.actorId,
          note: summary || "Rejected during factual verification",
        });
        return {
          status: "rejected",
          operation_id: opId,
          ticket: rejected,
        };
      }

      if (!canAttest) {
        throw new OperationError(
          "insufficient_attestation_scope",
          `Principal '${ctx.principalId ?? ctx.actorId}' lacks attestation capability for domain '${ticketDomain}'.`,
          {
            statusCode: 403,
            details: {
              required_scope: ticketDomain,
              granted_can_attest_facts: ctx.grant?.can_attest_facts ?? [],
            },
          },
        );
      }

      const evidenceRefs = Array.isArray(args.evidence_refs)
        ? (args.evidence_refs as FactAttestation["evidence_refs"])
        : [];
      const checkedSignals = Array.isArray(args.checked_signals)
        ? (args.checked_signals as unknown[]).map(String)
        : undefined;

      const approved = await router.approveOperation(opId, {
        approverId: ctx.principalId ?? ctx.actorId,
        note: summary || null,
        grant: ctx.grant ?? null,
        lineageRoot: ctx.lineageRoot ?? resolveLineageRoot(ctx.grant, ctx.actorId),
        principalId: ctx.principalId ?? ctx.actorId,
        actorKind: ctx.actorKind ?? "human",
        attestation: {
          verdict: "verified",
          summary: summary || "Verified factual predicates against bound digest",
          evidence_refs: evidenceRefs,
          ...(checkedSignals ? { checked_signals: checkedSignals } : {}),
        },
        enforceCausalIndependence: true,
      });

      // Execute Phase 2 Commit deterministically using the verified ticket
      let projectCeiling = "medium";
      if (ticketProjectId) {
        const proj = await db.queryOne<{ direct_risk_ceiling: string }>(
          "SELECT direct_risk_ceiling FROM core_projects WHERE id = :id",
          { id: ticketProjectId },
        );
        if (proj) projectCeiling = proj.direct_risk_ceiling;
      }

      // Build an execution grant scoped strictly to committing this exact approved ticket
      const commitGrant: Record<string, unknown> = {
        ...(ctx.grant ?? {}),
        grant_version: 2,
        token_id: String(ctx.grant?.token_id ?? newUlidId("cap")),
        organization_id: ctx.orgId,
        organization_access: "write_direct",
        project_scope: ticketProjectId
          ? { mode: "selected", project_ids: [ticketProjectId] }
          : { mode: "all_in_org" },
        domain_grants: {
          ...((ctx.grant?.domain_grants as Record<string, string> | undefined) ?? {}),
          [ticketDomain]: "write_direct",
          org: "write_direct",
          protocols: "read",
          records: ticketDomain === "records" ? "write_direct" : "read",
        },
        direct_risk_ceiling: "high",
        expires_at: String(ctx.grant?.expires_at ?? "2099-01-01T00:00:00Z"),
      };

      const execRes = await router.invoke(String(approved.operation_spec_id), {}, {
        grant: commitGrant,
        actorId: ctx.principalId ?? ctx.actorId,
        orgId: ctx.orgId,
        projectId: ticketProjectId,
        sourceChannel: ctx.sourceChannel,
        projectDirectCeiling: projectCeiling,
        approvedOperationId: opId,
        onVoucherCommit,
      });

      return {
        ...execRes,
        attestation:
          (((approved.preview_details as Record<string, unknown> | undefined)?._attestations as unknown[]) ??
            []).at(-1) ?? null,
      };
    },
  };
}
