/**
 * Ergonomic typed manifest, schema, and command builders for Airalogy TS plugins.
 */

import {
  OperationError,
  type AgentSkillAimdSnippet,
  type AgentSkillContribution,
  type OperationContext,
  utcNowIso,
} from "./types.js";

export function strSchema(maxLength = 240, minLength = 1): Record<string, unknown> {
  return { type: "string", minLength, maxLength };
}

export function objSchema(
  properties: Record<string, unknown>,
  required?: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    type: "object",
    additionalProperties: false,
    properties,
  };
  if (required && required.length > 0) {
    out.required = required;
  }
  return out;
}

export function pluginDep(
  id: string,
  options?: { versionRange?: string; optional?: boolean },
): Record<string, unknown> {
  const dep: Record<string, unknown> = {
    id,
    version_range: options?.versionRange ?? "^1.0.0",
  };
  if (options?.optional) {
    dep.optional = true;
  }
  return dep;
}

export function extensionPoint(
  id: string,
  title: string,
  schema: Record<string, unknown>,
  description = "",
): Record<string, unknown> {
  return { id, title, description, schema };
}

export function extension(
  point: string,
  id: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  return { point, id, data };
}

export function agentSkillSpec(opts: {
  id: string;
  title: string;
  summary: string;
  whenToUse?: string;
  recommendedOperations?: string[];
  aimdSnippets?: AgentSkillAimdSnippet[];
  guidanceMarkdown: string;
}): AgentSkillContribution {
  const out: Record<string, unknown> = {
    id: opts.id,
    title: opts.title,
    summary: opts.summary,
    guidance_markdown: opts.guidanceMarkdown,
  };
  if (opts.whenToUse) out.when_to_use = opts.whenToUse;
  if (opts.recommendedOperations && opts.recommendedOperations.length > 0) {
    out.recommended_operations = opts.recommendedOperations;
  }
  if (opts.aimdSnippets && opts.aimdSnippets.length > 0) {
    out.aimd_snippets = opts.aimdSnippets;
  }
  return out as unknown as AgentSkillContribution;
}

export function widgetDef(
  entryEsm: string,
  options?: {
    density?: "inline" | "compact" | "panel";
    cssIsolation?: "shadow-dom" | "scoped";
    contract?: "dom-mount-v1" | "dom-mount-v2";
    supportedDensities?: Array<"cell" | "inline" | "panel">;
    footprint?: {
      default_span?: 3 | 4 | 6 | 8 | 12;
      min_span?: 3 | 4 | 6 | 12;
      single_line_edit?: boolean;
    };
  },
): Record<string, unknown> {
  const w: Record<string, unknown> = {
    entry_esm: entryEsm,
    contract: options?.contract ?? "dom-mount-v1",
    modes: ["editor", "compact", "readonly", "diff"],
    css_isolation: options?.cssIsolation ?? "shadow-dom",
  };
  if (options?.density) w.density = options.density;
  if (options?.supportedDensities) w.supported_densities = options.supportedDensities;
  if (options?.footprint) w.footprint = options.footprint;
  return w;
}

