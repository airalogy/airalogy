/**
 * Official L1 `airalogy.ai-gateway` Unified AI Gateway Foundation Plugin (`ADR-007` + `ADR-008`).
 *
 * Central, vendor-neutral AI routing hub for Airalogy Platform 2.1:
 * - Owns the `airalogy.ai-gateway/backends` extension point so gateway plugins (`airalogy.magpie`,
 *   `airalogy.new-api`, or third-party gateways) register themselves dynamically with ZERO core or
 *   cross-plugin coupling.
 * - Provides a built-in Direct OpenAI-Compatible API connector (`direct`) so labs can connect
 *   directly to OpenAI, DeepSeek, Qwen, SiliconFlow, OpenRouter, Ollama, or vLLM without deploying
 *   any external sidecar.
 * - Eliminates per-project manual "绑定项目并同步" ceremonies: once Direct API, Magpie, or New API
 *   is configured, `airalogy.llm` and `airalogy.agents` resolve and call the active gateway directly.
 */

import {
  AI_GATEWAY_BACKEND_EXT_SCHEMA,
  AI_GATEWAY_BACKENDS_POINT,
  commandsManifest,
  definePlugin,
  extensionPoint,
  isKeylessGatewayToken,
  newUlidId,
  normalizeOpenAiCompatibleBaseUrl,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  refreshDiscoveredAiBackends,
  resolveAiGatewayRuntime,
  strSchema,
  utcNowIso,
  type OperationContext,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";
import { AI_GATEWAY_ICON } from "./icon.js";

const PLUGIN_ID = "airalogy.ai-gateway";
const RESOURCE_DOMAIN = `plugin:${PLUGIN_ID}`;
const PLUGIN_SCHEMA = "plugin_ai_gateway";

function nonBlankStr(maxLength = 160, minLength = 1): Record<string, unknown> {
  return { type: "string", minLength, maxLength, pattern: "\\S" };
}

function buildChildRequestKey(baseKey: string | null, suffix: string): string {
  const prefix = (baseKey ?? newUlidId("rk")).slice(0, 96);
  return `${prefix}:${suffix}`.slice(0, 128);
}

function validateHttpUrl(raw: string, fieldName: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OperationError("invalid_input", `Invalid ${fieldName} URL '${trimmed}'.`, {
      statusCode: 422,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new OperationError(
      "invalid_input",
      `${fieldName} must use http:// or https:// protocol.`,
      { statusCode: 422 },
    );
  }
  return normalizeOpenAiCompatibleBaseUrl(trimmed, true);
}

export const AI_GATEWAY_SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_unified_ai_gateway",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "${PLUGIN_SCHEMA}"`,
      `CREATE TABLE IF NOT EXISTS "${PLUGIN_SCHEMA}"."routing_configs" (
    org_id VARCHAR(128) PRIMARY KEY,
    active_backend VARCHAR(64) NOT NULL DEFAULT 'auto',
    default_model VARCHAR(160) NOT NULL DEFAULT '',
    direct_base_url VARCHAR(512) NOT NULL DEFAULT '',
    direct_model VARCHAR(160) NOT NULL DEFAULT '',
    updated_by VARCHAR(160) NOT NULL,
    updated_at VARCHAR(64) NOT NULL
)`,
    ],
  },
];

async function requireOrgAdmin(ctx: OperationContext): Promise<void> {
  const role = await ctx.host.coreRead.getRole(ctx.orgId, ctx.actorId);
  if (role !== "admin") {
    throw new OperationError(
      "insufficient_scope",
      "Organization administrator role is required for AI Gateway management.",
      { statusCode: 403 },
    );
  }
}

async function resolveSecretsSafe(
  ctx: OperationContext,
  projectId?: string | null,
): Promise<Record<string, string>> {
  if (!ctx.host.projectSecrets) return {};
  try {
    return await ctx.host.projectSecrets.resolve(ctx.orgId, projectId ?? null);
  } catch {
    return {};
  }
}

async function setOrDeleteOrgSecret(
  ctx: OperationContext,
  suffix: string,
  secretKey: string,
  value: string,
): Promise<void> {
  const trimmed = value.trim();
  if (trimmed) {
    await ctx.host.plugins.execute("secrets.set_org", {
      request_key: buildChildRequestKey(ctx.requestKey, suffix),
      secret_key: secretKey,
      value: trimmed,
    });
  } else {
    await ctx.host.plugins.execute("secrets.delete_org", {
      request_key: buildChildRequestKey(ctx.requestKey, suffix),
      secret_key: secretKey,
    });
  }
}

