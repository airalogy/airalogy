/**
 * Official L2 `airalogy.bio` 5-in-1 Isomorphic Molecular Biology Plugin (ADR-007 + ADR-008).
 *
 * Provides:
 * - `airalogy.bio/dna-sequence` schema & 1-based GenBank coordinate validator
 * - `airalogy.bio/sequence-file` derived GenBank/FASTA file reference extending `airalogy.core/file-ref`
 * - `bio.sequence_stats` MCP query operation
 * - Biological stock category profiles contributed to `airalogy.inventory/item-profiles`
 * - Lazy Shadow-DOM 4-mode SVG widget (`@airalogy/plugin-bio`) + mandatory text fallback
 */

import {
  agentSkillSpec,
  commandsManifest,
  definePlugin,
  derivedType,
  extension,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  widgetDef,
  type OperationContext,
  type PluginDefinition,
} from "@airalogy/plugin-sdk";
import type { CoreTypeDescriptor } from "@airalogy/protocol-kernel";

const PLUGIN_ID = "airalogy.bio";
const RESOURCE_DOMAIN = `plugin:${PLUGIN_ID}`;
const DNA_RE = /^[ACGTNacgtn]+$/;

const COMPLEMENT_MAP: Record<string, string> = {
  A: "T",
  C: "G",
  G: "C",
  T: "A",
  N: "N",
  a: "t",
  c: "g",
  g: "c",
  t: "a",
  n: "n",
};

const DNA_PARAM_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    allow_circular: { type: "boolean" },
    max_length_bp: { type: "integer", minimum: 1 },
  },
};

