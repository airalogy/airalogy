/**
 * Organization, project, remote-job, and encrypted project-secret operations for `airalogy.core`.
 */

import { resolveEvidence } from "./evidence.js";
import { resourceIndex } from "./resources.js";
import { inspectHistory } from "./history.js";
import { ACTIVE_ROLE_BY_EMAIL } from "../auth.js";
import { resolveLineageRoot, type CommandRouter } from "@airalogy/extension-host";
import {
  newUlidId,
  OperationError,
  utcNowIso,
  type OperationContext,
  type OperationHandler,
} from "@airalogy/plugin-sdk";
import type { Database } from "../db.js";
import type { RemoteJobManager } from "../remoteJobs.js";
import type { ProjectSecretStore } from "../storage.js";
import { verifyProtocolContext, type ProtocolLookupFn } from "./protocolOps.js";

const SLUG_RE = /^[a-z][a-z0-9_-]{1,63}$/;

const WORKSPACE_PROFILES = new Set(["academic_minimal", "wet_lab", "enterprise_rd", "full"]);

export function normalizeProjectMetadata(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const rec = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof rec.start_date === "string" && rec.start_date.trim()) {
    out.start_date = rec.start_date.trim().slice(0, 32);
  }
  if (typeof rec.target_end_date === "string" && rec.target_end_date.trim()) {
    out.target_end_date = rec.target_end_date.trim().slice(0, 32);
  }
  if (typeof rec.location === "string" && rec.location.trim()) {
    out.location = rec.location.trim().slice(0, 200);
  }
  if (Array.isArray(rec.tags)) {
    const cleanTags = [...new Set(rec.tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 20);
    if (cleanTags.length > 0) out.tags = cleanTags;
  }
  if (typeof rec.workspace_profile === "string" && WORKSPACE_PROFILES.has(rec.workspace_profile.trim())) {
    out.workspace_profile = rec.workspace_profile.trim();
  }
  if (Array.isArray(rec.pinned_menu_ids)) {
    const cleanMenus = [
      ...new Set(rec.pinned_menu_ids.map((m) => String(m).trim()).filter(Boolean)),
    ].slice(0, 16);
    if (cleanMenus.length > 0) out.pinned_menu_ids = cleanMenus;
  }
  return out;
}

