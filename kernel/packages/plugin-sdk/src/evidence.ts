import { extension, objSchema, operationSpec, strSchema } from "./builders.js";
import type { OperationHandler } from "./types.js";

type Source = { title: string; table: string; column: string; collection?: string };

/** Opt-in projection for project tables whose readers can see all rows in
 * the project. Providers with finer ACLs can supply their own query instead. */
export function projectEvidenceProvider(slug: string, sources: Record<string, Source>) {
  const operation = slug + ".resolve_evidence";
  const ids = { type: "array", maxItems: 40, items: strSchema(160) };
  const spec = operationSpec({
    id: operation, kind: "query", domain: "plugin:airalogy." + slug,
    title: "Resolve project evidence", description: "Return only visible identifiers from the supplied set.",
    inputSchema: objSchema({ project_id: strSchema(128), ids }, ["project_id", "ids"]),
    outputSchema: objSchema({ project_id: strSchema(128), ids }, ["project_id", "ids"]),
  });
  const extensions = Object.entries(sources).map(([prefix, { title }]) =>
    extension("airalogy.core/evidence-providers", "evidence_" + prefix, {
      prefix, title, route: slug, resolve_operation: operation,
    }));
  const resolve: OperationHandler = async (ctx, args) => {
    const project_id = String(args.project_id);
    const visible: string[] = [];
    if (ctx.projectId !== project_id || ctx.actorKind === "handoff_guest" ||
      ctx.resourceConstraints?.isolation_mode === "self_submitted_only" ||
      ctx.resourceConstraints?.protocol_ids?.length || ctx.resourceConstraints?.pinned_batch_id)
      return { project_id, ids: visible };
    for (const [prefix, source] of Object.entries(sources)) {
      const requested = (args.ids as string[]).filter((id) => id.startsWith(prefix + "_"));
      if (!requested.length) continue;
      if (![source.table, source.column].every(s => /^[a-z][a-z0-9_]*$/.test(s))) throw Error("Invalid evidence table");
      const params: Record<string, unknown> = { org: ctx.orgId, project_id, collection: source.collection };
      const bindings = requested.map((id, i) => {
        params["ref" + i] = id;
        return ":ref" + i;
      });
      const rows = await ctx.host.storage.queryRows(
        `SELECT ${source.column} AS evidence_id FROM {{table:${source.table}}}
          WHERE org_id=:org AND project_id=:project_id ${source.collection ? "AND collection=:collection" : ""}
          AND ${source.column} IN (${bindings.join(",")})`, params,
      );
      for (const row of rows) visible.push(String(row.evidence_id));
    }
    return { project_id, ids: visible };
  };
  return { extensions, spec, handlers: { [operation]: resolve } };
}
