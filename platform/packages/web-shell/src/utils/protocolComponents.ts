import type { PluginSummary } from "../api.js";
import type { PluginInsertOption } from "./aimdAuthoring.js";

export function hasPlatformTools(plugin: PluginSummary) {
  const info = plugin.contributions;
  return !!info && (info.pages.length > 0 || info.has_routes || info.operation_count > 0 || info.job_count > 0);
}

export function componentTitle(uri: string, title?: unknown): string {
  if (typeof title === "string" && title.trim()) return title.trim();
  return (uri.split("/")[1] || uri).split(/[-_]+/).filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

interface ProtocolField {
  type_uri?: string;
  columns?: { type_uri?: string }[];
}

export interface ComponentUsage {
  kind: "type" | "block";
  uri: string;
  title: string;
  count: number;
  available: boolean;
}

// Count actual fields and blocks in this version, including fields inside tables.
// Explicit dependency ranges and other tools from the same package are not uses.
export function usedProtocolComponents(
  fields: { vars?: ProtocolField[]; extension_blocks?: { block_uri: string }[] } | undefined,
  available: PluginInsertOption[],
  installed: PluginSummary[],
): ComponentUsage[] {
  const used = new Map<string, ComponentUsage>();
  const declared = installed.flatMap(p => p.contributions?.components ?? []);
  function add(kind: ComponentUsage["kind"], uri?: string) {
    if (!uri || !uri.includes("/") || uri.startsWith("airalogy.core/")) return;
    const key = kind + ":" + uri;
    const entry = used.get(key);
    if (entry) {
      entry.count++;
      return;
    }
    const active = available.find(c => c.kind === kind && c.uri === uri);
    const fallback = declared.find(c => c.kind === kind && c.uri === uri);
    used.set(key, { kind, uri, title: componentTitle(uri, active?.title ?? fallback?.title), count: 1, available: !!active });
  }
  for (const field of fields?.vars ?? []) {
    add("type", field.type_uri);
    for (const column of field.columns ?? []) add("type", column.type_uri);
  }
  for (const block of fields?.extension_blocks ?? []) add("block", block.block_uri);
  return [...used.values()];
}
