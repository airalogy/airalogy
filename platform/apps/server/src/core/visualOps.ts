/**
 * Core visual page inspection & headless page rendering operations (`ui.*`) for `airalogy.core`.
 */

import { OperationError, type OperationContext, type OperationHandler } from "@airalogy/plugin-sdk";
import type { VisualContextService, VisualSnapshot } from "../visual.js";

function synthesizeGrantFromContext(ctx: OperationContext): Record<string, unknown> {
  const domainGrants: Record<string, string> = { org: "read" };
  for (const dom of ctx.readableDomains) {
    domainGrants[dom] = "read";
  }
  return {
    organization_id: ctx.orgId,
    organization_access: "read",
    project_scope: { mode: "all_in_org" },
    domain_grants: domainGrants,
  };
}

async function verifyContextProjectAccess(
  ctx: OperationContext,
  projectId: string | null | undefined,
): Promise<void> {
  if (!projectId) return;
  // Calling ctx.host.coreRead.getProject delegates directly to GuardedHostAdapter.ScopeGuard.verifyProject,
  // enforcing the caller token's exact `project_scope` (`none`, `selected`, `all_in_org`) fail-closed!
  const proj = await ctx.host.coreRead.getProject(projectId);
  if (!proj) {
    throw new OperationError(
      "project_not_found",
      `Project '${projectId}' was not found inside organization '${ctx.orgId}'.`,
      { statusCode: 404 },
    );
  }
}

function shapeSnapshotOutput(
  snapshot: VisualSnapshot,
  format: unknown,
): Record<string, unknown> {
  if (format === "compact") {
    return {
      snapshot_id: snapshot.snapshot_id,
      source: snapshot.source,
      session_id: snapshot.session_id ?? null,
      captured_at: snapshot.captured_at,
      pinned: snapshot.pinned,
      page: snapshot.page,
      diagnostics: snapshot.diagnostics,
      element_count: snapshot.elements.length,
      markdown_wireframe: snapshot.markdown_wireframe,
      visual_media: {
        svg_artifact_id: snapshot.visual_media.svg_artifact_id ?? null,
        svg_url: snapshot.visual_media.svg_url ?? null,
        png_artifact_id: snapshot.visual_media.png_artifact_id ?? null,
        png_url: snapshot.visual_media.png_url ?? null,
        ...(snapshot.visual_media._mcp_images ? { _mcp_images: snapshot.visual_media._mcp_images } : {}),
      },
    };
  }
  return snapshot as unknown as Record<string, unknown>;
}