export function utilitySpec(opts: {
  utilityUri: string;
  version?: number;
  title: string;
  description?: string;
  icon?: string;
  category: "timing" | "calculation" | "conversion" | "training" | "reference";
  entryEsm: string;
  cssIsolation?: "shadow-dom" | "scoped";
  configSchema?: Record<string, unknown>;
  telemetrySchema?: Record<string, unknown>;
  pinnable?: boolean;
  multiInstance?: boolean;
  topbarPillCapable?: boolean;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {
    utility_uri: opts.utilityUri,
    utility_version: opts.version ?? 1,
    title: opts.title,
    category: opts.category,
    entry_esm: opts.entryEsm,
    contract: "utility-mount-v1",
    css_isolation: opts.cssIsolation ?? "shadow-dom",
    config_schema: opts.configSchema ?? { type: "object" },
    pinnable: opts.pinnable ?? true,
    multi_instance: opts.multiInstance ?? true,
    topbar_pill_capable: opts.topbarPillCapable ?? false,
  };
  if (opts.description) out.description = opts.description;
  if (opts.icon) out.icon = opts.icon;
  if (opts.telemetrySchema) out.telemetry_schema = opts.telemetrySchema;
  return out;
}

export function derivedType(params: {
  pluginSlug: string;
  name: string;
  title: string;
  extendsUri: string;
  presetParams?: Record<string, unknown>;
  description?: string;
  density?: "inline" | "compact" | "panel";
  typeVersion?: number;
  widgets?: Record<string, unknown>;
  fallback?: Record<string, unknown>;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {
    type_uri: `airalogy.${params.pluginSlug}/${params.name}`,
    type_version: params.typeVersion ?? 1,
    title: params.title,
    extends: params.extendsUri,
  };
  if (params.description) out.description = params.description;
  if (params.presetParams) out.preset_params = params.presetParams;
  if (params.density) out.density = params.density;
  if (params.widgets) out.widgets = params.widgets;
  if (params.fallback) out.fallback = params.fallback;
  return out;
}

export interface OperationBuilderOptions {
  id: string;
  kind: "query" | "command";
  title: string;
  description: string;
  domain: string;
  targetLevel?: "organization" | "project" | "system";
  minimumAccess?: "read" | "write_review" | "write_direct";
  requiredDomainReads?: string[];
  dynamicProtocolBinding?: {
    enabled: boolean;
    bind_param: string;
    supported_formats: Array<"json" | "jsonl" | "csv" | "aira">;
  };
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  riskLevel?: "low" | "medium" | "high" | "critical";
  directExecutionAllowed?: boolean;
  previewSupported?: boolean;
  producesDiff?: boolean;
  bindDigestKind?: "none" | "ir_digest" | "content_digest" | "payload_jcs_digest";
  previewTtlSeconds?: number;
  idempotencyTtlSeconds?: number;
  eventType?: string;
  recordPayloadDigest?: boolean;
  redactInputPaths?: string[];
  errorCodes?: string[];
}

export function operationSpec(opts: OperationBuilderOptions): Record<string, unknown> {
  const audit: Record<string, unknown> = {
    event_type: opts.eventType ?? `${opts.id}.${opts.kind === "query" ? "queried" : "executed"}`,
    record_payload_digest: opts.recordPayloadDigest ?? opts.kind === "command",
  };
  if (opts.redactInputPaths && opts.redactInputPaths.length > 0) {
    audit.redact_input_paths = opts.redactInputPaths;
  }

  const spec: Record<string, unknown> = {
    id: opts.id,
    kind: opts.kind,
    title: opts.title,
    description: opts.description,
    resource_domain: opts.domain,
    target_level: opts.targetLevel ?? "project",
    minimum_access: opts.minimumAccess ?? (opts.kind === "query" ? "read" : "write_review"),
    input_schema: opts.inputSchema,
    output_schema: opts.outputSchema ?? { type: "object" },
    audit,
    error_codes: opts.errorCodes ?? ["invalid_input", "not_found", "insufficient_scope"],
  };
  if (opts.requiredDomainReads && opts.requiredDomainReads.length > 0) {
    spec.required_domain_reads = opts.requiredDomainReads;
  }
  if (opts.dynamicProtocolBinding) {
    spec.dynamic_protocol_binding = opts.dynamicProtocolBinding;
  }
  if (opts.kind === "command") {
    spec.mutation_policy = {
      risk_level: opts.riskLevel ?? "low",
      direct_execution_allowed: opts.directExecutionAllowed ?? true,
      approval_inbox_routing: "global_approval_inbox",
      idempotency: {
        required: true,
        key_field: "request_key",
        ttl_seconds: opts.idempotencyTtlSeconds ?? 86_400,
      },
      preview: {
        supported: opts.previewSupported ?? true,
        produces_diff: opts.producesDiff ?? false,
        bind_digest_kind: opts.bindDigestKind ?? "payload_jcs_digest",
        ttl_seconds: opts.previewTtlSeconds ?? 900,
      },
    };
  }
  return spec;
}

export function commandsManifest(
  pluginId: string,
  operations: Array<Record<string, unknown>>,
): Record<string, unknown> {
  return {
    manifest_version: 1,
    plugin_id: pluginId,
    operations,
  };
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function utf8ToBytes(str: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return bytes;
}

export function svgDataUri(svg: string): string {
  const bytes = utf8ToBytes(svg.trim());
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1]! : 0;
    const b2 = has2 ? bytes[i + 2]! : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += B64_ALPHABET[(triple >> 18) & 0x3f]!;
    out += B64_ALPHABET[(triple >> 12) & 0x3f]!;
    out += has1 ? B64_ALPHABET[(triple >> 6) & 0x3f]! : "=";
    out += has2 ? B64_ALPHABET[triple & 0x3f]! : "=";
  }
  return `data:image/svg+xml;base64,${out}`;
}

export function officialManifest(opts: {
  slug: string;
  name: string;
  description: string;
  icon?: string;
  version?: string;
  kind?: "type" | "utility" | "domain" | "hybrid" | "compat";
  layer?: "core" | "foundation" | "domain" | "pack" | "compat";
  trustTier?: "official_core" | "official_isolated" | "third_party_worker";
  pluginId?: string;
  deps?: Array<Record<string, unknown>>;
  hostCaps?: string[];
  domains?: Array<{ domain_id: string; title: string; description: string }>;
  postgresSchema?: string;
  migrationsDir?: string;
  extensionPoints?: Array<Record<string, unknown>>;
  types?: Array<Record<string, unknown>>;
  utilities?: Array<Record<string, unknown>>;
  aimdBlocks?: Array<Record<string, unknown>>;
  extensions?: Array<Record<string, unknown>>;
  menus?: Array<Record<string, unknown>>;
  webRoutes?: Array<Record<string, unknown>>;
  jobs?: Array<Record<string, unknown>>;
  agentSkills?: ReadonlyArray<AgentSkillContribution | Record<string, unknown>>;
  hasCommands?: boolean;
  executionMode?: "in_process_pure" | "quickjs_sandbox" | "bun_worker" | "container_worker";
}): Record<string, unknown> {
  const pluginId = opts.pluginId ?? `airalogy.${opts.slug}`;
  const contributes: Record<string, unknown> = {};
  if (opts.types && opts.types.length > 0) contributes.types = opts.types;
  if (opts.utilities && opts.utilities.length > 0) contributes.utilities = opts.utilities;
  if (opts.aimdBlocks && opts.aimdBlocks.length > 0) contributes.aimd_blocks = opts.aimdBlocks;
  if (opts.extensions && opts.extensions.length > 0) contributes.extensions = opts.extensions;
  if (opts.webRoutes && opts.webRoutes.length > 0) {
    contributes.routes = { web_routes: opts.webRoutes };
  }
  if (opts.menus && opts.menus.length > 0) contributes.menus = opts.menus;
  if (opts.hasCommands) contributes.commands = ["commands.json"];
  if (opts.jobs && opts.jobs.length > 0) contributes.jobs = opts.jobs;
  if (opts.agentSkills && opts.agentSkills.length > 0) contributes.agent_skills = opts.agentSkills;

  const manifest: Record<string, unknown> = {
    manifest_version: 1,
    id: pluginId,
    version: opts.version ?? "1.0.0",
    name: opts.name,
    description: opts.description,
    ...(opts.icon ? { icon: opts.icon } : {}),
    kind: opts.kind ?? (opts.postgresSchema || opts.hasCommands ? "hybrid" : "type"),
    layer: opts.layer ?? "domain",
    trust_tier: opts.trustTier ?? "official_isolated",
    engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
    dependencies: {
      plugins: opts.deps ?? [pluginDep("airalogy.core")],
      ts_runtime: {
        execution_mode:
          opts.executionMode ??
          (opts.trustTier === "third_party_worker" ? "bun_worker" : "in_process_pure"),
      },
    },
    permissions: {
      host_adapter: opts.hostCaps ?? [],
      ...(opts.domains && opts.domains.length > 0 ? { contributed_domains: opts.domains } : {}),
    },
    contributes,
  };

  if (opts.postgresSchema) {
    manifest.storage = {
      postgres_schema: opts.postgresSchema,
      migrations_dir: opts.migrationsDir ?? "migrations",
      isolation: "schema_strict",
    };
  }
  if (opts.extensionPoints && opts.extensionPoints.length > 0) {
    manifest.extension_points = opts.extensionPoints;
  }
  return manifest;
}

export async function checkProject(
  ctx: OperationContext,
  projectId: string,
): Promise<Record<string, unknown>> {
  const proj = await ctx.host.coreRead.getProject(projectId);
  if (!proj) {
    throw new OperationError("project_not_found", `Project '${projectId}' not found.`, {
      statusCode: 404,
    });
  }
  return proj;
}

export function requireNonEmptyString(
  args: Record<string, unknown>,
  key: string,
  label?: string,
): string {
  const val = args[key];
  if (typeof val !== "string" || !val.trim()) {
    throw new OperationError("invalid_input", `${label ?? key} must be a non-empty string.`, {
      statusCode: 422,
    });
  }
  return val.trim();
}

export { utcNowIso };