const DNA_WIRE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["type_uri", "sequence", "topology"],
  properties: {
    type_uri: { const: "airalogy.bio/dna-sequence" },
    sequence: { type: "string", pattern: "^[ACGTNacgtn]+$" },
    topology: { enum: ["linear", "circular"] },
    annotations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "start", "end"],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 120 },
          start: { type: "integer", minimum: 1 },
          end: { type: "integer", minimum: 1 },
          strand: { enum: [1, -1] },
          feature_type: { type: "string", maxLength: 64 },
        },
      },
    },
  },
};

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "bio",
  name: "Airalogy Molecular Biology",
  description:
    "L2 molecular biology suite providing DNA sequence annotation, derived sequence-file refs, and biological stock profiles for inventory.",
  version: "1.0.0",
  kind: "hybrid",
  layer: "domain",
  trustTier: "official_isolated",
  deps: [
    pluginDep("airalogy.core"),
    pluginDep("airalogy.inventory", { versionRange: "^1.0.0", optional: true }),
  ],
  hostCaps: ["records:read"],
  domains: [
    {
      domain_id: RESOURCE_DOMAIN,
      title: "Molecular Biology Tools",
      description: "Run sequence validation and DNA statistics queries.",
    },
  ],
  types: [
    {
      type_uri: "airalogy.bio/dna-sequence",
      type_version: 1,
      title: "DNA Sequence",
      description: "Annotated linear or circular DNA sequence (1-based GenBank coordinates).",
      param_schema: DNA_PARAM_SCHEMA,
      wire_value_schema: DNA_WIRE_SCHEMA,
      validator: {
        entrypoint: "@airalogy/plugin-bio:validateDnaSequence",
        execution_mode: "in_process_pure",
      },
      serializers: {
        mcp_policy: {
          readable: true,
          writable: true,
          max_inline_bytes: 524288,
        },
        tabular_codec: {
          supported: false,
          cell_format: null,
        },
      },
      widgets: widgetDef("@airalogy/plugin-bio", { density: "panel" }),
      fallback: {
        strategy: "text_template",
        template: "DNA ({{topology}}, {{sequence.length}} bp)",
      },
    },
    derivedType({
      pluginSlug: "bio",
      name: "sequence-file",
      title: "Sequence File (GenBank / FASTA)",
      extendsUri: "airalogy.core/file-ref",
      presetParams: {
        accept: ["chemical/seq-na-genbank", "chemical/seq-na-fasta", "text/plain"],
      },
      description:
        "Zero-JS derived file reference restricted to GenBank/FASTA sequence files, inheriting Core SHA-256 verification.",
      density: "panel",
    }),
  ],
  extensions: [
    extension("airalogy.inventory/item-profiles", "bio_plasmid", {
      category: "bio.plasmid",
      title: "Plasmid DNA Stock",
      default_unit: "µL",
      storage_temp: "-20°C",
      biosafety_level: "BSL-1",
      description: "Sequence-verified plasmid miniprep/maxiprep aliquots.",
    }),
    extension("airalogy.inventory/item-profiles", "bio_strain", {
      category: "bio.strain",
      title: "Microbial Glycerol Stock",
      default_unit: "vials",
      storage_temp: "-80°C",
      biosafety_level: "BSL-1",
      description: "Cryopreserved E. coli or yeast glycerol stock vials.",
    }),
    extension("airalogy.inventory/item-profiles", "bio_primer", {
      category: "bio.primer",
      title: "Oligo / PCR Primer Stock",
      default_unit: "nmol",
      storage_temp: "-20°C",
      description: "Synthesized oligonucleotide primers (100 µM stock / 10 µM working).",
    }),
  ],
  agentSkills: [
    agentSkillSpec({
      id: "molecular_biology_dna",
      title: "Molecular Biology & DNA Sequence Engineering",
      summary:
        "Author circular/linear DNA plasmid variables, GenBank/FASTA file refs, and validate sequence GC% and reverse complements.",
      whenToUse:
        "Use when protocols involve plasmid design, cloning, primers, PCR templates, GenBank/FASTA attachments, or sequence QC stats.",
      recommendedOperations: ["bio.sequence_stats"],
      aimdSnippets: [
        {
          title: "Annotated DNA Construct Field (AIMD 2.0)",
          aimd: "- Construct Sequence: {{plasmid_dna}}\n- GenBank File: {{gb_file}}",
          toml: '[protocol]\naimd_version = "2.0"\n\n[fields.plasmid_dna]\ntype = "airalogy.bio/dna-sequence"\nallow_circular = true\n\n[fields.gb_file]\ntype = "airalogy.bio/sequence-file"',
        },
      ],
      guidanceMarkdown:
        "Use `airalogy.bio/dna-sequence` with 1-based inclusive GenBank coordinates (`start <= end`, circular wrap supported). Always validate raw sequences via `bio.sequence_stats` before committing cloning records. In the Web UI, DNA fields render an interactive circular/linear SVG feature map inside Shadow DOM inspectable via `ui__get_active_page`.",
    }),
  ],
  hasCommands: true,
});

export const COMMAND_MANIFEST: Record<string, unknown> = commandsManifest(PLUGIN_ID, [
  operationSpec({
    id: "bio.sequence_stats",
    kind: "query",
    title: "Compute DNA Sequence Statistics",
    description:
      "Validate a DNA sequence and compute bp length, GC percentage, and reverse complement.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "project",
    minimumAccess: "read",
    inputSchema: objSchema(
      {
        project_id: { type: "string", minLength: 1 },
        dna: { type: "object" },
      },
      ["project_id", "dna"],
    ),
    outputSchema: {
      type: "object",
      required: ["length_bp", "gc_percent", "reverse_complement", "annotation_count"],
      properties: {
        length_bp: { type: "integer" },
        gc_percent: { type: "number" },
        reverse_complement: { type: "string" },
        annotation_count: { type: "integer" },
      },
    },
    eventType: "bio.sequence_stats_computed",
    recordPayloadDigest: false,
    errorCodes: ["insufficient_scope", "invalid_dna_sequence"],
  }),
]);

/**
 * Validate an `airalogy.bio/dna-sequence` value against alphabet, topology, and 1-based GenBank bounds.
 */