export function buildVisualOperations(params: {
  visual?: VisualContextService | null;
  defaultBaseUrl?: string;
}): Record<string, OperationHandler> {
  const requireVisual = (): VisualContextService => {
    if (!params.visual) {
      throw new OperationError(
        "visual_unavailable",
        "VisualContextService is not configured on this runtime.",
        { statusCode: 503 },
      );
    }
    return params.visual;
  };

  return {
    "ui.get_active_page": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const visual = requireVisual();
      const requestedProj = typeof args.project_id === "string" && args.project_id ? args.project_id : null;
      if (requestedProj) {
        await verifyContextProjectAccess(ctx, requestedProj);
      }
      const grant = synthesizeGrantFromContext(ctx);
      const snapshot = await visual.getActivePage({
        orgId: ctx.orgId,
        actorId: ctx.actorId,
        grant,
        sessionId: typeof args.session_id === "string" ? args.session_id : null,
        projectId: requestedProj,
        freshCapture: Boolean(args.fresh_capture ?? false),
        includeImage: Boolean(args.include_image ?? false),
        waitMs: typeof args.wait_ms === "number" ? args.wait_ms : undefined,
        baseUrl: params.defaultBaseUrl,
      });
      // Enforce project_scope against the discovered active tab's project_id!
      await verifyContextProjectAccess(ctx, snapshot.page.project_id);
      return shapeSnapshotOutput(snapshot, args.format);
    },

    "ui.render_page": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const visual = requireVisual();
      const projectId = typeof args.project_id === "string" && args.project_id ? args.project_id : null;
      if (projectId) {
        await verifyContextProjectAccess(ctx, projectId);
      }
      const viewRaw = typeof args.view === "string" ? args.view : projectId ? "overview" : "projects";
      const view = (
        ["projects", "overview", "protocol", "record", "approvals"].includes(viewRaw)
          ? viewRaw
          : "projects"
      ) as "projects" | "overview" | "protocol" | "record" | "approvals";

      const snapshot = await visual.renderServerPage({
        orgId: ctx.orgId,
        actorId: ctx.actorId,
        grant: synthesizeGrantFromContext(ctx),
        view,
        projectId,
        protocolId: typeof args.protocol_id === "string" ? args.protocol_id : null,
        version: typeof args.version === "string" ? args.version : null,
        recordId: typeof args.record_id === "string" ? args.record_id : null,
        includeImage: Boolean(args.include_image ?? false),
        renderer: args.renderer === "browser_png" ? "browser_png" : "fast_svg",
        baseUrl: params.defaultBaseUrl,
      });
      return shapeSnapshotOutput(snapshot, args.format);
    },

    "ui.list_snapshots": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const visual = requireVisual();
      const projectId = typeof args.project_id === "string" && args.project_id ? args.project_id : null;
      if (projectId) {
        await verifyContextProjectAccess(ctx, projectId);
      }
      const grant = synthesizeGrantFromContext(ctx);
      const rawItems = await visual.listSnapshots({
        orgId: ctx.orgId,
        grant,
        projectId,
        viewId: typeof args.view_id === "string" ? args.view_id : null,
        pinnedOnly: Boolean(args.pinned_only ?? false),
        limit: typeof args.limit === "number" ? args.limit : 20,
      });

      const allowedProjects = new Map<string, boolean>();
      const checkProjAllowed = async (pid: string | null): Promise<boolean> => {
        if (!pid) return true;
        if (allowedProjects.has(pid)) return allowedProjects.get(pid)!;
        try {
          const p = await ctx.host.coreRead.getProject(pid);
          const ok = p !== null;
          allowedProjects.set(pid, ok);
          return ok;
        } catch {
          allowedProjects.set(pid, false);
          return false;
        }
      };

      const items: Array<Record<string, unknown>> = [];
      for (const item of rawItems) {
        const pid = typeof item.project_id === "string" ? item.project_id : null;
        if (await checkProjAllowed(pid)) {
          items.push(item);
        }
      }

      const activeSessions: Array<Record<string, unknown>> = [];
      for (const sess of visual.listActiveSessions(ctx.orgId)) {
        if (await checkProjAllowed(sess.project_id)) {
          activeSessions.push(sess as unknown as Record<string, unknown>);
        }
      }

      return { active_sessions: activeSessions, items };
    },

    "ui.get_snapshot": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const visual = requireVisual();
      const snapshotId = String(args.snapshot_id ?? "");
      const snapshot = await visual.getSnapshot({
        orgId: ctx.orgId,
        grant: synthesizeGrantFromContext(ctx),
        snapshotId,
        includeImage: Boolean(args.include_image ?? false),
      });
      await verifyContextProjectAccess(ctx, snapshot.page.project_id);
      return shapeSnapshotOutput(snapshot, args.format);
    },

    "ui.follow_view": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const visual = requireVisual();
      const projectId = String(args.project_id);
      await verifyContextProjectAccess(ctx, projectId);
      if (!ctx.grant || ctx.callChain.length !== 1 || ctx.dryRun) throw new OperationError(
        "insufficient_scope", "Open Follow View directly from your agent.", { statusCode: 403 });
      visual.assertGrantAllowsSnapshot(ctx.grant, { orgId: ctx.orgId, projectId, viewId: "project_overview" });
      return visual.follow.agent(ctx.grant, args);
    },

    "ui.send_cue": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const visual = requireVisual();
      const projectId = typeof args.project_id === "string" && args.project_id ? args.project_id : null;
      if (projectId) {
        await verifyContextProjectAccess(ctx, projectId);
      }
      const kindRaw = String(args.kind ?? "highlight");
      const kind = (
        kindRaw === "navigate" || kindRaw === "suggest_values" ? kindRaw : "highlight"
      ) as "highlight" | "navigate" | "suggest_values";
      const toneRaw = String(args.tone ?? "info");
      const tone = (
        toneRaw === "warning" || toneRaw === "error" ? toneRaw : "info"
      ) as "info" | "warning" | "error";

      const paired = ctx.grant && visual.follow.cue(ctx.grant, args);
      if (paired) return paired;
      const result = visual.enqueueVisualCue({
        orgId: ctx.orgId,
        actorId: ctx.actorId,
        grant: synthesizeGrantFromContext(ctx),
        kind,
        tone,
        message: String(args.message ?? ""),
        projectId,
        sessionId: typeof args.session_id === "string" ? args.session_id : null,
        targetRef: typeof args.target_ref === "string" ? args.target_ref : null,
        targetLabel: typeof args.target_label === "string" ? args.target_label : null,
        deepLink: typeof args.deep_link === "string" ? args.deep_link : null,
        suggestedValues:
          args.suggested_values && typeof args.suggested_values === "object" && !Array.isArray(args.suggested_values)
            ? (args.suggested_values as Record<string, unknown>)
            : null,
      });
      if (result.cue.project_id) {
        await verifyContextProjectAccess(ctx, result.cue.project_id);
      }
      return result as unknown as Record<string, unknown>;
    },
  };
}