async function probeOpenAiModels(params: {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}): Promise<{ reachable: boolean; models: string[]; error: string | null }> {
  const base = params.baseUrl.replace(/\/+$/, "");
  if (!base) return { reachable: false, models: [], error: null };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), params.timeoutMs ?? 2500);
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "Airalogy-AI-Gateway/2.1",
    };
    if (params.apiKey && !isKeylessGatewayToken(params.apiKey)) {
      headers.Authorization = `Bearer ${params.apiKey}`;
    }
    const resp = await fetch(`${base}/models`, {
      method: "GET",
      headers,
      signal: ac.signal,
    });
    if (resp.status >= 400) {
      return {
        reachable: false,
        models: [],
        error: `HTTP ${resp.status}`,
      };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      data?: Array<{ id?: unknown }>;
    };
    const models = Array.isArray(body.data)
      ? body.data.map((m) => String(m.id ?? "").trim()).filter(Boolean)
      : [];
    return { reachable: true, models, error: null };
  } catch (err) {
    return {
      reachable: false,
      models: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function extractModelIdsFromPluginStatus(statusPayload: Record<string, unknown>): string[] {
  const out: string[] = [];
  const groups = statusPayload.routing_groups;
  if (Array.isArray(groups)) {
    for (const g of groups) {
      if (g && typeof g === "object" && !(g as Record<string, unknown>).disabled) {
        const ref = String((g as Record<string, unknown>).ref ?? "").trim();
        if (ref) out.push(ref);
      }
    }
  }
  const models = statusPayload.models;
  if (Array.isArray(models)) {
    for (const m of models) {
      if (typeof m === "string" && m.trim()) {
        out.push(m.trim());
      } else if (m && typeof m === "object") {
        const id = String((m as Record<string, unknown>).id ?? "").trim();
        if (id) out.push(id);
      }
    }
  }
  return [...new Set(out)];
}

async function handleOverview(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId =
    typeof args.project_id === "string" && args.project_id.trim() ? args.project_id.trim() : null;
  if (projectId) {
    const proj = await ctx.host.coreRead.getProject(projectId);
    if (!proj || proj.org_id !== ctx.orgId) {
      throw new OperationError(
        "insufficient_scope",
        `Project '${projectId}' is unavailable in organization '${ctx.orgId}'.`,
        { statusCode: 403 },
      );
    }
  }

  const [coreRole, secrets] = await Promise.all([
    ctx.host.coreRead.getRole(ctx.orgId, ctx.actorId),
    resolveSecretsSafe(ctx, projectId),
    refreshDiscoveredAiBackends(ctx.host.extensions),
  ]);
  const callerIsAdmin = coreRole === "admin";

  const resolved = resolveAiGatewayRuntime({
    secrets,
    extensions: ctx.host.extensions,
  });

  const allModels = new Set<string>();
  const enrichedBackends = await Promise.all(
    resolved.candidates.map(async (c) => {
      let reachable: boolean | null = null;
      let version: string | null = null;
      let discoveredModels: string[] = c.catalogModels.map((m) => m.id);
      let statusError: string | null = null;
      let keysCount: number | null = null;
      let balanceSummary: string | null = null;

      if (c.backendId === "direct") {
        if (c.ready) {
          const probe = await probeOpenAiModels({
            baseUrl: c.baseUrl,
            apiKey: c.apiKey,
            timeoutMs: 2200,
          });
          reachable = probe.reachable;
          discoveredModels = probe.models;
          statusError = probe.error;
        }
      } else if (c.statusOperation) {
        try {
          const statusRes = await ctx.host.plugins.query(c.statusOperation, {});
          const conn = (statusRes.connection as Record<string, unknown> | undefined) ?? {};
          if (typeof conn.reachable === "boolean") reachable = conn.reachable;
          const ver = conn.magpie_version ?? conn.version;
          if (typeof ver === "string" && ver) version = ver;
          if (typeof conn.error === "string" && conn.error) statusError = conn.error;
          const fromStatus = extractModelIdsFromPluginStatus(statusRes);
          if (fromStatus.length > 0) discoveredModels = fromStatus;
          if (Array.isArray(statusRes.keys)) keysCount = statusRes.keys.length;
          const bal = statusRes.balance as { summary?: unknown } | null | undefined;
          if (bal && typeof bal.summary === "string" && bal.summary.trim()) {
            balanceSummary = bal.summary.trim();
          }
        } catch {
          // Graceful degradation when caller token has narrow domain grants
        }
      }

      if (c.defaultModel && c.ready) allModels.add(c.defaultModel);
      if (c.ready) {
        for (const m of discoveredModels) allModels.add(m);
      }

      return {
        backend_id: c.backendId,
        title: c.title,
        description: c.description,
        category: c.category,
        icon: c.icon,
        docs_url: c.docsUrl,
        plugin_id: c.pluginId,
        route_hash: c.routeHash,
        quick_connect_operation: c.quickConnectOperation,
        protocol_endpoints: c.protocolEndpoints,
        catalog_models: c.catalogModels,
        enabled: c.enabled,
        configured: c.configured,
        ready: c.ready,
        reachable,
        version,
        is_effective: resolved.ready && resolved.backendId === c.backendId,
        base_url: c.baseUrl,
        api_key_configured: Boolean(c.apiKey),
        api_key_masked: c.apiKeyMasked,
        keyless: isKeylessGatewayToken(c.apiKey),
        default_model: c.defaultModel,
        source: c.source,
        keys_count: keysCount,
        balance_summary: balanceSummary,
        models: discoveredModels,
        error: statusError,
      };
    }),
  );

  if (resolved.model) allModels.add(resolved.model);

  return {
    caller_is_admin: callerIsAdmin,
    active_policy: resolved.activePolicy,
    global_default_model: resolved.globalDefaultModel,
    effective: {
      ready: resolved.ready,
      backend_id: resolved.backendId,
      backend_title: resolved.backendTitle,
      source: resolved.source,
      base_url: resolved.baseUrl,
      api_key_masked: resolved.apiKeyMasked,
      model: resolved.model,
    },
    backends: enrichedBackends,
    models: [...allModels],
  };
}

async function handleListModels(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const [secrets] = await Promise.all([
    resolveSecretsSafe(ctx, null),
    refreshDiscoveredAiBackends(ctx.host.extensions),
  ]);
  const resolved = resolveAiGatewayRuntime({
    secrets,
    extensions: ctx.host.extensions,
  });
  const requestedBackend =
    typeof args.backend_id === "string" && args.backend_id.trim()
      ? args.backend_id.trim()
      : resolved.backendId;
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";

  const candidate = resolved.candidates.find((c) => c.backendId === requestedBackend);
  if (!candidate || !candidate.configured) {
    return { configured: false, backend_id: requestedBackend, items: [] };
  }

  let items: Array<{ id: string; backend_id: string }> = [];
  if (candidate.backendId === "direct") {
    const probe = await probeOpenAiModels({
      baseUrl: candidate.baseUrl,
      apiKey: candidate.apiKey,
      timeoutMs: 4000,
    });
    items = probe.models.map((id) => ({ id, backend_id: "direct" }));
  } else if (candidate.modelsOperation) {
    const res = await ctx.host.plugins.query(candidate.modelsOperation, {
      ...(query ? { query } : {}),
    });
    const rawItems = Array.isArray(res.items) ? res.items : [];
    items = rawItems
      .map((entry) => {
        if (typeof entry === "string") return { id: entry, backend_id: candidate.backendId };
        if (entry && typeof entry === "object") {
          return {
            id: String((entry as Record<string, unknown>).id ?? "").trim(),
            backend_id: candidate.backendId,
          };
        }
        return { id: "", backend_id: candidate.backendId };
      })
      .filter((m) => Boolean(m.id));
  } else if (candidate.catalogModels.length > 0) {
    items = candidate.catalogModels.map((m) => ({ id: m.id, backend_id: candidate.backendId }));
  }

  if (candidate.defaultModel && !items.some((m) => m.id === candidate.defaultModel)) {
    items.unshift({ id: candidate.defaultModel, backend_id: candidate.backendId });
  }
  const filtered = query ? items.filter((m) => m.id.toLowerCase().includes(query)) : items;
  return {
    configured: true,
    backend_id: candidate.backendId,
    count: filtered.length,
    items: filtered,
  };
}

async function handleConfigure(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);

  const currentSecrets = await resolveSecretsSafe(ctx, null);
  const currentResolved = resolveAiGatewayRuntime({
    secrets: currentSecrets,
    extensions: ctx.host.extensions,
  });

  let activeBackend =
    typeof args.active_backend === "string" && args.active_backend.trim()
      ? args.active_backend.trim()
      : currentResolved.activePolicy || "auto";

  const knownBackendIds = new Set([
    "auto",
    ...currentResolved.candidates.map((c) => c.backendId),
  ]);
  if (!knownBackendIds.has(activeBackend)) {
    throw new OperationError(
      "invalid_input",
      `Unknown or disabled AI Gateway backend '${activeBackend}'. Available: ${[...knownBackendIds].join(", ")}.`,
      { statusCode: 422 },
    );
  }

  const defaultModel =
    args.default_model !== undefined
      ? String(args.default_model).trim()
      : currentResolved.globalDefaultModel;

  const clearDirect = Boolean(args.clear_direct ?? false);
  const existingDirect = currentResolved.candidates.find((c) => c.backendId === "direct");

  let directBaseUrl = existingDirect?.source === "org_secrets" ? existingDirect.baseUrl : "";
  let directModel = existingDirect?.source === "org_secrets" ? existingDirect.defaultModel : "";
  let directApiKey =
    existingDirect?.source === "org_secrets" ? (currentSecrets.DIRECT_LLM_API_KEY ?? "") : "";

  if (clearDirect) {
    directBaseUrl = "";
    directModel = "";
    directApiKey = "";
    if (activeBackend === "direct") activeBackend = "auto";
  } else {
    if (args.direct_base_url !== undefined) {
      const rawUrl = String(args.direct_base_url).trim();
      directBaseUrl = rawUrl ? validateHttpUrl(rawUrl, "direct_base_url") : "";
    }
    if (args.direct_model !== undefined) {
      directModel = String(args.direct_model).trim();
    }
    if (args.direct_keyless === true) {
      directApiKey = "sk-local-no-auth";
    } else if (typeof args.direct_api_key === "string" && args.direct_api_key.trim()) {
      directApiKey = args.direct_api_key.trim();
    } else if (args.direct_keyless === false && directApiKey === "sk-local-no-auth") {
      directApiKey = "";
    }
  }

  const now = utcNowIso();
  if (!ctx.dryRun) {
    await ctx.host.storage.executeSql(
      `INSERT INTO {{table:routing_configs}}
        (org_id, active_backend, default_model, direct_base_url, direct_model, updated_by, updated_at)
       VALUES
        (:org_id, :active_backend, :default_model, :direct_base_url, :direct_model, :updated_by, :updated_at)
       ON CONFLICT (org_id) DO UPDATE SET
        active_backend = EXCLUDED.active_backend,
        default_model = EXCLUDED.default_model,
        direct_base_url = EXCLUDED.direct_base_url,
        direct_model = EXCLUDED.direct_model,
        updated_by = EXCLUDED.updated_by,
        updated_at = EXCLUDED.updated_at`,
      {
        org_id: ctx.orgId,
        active_backend: activeBackend,
        default_model: defaultModel,
        direct_base_url: directBaseUrl,
        direct_model: directModel,
        updated_by: ctx.actorId,
        updated_at: now,
      },
    );

    await setOrDeleteOrgSecret(
      ctx,
      "agw_active",
      "AI_GATEWAY_ACTIVE_BACKEND",
      activeBackend === "auto" ? "" : activeBackend,
    );
    await setOrDeleteOrgSecret(ctx, "agw_model", "AI_GATEWAY_DEFAULT_MODEL", defaultModel);
    await setOrDeleteOrgSecret(ctx, "dir_url", "DIRECT_LLM_BASE_URL", directBaseUrl);
    await setOrDeleteOrgSecret(ctx, "dir_model", "DIRECT_LLM_MODEL", directModel);
    if (clearDirect || !directBaseUrl) {
      await setOrDeleteOrgSecret(ctx, "dir_key", "DIRECT_LLM_API_KEY", "");
    } else if (directApiKey) {
      await setOrDeleteOrgSecret(ctx, "dir_key", "DIRECT_LLM_API_KEY", directApiKey);
    }
  }

  const refreshedSecrets = await resolveSecretsSafe(ctx, null);
  const nextResolved = resolveAiGatewayRuntime({
    secrets: refreshedSecrets,
    extensions: ctx.host.extensions,
  });

  return {
    org_id: ctx.orgId,
    active_policy: nextResolved.activePolicy,
    global_default_model: nextResolved.globalDefaultModel,
    effective: {
      ready: nextResolved.ready,
      backend_id: nextResolved.backendId,
      backend_title: nextResolved.backendTitle,
      base_url: nextResolved.baseUrl,
      api_key_masked: nextResolved.apiKeyMasked,
      model: nextResolved.model,
    },
    updated_at: now,
  };
}

async function handleTestConnection(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);
  const [secrets] = await Promise.all([
    resolveSecretsSafe(ctx, null),
    refreshDiscoveredAiBackends(ctx.host.extensions),
  ]);
  const resolved = resolveAiGatewayRuntime({
    secrets,
    extensions: ctx.host.extensions,
  });

  const targetBackendId =
    typeof args.backend_id === "string" && args.backend_id.trim()
      ? args.backend_id.trim()
      : resolved.backendId;

  const target =
    targetBackendId === resolved.backendId && resolved.ready
      ? {
          backendId: resolved.backendId,
          title: resolved.backendTitle,
          baseUrl: resolved.baseUrl,
          apiKey: resolved.apiKey,
          model: resolved.model,
        }
      : (() => {
          const c = resolved.candidates.find((x) => x.backendId === targetBackendId);
          return c && c.ready
            ? {
                backendId: c.backendId,
                title: c.title,
                baseUrl: c.baseUrl,
                apiKey: c.apiKey,
                model: resolved.globalDefaultModel || c.defaultModel,
              }
            : null;
        })();

  if (!target) {
    throw new OperationError(
      "gateway_not_configured",
      "No AI backend is configured yet. Paste a DeepSeek API key or configure a gateway backend first.",
      { statusCode: 412 },
    );
  }

  const started = Date.now();
  const modelsProbe = await probeOpenAiModels({
    baseUrl: target.baseUrl,
    apiKey: target.apiKey,
    timeoutMs: 5000,
  });
  const latencyMs = Date.now() - started;

  if (modelsProbe.reachable) {
    return {
      ok: true,
      backend_id: target.backendId,
      backend_title: target.title,
      base_url: target.baseUrl,
      model: target.model || modelsProbe.models[0] || "",
      latency_ms: latencyMs,
      models_count: modelsProbe.models.length,
      models_sample: modelsProbe.models.slice(0, 8),
      message: `Connected (${target.title} · ${latencyMs}ms · ${modelsProbe.models.length} model(s) discovered)`,
    };
  }

  // Fallback: some OpenAI-compatible providers only expose /chat/completions without /models
  if (target.model) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 6000);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": "Airalogy-AI-Gateway/2.1",
      };
      if (target.apiKey && !isKeylessGatewayToken(target.apiKey)) {
        headers.Authorization = `Bearer ${target.apiKey}`;
      }
      const resp = await fetch(`${target.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: target.model,
          max_tokens: 1,
          messages: [{ role: "user", content: "ping" }],
        }),
        signal: ac.signal,
      });
      const chatLatency = Date.now() - started;
      if (resp.status >= 200 && resp.status < 300) {
        return {
          ok: true,
          backend_id: target.backendId,
          backend_title: target.title,
          base_url: target.baseUrl,
          model: target.model,
          latency_ms: chatLatency,
          models_count: 1,
          models_sample: [target.model],
          message: `Connection verified (${target.title} · ${target.model} · ${chatLatency}ms)`,
        };
      }
    } catch {
      // fall through to error below
    } finally {
      clearTimeout(timer);
    }
  }

  throw new OperationError(
    "gateway_unreachable",
    `Unable to reach ${target.title} (${target.baseUrl}): ${modelsProbe.error ?? "connection failed"}`,
    { statusCode: 502 },
  );
}

// ---------------------------------------------------------------------------
// Manifest & Plugin Definition
// ---------------------------------------------------------------------------

const DESCRIPTION =
  "Unified AI Gateway control plane for Airalogy 2.1 — manages Direct OpenAI-compatible endpoints and auto-discovered gateway plugins (Magpie, New API, etc.) with instant zero-binding invocation across airalogy.llm and airalogy.agents.";

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "ai-gateway",
  name: "AI Gateway",
  description: DESCRIPTION,
  icon: AI_GATEWAY_ICON,
  version: "1.0.0",
  kind: "domain",
  layer: "foundation",
  trustTier: "official_isolated",
  deps: [pluginDep("airalogy.core")],
  hostCaps: [
    "storage:plugin:read",
    "storage:plugin:write",
    "events:publish",
    "plugins:invoke",
    "org:read",
    "secrets:project:read",
  ],
  domains: [
    {
      domain_id: RESOURCE_DOMAIN,
      title: "Unified AI Gateway",
      description:
        "Manage Airalogy's unified AI routing policy, default models, Direct API endpoint, and connected gateway backends.",
    },
  ],
  postgresSchema: PLUGIN_SCHEMA,
  migrationsDir: "migrations",
  extensionPoints: [
    extensionPoint(
      AI_GATEWAY_BACKENDS_POINT,
      "AI Gateway Backends",
      AI_GATEWAY_BACKEND_EXT_SCHEMA,
      "Plug-and-play AI gateway backends (such as Magpie or New API) automatically discovered by Airalogy's unified AI Gateway.",
    ),
  ],
  webRoutes: [
    {
      path: "/projects/:projectId/ai-gateway",
      entry_esm: "@airalogy/plugin-ai-gateway",
      contract: "dom-mount-v1",
      required_domain: RESOURCE_DOMAIN,
    },
  ],
  menus: [
    {
      id: "project_ai_gateway",
      slot: "project.sidebar",
      group: "tools",
      label: "AI Gateway",
      icon: "key",
      route_path: "/projects/:projectId/ai-gateway",
      order: 240,
    },
  ],
  hasCommands: true,
});

export const COMMAND_MANIFEST: Record<string, unknown> = commandsManifest(PLUGIN_ID, [
  operationSpec({
    id: "ai_gateway.list",
    kind: "query",
    title: "Unified AI Gateway Overview",
    description:
      "Inspect Airalogy's active AI routing policy, currently effective backend/model, Direct API status, and all enabled gateway plugins.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema(
      {
        project_id: strSchema(128, 0),
      },
      [],
    ),
    outputSchema: {
      type: "object",
      required: ["active_policy", "effective", "backends", "models"],
    },
    eventType: "ai_gateway.overview_queried",
    recordPayloadDigest: false,
    errorCodes: ["insufficient_scope", "invalid_input"],
  }),
  operationSpec({
    id: "ai_gateway.list_models",
    kind: "query",
    title: "List Available AI Gateway Models",
    description: "List live models exposed by the active (or specified) AI Gateway backend.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema(
      {
        backend_id: strSchema(64, 0),
        query: strSchema(120, 0),
      },
      [],
    ),
    outputSchema: { type: "object", required: ["items"] },
    eventType: "ai_gateway.models_listed",
    recordPayloadDigest: false,
    errorCodes: ["gateway_unreachable", "insufficient_scope"],
  }),
  operationSpec({
    id: "ai_gateway.configure",
    kind: "command",
    title: "Configure Unified AI Gateway Routing & Direct API",
    description:
      "Update Airalogy's active AI backend ('auto', 'direct', 'magpie', 'new-api', etc.), global default model, or Direct OpenAI-compatible API credentials (Org Admin only).",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "medium",
    redactInputPaths: ["direct_api_key"],
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        active_backend: strSchema(64, 0),
        default_model: strSchema(160, 0),
        direct_base_url: strSchema(512, 0),
        direct_api_key: strSchema(4096, 0),
        direct_model: strSchema(160, 0),
        direct_keyless: { type: "boolean" },
        clear_direct: { type: "boolean" },
        dry_run: { type: "boolean" },
      },
      ["request_key"],
    ),
    outputSchema: { type: "object", required: ["org_id", "active_policy", "effective"] },
    eventType: "ai_gateway.configured",
    errorCodes: ["insufficient_scope", "invalid_input", "gateway_unreachable"],
  }),
  operationSpec({
    id: "ai_gateway.test_connection",
    kind: "command",
    title: "Test Active AI Gateway Connectivity",
    description: "Verify live HTTP connectivity and model listing against the active AI Gateway backend.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        backend_id: strSchema(64, 0),
        dry_run: { type: "boolean" },
      },
      ["request_key"],
    ),
    outputSchema: { type: "object", required: ["ok", "backend_id", "latency_ms"] },
    eventType: "ai_gateway.connection_tested",
    errorCodes: ["insufficient_scope", "gateway_not_configured", "gateway_unreachable"],
  }),
]);

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    sqlMigrations: AI_GATEWAY_SQL_MIGRATIONS,
    handlers: {
      "ai_gateway.list": handleOverview,
      "ai_gateway.list_models": handleListModels,
      "ai_gateway.configure": handleConfigure,
      "ai_gateway.test_connection": handleTestConnection,
    },
  });
}

export { createPlugin as createAiGatewayPlugin };
export default createPlugin;