export function validateDnaSequence(
  value: unknown,
  params: Record<string, unknown>,
  path: string,
): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    const kind = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    return [`${path}: expected dna-sequence object, got ${kind}`];
  }
  const obj = value as Record<string, unknown>;
  const errors: string[] = [];

  if (obj.type_uri !== "airalogy.bio/dna-sequence") {
    errors.push(`${path}: type_uri must be 'airalogy.bio/dna-sequence'`);
  }

  const seq = obj.sequence;
  if (typeof seq !== "string" || seq.length === 0) {
    errors.push(`${path}: sequence must be a non-empty string`);
    return errors;
  }
  if (!DNA_RE.test(seq)) {
    errors.push(`${path}: sequence contains non-IUPAC DNA characters (allowed: A, C, G, T, N)`);
  }

  const maxBp = params.max_length_bp;
  if (maxBp !== undefined && maxBp !== null && seq.length > Number(maxBp)) {
    errors.push(`${path}: sequence length ${seq.length} bp exceeds max_length_bp=${String(maxBp)}`);
  }

  const topology = obj.topology;
  if (topology !== "linear" && topology !== "circular") {
    errors.push(`${path}: topology must be 'linear' or 'circular'`);
  } else if (topology === "circular" && params.allow_circular === false) {
    errors.push(`${path}: circular topology is disallowed by protocol params`);
  }

  const annotations = obj.annotations === undefined ? [] : obj.annotations;
  if (!Array.isArray(annotations)) {
    errors.push(`${path}: annotations must be a list`);
  } else {
    const seqLen = seq.length;
    for (let idx = 0; idx < annotations.length; idx += 1) {
      const ann = annotations[idx];
      if (!ann || typeof ann !== "object" || Array.isArray(ann)) {
        errors.push(`${path}.annotations[${idx}]: must be an object`);
        continue;
      }
      const rec = ann as Record<string, unknown>;
      const start = rec.start;
      const end = rec.end;
      if (
        typeof start !== "number" ||
        !Number.isInteger(start) ||
        typeof end !== "number" ||
        !Number.isInteger(end)
      ) {
        errors.push(`${path}.annotations[${idx}]: start and end must be integers`);
        continue;
      }
      if (start < 1 || end < start || end > seqLen) {
        errors.push(
          `${path}.annotations[${idx}]: 1-based GenBank bounds [${start}, ${end}] out of range 1..${seqLen}`,
        );
      }
      const strand = rec.strand === undefined ? 1 : rec.strand;
      if (strand !== 1 && strand !== -1) {
        errors.push(`${path}.annotations[${idx}]: strand must be 1 or -1`);
      }
    }
  }

  return errors;
}

function reverseComplement(seq: string): string {
  const chars = new Array<string>(seq.length);
  for (let i = 0; i < seq.length; i += 1) {
    const ch = seq[seq.length - 1 - i]!;
    chars[i] = COMPLEMENT_MAP[ch] ?? ch;
  }
  return chars.join("");
}

async function handleSequenceStats(
  _ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const dna = args.dna as Record<string, unknown>;
  const errs = validateDnaSequence(dna, {}, "dna");
  if (errs.length > 0) {
    throw new OperationError("invalid_dna_sequence", errs.join("; "), { statusCode: 422 });
  }
  const seq = String(dna.sequence).toUpperCase();
  let gc = 0;
  for (let i = 0; i < seq.length; i += 1) {
    const ch = seq[i];
    if (ch === "G" || ch === "C") gc += 1;
  }
  const annotations = Array.isArray(dna.annotations) ? dna.annotations : [];
  return {
    length_bp: seq.length,
    gc_percent: Number(((gc / seq.length) * 100).toFixed(2)),
    reverse_complement: reverseComplement(seq),
    annotation_count: annotations.length,
  };
}

export function createPlugin(): PluginDefinition {
  const dnaDescriptor: CoreTypeDescriptor = {
    type_uri: "airalogy.bio/dna-sequence",
    kind: "object",
    tabular_supported: false,
    format_hint: null,
    validator: validateDnaSequence,
    wire_schema: DNA_WIRE_SCHEMA,
    param_schema: DNA_PARAM_SCHEMA,
  };

  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    handlers: {
      "bio.sequence_stats": handleSequenceStats,
    },
    typeDescriptors: {
      "airalogy.bio/dna-sequence": dnaDescriptor,
    },
  });
}

export { createPlugin as createBioPlugin };
export default createPlugin;
