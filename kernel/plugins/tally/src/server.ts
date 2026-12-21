/**
 * Official L1 `airalogy.tally` Differential Counter Plugin (ADR-008).
 *
 * Provides:
 * - Benchtop hotkey tally utility `airalogy.tally/counter` for sorting seeds, colonies,
 *   cells, or behavioral events with two mandatory non-removable buckets (`ambiguous` & `rejected`).
 * - Auditable AIMD wire type `airalogy.tally/counts` sealed inside `record.data`.
 */

import {
  agentSkillSpec,
  definePlugin,
  officialManifest,
  pluginDep,
  utilitySpec,
  widgetDef,
  type PluginDefinition,
} from "@airalogy/plugin-sdk";
import type { CoreTypeDescriptor } from "@airalogy/protocol-kernel";

export const TALLY_URI = "airalogy.tally/counts";

const BUCKET_WIRE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["key", "label", "count"],
  properties: {
    key: { type: "string", minLength: 1, maxLength: 64 },
    label: { type: "string", minLength: 1, maxLength: 80 },
    count: { type: "integer", minimum: 0 },
  },
};

export const TALLY_PARAM_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    buckets: {
      type: "array",
      minItems: 1,
      maxItems: 8,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
    unit: { type: "string", minLength: 1, maxLength: 32 },
  },
};

export const TALLY_WIRE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["type_uri", "buckets", "ambiguous", "rejected", "total"],
  properties: {
    type_uri: { const: TALLY_URI },
    buckets: { type: "array", minItems: 1, maxItems: 8, items: BUCKET_WIRE_SCHEMA },
    ambiguous: { type: "integer", minimum: 0 },
    rejected: { type: "integer", minimum: 0 },
    total: { type: "integer", minimum: 0 },
    unit: { type: "string", maxLength: 32 },
    note: { type: "string", maxLength: 500 },
  },
};

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "tally",
  name: "Differential Tally Counter",
  description:
    "Hotkey benchtop counter and auditable count type for seeds, colonies, and cell classifications with mandatory Ambiguous and Rejected buckets.",
  version: "1.0.0",
  kind: "hybrid",
  layer: "foundation",
  trustTier: "official_isolated",
  deps: [pluginDep("airalogy.core")],
  hostCaps: [],
  utilities: [
    utilitySpec({
      utilityUri: "airalogy.tally/counter",
      version: 1,
      title: "Differential Tally Counter",
      description:
        "Fast hotkey tally counter (1–8, 9 Ambiguous, 0 Rejected) with undo stack, proportions, and one-click telemetry stamp.",
      icon: "hash",
      category: "calculation",
      entryEsm: "@airalogy/plugin-tally",
      configSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          label: { type: "string", maxLength: 120 },
          unit: { type: "string", maxLength: 32 },
          buckets: {
            type: "array",
            minItems: 1,
            maxItems: 8,
            items: { type: "string", minLength: 1, maxLength: 64 },
          },
        },
      },
      pinnable: true,
      multiInstance: true,
      topbarPillCapable: true,
    }),
  ],
  agentSkills: [
    agentSkillSpec({
      id: "differential_tally_counter",
      title: "Bias-Resistant Differential Tally Counting",
      summary:
        "Use `airalogy.tally/counts` (AIMD field) or ```utility airalogy.tally/counter whenever sorting discrete specimens so borderline items stay isolated in the mandatory `ambiguous` bucket and exclusions in `rejected`.",
      whenToUse:
        "Use for seed sorting, colony/plaque counts, cell differential counts, or behavioral tallies.",
      aimdSnippets: [
        {
          title: "Embed a differential tally counter field",
          aimd: "- Seed Sort Counts: {{seed_sort_counts}}",
          toml: '[fields.seed_sort_counts]\ntype = "airalogy.tally/counts"\nbuckets = ["Round", "Wrinkled"]\nunit = "seeds"',
        },
      ],
      guidanceMarkdown:
        "Never coerce borderline specimens into a primary bucket. Always count ambiguous items into the locked `ambiguous` slot (key `9`) for downstream blinded review, and damaged/contaminated items into `rejected` (key `0`).",
    }),
  ],
  types: [
    {
      type_uri: TALLY_URI,
      type_version: 1,
      title: "Differential Tally Counts",
      description:
        "Auditable discrete classification counts preserving mandatory ambiguous (hold) and rejected (excluded) buckets.",
      default_role: "observation",
      param_schema: TALLY_PARAM_SCHEMA,
      wire_value_schema: TALLY_WIRE_SCHEMA,
      validator: {
        entrypoint: "@airalogy/plugin-tally:validateTallyCounts",
        execution_mode: "in_process_pure",
      },
      serializers: {
        mcp_policy: { readable: true, writable: true, max_inline_bytes: 16384 },
        tabular_codec: {
          supported: true,
          cell_format: "Round=1185; Wrinkled=0; ambiguous=11; rejected=14",
        },
      },
      widgets: widgetDef("@airalogy/plugin-tally", {
        density: "compact",
        contract: "dom-mount-v2",
        supportedDensities: ["cell", "inline", "panel"],
        footprint: { default_span: 12, min_span: 6, single_line_edit: false },
      }),
      fallback: {
        strategy: "text_template",
        template: "Total {{total}} (ambiguous {{ambiguous}}, rejected {{rejected}})",
      },
    },
  ],
});

