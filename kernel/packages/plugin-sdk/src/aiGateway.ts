/**
 * Unified AI Gateway Extension Contract & Plug-and-Play Runtime Resolver (`ADR-007` + `ADR-008`).
 *
 * Pure zero-I/O, vendor-neutral contract shared across:
 * - `airalogy.ai-gateway` (Unified AI Gateway control plane)
 * - Gateway provider plugins (`airalogy.magpie`, `airalogy.new-api`, or third-party gateway plugins)
 * - AI consumer runtimes (`airalogy.llm` multimodal reports & `airalogy.agents` Co-Pilot / remote-jobs)
 *
 * Contains ZERO `node:*` imports and ZERO hardcoded vendor names so enabling, disabling, or configuring
 * any gateway plugin immediately updates AI resolution platform-wide without per-project manual binding.
 */

import { objSchema, strSchema } from "./builders.js";
import type { ExtensionEntry, ExtensionRegistryAPI } from "./types.js";

export const AI_GATEWAY_BACKENDS_POINT = "airalogy.ai-gateway/backends";
export const DEEPSEEK_OFFICIAL_BASE_URL = "https://api.deepseek.com/v1";
export const DEEPSEEK_OFFICIAL_ANTHROPIC_URL = "https://api.deepseek.com/anthropic";
export const DEEPSEEK_DEFAULT_MODEL = "deepseek-flash";
export const DEEPSEEK_OFFICIAL_MODELS = ["deepseek-flash", "deepseek-v4-pro"] as const;

export function isDeepSeekOfficialBaseUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return false;
  const m = /^https?:\/\/([^/?#:]+)/i.exec(trimmed);
  if (!m?.[1]) return false;
  const host = m[1].toLowerCase();
  return host === "api.deepseek.com" || host.endsWith(".deepseek.com");
}

export type AiGatewayBackendCategory = "vendor_api" | "gateway_sidecar" | "custom";

export interface AiGatewayModelDescriptor {
  readonly id: string;
  readonly label?: string;
  readonly badge?: string;
  readonly context_window?: string;
  readonly vision?: boolean;
  readonly reasoning?: boolean;
}

export interface AiGatewayProtocolEndpoints {
  readonly openai?: string;
  readonly anthropic?: string;
  readonly responses?: string;
}

const researchActions = ["web", "search", "fetch", "ocr", "document", "asr", "tts"] as const;
export interface ResearchTools {
  operation: string;
  agent_operation?: string;
  rates: Record<(typeof researchActions)[number], string>;
}

export const AI_GATEWAY_BACKEND_EXT_SCHEMA: Record<string, unknown> = objSchema(
  {
    backend_id: {
      type: "string",
      pattern: "^[a-z][a-z0-9-]{1,63}$",
    },
    title: { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" },
    description: strSchema(500, 0),
    category: { type: "string", enum: ["vendor_api", "gateway_sidecar", "custom"] },
    icon: strSchema(65536, 0),
    docs_url: strSchema(512, 0),
    route_hash: { type: "string", minLength: 2, maxLength: 120, pattern: "^#" },
    status_operation: {
      type: "string",
      minLength: 3,
      maxLength: 160,
      pattern: "^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$",
    },
    models_operation: {
      type: "string",
      minLength: 3,
      maxLength: 160,
      pattern: "^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$",
    },
    // Trusted vendor providers may opt in to personal-key storage and reuse.
    account_key_prefix: { type: "string", minLength: 2, maxLength: 32, pattern: "^[A-Za-z0-9_-]+$" },
    // The browser invokes speech directly. Attached files and sources stay in the agent turn.
    research_tools: objSchema({
      agent_operation: {
        type: "string", maxLength: 160, pattern: "^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$",
      },
      operation: {
        type: "string", maxLength: 160, pattern: "^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$",
      },
      rates: objSchema(Object.fromEntries(
        researchActions.map((name) => [name, strSchema(140, 1)]),
      ), [...researchActions]),
    }, ["operation", "rates"]),
    quick_connect_operation: {
      type: "string",
      minLength: 3,
      maxLength: 160,
      pattern: "^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$",
    },
    secret_prefix: {
      type: "string",
      pattern: "^[A-Z][A-Z0-9_]{1,31}$",
    },
    fixed_base_url: strSchema(512, 0),
    default_model: strSchema(160, 0),
    protocol_endpoints: objSchema(
      {
        openai: strSchema(512, 0),
        anthropic: strSchema(512, 0),
        responses: strSchema(512, 0),
      },
      [],
    ),
    catalog_models: {
      type: "array",
      maxItems: 64,
      items: objSchema(
        {
          id: { type: "string", minLength: 1, maxLength: 160, pattern: "\\S" },
          label: strSchema(120, 0),
          badge: strSchema(40, 0),
          context_window: strSchema(32, 0),
          vision: { type: "boolean" },
          reasoning: { type: "boolean" },
        },
        ["id"],
      ),
    },
    env_url_var: {
      type: "string",
      pattern: "^[A-Z][A-Z0-9_]{2,63}$",
    },
    env_url_append_v1: { type: "boolean" },
    env_key_vars: {
      type: "array",
      maxItems: 8,
      items: { type: "string", pattern: "^[A-Z][A-Z0-9_]{2,63}$" },
    },
    env_model_var: {
      type: "string",
      pattern: "^[A-Z][A-Z0-9_]{2,63}$",
    },
    allow_empty_key: { type: "boolean" },
    priority: { type: "integer", minimum: 0, maximum: 1000 },
  },
  ["backend_id", "title", "secret_prefix"],
);

export interface AiGatewayBackendSpec {
  readonly plugin_id: string;
  readonly backend_id: string;
  readonly title: string;
  readonly description: string;
  readonly category: AiGatewayBackendCategory;
  readonly icon: string | null;
  readonly docs_url: string | null;
  readonly route_hash: string | null;
  readonly status_operation: string | null;
  readonly models_operation: string | null;
  readonly quick_connect_operation: string | null;
  readonly research_tools?: ResearchTools | null;
  readonly secret_prefix: string;
  readonly fixed_base_url: string | null;
  readonly default_model: string | null;
  readonly protocol_endpoints: AiGatewayProtocolEndpoints | null;
  readonly catalog_models: ReadonlyArray<AiGatewayModelDescriptor>;
  readonly env_url_var: string | null;
  readonly env_url_append_v1: boolean;
  readonly env_key_vars: ReadonlyArray<string>;
  readonly env_model_var: string | null;
  readonly allow_empty_key: boolean;
  readonly priority: number;
}

export interface ResolvedAiBackendCandidate {
  readonly backendId: string;
  readonly title: string;
  readonly description: string;
  readonly category: AiGatewayBackendCategory;
  readonly icon: string | null;
  readonly docsUrl: string | null;
  readonly pluginId: string | null;
  readonly routeHash: string | null;
  readonly statusOperation: string | null;
  readonly modelsOperation: string | null;
  readonly quickConnectOperation: string | null;
  readonly researchTools?: ResearchTools | null;
  readonly protocolEndpoints: AiGatewayProtocolEndpoints | null;
  readonly catalogModels: ReadonlyArray<AiGatewayModelDescriptor>;
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly ready: boolean;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly apiKeyMasked: string;
  readonly defaultModel: string;
  readonly source: "org_secrets" | "environment" | "local_detected" | "unconfigured";
  readonly priority: number;
}

export interface DiscoveredAiBackendRuntime {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly defaultModel?: string;
  readonly version?: string | null;
}

export interface DiscoveredAiBackendProvider {
  get(): DiscoveredAiBackendRuntime | null;
  refresh?(): Promise<void>;
}

const discoveredBackendProviders = new Map<string, DiscoveredAiBackendProvider>();

export function registerDiscoveredAiBackendProvider(
  backendId: string,
  provider: DiscoveredAiBackendProvider,
): void {
  const key = backendId.trim();
  if (!key) return;
  discoveredBackendProviders.set(key, provider);
}

export function unregisterDiscoveredAiBackendProvider(backendId: string): void {
  discoveredBackendProviders.delete(backendId.trim());
}

export async function refreshDiscoveredAiBackends(
  extensions?: ReadonlyArray<ExtensionEntry> | ExtensionRegistryAPI | null,
): Promise<void> {
  if (extensions && "allowHostDefaults" in extensions && extensions.allowHostDefaults === false) return;
  const tasks: Array<Promise<void>> = [];
  // Discovery callbacks are process-wide. Only probe backends contributed by this host.
  for (const entry of extractBackendEntries(extensions)) {
    const spec = parseAiGatewayBackendExtension(entry);
    const provider = spec && discoveredBackendProviders.get(spec.backend_id);
    if (typeof provider?.refresh === "function") {
      tasks.push(
        provider.refresh().catch(() => {
          // Discovery refresh is best-effort and fail-open for availability probing
        }),
      );
    }
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

export function isKeylessGatewayToken(raw: string): boolean {
  const s = (raw ?? "").trim();
  return s === "sk-local-no-auth" || s === "sk-gateway-local";
}

export interface ResolvedAiGatewayRuntime {
  readonly ready: boolean;
  readonly backendId: string;
  readonly backendTitle: string;
  readonly activePolicy: string;
  readonly source:
    | "override"
    | "project_secrets"
    | "direct"
    | "gateway_plugin"
    | "unconfigured";
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly apiKeyMasked: string;
  readonly model: string;
  readonly globalDefaultModel: string;
  readonly candidates: ReadonlyArray<ResolvedAiBackendCandidate>;
}

export function maskGatewayApiKey(raw: string): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  if (isKeylessGatewayToken(s)) return "local (no-auth)";
  if (s.length <= 10) return "••••••••";
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

export function normalizeOpenAiCompatibleBaseUrl(rawUrl: string, appendV1 = false): string {
  const trimmed = (rawUrl ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (appendV1 && /^https?:\/\/[^/?#]+$/i.test(trimmed)) {
    return `${trimmed}/v1`;
  }
  return trimmed;
}

export function parseAiGatewayBackendExtension(ext: ExtensionEntry): AiGatewayBackendSpec | null {
  const d = ext.data ?? {};
  const backendId = typeof d.backend_id === "string" ? d.backend_id.trim() : "";
  const title = typeof d.title === "string" ? d.title.trim() : "";
  const secretPrefix = typeof d.secret_prefix === "string" ? d.secret_prefix.trim() : "";
  if (!backendId || !title || !secretPrefix) return null;

  const envKeyVars = Array.isArray(d.env_key_vars)
    ? d.env_key_vars.map((v) => String(v).trim()).filter(Boolean)
    : [];

  const rawCategory = typeof d.category === "string" ? d.category.trim() : "";
  const category: AiGatewayBackendCategory =
    rawCategory === "vendor_api" || rawCategory === "custom" ? rawCategory : "gateway_sidecar";

  let protocolEndpoints: AiGatewayProtocolEndpoints | null = null;
  if (d.protocol_endpoints && typeof d.protocol_endpoints === "object") {
    const pe = d.protocol_endpoints as Record<string, unknown>;
    const openai = typeof pe.openai === "string" && pe.openai.trim() ? pe.openai.trim() : undefined;
    const anthropic =
      typeof pe.anthropic === "string" && pe.anthropic.trim() ? pe.anthropic.trim() : undefined;
    const responses =
      typeof pe.responses === "string" && pe.responses.trim() ? pe.responses.trim() : undefined;
    if (openai || anthropic || responses) {
      protocolEndpoints = {
        ...(openai ? { openai } : {}),
        ...(anthropic ? { anthropic } : {}),
        ...(responses ? { responses } : {}),
      };
    }
  }

  const catalogModels: AiGatewayModelDescriptor[] = [];
  if (Array.isArray(d.catalog_models)) {
    for (const item of d.catalog_models) {
      if (!item || typeof item !== "object") continue;
      const m = item as Record<string, unknown>;
      const id = typeof m.id === "string" ? m.id.trim() : "";
      if (!id) continue;
      catalogModels.push({
        id,
        ...(typeof m.label === "string" && m.label.trim() ? { label: m.label.trim() } : {}),
        ...(typeof m.badge === "string" && m.badge.trim() ? { badge: m.badge.trim() } : {}),
        ...(typeof m.context_window === "string" && m.context_window.trim()
          ? { context_window: m.context_window.trim() }
          : {}),
        ...(typeof m.vision === "boolean" ? { vision: m.vision } : {}),
        ...(typeof m.reasoning === "boolean" ? { reasoning: m.reasoning } : {}),
      });
    }
  }

  return {
    plugin_id: ext.plugin_id,
    backend_id: backendId,
    title,
    description: typeof d.description === "string" ? d.description.trim() : "",
    category,
    icon: typeof d.icon === "string" && d.icon.trim() ? d.icon.trim() : null,
    docs_url: typeof d.docs_url === "string" && d.docs_url.trim() ? d.docs_url.trim() : null,
    route_hash: typeof d.route_hash === "string" && d.route_hash.trim() ? d.route_hash.trim() : null,
    status_operation:
      typeof d.status_operation === "string" && d.status_operation.trim()
        ? d.status_operation.trim()
        : null,
    models_operation:
      typeof d.models_operation === "string" && d.models_operation.trim()
        ? d.models_operation.trim()
        : null,
    research_tools: (d.research_tools as ResearchTools | undefined) ?? null,
    quick_connect_operation:
      typeof d.quick_connect_operation === "string" && d.quick_connect_operation.trim()
        ? d.quick_connect_operation.trim()
        : null,
    secret_prefix: secretPrefix,
    fixed_base_url:
      typeof d.fixed_base_url === "string" && d.fixed_base_url.trim()
        ? d.fixed_base_url.trim()
        : null,
    default_model:
      typeof d.default_model === "string" && d.default_model.trim() ? d.default_model.trim() : null,
    protocol_endpoints: protocolEndpoints,
    catalog_models: catalogModels,
    env_url_var:
      typeof d.env_url_var === "string" && d.env_url_var.trim() ? d.env_url_var.trim() : null,
    env_url_append_v1: d.env_url_append_v1 !== false,
    env_key_vars: envKeyVars,
    env_model_var:
      typeof d.env_model_var === "string" && d.env_model_var.trim() ? d.env_model_var.trim() : null,
    allow_empty_key: Boolean(d.allow_empty_key ?? false),
    priority: typeof d.priority === "number" && Number.isFinite(d.priority) ? d.priority : 100,
  };
}

function readDefaultEnv(): Record<string, string | undefined> {
  const proc = (
    globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }
  ).process;
  return proc?.env ?? {};
}

function extractBackendEntries(
  extensions?: ReadonlyArray<ExtensionEntry> | ExtensionRegistryAPI | null,
): ReadonlyArray<ExtensionEntry> {
  if (!extensions) return [];
  if (Array.isArray(extensions)) {
    return extensions.filter((e) => e.point === AI_GATEWAY_BACKENDS_POINT);
  }
  try {
    return (extensions as ExtensionRegistryAPI).list(AI_GATEWAY_BACKENDS_POINT);
  } catch {
    return [];
  }
}

export function resolveAiGatewayRuntime(params: {
  secrets?: Record<string, string> | null;
  extensions?: ReadonlyArray<ExtensionEntry> | ExtensionRegistryAPI | null;
  env?: Record<string, string | undefined>;
  overrideBaseUrl?: string;
  overrideApiKey?: string;
  overrideModel?: string;
  projectDefaultModel?: string;
  fallbackModel?: string;
}): ResolvedAiGatewayRuntime {
  const secrets = params.secrets ?? {};
  const registry = params.extensions;
  const isolated = registry && "allowHostDefaults" in registry && registry.allowHostDefaults === false;
  const env = params.env ?? (isolated ? {} : readDefaultEnv());
  const envStr = (k: string | null | undefined): string =>
    k && typeof env[k] === "string" ? String(env[k]).trim() : "";
  const secretStr = (k: string): string =>
    typeof secrets[k] === "string" ? String(secrets[k]).trim() : "";

  const overrideBase = normalizeOpenAiCompatibleBaseUrl(params.overrideBaseUrl ?? "", false);
  const overrideKey = (params.overrideApiKey ?? "").trim();
  const overrideModel =
    (params.overrideModel ?? "").trim() || (params.projectDefaultModel ?? "").trim();

  const globalDefaultModel =
    secretStr("AI_GATEWAY_DEFAULT_MODEL") || envStr("AIRALOGY_AI_GATEWAY_MODEL");
  const activePolicy =
    secretStr("AI_GATEWAY_ACTIVE_BACKEND") || envStr("AIRALOGY_AI_GATEWAY_BACKEND") || "auto";

  // Build discovered candidate backends: built-in generic Custom Direct API + enabled provider plugins
  const candidates: ResolvedAiBackendCandidate[] = [];

  const directSecretUrl = normalizeOpenAiCompatibleBaseUrl(secretStr("DIRECT_LLM_BASE_URL"), false);
  const directEnvUrl = normalizeOpenAiCompatibleBaseUrl(envStr("AIRALOGY_LLM_BASE_URL"), false);
  const directBaseUrl = directSecretUrl || directEnvUrl;
  const directKey = secretStr("DIRECT_LLM_API_KEY") || envStr("AIRALOGY_LLM_API_KEY");
  const directModel = secretStr("DIRECT_LLM_MODEL") || envStr("AIRALOGY_LLM_MODEL");
  candidates.push({
    backendId: "direct",
    title: "Custom OpenAI-Compatible API",
    description:
      "Connect any custom OpenAI-compatible endpoint (OpenAI, Qwen, SiliconFlow, Ollama, or vLLM) directly.",
    category: "custom",
    icon: null,
    docsUrl: null,
    pluginId: "airalogy.ai-gateway",
    routeHash: "#ai-gateway",
    statusOperation: null,
    modelsOperation: null,
    quickConnectOperation: null,
    protocolEndpoints: directBaseUrl ? { openai: directBaseUrl } : null,
    catalogModels: [],
    enabled: true,
    configured: Boolean(directBaseUrl),
    ready: Boolean(directBaseUrl && directKey),
    baseUrl: directBaseUrl,
    apiKey: directKey,
    apiKeyMasked: maskGatewayApiKey(directKey),
    defaultModel: directModel,
    source: directSecretUrl ? "org_secrets" : directEnvUrl ? "environment" : "unconfigured",
    priority: 10,
  });

  const specs = extractBackendEntries(params.extensions)
    .map(parseAiGatewayBackendExtension)
    .filter((s): s is AiGatewayBackendSpec => s !== null);

  for (const spec of specs) {
    const pfx = spec.secret_prefix;
    const enabledFlag = secretStr(`${pfx}_ENABLED`).toLowerCase();
    const isEnabled = enabledFlag !== "false" && enabledFlag !== "0";

    const secKey = secretStr(`${pfx}_API_KEY`);
    let envKey = "";
    for (const kv of spec.env_key_vars) {
      const candidateKey = envStr(kv);
      if (candidateKey) {
        envKey = candidateKey;
        break;
      }
    }

    const secUrl = normalizeOpenAiCompatibleBaseUrl(
      secretStr(`${pfx}_BASE_URL`),
      spec.env_url_append_v1,
    );
    const eUrl = normalizeOpenAiCompatibleBaseUrl(
      envStr(spec.env_url_var),
      spec.env_url_append_v1,
    );
    const discovered =
      !isolated && !secUrl && !eUrl && !spec.fixed_base_url && params.env === undefined
        ? (discoveredBackendProviders.get(spec.backend_id)?.get() ?? null)
        : null;
    const discUrl = discovered?.baseUrl
      ? normalizeOpenAiCompatibleBaseUrl(discovered.baseUrl, spec.env_url_append_v1)
      : "";
    const fixedUrl = spec.fixed_base_url
      ? normalizeOpenAiCompatibleBaseUrl(spec.fixed_base_url, false)
      : "";

    let apiKey = secKey || envKey;
    if (!apiKey && discUrl && discovered?.apiKey?.trim()) {
      apiKey = discovered.apiKey.trim();
    }

    const baseUrl = secUrl || eUrl || discUrl || fixedUrl;
    if (!apiKey && spec.allow_empty_key && baseUrl) {
      apiKey = "sk-gateway-local";
    }

    const defaultModel =
      secretStr(`${pfx}_DEFAULT_MODEL`) ||
      envStr(spec.env_model_var) ||
      (discUrl ? (discovered?.defaultModel ?? "").trim() : "") ||
      (spec.default_model ?? "");

    const configured = spec.fixed_base_url ? Boolean(apiKey) : Boolean(baseUrl);
    const ready = isEnabled && Boolean(baseUrl && apiKey);
    const source: ResolvedAiBackendCandidate["source"] = spec.fixed_base_url
      ? secKey
        ? "org_secrets"
        : envKey
          ? "environment"
          : "unconfigured"
      : secUrl
        ? "org_secrets"
        : eUrl
          ? "environment"
          : discUrl
            ? "local_detected"
            : "unconfigured";

    candidates.push({
      backendId: spec.backend_id,
      title: spec.title,
      description: spec.description,
      category: spec.category,
      icon: spec.icon,
      docsUrl: spec.docs_url,
      pluginId: spec.plugin_id,
      routeHash: spec.route_hash,
      statusOperation: spec.status_operation,
      modelsOperation: spec.models_operation,
      quickConnectOperation: spec.quick_connect_operation,
      researchTools: ready && secKey && secretStr(`${pfx}_RESEARCH_ENABLED`) !== "false"
        ? spec.research_tools : null,
      protocolEndpoints: spec.protocol_endpoints,
      catalogModels: spec.catalog_models,
      enabled: isEnabled,
      configured,
      ready,
      baseUrl: configured ? baseUrl : fixedUrl,
      apiKey,
      apiKeyMasked: maskGatewayApiKey(apiKey),
      defaultModel,
      source,
      priority: spec.priority,
    });
  }

  candidates.sort((a, b) => a.priority - b.priority || a.backendId.localeCompare(b.backendId));

  // 1. Explicit per-invocation override
  if (overrideBase && overrideKey) {
    return {
      ready: true,
      backendId: "override",
      backendTitle: "Call Override",
      activePolicy,
      source: "override",
      baseUrl: overrideBase,
      apiKey: overrideKey,
      apiKeyMasked: maskGatewayApiKey(overrideKey),
      model:
        overrideModel ||
        globalDefaultModel ||
        secretStr("LLM_MODEL") ||
        envStr("AIRALOGY_LLM_MODEL") ||
        (params.fallbackModel ?? ""),
      globalDefaultModel,
      candidates,
    };
  }

  // 2. Explicit project-level secret override (`secrets.set` on a specific project)
  const projBase = normalizeOpenAiCompatibleBaseUrl(secretStr("LLM_BASE_URL"), false);
  const projKey = secretStr("LLM_API_KEY");
  const projModel = secretStr("LLM_MODEL");
  if (projBase && projKey) {
    return {
      ready: true,
      backendId: "project",
      backendTitle: "Project Secret",
      activePolicy,
      source: "project_secrets",
      baseUrl: overrideBase || projBase,
      apiKey: overrideKey || projKey,
      apiKeyMasked: maskGatewayApiKey(overrideKey || projKey),
      model: overrideModel || projModel || globalDefaultModel || (params.fallbackModel ?? ""),
      globalDefaultModel,
      candidates,
    };
  }

  // 3. Unified AI Gateway resolution (`auto` or pinned `backendId`)
  let selected: ResolvedAiBackendCandidate | undefined;
  if (activePolicy === "auto") {
    selected = candidates.find((c) => c.ready);
  } else {
    const pinned = candidates.find((c) => c.backendId === activePolicy);
    if (pinned && pinned.ready) {
      selected = pinned;
    }
  }

  if (selected) {
    const effectiveBase = overrideBase || selected.baseUrl;
    const effectiveKey = overrideKey || selected.apiKey;
    return {
      ready: true,
      backendId: selected.backendId,
      backendTitle: selected.title,
      activePolicy,
      source: selected.backendId === "direct" ? "direct" : "gateway_plugin",
      baseUrl: effectiveBase,
      apiKey: effectiveKey,
      apiKeyMasked: maskGatewayApiKey(effectiveKey),
      model:
        overrideModel ||
        globalDefaultModel ||
        selected.defaultModel ||
        envStr("AIRALOGY_LLM_MODEL") ||
        (params.fallbackModel ?? ""),
      globalDefaultModel,
      candidates,
    };
  }

  return {
    ready: false,
    backendId: activePolicy === "auto" ? "unconfigured" : activePolicy,
    backendTitle:
      activePolicy === "auto"
        ? "Unconfigured"
        : (candidates.find((c) => c.backendId === activePolicy)?.title ?? activePolicy),
    activePolicy,
    source: "unconfigured",
    baseUrl: overrideBase,
    apiKey: overrideKey,
    apiKeyMasked: maskGatewayApiKey(overrideKey),
    model:
      overrideModel ||
      globalDefaultModel ||
      envStr("AIRALOGY_LLM_MODEL") ||
      (params.fallbackModel ?? ""),
    globalDefaultModel,
    candidates,
  };
}
