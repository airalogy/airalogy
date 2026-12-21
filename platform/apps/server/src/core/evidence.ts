import type { ExtensionEntry, OperationContext } from "@airalogy/plugin-sdk";
import type { CommandRouter } from "@airalogy/extension-host";

type Result = { verified?: Record<string, unknown>; reason?: string };

export async function resolveEvidence(
  ctx: OperationContext, router: CommandRouter | undefined, projectId: string, ids: string[],
) {
  const results = new Map<string, Result>();
  const providers = new Map<string, ExtensionEntry | null>();
  const batches = new Map<ExtensionEntry, string[]>();
  for (const entry of router?.host.extensionRegistryView().list("airalogy.core/evidence-providers") ?? []) {
    const prefix = String(entry.data.prefix);
    providers.set(prefix, providers.has(prefix) ? null : entry);
  }
  for (const id of new Set(ids)) {
    const match = /^([a-z][a-z0-9]{1,30})_([0-9a-z-]{4,128})$/.exec(id);
    const entry = match && providers.get(match[1]!);
    if (!entry) {
      results.set(id, { reason: match ? "Evidence source unavailable." : "Malformed external reference ID." });
      continue;
    }
    const group = batches.get(entry) ?? [];
    group.push(id);
    batches.set(entry, group);
  }
  await Promise.all([...batches].map(async ([entry, requested]) => {
    try {
      const operation = String(entry.data.resolve_operation);
      const target = router?.host.resolveOperationEntry(operation);
      if (!target || target.pluginId !== entry.plugin_id || target.spec.kind !== "query" ||
        target.spec.target_level !== "project" || !ctx.readableDomains.has(String(target.spec.resource_domain)))
        throw Error("Invalid or inaccessible evidence provider");
      // The guarded bridge rechecks permissions and project scope for every request.
      const response = await ctx.host.plugins.query(operation, { project_id: projectId, ids: requested });
      if (response.project_id !== projectId || !Array.isArray(response.ids) ||
        response.ids.some(id => typeof id !== "string" || !requested.includes(id)))
        throw Error("Invalid evidence response");
      const found = new Set(response.ids);
      for (const id of requested) {
        results.set(id, found.has(id) ? { verified: {
          kind: "external_ref", id, plugin_id: entry.plugin_id, ref_prefix: entry.data.prefix,
          label: String(entry.data.title) + " " + id.slice(-8),
          deep_link: "#" + String(entry.data.route) + "?" + new URLSearchParams({ project: projectId, ref: id }),
        } } : { reason: "Evidence not found in this project or unavailable." });
      }
    } catch {
      for (const id of requested) results.set(id, { reason: "Evidence source unavailable or access denied." });
    }
  }));
  return results;
}