function slugKey(label: string): string {
  const s = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  return s || "class";
}

export function validateTallyCounts(
  value: unknown,
  _params: Record<string, unknown>,
  path: string,
): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return [`${path}: expected tally counts object`];
  }
  const obj = value as Record<string, unknown>;
  const errors: string[] = [];
  if (obj.type_uri !== TALLY_URI) {
    errors.push(`${path}: type_uri must be '${TALLY_URI}'`);
  }
  if (!Array.isArray(obj.buckets) || obj.buckets.length === 0) {
    errors.push(`${path}.buckets: must contain at least 1 primary bucket`);
  }
  let bucketSum = 0;
  if (Array.isArray(obj.buckets)) {
    obj.buckets.forEach((b, idx) => {
      if (!b || typeof b !== "object" || Array.isArray(b)) {
        errors.push(`${path}.buckets[${idx}]: must be an object`);
        return;
      }
      const rec = b as Record<string, unknown>;
      if (typeof rec.label !== "string" || !rec.label.trim()) {
        errors.push(`${path}.buckets[${idx}].label: must be non-empty`);
      }
      if (typeof rec.count !== "number" || !Number.isInteger(rec.count) || rec.count < 0) {
        errors.push(`${path}.buckets[${idx}].count: must be integer >= 0`);
      } else {
        bucketSum += rec.count;
      }
    });
  }
  const amb = obj.ambiguous;
  const rej = obj.rejected;
  const tot = obj.total;
  if (typeof amb !== "number" || !Number.isInteger(amb) || amb < 0) {
    errors.push(`${path}.ambiguous: must be integer >= 0`);
  }
  if (typeof rej !== "number" || !Number.isInteger(rej) || rej < 0) {
    errors.push(`${path}.rejected: must be integer >= 0`);
  }
  if (typeof tot !== "number" || !Number.isInteger(tot) || tot < 0) {
    errors.push(`${path}.total: must be integer >= 0`);
  } else if (typeof amb === "number" && typeof rej === "number" && bucketSum + amb + rej !== tot) {
    errors.push(`${path}.total: ${tot} does not equal sum of buckets + ambiguous + rejected (${bucketSum + amb + rej})`);
  }
  return errors;
}

export function encodeTallyCounts(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const obj = value as Record<string, unknown>;
  const parts: string[] = [];
  if (Array.isArray(obj.buckets)) {
    for (const b of obj.buckets as Array<Record<string, unknown>>) {
      parts.push(`${String(b.label ?? b.key)}=${String(b.count ?? 0)}`);
    }
  }
  parts.push(`ambiguous=${String(obj.ambiguous ?? 0)}`);
  parts.push(`rejected=${String(obj.rejected ?? 0)}`);
  return parts.join("; ");
}

export function decodeTallyCounts(raw: string): Record<string, unknown> {
  const buckets: Array<{ key: string; label: string; count: number }> = [];
  let ambiguous = 0;
  let rejected = 0;
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) throw new Error(`Invalid tally segment '${trimmed}'; expected 'Label=count'.`);
    const label = trimmed.slice(0, eq).trim();
    const count = Number.parseInt(trimmed.slice(eq + 1).trim(), 10);
    if (!Number.isInteger(count) || count < 0) {
      throw new Error(`Invalid count in '${trimmed}'.`);
    }
    const low = label.toLowerCase();
    if (low === "ambiguous" || low === "hold") ambiguous += count;
    else if (low === "rejected" || low === "excluded") rejected += count;
    else buckets.push({ key: slugKey(label), label, count });
  }
  if (buckets.length === 0) buckets.push({ key: "primary", label: "Primary", count: 0 });
  const total = buckets.reduce((a, b) => a + b.count, 0) + ambiguous + rejected;
  return { type_uri: TALLY_URI, buckets, ambiguous, rejected, total };
}

export function createPlugin(): PluginDefinition {
  const descriptor: CoreTypeDescriptor = {
    type_uri: TALLY_URI,
    kind: "object",
    tabular_supported: true,
    format_hint: "Round=1185; Wrinkled=0; ambiguous=11; rejected=14",
    validator: validateTallyCounts,
    tabular_encode: encodeTallyCounts,
    tabular_decode: decodeTallyCounts,
    wire_schema: TALLY_WIRE_SCHEMA,
    param_schema: TALLY_PARAM_SCHEMA,
  };
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    typeDescriptors: { [TALLY_URI]: descriptor },
  });
}

export const createTallyPlugin = createPlugin;
export default createPlugin;