export function parseProjectMetadataJson(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    return normalizeProjectMetadata(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function buildOrgAndAdminOperations(params: {
  db: Database;
  getLatestProtocolRow: ProtocolLookupFn;
  getRouter?: () => CommandRouter;
  getRouterAt?: (time: import("@airalogy/plugin-sdk").WorldTime) => Promise<CommandRouter>;
  remoteJobs?: RemoteJobManager | null;
  secretStore?: ProjectSecretStore | null;
}): Record<string, OperationHandler> {
  const { db, getLatestProtocolRow, getRouter, remoteJobs, secretStore } = params;

  const requireRemoteJobs = (): RemoteJobManager => {
    if (!remoteJobs) {
      throw new OperationError("unsupported_job_type", "RemoteJobManager is not configured.", {
        statusCode: 503,
      });
    }
    return remoteJobs;
  };

  const requireSecretStore = (): ProjectSecretStore => {
    if (!secretStore) {
      throw new OperationError(
        "secret_store_unavailable",
        "ProjectSecretStore is not configured.",
        { statusCode: 503 },
      );
    }
    return secretStore;
  };

  const filterVisibleProjects = <
    T extends { id: string; visibility?: string | null },
  >(
    ctx: OperationContext,
    rows: T[],
  ): T[] => {
    const scope = ctx.grant?.project_scope as { mode?: string; project_ids?: string[] } | undefined;
    const scopedSet = scope?.mode === "selected" ? new Set(scope.project_ids ?? []) : null;
    const orgReadable = String(ctx.grant?.organization_access ?? "none") !== "none";
    const isGuestOrBlind =
      ctx.actorKind === "handoff_guest" ||
      ctx.resourceConstraints?.isolation_mode === "self_submitted_only";
    return rows.filter((r) => {
      const isRestricted = (r.visibility || "open") === "restricted";
      if (isRestricted || isGuestOrBlind || !orgReadable) {
        if (scope?.mode === "none") return false;
        if (scopedSet && !scopedSet.has(r.id)) return false;
      }
      return true;
    });
  };

  const extractSmartRecordLabel = (envJson: string, fallbackId: string): { label: string; performedAt: string | null } => {
    try {
      const env = JSON.parse(envJson) as {
        performed_at?: string | null;
        data?: Record<string, unknown>;
      };
      const d = env.data ?? {};
      const primary =
        d.plot_location ?? d.sample_name ?? d.sample_id ?? d.title ?? d.name ?? d.subject_id ?? d.lot_id;
      const secondary = d.growing_season ?? d.batch_id ?? d.condition;
      const parts = [primary, secondary]
        .map((v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : ""))
        .filter(Boolean);
      return {
        label: parts.length > 0 ? parts.join(" · ") : fallbackId,
        performedAt: typeof env.performed_at === "string" ? env.performed_at : null,
      };
    } catch {
      return { label: fallbackId, performedAt: null };
    }
  };

  return {
    "resources.index": resourceIndex(getRouter),
    "history.inspect": inspectHistory(db, params.getRouterAt),
    "workspace.get_work_feed": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const currentProjectId =
        typeof args.project_id === "string" && args.project_id.trim() ? args.project_id.trim() : null;
      const scopeMode = args.scope === "project" && currentProjectId ? "project" : "workspace";
      const limit = Math.min(25, Math.max(1, Number(args.limit ?? 12)));
      const nowMs = Date.now();
      const callerLineage = ctx.grant
        ? resolveLineageRoot(ctx.grant, ctx.actorId)
        : ctx.actorId;
      const isGuestOrBlind =
        ctx.actorKind === "handoff_guest" ||
        ctx.resourceConstraints?.isolation_mode === "self_submitted_only";

      const allProjRows = await db.queryAll<{
        id: string;
        slug: string;
        name: string;
        description: string;
        visibility: string;
        metadata_json?: string | null;
        created_at: string;
      }>("SELECT id, slug, name, description, visibility, metadata_json, created_at FROM core_projects WHERE org_id = :org_id ORDER BY created_at DESC", {
        org_id: ctx.orgId,
      });
      const visibleProjects = filterVisibleProjects(ctx, allProjRows);
      const visibleMap = new Map(visibleProjects.map((p) => [p.id, p]));
      const targetProjectIds =
        scopeMode === "project" && currentProjectId
          ? visibleMap.has(currentProjectId)
            ? [currentProjectId]
            : []
          : visibleProjects.map((p) => p.id);
      const targetSet = new Set(targetProjectIds);

      // 1. In-progress draft records (latest revision per record_id)
      const revRows = await db.queryAll<{
        project_id: string;
        protocol_id: string;
        protocol_version: string;
        record_id: string;
        revision: number;
        lifecycle_state: string;
        envelope_json: string;
        created_at: string;
      }>(
        `SELECT project_id, protocol_id, protocol_version, record_id, revision, lifecycle_state, envelope_json, created_at
         FROM core_record_revisions
         WHERE org_id = :org_id
         ORDER BY revision DESC, created_at DESC`,
        { org_id: ctx.orgId },
      );
      const latestByRecord = new Map<string, (typeof revRows)[number]>();
      const recCountsByProj = new Map<string, number>();
      const draftCountsByProj = new Map<string, number>();
      for (const r of revRows) {
        if (!visibleMap.has(r.project_id)) continue;
        const rk = `${r.project_id}:${r.record_id}`;
        if (latestByRecord.has(rk)) continue;
        latestByRecord.set(rk, r);
        if (r.lifecycle_state === "committed") {
          recCountsByProj.set(r.project_id, (recCountsByProj.get(r.project_id) ?? 0) + 1);
        } else if (r.lifecycle_state === "draft") {
          draftCountsByProj.set(r.project_id, (draftCountsByProj.get(r.project_id) ?? 0) + 1);
        }
      }

      const inProgressRuns: Array<Record<string, unknown>> = [];
      for (const r of latestByRecord.values()) {
        if (!targetSet.has(r.project_id)) continue;
        if (r.lifecycle_state !== "draft") continue;
        if (isGuestOrBlind) {
          try {
            const env = JSON.parse(r.envelope_json) as { audit?: { created_by?: string }; actor_id?: string };
            const creator = String(env.audit?.created_by ?? env.actor_id ?? "");
            if (!creator || (creator !== ctx.actorId && creator !== ctx.principalId)) continue;
          } catch {
            continue;
          }
        }
        const proj = visibleMap.get(r.project_id);
        const { label, performedAt } = extractSmartRecordLabel(r.envelope_json, r.record_id);
        inProgressRuns.push({
          kind: "draft_run",
          record_id: r.record_id,
          project_id: r.project_id,
          project_name: proj?.name ?? r.project_id,
          is_current_project: r.project_id === currentProjectId,
          protocol_id: r.protocol_id,
          protocol_version: r.protocol_version,
          revision: r.revision,
          label,
          performed_at: performedAt,
          updated_at: r.created_at,
          deep_link: `#records?project=${encodeURIComponent(r.project_id)}&protocol=${encodeURIComponent(r.protocol_id)}&record=${encodeURIComponent(r.record_id)}&mode=focus`,
        });
      }
      inProgressRuns.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));

      // 2. Pending reviews (with causal independence eligibility flag) & returned reviews
      const pendingReviews: Array<Record<string, unknown>> = [];
      const returnedReviews: Array<Record<string, unknown>> = [];
      const callerIds = new Set(
        [ctx.actorId, ctx.principalId].filter((x): x is string => typeof x === "string" && x.length > 0),
      );
      if (!isGuestOrBlind) {
        const rawOps = getRouter
          ? await getRouter().store.listOperations({
              status: "pending_approval",
              orgId: ctx.orgId,
              projectId: scopeMode === "project" ? currentProjectId : null,
            })
          : [];
        for (const op of rawOps) {
          const pid = typeof op.project_id === "string" ? op.project_id : null;
          if (pid && !targetSet.has(pid)) continue;
          if (!pid && scopeMode === "project") continue;
          const details = (op.preview_details ?? {}) as Record<string, unknown>;
          const gov = (details._governance ?? {}) as Record<string, unknown>;
          const proposerLineage =
            typeof gov.proposer_lineage_root === "string"
              ? gov.proposer_lineage_root
              : String(op.actor_id ?? "");
          const reasons = Array.isArray(gov.escalation_reasons)
            ? (gov.escalation_reasons as unknown[]).map(String)
            : [];
          const canAttest = proposerLineage !== callerLineage && String(op.actor_id ?? "") !== ctx.actorId;
          pendingReviews.push({
            kind: "approval",
            operation_id: op.operation_id,
            operation_spec_id: op.operation_spec_id,
            project_id: pid,
            project_name: pid ? visibleMap.get(pid)?.name ?? pid : "Organization",
            is_current_project: pid === currentProjectId,
            actor_id: op.actor_id,
            risk_level: op.risk_level,
            summary: op.preview_summary || op.operation_spec_id,
            escalation_reasons: reasons,
            can_attest: canAttest,
            created_at: op.created_at,
            deep_link: "#approvals",
          });
        }

        const rawRejectedOps = getRouter
          ? await getRouter().store.listOperations({
              status: "rejected",
              orgId: ctx.orgId,
              projectId: scopeMode === "project" ? currentProjectId : null,
            })
          : [];
        for (const op of rawRejectedOps) {
          const pid = typeof op.project_id === "string" ? op.project_id : null;
          if (pid && !targetSet.has(pid)) continue;
          if (!pid && scopeMode === "project") continue;
          const actorStr = String(op.actor_id ?? "");
          returnedReviews.push({
            kind: "returned_review",
            operation_id: op.operation_id,
            operation_spec_id: op.operation_spec_id,
            project_id: pid,
            project_name: pid ? visibleMap.get(pid)?.name ?? pid : "Organization",
            is_current_project: pid === currentProjectId,
            actor_id: op.actor_id,
            is_mine: callerIds.has(actorStr),
            decided_by: op.decided_by ?? null,
            decided_at: op.decided_at ?? op.created_at,
            decision_note: op.decision_note ?? null,
            summary: op.preview_summary || op.operation_spec_id,
            created_at: op.created_at,
            deep_link: "#approvals",
          });
        }
        returnedReviews.sort((a, b) => String(b.decided_at ?? "").localeCompare(String(a.decided_at ?? "")));
      }

      // 3. Active handoff delegations (not revoked, not expired, remaining quota)
      const activeDelegations: Array<Record<string, unknown>> = [];
      if (!isGuestOrBlind) {
        const tokenRows = await db.queryAll<{
          token_id: string;
          name: string;
          grant_json: string;
          commits_used: number;
          created_by: string;
          created_at: string;
        }>(
          `SELECT token_id, name, grant_json, commits_used, created_by, created_at
           FROM core_scoped_tokens
           WHERE org_id = :org_id AND voucher_kind = 'handoff' AND revoked_at IS NULL
           ORDER BY created_at DESC`,
          { org_id: ctx.orgId },
        );
        for (const t of tokenRows) {
          let grant: Record<string, unknown>;
          try {
            grant = JSON.parse(t.grant_json) as Record<string, unknown>;
          } catch {
            continue;
          }
          const expMs = Date.parse(String(grant.expires_at ?? ""));
          if (Number.isFinite(expMs) && expMs <= nowMs) continue;
          const pScope = grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
          const pid = pScope?.mode === "selected" ? (pScope.project_ids?.[0] ?? null) : null;
          if (!pid || !targetSet.has(pid)) continue;
          const life = grant.lifecycle as { max_commits?: number } | undefined;
          const maxCommits = typeof life?.max_commits === "number" ? life.max_commits : null;
          if (maxCommits !== null && t.commits_used >= maxCommits) continue;
          const cons = grant.resource_constraints as { isolation_mode?: string; protocol_ids?: string[] } | undefined;
          const dg = grant.domain_grants as Record<string, string> | undefined;
          const preset =
            cons?.isolation_mode === "self_submitted_only"
              ? "blind_sample_run"
              : dg?.records === "write_review"
                ? "co_author_propose"
                : "peer_review_readonly";
          activeDelegations.push({
            kind: "delegation",
            token_id: t.token_id,
            name: t.name,
            project_id: pid,
            project_name: visibleMap.get(pid)?.name ?? pid,
            is_current_project: pid === currentProjectId,
            preset,
            protocol_ids: cons?.protocol_ids ?? [],
            blind_isolation: cons?.isolation_mode === "self_submitted_only",
            commits_used: t.commits_used,
            max_commits: maxCommits,
            expires_at: String(grant.expires_at ?? ""),
            created_by: t.created_by,
          });
        }
      }

      // 4. Recent projects summary
      const protoCountRows = await db.queryAll<{ project_id: string; cnt: number }>(
        `SELECT v.project_id, COUNT(DISTINCT v.protocol_id) AS cnt
         FROM core_protocol_versions v LEFT JOIN core_reference_datasets d USING (org_id, project_id, protocol_id)
         WHERE v.org_id = :org_id AND d.protocol_id IS NULL
         GROUP BY v.project_id`,
        { org_id: ctx.orgId },
      );
      const protoCountsByProj = new Map(protoCountRows.map((r) => [r.project_id, Number(r.cnt)]));
      const recentProjects = visibleProjects.slice(0, 6).map((p) => {
        const meta = parseProjectMetadataJson(p.metadata_json);
        return {
          project_id: p.id,
          slug: p.slug,
          name: p.name,
          visibility: p.visibility || "open",
          workspace_profile: typeof meta.workspace_profile === "string" ? meta.workspace_profile : null,
          protocol_count: protoCountsByProj.get(p.id) ?? 0,
          record_count: recCountsByProj.get(p.id) ?? 0,
          draft_count: draftCountsByProj.get(p.id) ?? 0,
          is_current: p.id === currentProjectId,
        };
      });

      const actionableReviews = pendingReviews.filter((r) => r.can_attest === true).length;
      return {
        scope: scopeMode,
        in_progress_runs: inProgressRuns.slice(0, limit),
        pending_reviews: pendingReviews.slice(0, limit),
        returned_reviews: returnedReviews.slice(0, limit),
        active_delegations: activeDelegations.slice(0, Math.min(8, limit)),
        recent_projects: recentProjects,
        counts: {
          in_progress: inProgressRuns.length,
          pending_reviews: pendingReviews.length,
          returned_reviews: returnedReviews.length,
          actionable_reviews: actionableReviews,
          active_delegations: activeDelegations.length,
          total_work:
            inProgressRuns.length +
            pendingReviews.length +
            returnedReviews.length +
            activeDelegations.length,
        },
      };
    },

    "workspace.stage_research_draft": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const projectId = String(args.project_id ?? "").trim();
      const projRow = await db.queryOne<{ id: string; name: string; visibility: string }>(
        "SELECT id, name, visibility FROM core_projects WHERE org_id = :org_id AND id = :id LIMIT 1",
        { org_id: ctx.orgId, id: projectId },
      );
      if (!projRow || filterVisibleProjects(ctx, [projRow]).length === 0) {
        throw new OperationError("project_not_found", `Project '${projectId}' not found.`, {
          statusCode: 404,
        });
      }

      const rawTarget = String(args.target_kind ?? "knowledge").trim().toLowerCase();
      const targetKind: "knowledge" | "meeting" | "analysis" =
        rawTarget === "meeting" || rawTarget === "analysis" ? rawTarget : "knowledge";
      const title = String(args.title ?? "").trim().slice(0, 200);
      const bodyMarkdown = String(args.body_markdown ?? "").trim().slice(0, 32_000);
      const summary =
        typeof args.summary === "string" && args.summary.trim()
          ? args.summary.trim().slice(0, 1000)
          : bodyMarkdown.replace(/\s+/g, " ").slice(0, 240);
      const tags = Array.isArray(args.tags)
        ? [...new Set((args.tags as unknown[]).map((t) => String(t).trim().slice(0, 64)).filter(Boolean))].slice(0, 20)
        : [];
      const heldAt =
        typeof args.held_at === "string" && args.held_at.trim()
          ? args.held_at.trim().slice(0, 40)
          : null;

      const isGuestOrBlind =
        ctx.actorKind === "handoff_guest" ||
        ctx.resourceConstraints?.isolation_mode === "self_submitted_only";
      const callerIds = new Set(
        [ctx.actorId, ctx.principalId].filter((v): v is string => typeof v === "string" && v.length > 0),
      );
      const allowedProtos = Array.isArray(ctx.resourceConstraints?.protocol_ids)
        ? ctx.resourceConstraints!.protocol_ids.filter(Boolean)
        : [];

      const rawRefs = Array.isArray(args.evidence_refs) ? (args.evidence_refs as unknown[]).slice(0, 40) : [];
      const seenRefKeys = new Set<string>();
      const verifiedRefs: Array<Record<string, unknown>> = [];
      const unverifiedRefs: Array<{ raw: string; kind: string | null; reason: string }> = [];

      const refs: { refId: string; inferredKind: string }[] = [];
      for (const item of rawRefs) {
        let refId = "";
        let explicitKind: string | null = null;
        if (typeof item === "string") {
          refId = item.trim();
        } else if (item && typeof item === "object" && !Array.isArray(item)) {
          const obj = item as Record<string, unknown>;
          refId = typeof obj.id === "string" ? obj.id.trim() : "";
          explicitKind = typeof obj.kind === "string" ? obj.kind.trim().toLowerCase() : null;
        }
        if (!refId || seenRefKeys.has(`${explicitKind ?? "auto"}::${refId}`)) continue;
        seenRefKeys.add(`${explicitKind ?? "auto"}::${refId}`);

        const inferredKind =
          explicitKind === "record" ||
          explicitKind === "snapshot" ||
          explicitKind === "protocol" ||
          explicitKind === "artifact" ||
          explicitKind === "external_ref"
            ? explicitKind
            : refId.startsWith("rec_")
              ? "record"
              : refId.startsWith("snp_") || refId.startsWith("snap_")
                ? "snapshot"
                : refId.startsWith("art_")
                  ? "artifact"
                  : /^[a-z][a-z0-9]{1,30}_[^.]+$/.test(refId)
                    ? "external_ref"
                    : "protocol";

        refs.push({ refId, inferredKind });
      }
      const limited = isGuestOrBlind || allowedProtos.length > 0 || !!ctx.resourceConstraints?.pinned_batch_id;
      const external = await resolveEvidence(ctx, getRouter?.(), projectId,
        limited ? [] : refs.filter(r => r.inferredKind === "external_ref").map(r => r.refId));
      for (const { refId, inferredKind } of refs) {
        if (inferredKind !== "external_ref" &&
          !ctx.readableDomains.has(inferredKind === "protocol" ? "protocols" : "records")) {
          unverifiedRefs.push({ raw: refId, kind: inferredKind, reason: "Source access denied." });
          continue;
        }
        if (inferredKind === "record") {
          const recRow = await db.queryOne<{
            record_id: string;
            protocol_id: string;
            protocol_version: string;
            lifecycle_state: string;
            envelope_json: string;
          }>(
            `SELECT record_id, protocol_id, protocol_version, lifecycle_state, envelope_json
             FROM core_record_revisions
             WHERE org_id = :org_id AND project_id = :pid AND record_id = :rid
             ORDER BY revision DESC LIMIT 1`,
            { org_id: ctx.orgId, pid: projectId, rid: refId },
          );
          if (!recRow) {
            unverifiedRefs.push({ raw: refId, kind: "record", reason: "Record not found in this project." });
            continue;
          }
          if (allowedProtos.length > 0 && !allowedProtos.includes(recRow.protocol_id)) {
            unverifiedRefs.push({ raw: refId, kind: "record", reason: "Outside current protocol scope." });
            continue;
          }
          if (isGuestOrBlind) {
            let createdBy = "";
            try {
              const env = JSON.parse(recRow.envelope_json) as { audit?: { created_by?: string } };
              createdBy = String(env.audit?.created_by ?? "");
            } catch {
              createdBy = "";
            }
            if (!callerIds.has(createdBy)) {
              unverifiedRefs.push({ raw: refId, kind: "record", reason: "Not accessible under blind isolation." });
              continue;
            }
          }
          const smart = extractSmartRecordLabel(recRow.envelope_json, recRow.record_id);
          const sp = new URLSearchParams({
            project: projectId,
            protocol: recRow.protocol_id,
            version: recRow.protocol_version,
            record: recRow.record_id,
          });
          verifiedRefs.push({
            kind: "record",
            id: recRow.record_id,
            protocol_id: recRow.protocol_id,
            protocol_version: recRow.protocol_version,
            lifecycle_state: recRow.lifecycle_state,
            label: smart.label,
            performed_at: smart.performedAt,
            deep_link: `#records?${sp.toString()}`,
          });
        } else if (inferredKind === "snapshot") {
          if (isGuestOrBlind) {
            unverifiedRefs.push({ raw: refId, kind: "snapshot", reason: "Not accessible under blind isolation." });
            continue;
          }
          const snapRow = await db.queryOne<{
            snapshot_id: string;
            protocol_id: string;
            created_at: string;
          }>(
            `SELECT snapshot_id, protocol_id, created_at
             FROM core_snapshots
             WHERE org_id = :org_id AND project_id = :pid AND snapshot_id = :sid
             LIMIT 1`,
            { org_id: ctx.orgId, pid: projectId, sid: refId },
          );
          if (!snapRow) {
            unverifiedRefs.push({ raw: refId, kind: "snapshot", reason: "Snapshot not found in this project." });
            continue;
          }
          if (allowedProtos.length > 0 && !allowedProtos.includes(snapRow.protocol_id)) {
            unverifiedRefs.push({ raw: refId, kind: "snapshot", reason: "Outside current protocol scope." });
            continue;
          }
          const sp = new URLSearchParams({ project: projectId, protocol: snapRow.protocol_id });
          verifiedRefs.push({
            kind: "snapshot",
            id: snapRow.snapshot_id,
            protocol_id: snapRow.protocol_id,
            label: `Snapshot ${snapRow.snapshot_id.slice(-8)}`,
            created_at: snapRow.created_at,
            deep_link: `#records?${sp.toString()}`,
          });
        } else if (inferredKind === "artifact") {
          const artRow = await db.queryOne<{
            artifact_id: string;
            filename: string;
            media_type: string;
            size_bytes: number;
            uploaded_by: string | null;
          }>(
            `SELECT artifact_id, filename, media_type, size_bytes, uploaded_by
             FROM core_artifacts
             WHERE org_id = :org_id AND project_id = :pid AND artifact_id = :aid
             LIMIT 1`,
            { org_id: ctx.orgId, pid: projectId, aid: refId },
          );
          if (!artRow) {
            unverifiedRefs.push({ raw: refId, kind: "artifact", reason: "Artifact not found in this project." });
            continue;
          }
          if (isGuestOrBlind && !callerIds.has(String(artRow.uploaded_by ?? ""))) {
            unverifiedRefs.push({ raw: refId, kind: "artifact", reason: "Not accessible under blind isolation." });
            continue;
          }
          const sp = new URLSearchParams({ project: projectId });
          verifiedRefs.push({
            kind: "artifact",
            id: artRow.artifact_id,
            filename: artRow.filename,
            media_type: artRow.media_type,
            size_bytes: Number(artRow.size_bytes ?? 0),
            label: artRow.filename || `Artifact ${artRow.artifact_id.slice(-8)}`,
            deep_link: `#files?${sp.toString()}`,
          });
        } else if (inferredKind === "external_ref") {
          const result = external.get(refId);
          if (result?.verified) verifiedRefs.push(result.verified);
          else unverifiedRefs.push({
            raw: refId, kind: "external_ref", reason: result?.reason ?? "Outside current evidence scope.",
          });
        } else {
          if (allowedProtos.length > 0 && !allowedProtos.includes(refId)) {
            unverifiedRefs.push({ raw: refId, kind: "protocol", reason: "Outside current protocol scope." });
            continue;
          }
          const protoRow = await db.queryOne<{
            protocol_id: string;
            version: string;
            ir_json: string;
          }>(
            `SELECT protocol_id, version, ir_json
             FROM core_protocol_versions
             WHERE org_id = :org_id AND project_id = :pid AND protocol_id = :proto_id
             ORDER BY created_at DESC LIMIT 1`,
            { org_id: ctx.orgId, pid: projectId, proto_id: refId },
          );
          if (!protoRow) {
            unverifiedRefs.push({ raw: refId, kind: "protocol", reason: "Protocol not found in this project." });
            continue;
          }
          let protoTitle = protoRow.protocol_id;
          try {
            const ir = JSON.parse(protoRow.ir_json) as { protocol?: { title?: string } };
            if (typeof ir?.protocol?.title === "string" && ir.protocol.title.trim()) {
              protoTitle = ir.protocol.title.trim();
            }
          } catch {
            // keep protocol_id fallback
          }
          const sp = new URLSearchParams({
            project: projectId,
            protocol: protoRow.protocol_id,
            version: protoRow.version,
          });
          verifiedRefs.push({
            kind: "protocol",
            id: protoRow.protocol_id,
            version: protoRow.version,
            label: `${protoTitle} v${protoRow.version}`,
            deep_link: `#protocols?${sp.toString()}`,
          });
        }
      }

      let suggestedSnapshotId: string | null = null;
      const requestedSnap = typeof args.snapshot_id === "string" && args.snapshot_id.trim() ? args.snapshot_id.trim() : null;
      if (!limited && ctx.readableDomains.has("records")) {
        if (requestedSnap) {
          const match = await db.queryOne<{ snapshot_id: string }>(
            `SELECT snapshot_id FROM core_snapshots
             WHERE org_id = :org_id AND project_id = :pid AND snapshot_id = :sid LIMIT 1`,
            { org_id: ctx.orgId, pid: projectId, sid: requestedSnap },
          );
          if (match) suggestedSnapshotId = match.snapshot_id;
        }
        if (!suggestedSnapshotId) {
          const verifiedSnap = verifiedRefs.find((r) => r.kind === "snapshot");
          if (verifiedSnap && typeof verifiedSnap.id === "string") {
            suggestedSnapshotId = verifiedSnap.id;
          }
        }
        if (!suggestedSnapshotId && targetKind === "analysis") {
          const latestSnap = await db.queryOne<{ snapshot_id: string }>(
            `SELECT snapshot_id FROM core_snapshots
             WHERE org_id = :org_id AND project_id = :pid
             ORDER BY created_at DESC LIMIT 1`,
            { org_id: ctx.orgId, pid: projectId },
          );
          if (latestSnap) suggestedSnapshotId = latestSnap.snapshot_id;
        }
      }

      return {
        project_id: projectId,
        project_name: projRow.name,
        target_kind: targetKind,
        title,
        summary,
        body_markdown: bodyMarkdown,
        tags,
        held_at: heldAt,
        suggested_snapshot_id: suggestedSnapshotId,
        verified_refs: verifiedRefs,
        unverified_refs: unverifiedRefs,
      };
    },

    "workspace.get_research_metrics": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const requestedProjectId =
        typeof args.project_id === "string" && args.project_id.trim() ? args.project_id.trim() : null;
      const rawWindow = Number(args.window_days ?? 7);
      const windowDays =
        Number.isFinite(rawWindow) && rawWindow >= 0 ? Math.min(365, Math.floor(rawWindow)) : 7;
      const cutoffMs = windowDays > 0 ? Date.now() - windowDays * 86_400_000 : null;

      const isGuestOrBlind =
        ctx.actorKind === "handoff_guest" ||
        ctx.resourceConstraints?.isolation_mode === "self_submitted_only";
      const callerIds = new Set(
        [ctx.actorId, ctx.principalId].filter((v): v is string => typeof v === "string" && v.length > 0),
      );
      const allowedProtos = Array.isArray(ctx.resourceConstraints?.protocol_ids)
        ? new Set(ctx.resourceConstraints!.protocol_ids.filter(Boolean))
        : null;

      const allProjRows = await db.queryAll<{ id: string; visibility: string }>(
        "SELECT id, visibility FROM core_projects WHERE org_id = :org_id",
        { org_id: ctx.orgId },
      );
      const visibleProjects = filterVisibleProjects(ctx, allProjRows);
      const visibleSet = new Set(visibleProjects.map((p) => p.id));
      const targetSet = requestedProjectId
        ? new Set(visibleSet.has(requestedProjectId) ? [requestedProjectId] : [])
        : visibleSet;

      const emptyBucket = () => ({
        wmrc_total: 0,
        committed_records: 0,
        negative_or_exclusion_records: 0,
        sealed_stages: 0,
        frozen_snapshots: 0,
        independent_attestations: 0,
        completed_delegations: 0,
      });

      if (targetSet.size === 0) {
        return {
          project_id: requestedProjectId,
          window_days: windowDays,
          window: emptyBucket(),
          all_time: emptyBucket(),
          effective_scope: windowDays === 0 ? "all_time" : "all_time_fallback",
        };
      }

      const EXCLUSION_RE = /reject|exclude|quarantin|fail|negative|admixture|discard|\bnull\b/i;
      const VERDICT_KEY_RE = /verdict|outcome|status|disposition|result|decision|qc_?pass/i;

      const isExclusionRecord = (env: Record<string, unknown>): boolean => {
        const inspect = (obj: unknown): boolean => {
          if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
          for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
            if (!VERDICT_KEY_RE.test(k)) continue;
            if (v === false) return true;
            if (typeof v === "string" && EXCLUSION_RE.test(v)) return true;
          }
          return false;
        };
        return inspect(env.data) || inspect(env.derived);
      };

      // 1. Latest revision per (project_id, record_id)
      const revRows = await db.queryAll<{
        project_id: string;
        protocol_id: string;
        record_id: string;
        revision: number;
        lifecycle_state: string;
        envelope_json: string;
        created_at: string;
      }>(
        `SELECT project_id, protocol_id, record_id, revision, lifecycle_state, envelope_json, created_at
         FROM core_record_revisions
         WHERE org_id = :org_id
         ORDER BY revision ASC`,
        { org_id: ctx.orgId },
      );
      const latestByKey = new Map<string, (typeof revRows)[number]>();
      for (const r of revRows) {
        if (!targetSet.has(r.project_id)) continue;
        if (allowedProtos && allowedProtos.size > 0 && !allowedProtos.has(r.protocol_id)) continue;
        latestByKey.set(`${r.project_id}::${r.record_id}`, r);
      }

      const parsedCommitted: Array<{ ts: number; isExclusion: boolean; sealedStages: number }> = [];
      for (const r of latestByKey.values()) {
        if (r.lifecycle_state !== "committed") continue;
        let env: Record<string, unknown>;
        try {
          env = JSON.parse(r.envelope_json) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (isGuestOrBlind) {
          const audit = (env.audit as { created_by?: string } | undefined) ?? {};
          if (!callerIds.has(String(audit.created_by ?? ""))) continue;
        }
        let sealedStages = 0;
        if (env.stage_states && typeof env.stage_states === "object" && !Array.isArray(env.stage_states)) {
          for (const st of Object.values(env.stage_states as Record<string, unknown>)) {
            if (st && typeof st === "object" && (st as { status?: string }).status === "sealed") {
              sealedStages += 1;
            }
          }
        }
        const ts = Date.parse(r.created_at);
        parsedCommitted.push({
          ts: Number.isFinite(ts) ? ts : 0,
          isExclusion: isExclusionRecord(env),
          sealedStages,
        });
      }

      // 2. Frozen snapshots (hidden from blind guests)
      const snapshotTimestamps: number[] = [];
      if (!isGuestOrBlind) {
        const snapRows = await db.queryAll<{ project_id: string; protocol_id: string; created_at: string }>(
          "SELECT project_id, protocol_id, created_at FROM core_snapshots WHERE org_id = :org_id",
          { org_id: ctx.orgId },
        );
        for (const s of snapRows) {
          if (!targetSet.has(s.project_id)) continue;
          if (allowedProtos && allowedProtos.size > 0 && !allowedProtos.has(s.protocol_id)) continue;
          const ts = Date.parse(s.created_at);
          snapshotTimestamps.push(Number.isFinite(ts) ? ts : 0);
        }
      }

      // 3. Independent attestations (decided_by != actor_id, executed)
      const attestationTimestamps: number[] = [];
      if (!isGuestOrBlind) {
        const opRows = await db.queryAll<{
          project_id: string | null;
          actor_id: string;
          decided_by: string | null;
          decided_at: string | null;
          created_at: string;
        }>(
          `SELECT project_id, actor_id, decided_by, decided_at, created_at
           FROM core_operations
           WHERE org_id = :org_id AND status = 'executed' AND decided_by IS NOT NULL`,
          { org_id: ctx.orgId },
        );
        for (const op of opRows) {
          if (!op.decided_by || op.decided_by === op.actor_id) continue;
          if (requestedProjectId) {
            if (op.project_id !== requestedProjectId) continue;
          } else if (op.project_id && !targetSet.has(op.project_id)) {
            continue;
          }
          const ts = Date.parse(op.decided_at ?? op.created_at);
          attestationTimestamps.push(Number.isFinite(ts) ? ts : 0);
        }
      }

      // 4. Completed external delegations (sum of commits_used on handoff vouchers)
      const delegationEntries: Array<{ ts: number; commits: number }> = [];
      if (!isGuestOrBlind) {
        const tokRows = await db.queryAll<{ grant_json: string; commits_used: number; created_at: string }>(
          `SELECT grant_json, commits_used, created_at
           FROM core_scoped_tokens
           WHERE org_id = :org_id AND voucher_kind = 'handoff' AND commits_used > 0`,
          { org_id: ctx.orgId },
        );
        for (const t of tokRows) {
          let grant: Record<string, unknown>;
          try {
            grant = JSON.parse(t.grant_json) as Record<string, unknown>;
          } catch {
            continue;
          }
          const pScope = grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
          const pid = pScope?.mode === "selected" ? (pScope.project_ids?.[0] ?? null) : null;
          if (!pid || !targetSet.has(pid)) continue;
          const ts = Date.parse(t.created_at);
          delegationEntries.push({ ts: Number.isFinite(ts) ? ts : 0, commits: Number(t.commits_used) });
        }
      }

      const summarize = (sinceMs: number | null) => {
        const inRange = (ts: number) => sinceMs === null || ts >= sinceMs;
        let committed = 0;
        let exclusions = 0;
        let sealed = 0;
        for (const c of parsedCommitted) {
          if (!inRange(c.ts)) continue;
          committed += 1;
          if (c.isExclusion) exclusions += 1;
          sealed += c.sealedStages;
        }
        const snapshots = snapshotTimestamps.filter(inRange).length;
        const attestations = attestationTimestamps.filter(inRange).length;
        const delegations = delegationEntries
          .filter((d) => inRange(d.ts))
          .reduce((sum, d) => sum + d.commits, 0);
        return {
          wmrc_total: committed + snapshots + attestations + delegations,
          committed_records: committed,
          negative_or_exclusion_records: exclusions,
          sealed_stages: sealed,
          frozen_snapshots: snapshots,
          independent_attestations: attestations,
          completed_delegations: delegations,
        };
      };

      const allTime = summarize(null);
      const windowBucket = cutoffMs === null ? allTime : summarize(cutoffMs);
      const effectiveScope =
        windowDays === 0
          ? "all_time"
          : windowBucket.wmrc_total > 0
            ? "window"
            : "all_time_fallback";

      return {
        project_id: requestedProjectId,
        window_days: windowDays,
        window: windowBucket,
        all_time: allTime,
        effective_scope: effectiveScope,
      };
    },

    "org.find_project": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const clauses = ["org_id = :org_id"];
      const qParams: Record<string, unknown> = { org_id: ctx.orgId };
      if (args.slug) {
        clauses.push("slug = :slug");
        qParams.slug = String(args.slug);
      }
      const rows = await db.queryAll<{
        id: string;
        org_id: string;
        slug: string;
        name: string;
        description: string;
        direct_risk_ceiling: string;
        visibility: string;
        restricted_protocols_json: string;
        metadata_json?: string | null;
        created_at: string;
      }>(
        `SELECT * FROM core_projects WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC`,
        qParams,
      );
      const scope = ctx.grant?.project_scope as { mode?: string; project_ids?: string[] } | undefined;
      const scopedSet =
        scope?.mode === "selected" ? new Set(scope.project_ids ?? []) : null;
      const orgReadable = String(ctx.grant?.organization_access ?? "none") !== "none";
      const isGuestOrBlind =
        ctx.actorKind === "handoff_guest" ||
        ctx.resourceConstraints?.isolation_mode === "self_submitted_only";
      const q = String(args.query ?? "").toLowerCase().trim();
      const items = rows
        .filter((r) => {
          const isRestricted = (r.visibility || "open") === "restricted";
          if (isRestricted) {
            if (scope?.mode === "none") return false;
            if (scopedSet && !scopedSet.has(r.id)) return false;
          } else {
            if (isGuestOrBlind) {
              if (scope?.mode === "none") return false;
              if (scopedSet && !scopedSet.has(r.id)) return false;
            } else if (!orgReadable) {
              if (scope?.mode === "none") return false;
              if (scopedSet && !scopedSet.has(r.id)) return false;
            }
          }
          return !q || r.name.toLowerCase().includes(q) || r.slug.toLowerCase().includes(q);
        })
        .map((r) => ({
          project_id: r.id,
          org_id: r.org_id,
          slug: r.slug,
          name: r.name,
          description: r.description,
          direct_risk_ceiling: r.direct_risk_ceiling,
          visibility: r.visibility || "open",
          metadata: parseProjectMetadataJson(r.metadata_json),
          created_at: r.created_at,
        }));
      return { items };
    },

    "org.query_records_warehouse": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const projectRows = await db.queryAll<{
        id: string;
        slug: string;
        name: string;
        visibility: string;
        restricted_protocols_json?: string | null;
      }>(
        "SELECT id, slug, name, visibility, restricted_protocols_json FROM core_projects WHERE org_id = :org_id ORDER BY created_at DESC",
        {
          org_id: ctx.orgId,
        },
      );

      const scope = ctx.grant?.project_scope as { mode?: string; project_ids?: string[] } | undefined;
      const scopedSet =
        scope?.mode === "selected" ? new Set(scope.project_ids ?? []) : null;
      const orgReadable = String(ctx.grant?.organization_access ?? "none") !== "none";
      const isGuestOrBlind =
        ctx.actorKind === "handoff_guest" ||
        ctx.resourceConstraints?.isolation_mode === "self_submitted_only";
      const idFilter = Array.isArray(args.project_ids)
        ? new Set(args.project_ids.map((x) => String(x)))
        : null;
      const slugFilter = Array.isArray(args.project_slugs)
        ? new Set(args.project_slugs.map((x) => String(x).toLowerCase()))
        : null;

      const matchedProjects = projectRows.filter((p) => {
        const isRestricted = (p.visibility || "open") === "restricted";
        if (isRestricted) {
          if (scope?.mode === "none") return false;
          if (scopedSet && !scopedSet.has(p.id)) return false;
        } else {
          if (isGuestOrBlind || !orgReadable) {
            if (scope?.mode === "none") return false;
            if (scopedSet && !scopedSet.has(p.id)) return false;
          }
        }
        if (idFilter && !idFilter.has(p.id)) return false;
        if (slugFilter && !slugFilter.has(p.slug.toLowerCase())) return false;
        return true;
      });

      if (matchedProjects.length === 0) {
        return {
          organization_id: ctx.orgId,
          total_matched: 0,
          projects_covered: [],
          items: [],
          field_summaries: {},
        };
      }

      const projById = new Map(matchedProjects.map((p) => [p.id, p]));
      const restrictedProtosByProj = new Map<string, Set<string>>();
      let hasAnyRestrictedProtos = false;
      for (const p of matchedProjects) {
        let list: string[] = [];
        try {
          list = JSON.parse(p.restricted_protocols_json || "[]") as string[];
        } catch {
          list = [];
        }
        const set = new Set(list.filter((x) => typeof x === "string" && x.trim().length > 0));
        if (set.size > 0) hasAnyRestrictedProtos = true;
        restrictedProtosByProj.set(p.id, set);
      }

      const selfSubmittedOnly = ctx.resourceConstraints?.isolation_mode === "self_submitted_only";
      const allowedProtos = Array.isArray(ctx.resourceConstraints?.protocol_ids) &&
        ctx.resourceConstraints.protocol_ids.length > 0
        ? new Set(ctx.resourceConstraints.protocol_ids.map(String))
        : null;
      const callerActorIds = new Set(
        [ctx.actorId, ctx.principalId].filter((x): x is string => typeof x === "string" && x.length > 0),
      );
      const canAttestList = Array.isArray(ctx.grant?.can_attest_facts)
        ? (ctx.grant?.can_attest_facts as unknown[]).map(String)
        : [];
      const isOrgCustodian = canAttestList.includes("*");
      const explicitMemberProjects = new Set<string>();
      if (hasAnyRestrictedProtos && !isOrgCustodian && callerActorIds.size > 0) {
        const pRows = await db.queryAll<{ project_id: string; principal_id: string }>(
          "SELECT project_id, principal_id FROM core_project_principals WHERE org_id = :org_id",
          { org_id: ctx.orgId },
        );
        for (const pr of pRows) {
          if (callerActorIds.has(pr.principal_id)) explicitMemberProjects.add(pr.project_id);
        }
      }

      const clauses = ["org_id = :org_id"];
      const qParams: Record<string, unknown> = { org_id: ctx.orgId };
      if (typeof args.protocol_id === "string" && args.protocol_id.trim()) {
        clauses.push("protocol_id = :protocol_id");
        qParams.protocol_id = args.protocol_id.trim();
      }
      if (typeof args.record_id === "string" && args.record_id.trim()) {
        clauses.push("record_id = :record_id");
        qParams.record_id = args.record_id.trim();
      }

      const revRows = await db.queryAll<{
        project_id: string;
        protocol_id: string;
        protocol_version: string;
        record_id: string;
        revision: number;
        lifecycle_state: string;
        content_digest: string;
        envelope_json: string;
        created_at: string;
      }>(
        `SELECT project_id, protocol_id, protocol_version, record_id, revision,
                lifecycle_state, content_digest, envelope_json, created_at
         FROM core_record_revisions
         WHERE ${clauses.join(" AND ")}
         ORDER BY revision ASC`,
        qParams,
      );

      // Keep only the latest revision for each (project_id, record_id) within matched projects,
      // while tracking the original rev-1 creator for fail-closed `self_submitted_only` isolation.
      const latestByKey = new Map<string, (typeof revRows)[number]>();
      const firstCreatorByKey = new Map<string, string>();
      for (const r of revRows) {
        if (!projById.has(r.project_id)) continue;
        if (allowedProtos && !allowedProtos.has(r.protocol_id)) continue;
        const projRestr = restrictedProtosByProj.get(r.project_id);
        if (
          projRestr &&
          projRestr.has(r.protocol_id) &&
          !isOrgCustodian &&
          !explicitMemberProjects.has(r.project_id) &&
          !(allowedProtos && allowedProtos.has(r.protocol_id))
        ) {
          continue;
        }
        const key = `${r.project_id}::${r.record_id}`;
        if (!firstCreatorByKey.has(key)) {
          try {
            const firstEnv = JSON.parse(r.envelope_json) as {
              audit?: { created_by?: string };
              actor_id?: string;
            };
            firstCreatorByKey.set(
              key,
              String(firstEnv.audit?.created_by ?? firstEnv.actor_id ?? ""),
            );
          } catch {
            firstCreatorByKey.set(key, "");
          }
        }
        latestByKey.set(key, r);
      }

      const stateFilter =
        args.state === "draft" || args.state === "all" ? String(args.state) : "committed";
      const since = typeof args.since === "string" && args.since.trim() ? args.since.trim() : null;
      const until = typeof args.until === "string" && args.until.trim() ? args.until.trim() : null;
      const queryTerm =
        typeof args.query === "string" && args.query.trim()
          ? args.query.trim().toLowerCase()
          : null;
      const limit = Math.max(1, Math.min(500, Number(args.limit ?? 100)));
      const selectFields = Array.isArray(args.select_fields)
        ? new Set(args.select_fields.map((x) => String(x)))
        : null;

      const filtered = [...latestByKey.entries()]
        .filter(([key, r]) => {
          if (selfSubmittedOnly) {
            const creator = firstCreatorByKey.get(key) ?? "";
            if (!creator || !callerActorIds.has(creator)) return false;
          }
          if (stateFilter !== "all" && r.lifecycle_state !== stateFilter) return false;
          if (since && r.created_at < since) return false;
          if (until && r.created_at > until) return false;
          if (queryTerm) {
            const proj = projById.get(r.project_id);
            const idHit =
              r.record_id.toLowerCase().includes(queryTerm) ||
              r.protocol_id.toLowerCase().includes(queryTerm) ||
              (proj ? proj.name.toLowerCase().includes(queryTerm) || proj.slug.toLowerCase().includes(queryTerm) : false);
            if (!idHit) {
              try {
                const env = JSON.parse(r.envelope_json) as {
                  data?: Record<string, unknown>;
                  derived?: Record<string, unknown>;
                };
                const hay = JSON.stringify({ data: env.data ?? {}, derived: env.derived ?? {} }).toLowerCase();
                if (!hay.includes(queryTerm)) return false;
              } catch {
                return false;
              }
            }
          }
          return true;
        })
        .map(([, r]) => r);

      filtered.sort((a, b) =>
        a.created_at === b.created_at
          ? a.record_id.localeCompare(b.record_id)
          : a.created_at.localeCompare(b.created_at),
      );

      const totalMatched = filtered.length;
      const windowed = totalMatched > limit ? filtered.slice(totalMatched - limit) : filtered;

      const NUMERIC_STR_RE = /^-?\d+(?:\.\d+)?$/;
      const parseNum = (v: unknown): number | null => {
        if (typeof v === "number" && Number.isFinite(v)) return v;
        if (typeof v === "string" && NUMERIC_STR_RE.test(v.trim())) {
          const n = Number(v.trim());
          return Number.isFinite(n) ? n : null;
        }
        return null;
      };

      const extractNumeric = (val: unknown): { num: number; unit: string | null } | null => {
        const direct = parseNum(val);
        if (direct !== null) {
          return { num: direct, unit: null };
        }
        if (val && typeof val === "object" && !Array.isArray(val)) {
          const rec = val as Record<string, unknown>;
          const nested = parseNum(rec.value);
          if (nested !== null) {
            return {
              num: nested,
              unit: typeof rec.unit === "string" && rec.unit.trim() ? rec.unit.trim() : null,
            };
          }
        }
        return null;
      };

      const projectObj = (obj: Record<string, unknown>): Record<string, unknown> => {
        if (!selectFields) return obj;
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(obj)) {
          if (selectFields.has(k)) out[k] = v;
        }
        return out;
      };

      interface MetricAcc {
        unit: string | null;
        sum: number;
        min: number;
        max: number;
        count: number;
        latest: number;
        series: Array<{
          created_at: string;
          project_slug: string;
          record_id: string;
          value: number;
        }>;
      }
      const metrics = new Map<string, MetricAcc>();
      const coveredProjIds = new Set<string>();

      const items = windowed.map((r) => {
        const proj = projById.get(r.project_id)!;
        coveredProjIds.add(proj.id);
        let env: Record<string, unknown> = {};
        try {
          env = JSON.parse(r.envelope_json) as Record<string, unknown>;
        } catch {
          env = {};
        }
        const rawData =
          env.data && typeof env.data === "object" && !Array.isArray(env.data)
            ? (env.data as Record<string, unknown>)
            : {};
        const rawDerived =
          env.derived && typeof env.derived === "object" && !Array.isArray(env.derived)
            ? (env.derived as Record<string, unknown>)
            : {};
        const rawChecks =
          env.checks && typeof env.checks === "object" && !Array.isArray(env.checks)
            ? (env.checks as Record<string, unknown>)
            : {};

        const dataOut = projectObj(rawData);
        const derivedOut = projectObj(rawDerived);
        const combined = { ...dataOut, ...derivedOut };

        for (const [fieldKey, fieldVal] of Object.entries(combined)) {
          const parsed = extractNumeric(fieldVal);
          if (!parsed) continue;
          if (!metrics.has(fieldKey) && !selectFields && metrics.size >= 20) continue;
          let acc = metrics.get(fieldKey);
          if (!acc) {
            acc = {
              unit: parsed.unit,
              sum: 0,
              min: parsed.num,
              max: parsed.num,
              count: 0,
              latest: parsed.num,
              series: [],
            };
            metrics.set(fieldKey, acc);
          }
          if (!acc.unit && parsed.unit) acc.unit = parsed.unit;
          acc.sum += parsed.num;
          acc.min = Math.min(acc.min, parsed.num);
          acc.max = Math.max(acc.max, parsed.num);
          acc.count += 1;
          acc.latest = parsed.num;
          if (acc.series.length < 50) {
            acc.series.push({
              created_at: r.created_at,
              project_slug: proj.slug,
              record_id: r.record_id,
              value: parsed.num,
            });
          }
        }

        return {
          project_id: proj.id,
          project_slug: proj.slug,
          project_name: proj.name,
          record_id: r.record_id,
          protocol_id: r.protocol_id,
          protocol_version: r.protocol_version,
          revision: Number(r.revision),
          lifecycle_state: r.lifecycle_state,
          content_digest: r.content_digest,
          created_at: r.created_at,
          data: dataOut,
          derived: derivedOut,
          checks: rawChecks,
        };
      });

      const fieldSummaries: Record<string, Record<string, unknown>> = {};
      for (const [k, acc] of metrics.entries()) {
        fieldSummaries[k] = {
          count: acc.count,
          unit: acc.unit,
          min: acc.min,
          max: acc.max,
          mean: Number((acc.sum / acc.count).toFixed(6)),
          latest: acc.latest,
          series: acc.series,
        };
      }

      const projectsCovered = matchedProjects
        .filter((p) => coveredProjIds.has(p.id))
        .map((p) => ({ project_id: p.id, slug: p.slug, name: p.name }));

      return {
        organization_id: ctx.orgId,
        total_matched: totalMatched,
        truncated: totalMatched > items.length,
        projects_covered: projectsCovered,
        items,
        field_summaries: fieldSummaries,
      };
    },

    "org.create_project": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const slug = String(args.slug);
      if (!SLUG_RE.test(slug)) {
        throw new OperationError("invalid_slug", `Invalid project slug '${slug}'`, {
          statusCode: 422,
        });
      }
      const existing = await db.queryOne(
        "SELECT id FROM core_projects WHERE org_id = :org_id AND slug = :slug",
        { org_id: ctx.orgId, slug },
      );
      if (existing) {
        throw new OperationError(
          "project_slug_exists",
          `Project slug '${slug}' already exists in organization '${ctx.orgId}'.`,
          { statusCode: 409 },
        );
      }
      const projId = newUlidId("proj");
      const now = utcNowIso();
      const name = String(args.name);
      const description = String(args.description ?? "");
      const ceiling = String(args.direct_risk_ceiling ?? "medium");
      const visibility = args.visibility === "restricted" ? "restricted" : "open";
      const metadata = normalizeProjectMetadata(args.metadata);
      const creatorPrincipalId = ctx.principalId ?? ctx.actorId;
      const creatorLineage = ctx.lineageRoot ?? resolveLineageRoot(ctx.grant, ctx.actorId);
      await db.transaction(async (tx) => {
        await tx.execute(
          `INSERT INTO core_projects (id, org_id, slug, name, description, direct_risk_ceiling, visibility, restricted_protocols_json, metadata_json, created_at)
           VALUES (:id, :org_id, :slug, :name, :description, :ceiling, :visibility, '[]', :metadata_json, :created_at)`,
          {
            id: projId,
            org_id: ctx.orgId,
            slug,
            name,
            description,
            ceiling,
            visibility,
            metadata_json: JSON.stringify(metadata),
            created_at: now,
          },
        );
        await tx.execute(
          `INSERT INTO core_project_principals
            (id, org_id, project_id, principal_id, principal_kind, display_name, stewardship,
             lineage_root, can_attest_facts_json, domain_overrides_json, direct_risk_ceiling, added_by, created_at)
           VALUES
            (:id, :org_id, :project_id, :principal_id, :principal_kind, :display_name, 'steward',
             :lineage_root, :can_attest, '{}', 'high', :added_by, :created_at)`,
          {
            id: newUlidId("ppr"),
            org_id: ctx.orgId,
            project_id: projId,
            principal_id: creatorPrincipalId,
            principal_kind: ctx.actorKind ?? "human",
            display_name: ctx.actorId,
            lineage_root: creatorLineage,
            can_attest: JSON.stringify(["*"]),
            added_by: ctx.actorId,
            created_at: now,
          },
        );
      });
      return {
        project_id: projId,
        org_id: ctx.orgId,
        slug,
        name,
        description,
        direct_risk_ceiling: ceiling,
        visibility,
        metadata,
        created_at: now,
      };
    },

    "jobs.submit": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const mgr = requireRemoteJobs();
      const projectId = String(args.project_id);
      const protoRow = await getLatestProtocolRow(
        projectId,
        String(args.protocol_id),
        typeof args.protocol_version === "string" ? args.protocol_version : null,
      );
      if (!protoRow || protoRow.org_id !== ctx.orgId) {
        throw new OperationError("protocol_not_found", "Target protocol version not found.", {
          statusCode: 404,
        });
      }
      verifyProtocolContext(protoRow, args.expected_ir_digest);

      const ir = JSON.parse(protoRow.ir_json) as Record<string, unknown>;
      const assignerId = String(args.assigner_id);
      const nodes = ((ir.assigners as Record<string, unknown>)?.nodes ?? []) as Array<
        Record<string, unknown>
      >;
      const node = nodes.find((n) => n.id === assignerId);
      if (!node) {
        throw new OperationError(
          "assigner_not_found",
          `Assigner '${assignerId}' not declared in protocol.`,
          { statusCode: 404 },
        );
      }
      const rt = node.runtime as Record<string, unknown>;
      if (rt.kind !== "remote-job") {
        throw new OperationError(
          "unsupported_job_type",
          `Assigner '${assignerId}' uses runtime '${String(rt.kind)}', not 'remote-job'.`,
          { statusCode: 422 },
        );
      }

      const recordId = typeof args.record_id === "string" ? args.record_id : null;
      const mergedCtx: Record<string, unknown> = {};
      if (recordId) {
        const recRow = await db.queryOne<{ envelope_json: string }>(
          `SELECT envelope_json FROM core_record_revisions
           WHERE org_id = :org_id AND project_id = :pid AND record_id = :rid
           ORDER BY revision DESC LIMIT 1`,
          { org_id: ctx.orgId, pid: projectId, rid: recordId },
        );
        if (!recRow) {
          throw new OperationError("record_not_found", `Record '${recordId}' not found.`, {
            statusCode: 404,
          });
        }
        const recEnv = JSON.parse(recRow.envelope_json) as Record<string, unknown>;
        Object.assign(mergedCtx, (recEnv.data as Record<string, unknown>) ?? {});
        Object.assign(mergedCtx, (recEnv.derived as Record<string, unknown>) ?? {});
      }
      if (args.data && typeof args.data === "object" && !Array.isArray(args.data)) {
        Object.assign(mergedCtx, args.data as Record<string, unknown>);
      }
      if (args.derived && typeof args.derived === "object" && !Array.isArray(args.derived)) {
        Object.assign(mergedCtx, args.derived as Record<string, unknown>);
      }

      const declaredInputs: Record<string, unknown> = {};
      const missing: string[] = [];
      for (const inp of (node.inputs as string[]) ?? []) {
        if (inp in mergedCtx && mergedCtx[inp] !== null && mergedCtx[inp] !== undefined) {
          declaredInputs[inp] = mergedCtx[inp];
        } else {
          missing.push(inp);
        }
      }
      if (missing.length > 0) {
        throw new OperationError(
          "missing_required_inputs",
          `Remote job '${assignerId}' is missing required inputs (run upstream python-worker first?): ${JSON.stringify(missing.slice(0, 6))}`,
          { statusCode: 422, details: { missing_inputs: missing } },
        );
      }

      return mgr.submit({
        orgId: ctx.orgId,
        projectId,
        protocolIr: ir,
        assignerNode: node,
        inputs: declaredInputs,
        extraContext: mergedCtx,
        recordId,
        createdBy: ctx.actorId,
        callerHopDepth: ctx.hopDepth ?? 0,
      });
    },

    "jobs.get": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const mgr = requireRemoteJobs();
      const job = await mgr.getJob(ctx.orgId, String(args.job_id));
      if (!job || job.project_id !== String(args.project_id)) {
        throw new OperationError("job_not_found", `Remote job '${String(args.job_id)}' not found.`, {
          statusCode: 404,
        });
      }
      return job;
    },

    "jobs.list": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const mgr = requireRemoteJobs();
      const items = await mgr.listJobs({
        orgId: ctx.orgId,
        projectId: String(args.project_id),
        protocolId: typeof args.protocol_id === "string" ? args.protocol_id : null,
        recordId: typeof args.record_id === "string" ? args.record_id : null,
      });
      return { items };
    },

    "jobs.cancel": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const mgr = requireRemoteJobs();
      const job = await mgr.getJob(ctx.orgId, String(args.job_id));
      if (!job || job.project_id !== String(args.project_id)) {
        throw new OperationError("job_not_found", `Remote job '${String(args.job_id)}' not found.`, {
          statusCode: 404,
        });
      }
      return mgr.cancelJob(ctx.orgId, String(args.job_id));
    },

    "secrets.list_keys": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const store = requireSecretStore();
      const items = await store.listKeys({
        orgId: ctx.orgId,
        projectId: String(args.project_id),
      });
      return { items };
    },

    "secrets.set": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const store = requireSecretStore();
      return store.setSecret({
        orgId: ctx.orgId,
        projectId: String(args.project_id),
        secretKey: String(args.secret_key),
        value: String(args.value),
        updatedBy: ctx.actorId,
      });
    },

    "secrets.delete": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const store = requireSecretStore();
      const deleted = await store.deleteSecret({
        orgId: ctx.orgId,
        projectId: String(args.project_id),
        secretKey: String(args.secret_key),
      });
      return {
        project_id: String(args.project_id),
        secret_key: String(args.secret_key),
        deleted,
      };
    },

    "secrets.list_org_keys": async (ctx: OperationContext) => {
      const store = requireSecretStore();
      const items = await store.listOrgKeys({ orgId: ctx.orgId });
      return { items };
    },

    "secrets.set_org": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const store = requireSecretStore();
      const userRow = await db.queryOne<{ role: string }>(
        ACTIVE_ROLE_BY_EMAIL,
        { org_id: ctx.orgId, email: ctx.actorId },
      );
      if (userRow && userRow.role !== "admin") {
        throw new OperationError(
          "insufficient_scope",
          "Organization administrator role is required to modify organization-wide secrets.",
          { statusCode: 403 },
        );
      }
      return store.setOrgSecret({
        orgId: ctx.orgId,
        secretKey: String(args.secret_key),
        value: String(args.value),
        updatedBy: ctx.actorId,
      });
    },

    "secrets.delete_org": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const store = requireSecretStore();
      const userRow = await db.queryOne<{ role: string }>(
        ACTIVE_ROLE_BY_EMAIL,
        { org_id: ctx.orgId, email: ctx.actorId },
      );
      if (userRow && userRow.role !== "admin") {
        throw new OperationError(
          "insufficient_scope",
          "Organization administrator role is required to delete organization-wide secrets.",
          { statusCode: 403 },
        );
      }
      const deleted = await store.deleteOrgSecret({
        orgId: ctx.orgId,
        secretKey: String(args.secret_key),
      });
      return {
        org_id: ctx.orgId,
        secret_key: String(args.secret_key),
        deleted,
      };
    },
  };
}
