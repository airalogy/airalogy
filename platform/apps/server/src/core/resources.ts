import {
  OperationError,
  type ExtensionEntry,
  type OperationContext,
  type OperationHandler,
  type ResourceNode,
  type ProjectResource,
} from "@airalogy/plugin-sdk";
import type { CommandRouter } from "@airalogy/extension-host";

type Router = (() => CommandRouter) | undefined;

/** A contribution may expose its owner's project queries only. The bridge enforces
 * access and read-only execution again under the original caller's grant. */
export async function readContribution(
  ctx: OperationContext,
  router: Router,
  entry: ExtensionEntry,
  project_id: string,
  at?: NonNullable<OperationContext["asOf"]>,
) {
  const operation = String(entry.data.list_operation);
  const target = router?.();
  const resolved = target?.host.resolveOperationEntry(operation);
  if (
    !resolved ||
    resolved.pluginId !== entry.plugin_id ||
    resolved.spec.kind !== "query" ||
    resolved.spec.target_level !== "project"
  )
    throw new Error("Invalid project provider");
  if (at) {
    if (!ctx.grant || !target) throw Error("Missing historical scope");
    const result = await target.invoke(operation, { project_id }, {
      actorId: ctx.actorId, sessionUserId: ctx.sessionUserId, orgId: ctx.orgId,
      grant: ctx.grant, projectId: project_id, asOf: at, sourceChannel: "web",
    });
    return result.result as Record<string, unknown>;
  }
  return ctx.host.plugins.query(operation, { project_id });
}

function decode(value: unknown, provider: string, menus: Set<string>): ProjectResource {
  function invalid(): never {
    throw Error("Invalid resource projection");
  }
  const r = value as ResourceNode;
  const string = (v: unknown, max = 256): string => (typeof v === "string" && v.length <= max ? v : invalid());
  if (!r || !string(r.id) || !string(r.title, 512) || !string(r.category)) invalid();
  const node: ProjectResource = {
    id: r.id,
    key: provider + ":" + r.id,
    provider,
    title: r.title,
    category: r.category,
  };
  for (const field of ["label_zh", "state", "state_zh", "detail"] as const)
    if (r[field] !== undefined) node[field] = string(r[field], 1024);
  if (r.menu_id && menus.has(r.menu_id)) node.menu_id = r.menu_id;
  if (r.attention === true) node.attention = true;
  if (r.simulation === true) node.simulation = true;
  if (r.point) {
    const { latitude, longitude, label, timezone } = r.point;
    if (
      !Number.isFinite(latitude) ||
      Math.abs(latitude) > 90 ||
      !Number.isFinite(longitude) ||
      Math.abs(longitude) > 180
    )
      invalid();
    node.point = {
      latitude,
      longitude,
      ...(label ? { label: string(label) } : {}),
      ...(timezone ? { timezone: string(timezone) } : {}),
    };
  }
  if (r.anchors) node.anchors = r.anchors.map((a) => string(a, 512) || invalid());
  if (r.links)
    node.links = r.links.map(({ rel, target }) => {
      if (!["parent", "origin", "destination", "related"].includes(rel)) invalid();
      return { rel, target: string(target, 512) || invalid() };
    });
  return node;
}

export function resourceIndex(router: Router): OperationHandler {
  return async (ctx, args) => {
    const project = String(args.project_id),
      limits = ctx.resourceConstraints;
    if (
      ctx.actorKind === "handoff_guest" ||
      limits?.protocol_ids?.length ||
      limits?.pinned_batch_id ||
      limits?.isolation_mode === "self_submitted_only" ||
      ctx.projectId !== project ||
      (await ctx.host.coreRead.getProject(project))?.org_id !== ctx.orgId
    )
      throw new OperationError("insufficient_scope", "Select a project with unrestricted access.", {
        statusCode: 403,
      });
    const routes = router?.().host.activeWebRoutes() ?? [];
    const sources = await Promise.all(
      ctx.host.extensions.list("airalogy.core/resource-providers").map(async (entry) => {
        const provider = entry.plugin_id + "/" + entry.id;
        try {
          const response = await readContribution(ctx, router, entry, project);
          if (!Array.isArray(response.resources)) throw Error("Missing resources");
          const menus = new Set(
            routes.filter((r) => r.plugin_id === entry.plugin_id).map((r) => String(r.menu_id)),
          );
          const nodes = response.resources.map((row) => decode(row, provider, menus));
          if (new Set(nodes.map((n) => n.key)).size !== nodes.length) throw Error("Duplicate resource");
          return { nodes, unavailable: [] as string[] };
        } catch {
          return { nodes: [] as ProjectResource[], unavailable: [provider] };
        }
      }),
    );
    return { items: sources.flatMap((s) => s.nodes), unavailable: sources.flatMap((s) => s.unavailable) };
  };
}
