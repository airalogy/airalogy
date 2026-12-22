/**
 * Official `airalogy.magpie` Plugin (`ADR-007` + `ADR-008`).
 *
 * Pure Magpie sidecar integration (peer to `airalogy.new-api`):
 * - Embeds the authentic native Magpie Web UI via Admin-guarded `/_plugin_proxy/airalogy.magpie/*`
 * - Provides programmatic provider, routing-group, model, and usage operations (`magpie.*`)
 * - Registers automatically with `airalogy.ai-gateway/backends` and stores encrypted org-level
 *   gateway secrets (`MAGPIE_BASE_URL`, `MAGPIE_API_KEY`, `MAGPIE_DEFAULT_MODEL`) so Airalogy
 *   (`airalogy.llm` & `airalogy.agents`) calls Magpie directly once configured — zero manual
 *   per-project binding or duplicate Airalogy bridge UI.
 */

import {
  AI_GATEWAY_BACKENDS_POINT,
  commandsManifest,
  definePlugin,
  extension,
  isKeylessGatewayToken,
  maskGatewayApiKey,
  newUlidId,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  registerDiscoveredAiBackendProvider,
  strSchema,
  utcNowIso,
  type OperationContext,
  type PluginDefinition,
  type PluginProxyTarget,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";
import { MAGPIE_ICON } from "./icon.js";
import {
  getCachedDesktopMagpie,
  getLocalMagpieStatus,
  isLoopbackUrl,
  probeRunningDesktopMagpie,
  startLocalMagpie,
  stopLocalMagpie,
} from "./localProcess.js";
import {
  MagpieClient,
  normalizeGatewayUrl,
  type MagpieModelEntry,
  type MagpieProviderSummary,
  type MagpieRoutingGroup,
} from "./magpieClient.js";

const PLUGIN_ID = "airalogy.magpie";
const RESOURCE_DOMAIN = `plugin:${PLUGIN_ID}`;
const PLUGIN_SCHEMA = "plugin_magpie";

function getEnv(name: string): string {
  const proc = (
    globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }
  ).process;
  return (proc?.env?.[name] ?? "").trim();
}

function nonBlankStr(maxLength = 160, minLength = 1): Record<string, unknown> {
  return { type: "string", minLength, maxLength, pattern: "\\S" };
}

function stringListSchema(maxItems = 64, itemMaxLen = 160): Record<string, unknown> {
  return {
    type: "array",
    maxItems,
    items: nonBlankStr(itemMaxLen),
  };
}

function normalizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => String(v).trim()).filter(Boolean))];
}

function buildChildRequestKey(baseKey: string | null, suffix: string): string {
  const prefix = (baseKey ?? newUlidId("rk")).slice(0, 96);
  return `${prefix}:${suffix}`.slice(0, 128);
}

export const MAGPIE_SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_magpie_core",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "${PLUGIN_SCHEMA}"`,
      `CREATE TABLE IF NOT EXISTS "${PLUGIN_SCHEMA}"."gateway_connections" (
    org_id VARCHAR(128) PRIMARY KEY,
    internal_url VARCHAR(512) NOT NULL,
    public_url VARCHAR(512) NOT NULL,
    web_url VARCHAR(512) NOT NULL DEFAULT '',
    default_model VARCHAR(160) NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    updated_by VARCHAR(160) NOT NULL,
    updated_at VARCHAR(64) NOT NULL
)`,
    ],
  },
];

interface ResolvedMagpieConfig {
  readonly internalUrl: string;
  readonly publicUrl: string;
  readonly webUrl: string;
  readonly defaultModel: string;
  readonly notes: string;
  readonly source: "organization" | "environment" | "local_detected" | "unconfigured";
  readonly apiKey: string;
  readonly hasDedicatedRelayKey: boolean;
  readonly adminKey: string;
  readonly webKey: string;
  readonly updatedBy: string | null;
  readonly updatedAt: string | null;
}

async function resolveOrgSecretsSafe(ctx: OperationContext): Promise<Record<string, string>> {
  if (!ctx.host.projectSecrets) return {};
  try {
    return await ctx.host.projectSecrets.resolve(ctx.orgId, null);
  } catch {
    return {};
  }
}

async function resolveMagpieConfig(ctx: OperationContext): Promise<ResolvedMagpieConfig> {
  const env = ctx.host.extensions?.allowHostDefaults === false ? () => "" : getEnv;
  const [rows, secrets] = await Promise.all([
    ctx.host.storage.queryRows(
      "SELECT * FROM {{table:gateway_connections}} WHERE org_id = :org_id LIMIT 1",
      { org_id: ctx.orgId },
    ),
    resolveOrgSecretsSafe(ctx),
  ]);

  const envInternal = env("AIRALOGY_MAGPIE_URL");
  const envPublic = env("AIRALOGY_MAGPIE_PUBLIC_URL");
  const envWebUrl = env("AIRALOGY_MAGPIE_WEB_URL");
  const envDefaultModel = env("AIRALOGY_MAGPIE_DEFAULT_MODEL");
  const adminKey = (secrets.MAGPIE_ADMIN_KEY ?? "").trim() || env("AIRALOGY_MAGPIE_ADMIN_KEY");
  const dedicatedRelayKey =
    (secrets.MAGPIE_API_KEY ?? "").trim() || env("AIRALOGY_MAGPIE_GATEWAY_KEY");
  const apiKey = dedicatedRelayKey || adminKey;
  const webKey =
    (secrets.MAGPIE_WEB_KEY ?? "").trim() ||
    env("AIRALOGY_MAGPIE_WEB_KEY") ||
    env("MAGPIE_WEB_KEY");

  const row = rows[0];
  if (row && String(row.internal_url ?? "").trim()) {
    const internalUrl = String(row.internal_url).trim();
    const publicUrl = String(row.public_url || internalUrl).trim();
    const webUrl = String(row.web_url || secrets.MAGPIE_WEB_URL || envWebUrl || "").trim();
    const resolvedApiKey = apiKey || (isLoopbackUrl(internalUrl) ? "sk-gateway-local" : "");
    return {
      internalUrl,
      publicUrl,
      webUrl,
      defaultModel: String(row.default_model || secrets.MAGPIE_DEFAULT_MODEL || envDefaultModel || "").trim(),
      notes: String(row.notes ?? ""),
      source: "organization",
      apiKey: resolvedApiKey,
      hasDedicatedRelayKey: Boolean(dedicatedRelayKey),
      adminKey,
      webKey,
      updatedBy: row.updated_by ? String(row.updated_by) : null,
      updatedAt: row.updated_at ? String(row.updated_at) : null,
    };
  }

  if (envInternal) {
    const normalized = normalizeGatewayUrl(envInternal);
    const normalizedPub = envPublic ? normalizeGatewayUrl(envPublic) : normalized;
    const resolvedApiKey = apiKey || (isLoopbackUrl(normalized) ? "sk-gateway-local" : "");
    return {
      internalUrl: normalized,
      publicUrl: normalizedPub,
      webUrl: envWebUrl,
      defaultModel: envDefaultModel,
      notes: "Loaded from server environment (AIRALOGY_MAGPIE_URL).",
      source: "environment",
      apiKey: resolvedApiKey,
      hasDedicatedRelayKey: Boolean(dedicatedRelayKey),
      adminKey,
      webKey,
      updatedBy: null,
      updatedAt: null,
    };
  }

  const detectedDesktop = ctx.host.extensions?.allowHostDefaults === false ? null : await probeRunningDesktopMagpie();
  if (detectedDesktop?.detected) {
    return {
      internalUrl: detectedDesktop.url,
      publicUrl: detectedDesktop.url,
      webUrl: envWebUrl || detectedDesktop.web_url,
      defaultModel: envDefaultModel || detectedDesktop.first_model,
      notes: "Auto-detected running local Magpie instance (keyless loopback).",
      source: "local_detected",
      apiKey: apiKey || (detectedDesktop.keyless ? "sk-gateway-local" : ""),
      hasDedicatedRelayKey: Boolean(dedicatedRelayKey),
      adminKey,
      webKey,
      updatedBy: null,
      updatedAt: null,
    };
  }

  return {
    internalUrl: "",
    publicUrl: "",
    webUrl: envWebUrl,
    defaultModel: envDefaultModel,
    notes: "",
    source: "unconfigured",
    apiKey,
    hasDedicatedRelayKey: Boolean(dedicatedRelayKey),
    adminKey,
    webKey,
    updatedBy: null,
    updatedAt: null,
  };
}

function buildClient(cfg: ResolvedMagpieConfig): MagpieClient {
  return new MagpieClient({
    baseUrl: cfg.internalUrl,
    adminKey: cfg.adminKey,
    issuerKey: cfg.adminKey || cfg.apiKey,
  });
}

async function requireOrgAdmin(ctx: OperationContext): Promise<void> {
  const role = await ctx.host.coreRead.getRole(ctx.orgId, ctx.actorId);
  if (role !== "admin") {
    throw new OperationError(
      "insufficient_scope",
      "Organization administrator role is required for Magpie configuration.",
      { statusCode: 403 },
    );
  }
}

export function resolveMagpieWebConsoleTarget(
  secrets?: Record<string, string>,
  allowHostDefaults = true,
): PluginProxyTarget | null {
  const env = allowHostDefaults ? getEnv : () => "";
  const rawUrl = (secrets?.MAGPIE_WEB_URL ?? "").trim() || env("AIRALOGY_MAGPIE_WEB_URL");
  const webKey =
    (secrets?.MAGPIE_WEB_KEY ?? "").trim() ||
    env("AIRALOGY_MAGPIE_WEB_KEY") ||
    env("MAGPIE_WEB_KEY");
  if (!rawUrl || !webKey) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  const cookiePorts = new Set<string>([port, "3430"]);
  const pubUrl = getEnv("AIRALOGY_PUBLIC_URL");
  if (pubUrl) {
    try {
      const pu = new URL(pubUrl);
      cookiePorts.add(pu.port || (pu.protocol === "https:" ? "443" : "80"));
    } catch {
      // ignore
    }
  }
  const cookieHeader = [...cookiePorts].map((p) => `magpie_web_${p}=${webKey}`).join("; ");
  return {
    upstreamUrl: parsed.origin + parsed.pathname.replace(/\/+$/, ""),
    upstreamHeaders: {
      Cookie: cookieHeader,
    },
    allowedRoles: ["admin"],
  };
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

async function handleStatus(
  ctx: OperationContext,
  _args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const detectedDesktop = ctx.host.extensions?.allowHostDefaults === false ? null : await probeRunningDesktopMagpie({ force: true });
  const [cfg, coreRole, secrets, localStatus] = await Promise.all([
    resolveMagpieConfig(ctx),
    ctx.host.coreRead.getRole(ctx.orgId, ctx.actorId),
    resolveOrgSecretsSafe(ctx),
    ctx.host.extensions?.allowHostDefaults === false
      ? { installed: false, running: false, shared_host_restricted: true }
      : getLocalMagpieStatus(),
  ]);
  const callerIsAdmin = coreRole === "admin";

  let reachable = false;
  let magpieVersion: string | null = null;
  let connectionError: string | null = null;
  let models: MagpieModelEntry[] = [];
  let providers: MagpieProviderSummary[] = [];
  let routingGroups: MagpieRoutingGroup[] = [];
  let usage: Record<string, unknown> | null = null;

  if (cfg.internalUrl) {
    const client = buildClient(cfg);
    try {
      const hello = await client.hello();
      reachable = true;
      magpieVersion = hello.version;
    } catch (err) {
      connectionError = err instanceof Error ? err.message : String(err);
    }

    if (reachable) {
      const [modelsRes, usageRes] = await Promise.allSettled([
        client.listModels("all"),
        client.getUsageSummary(),
      ]);
      if (modelsRes.status === "fulfilled") models = modelsRes.value;
      if (usageRes.status === "fulfilled") usage = usageRes.value;

      if (cfg.adminKey && callerIsAdmin) {
        const [provRes, groupRes] = await Promise.allSettled([
          client.listProviders(),
          client.listRoutingGroups(),
        ]);
        if (provRes.status === "fulfilled") providers = provRes.value;
        if (groupRes.status === "fulfilled") routingGroups = groupRes.value;
      }
    }
  }

  const webTarget = resolveMagpieWebConsoleTarget(secrets, ctx.host.extensions?.allowHostDefaults);
  const connectedToDesktop = Boolean(
    detectedDesktop?.detected && cfg.internalUrl && cfg.internalUrl === detectedDesktop.url,
  );
  const deploymentMode = localStatus.running
    ? "local_managed"
    : connectedToDesktop
      ? "local_desktop"
      : reachable
        ? "external"
        : localStatus.installed
          ? "local_ready"
          : "uninstalled";
  const resolvedDefaultModel =
    cfg.defaultModel || (cfg.source === "local_detected" ? (models[0]?.id ?? "") : "");
  return {
    backend_id: "magpie",
    title: "Magpie",
    caller_is_admin: callerIsAdmin,
    detected_desktop: detectedDesktop
      ? {
          ...detectedDesktop,
          already_connected: connectedToDesktop,
          persisted: cfg.source === "organization" && connectedToDesktop,
        }
      : null,
    local_runtime: {
      ...localStatus,
      deployment_mode: deploymentMode,
    },
    web_console: {
      available: webTarget !== null,
      allowed: callerIsAdmin,
      proxy_path: `/_plugin_proxy/${PLUGIN_ID}/`,
      web_url: cfg.webUrl,
      web_url_configured: Boolean(cfg.webUrl),
      web_key_configured: Boolean(cfg.webKey),
    },
    connection: {
      configured: Boolean(cfg.internalUrl),
      ready: Boolean(cfg.internalUrl && cfg.apiKey),
      reachable,
      source: cfg.source,
      internal_url: cfg.internalUrl,
      public_url: cfg.publicUrl,
      base_url: cfg.internalUrl ? `${cfg.internalUrl}/v1` : "",
      default_model: resolvedDefaultModel,
      notes: cfg.notes,
      magpie_version: magpieVersion,
      api_key_configured: Boolean(cfg.apiKey),
      api_key_masked: maskGatewayApiKey(cfg.apiKey),
      keyless: isKeylessGatewayToken(cfg.apiKey),
      admin_key_configured: Boolean(cfg.adminKey),
      error: connectionError,
      updated_by: cfg.updatedBy,
      updated_at: cfg.updatedAt,
    },
    models,
    providers,
    routing_groups: routingGroups,
    usage,
  };
}

async function handleListModels(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const cfg = await resolveMagpieConfig(ctx);
  if (!cfg.internalUrl) {
    return { configured: false, items: [] };
  }
  const client = buildClient(cfg);
  const kind = String(args.kind ?? "all").trim() || "all";
  const query = String(args.query ?? "").trim().toLowerCase();
  const [models, groupsRes] = await Promise.all([
    client.listModels(kind),
    cfg.adminKey ? client.listRoutingGroups().catch(() => [] as MagpieRoutingGroup[]) : Promise.resolve([] as MagpieRoutingGroup[]),
  ]);
  const groupModels: MagpieModelEntry[] = groupsRes
    .filter((g) => !g.disabled)
    .map((g) => ({
      id: g.ref,
      display_name: `${g.name} (${g.routing})`,
      owned_by: "magpie-group",
      kind: "routing-group",
    }));
  const combined = [...groupModels, ...models];
  const filtered = query
    ? combined.filter(
        (m) =>
          m.id.toLowerCase().includes(query) ||
          (m.display_name ?? "").toLowerCase().includes(query) ||
          (m.owned_by ?? "").toLowerCase().includes(query),
      )
    : combined;
  return {
    configured: true,
    total: filtered.length,
    items: filtered,
  };
}

async function handleGetUsage(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const cfg = await resolveMagpieConfig(ctx);
  if (!cfg.internalUrl) {
    throw new OperationError("magpie_not_configured", "Magpie gateway is not configured.", {
      statusCode: 503,
    });
  }
  const client = buildClient(cfg);
  const period = String(args.period ?? "7d");
  const limit = Math.min(200, Math.max(1, Number(args.limit ?? 30)));
  const [summary, requests, quotas] = await Promise.all([
    client.getUsageSummary(),
    client.getUsageRequests(period, limit),
    client.getQuotas().catch(() => ({ accounts: [] })),
  ]);
  return { period, summary, requests, quotas };
}

async function handleConfigure(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);

  const existing = await resolveMagpieConfig(ctx);
  const internalUrl = normalizeGatewayUrl(String(args.internal_url ?? ""));
  if (!internalUrl) {
    throw new OperationError("invalid_input", "internal_url is required.", { statusCode: 422 });
  }
  const urlChanged = Boolean(existing.internalUrl && existing.internalUrl !== internalUrl);
  const publicRaw = String(args.public_url ?? "").trim();
  const publicUrl = publicRaw ? normalizeGatewayUrl(publicRaw) : internalUrl;
  const webRaw = String(args.web_url ?? "").trim();
  const webUrl =
    args.web_url !== undefined
      ? webRaw
        ? normalizeGatewayUrl(webRaw)
        : ""
      : urlChanged
        ? ""
        : existing.webUrl;
  let defaultModel =
    args.default_model !== undefined
      ? String(args.default_model).trim()
      : urlChanged
        ? ""
        : existing.defaultModel;
  const notes = args.notes !== undefined ? String(args.notes).trim() : existing.notes;
  const providedApiKey = typeof args.api_key === "string" ? args.api_key.trim() : "";
  const providedAdminKey = typeof args.admin_key === "string" ? args.admin_key.trim() : "";
  const providedWebKey = typeof args.web_key === "string" ? args.web_key.trim() : "";
  const clearAdminKey = Boolean(args.clear_admin_key);
  const clearWebKey = Boolean(args.clear_web_key);
  const verify = args.verify !== false;

  const effectiveAdminKey = clearAdminKey
    ? ""
    : providedAdminKey || (urlChanged ? "" : existing.adminKey);
  let effectiveApiKey =
    providedApiKey || (!urlChanged && existing.hasDedicatedRelayKey ? existing.apiKey : "");

  let reachable = false;
  let magpieVersion: string | null = null;
  let probeError: string | null = null;

  const client = new MagpieClient({
    baseUrl: internalUrl,
    adminKey: effectiveAdminKey,
    issuerKey: effectiveAdminKey || effectiveApiKey,
  });

  if (verify) {
    try {
      const hello = await client.hello();
      reachable = true;
      magpieVersion = hello.version;
    } catch (err) {
      probeError = err instanceof Error ? err.message : String(err);
      if (args.require_reachable === true) {
        throw new OperationError(
          "magpie_unreachable",
          `Magpie health verification failed at ${internalUrl}: ${probeError}`,
          { statusCode: 502 },
        );
      }
    }
  }

  // If Admin key is available and no dedicated non-admin relay key was supplied, try auto-provisioning a non-admin relay key
  if (
    !ctx.dryRun &&
    !providedApiKey &&
    (urlChanged || !existing.hasDedicatedRelayKey) &&
    effectiveAdminKey &&
    reachable
  ) {
    try {
      const minted = await client.createPersistentGatewayKey({
        name: `airalogy-relay-${ctx.orgId}`.slice(0, 64),
      });
      effectiveApiKey = minted.key;
    } catch {
      effectiveApiKey = effectiveAdminKey;
    }
  } else if (!effectiveApiKey && effectiveAdminKey) {
    effectiveApiKey = effectiveAdminKey;
  } else if (!effectiveApiKey && isLoopbackUrl(internalUrl)) {
    effectiveApiKey = "sk-gateway-local";
  }

  // Auto-select the first live model when connecting to a reachable Magpie without an explicit default_model
  if (!defaultModel && reachable) {
    const liveChat = await client.listModels("chat").catch(() => [] as MagpieModelEntry[]);
    const liveModels =
      liveChat.length > 0
        ? liveChat
        : await client.listModels("all").catch(() => [] as MagpieModelEntry[]);
    if (liveModels.length > 0 && liveModels[0]?.id) {
      defaultModel = liveModels[0].id;
    }
  }

  const now = utcNowIso();
  if (!ctx.dryRun) {
    await ctx.host.storage.executeSql(
      `INSERT INTO {{table:gateway_connections}}
        (org_id, internal_url, public_url, web_url, default_model, notes, updated_by, updated_at)
       VALUES
        (:org_id, :internal_url, :public_url, :web_url, :default_model, :notes, :updated_by, :updated_at)
       ON CONFLICT (org_id) DO UPDATE SET
        internal_url = EXCLUDED.internal_url,
        public_url = EXCLUDED.public_url,
        web_url = EXCLUDED.web_url,
        default_model = EXCLUDED.default_model,
        notes = EXCLUDED.notes,
        updated_by = EXCLUDED.updated_by,
        updated_at = EXCLUDED.updated_at`,
      {
        org_id: ctx.orgId,
        internal_url: internalUrl,
        public_url: publicUrl,
        web_url: webUrl,
        default_model: defaultModel,
        notes,
        updated_by: ctx.actorId,
        updated_at: now,
      },
    );

    await setOrDeleteOrgSecret(ctx, "magpie_url", "MAGPIE_BASE_URL", `${internalUrl}/v1`);
    if (defaultModel || args.default_model !== undefined || urlChanged) {
      await setOrDeleteOrgSecret(ctx, "magpie_model", "MAGPIE_DEFAULT_MODEL", defaultModel);
    }
    if (effectiveApiKey) {
      await setOrDeleteOrgSecret(ctx, "magpie_key", "MAGPIE_API_KEY", effectiveApiKey);
    }
    if (providedAdminKey) {
      await setOrDeleteOrgSecret(ctx, "magpie_adm", "MAGPIE_ADMIN_KEY", providedAdminKey);
    } else if (clearAdminKey || urlChanged) {
      await setOrDeleteOrgSecret(ctx, "magpie_adm", "MAGPIE_ADMIN_KEY", "");
    }
    if (args.web_url !== undefined || urlChanged) {
      await setOrDeleteOrgSecret(ctx, "magpie_wurl", "MAGPIE_WEB_URL", webUrl);
    }
    if (providedWebKey) {
      await setOrDeleteOrgSecret(ctx, "magpie_wkey", "MAGPIE_WEB_KEY", providedWebKey);
    } else if (clearWebKey || urlChanged) {
      await setOrDeleteOrgSecret(ctx, "magpie_wkey", "MAGPIE_WEB_KEY", "");
    }
  }

  return {
    org_id: ctx.orgId,
    internal_url: internalUrl,
    public_url: publicUrl,
    base_url: `${internalUrl}/v1`,
    web_url: webUrl,
    default_model: defaultModel,
    api_key_configured: Boolean(effectiveApiKey),
    api_key_masked: maskGatewayApiKey(effectiveApiKey),
    keyless: isKeylessGatewayToken(effectiveApiKey),
    reachable,
    magpie_version: magpieVersion,
    error: probeError,
    updated_at: now,
  };
}

async function handleStartLocal(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);
  if (ctx.host.extensions?.allowHostDefaults === false) {
    throw new OperationError("insufficient_scope", "Only the default lab can manage host processes. Configure a separate endpoint for this lab.", { statusCode: 403 });
  }
  const forceSpawn = Boolean(args.force_spawn ?? false);
  const detectedDesktop = await probeRunningDesktopMagpie({ force: true });
  const [cfg, localBefore] = await Promise.all([
    resolveMagpieConfig(ctx),
    getLocalMagpieStatus(),
  ]);

  // Prefer attaching directly to an already-running local Magpie Desktop / serve instance
  // (e.g. http://127.0.0.1:3425) instead of spawning an empty duplicate process.
  if (detectedDesktop?.detected && !forceSpawn) {
    if (ctx.dryRun) {
      return {
        dry_run: true,
        started: false,
        attached_existing: true,
        local_runtime: {
          ...localBefore,
          deployment_mode: "local_desktop",
        },
        detected_desktop: detectedDesktop,
      };
    }

    if (localBefore.running) {
      await stopLocalMagpie();
    }

    const chosenModel =
      typeof args.default_model === "string" && args.default_model.trim()
        ? args.default_model.trim()
        : detectedDesktop.first_model;

    const configured = await handleConfigure(ctx, {
      request_key: buildChildRequestKey(ctx.requestKey, "desktop_cfg"),
      internal_url: detectedDesktop.url,
      public_url: detectedDesktop.url,
      web_url: "",
      clear_admin_key: true,
      clear_web_key: true,
      ...(detectedDesktop.keyless ? { api_key: "sk-gateway-local" } : {}),
      ...(chosenModel ? { default_model: chosenModel } : {}),
      notes: "Connected directly to running local Magpie instance (keyless loopback).",
      verify: true,
      require_reachable: false,
    });

    return {
      started: true,
      already_running: true,
      attached_existing: true,
      local_runtime: {
        ...(await getLocalMagpieStatus()),
        deployment_mode: "local_desktop",
      },
      detected_desktop: {
        ...detectedDesktop,
        already_connected: true,
        persisted: true,
      },
      connection: configured,
    };
  }

  if (!localBefore.installed) {
    throw new OperationError(
      "magpie_binary_not_installed",
      "Native 'magpie' binary was not found. Install it to ~/.local/bin/magpie (or set AIRALOGY_MAGPIE_BIN), or start Magpie Desktop App / connect an external Magpie URL.",
      { statusCode: 422 },
    );
  }

  const forceLocal = Boolean(args.force_local ?? false) || forceSpawn;
  if (!localBefore.running && !forceLocal && cfg.internalUrl && cfg.source !== "local_detected") {
    try {
      await buildClient(cfg).hello();
      throw new OperationError(
        "magpie_external_active",
        `An external Magpie instance is already reachable at ${cfg.internalUrl}. Stop it first or pass force_local=true to switch to the local native binary.`,
        { statusCode: 409 },
      );
    } catch (err) {
      if (err instanceof OperationError) throw err;
      // External URL is not reachable -> safe to launch local binary
    }
  }

  const apiPort = typeof args.api_port === "number" ? args.api_port : undefined;
  const webPort = typeof args.web_port === "number" ? args.web_port : undefined;
  if (ctx.dryRun) {
    return {
      dry_run: true,
      started: false,
      local_runtime: {
        ...localBefore,
        api_port: apiPort ?? localBefore.api_port,
        web_port: webPort ?? localBefore.web_port,
        deployment_mode: localBefore.running ? "local_managed" : "local_ready",
      },
    };
  }

  let launched;
  try {
    launched = await startLocalMagpie({
      apiPort,
      webPort,
      existingWebKey: cfg.webKey || undefined,
      existingAdminKey: cfg.adminKey || undefined,
    });
  } catch (err) {
    throw new OperationError(
      "magpie_local_start_failed",
      err instanceof Error ? err.message : String(err),
      { statusCode: 500 },
    );
  }

  const configured = await handleConfigure(ctx, {
    request_key: buildChildRequestKey(ctx.requestKey, "local_cfg"),
    internal_url: launched.internalUrl,
    public_url: launched.internalUrl,
    web_url: launched.webUrl,
    web_key: launched.webKey,
    ...(launched.adminKey ? { admin_key: launched.adminKey } : {}),
    ...(typeof args.default_model === "string" && args.default_model.trim()
      ? { default_model: args.default_model.trim() }
      : {}),
    notes: "Managed local native Magpie binary (zero Docker).",
    verify: true,
    require_reachable: false,
  });

  return {
    started: true,
    already_running: launched.alreadyRunning,
    local_runtime: {
      ...launched.status,
      deployment_mode: "local_managed",
    },
    connection: configured,
  };
}

async function handleStopLocal(
  ctx: OperationContext,
  _args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);
  if (ctx.host.extensions?.allowHostDefaults === false) {
    throw new OperationError("insufficient_scope", "Only the default lab can manage host processes. Configure a separate endpoint for this lab.", { statusCode: 403 });
  }
  if (ctx.dryRun) {
    const cur = await getLocalMagpieStatus();
    return {
      dry_run: true,
      stopped: false,
      local_runtime: {
        ...cur,
        deployment_mode: cur.running ? "local_managed" : cur.installed ? "local_ready" : "uninstalled",
      },
    };
  }
  const { stopped, status } = await stopLocalMagpie();
  return {
    stopped,
    local_runtime: {
      ...status,
      deployment_mode: status.installed ? "local_ready" : "uninstalled",
    },
  };
}

async function handleSaveProvider(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);
  const cfg = await resolveMagpieConfig(ctx);
  const client = buildClient(cfg);

  const providerId = String(args.provider_id ?? "").trim();
  const name = String(args.name ?? providerId).trim();
  if (!providerId) {
    throw new OperationError("invalid_input", "provider_id is required.", { statusCode: 422 });
  }
  const models = normalizeStringArray(args.models);
  const fallback = normalizeStringArray(args.fallback);

  if (!ctx.dryRun) {
    await client.saveProvider({
      id: providerId,
      name,
      preset: typeof args.preset === "string" ? args.preset.trim() : undefined,
      key: typeof args.api_key === "string" && args.api_key.trim() ? args.api_key.trim() : undefined,
      chat: typeof args.chat_url === "string" ? args.chat_url.trim() : undefined,
      responses: typeof args.responses_url === "string" ? args.responses_url.trim() : undefined,
      anthropic: typeof args.anthropic_url === "string" ? args.anthropic_url.trim() : undefined,
      gemini: typeof args.gemini_url === "string" ? args.gemini_url.trim() : undefined,
      models: models.length > 0 ? models : undefined,
      routing: typeof args.routing === "string" ? args.routing.trim() : undefined,
      fallback: fallback.length > 0 ? fallback : undefined,
    });
  }

  return {
    provider_id: providerId,
    name,
    models_count: models.length,
    api_key_supplied: Boolean(typeof args.api_key === "string" && args.api_key.trim()),
    saved: true,
  };
}

async function handleToggleProvider(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);
  const cfg = await resolveMagpieConfig(ctx);
  const client = buildClient(cfg);
  const providerId = String(args.provider_id ?? "").trim();
  const action = String(args.action ?? "") as "on" | "off" | "delete" | "test";
  let upstream: Record<string, unknown> = {};
  if (!ctx.dryRun) {
    upstream = await client.providerAction(action, providerId);
  }
  return {
    provider_id: providerId,
    action,
    ok: true,
    upstream,
  };
}

async function handleSaveRoutingGroup(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);
  const cfg = await resolveMagpieConfig(ctx);
  const client = buildClient(cfg);

  const action = String(args.action ?? "create") as "create" | "update" | "delete" | "switch";
  const groupId = String(args.group_id ?? "").trim().replace(/^group\//, "");
  if (!groupId) {
    throw new OperationError("invalid_input", "group_id is required.", { statusCode: 422 });
  }
  const members = normalizeStringArray(args.members);
  const payload: Record<string, unknown> = { id: groupId };
  if (action === "create" || action === "update") {
    payload.name = String(args.name ?? groupId).trim();
    payload.members = members;
    payload.routing = String(args.routing ?? "smart").trim();
  } else if (action === "switch") {
    payload.on = Boolean(args.on ?? true);
  }

  let upstream: Record<string, unknown> = {};
  if (!ctx.dryRun) {
    upstream = await client.routingGroupAction(action, payload);
  }

  return {
    group_id: groupId,
    ref: `group/${groupId}`,
    action,
    members,
    ok: true,
    upstream,
  };
}

// ---------------------------------------------------------------------------
// Manifest & Plugin Definition
// ---------------------------------------------------------------------------

const DESCRIPTION =
  "Magpie LLM Gateway & Smart Routing Sidecar plugin for Airalogy 2.1, embedding the authentic Magpie Web Console and plugging automatically into Airalogy's unified AI Gateway.";

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "magpie",
  name: "Magpie",
  description: DESCRIPTION,
  icon: MAGPIE_ICON,
  version: "1.0.0",
  kind: "domain",
  layer: "foundation",
  trustTier: "official_isolated",
  deps: [
    pluginDep("airalogy.core"),
    pluginDep("airalogy.ai-gateway", { optional: true }),
  ],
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
      title: "Magpie Gateway",
      description: "Configure and operate the Magpie LLM Gateway sidecar and its embedded native Web UI.",
    },
  ],
  postgresSchema: PLUGIN_SCHEMA,
  migrationsDir: "migrations",
  extensions: [
    extension(AI_GATEWAY_BACKENDS_POINT, "magpie", {
      backend_id: "magpie",
      title: "Magpie",
      description: "Lightweight single-binary Go LLM gateway with smart routing groups, fallback, and native console (native binary or Docker).",
      category: "gateway_sidecar",
      icon: MAGPIE_ICON,
      route_hash: "#magpie",
      status_operation: "magpie.status",
      models_operation: "magpie.list_models",
      secret_prefix: "MAGPIE",
      env_url_var: "AIRALOGY_MAGPIE_URL",
      env_url_append_v1: true,
      env_key_vars: ["AIRALOGY_MAGPIE_GATEWAY_KEY", "AIRALOGY_MAGPIE_ADMIN_KEY"],
      env_model_var: "AIRALOGY_MAGPIE_DEFAULT_MODEL",
      allow_empty_key: true,
      priority: 20,
    }),
  ],
  webRoutes: [
    {
      path: "/projects/:projectId/magpie",
      entry_esm: "@airalogy/plugin-magpie",
      contract: "dom-mount-v1",
      required_domain: RESOURCE_DOMAIN,
    },
  ],
  menus: [
    {
      id: "project_magpie",
      slot: "project.sidebar",
      group: "tools",
      label: "Magpie",
      icon: "server",
      route_path: "/projects/:projectId/magpie",
      order: 243,
    },
  ],
  hasCommands: true,
});

export const COMMAND_MANIFEST: Record<string, unknown> = commandsManifest(PLUGIN_ID, [
  operationSpec({
    id: "magpie.status",
    kind: "query",
    title: "Magpie Connection & Console Status",
    description:
      "Retrieve Magpie sidecar connection health, embedded console status, live models, routing groups, and providers.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema({}, []),
    outputSchema: { type: "object", required: ["connection", "web_console", "models"] },
    eventType: "magpie.status_queried",
    recordPayloadDigest: false,
    errorCodes: ["insufficient_scope"],
  }),
  operationSpec({
    id: "magpie.list_models",
    kind: "query",
    title: "List Magpie Models & Routing Groups",
    description: "List available chat, vision, embedding, and routing-group models from Magpie.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema(
      {
        kind: strSchema(64, 0),
        query: strSchema(120, 0),
      },
      [],
    ),
    outputSchema: { type: "object", required: ["items"] },
    eventType: "magpie.models_listed",
    recordPayloadDigest: false,
    errorCodes: ["magpie_unreachable", "insufficient_scope"],
  }),
  operationSpec({
    id: "magpie.get_usage",
    kind: "query",
    title: "Query Magpie Usage & Quotas",
    description: "Inspect live token usage, estimated spend, recent requests, and quotas from Magpie.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema(
      {
        period: { type: "string", enum: ["24h", "7d", "30d", "all"] },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      [],
    ),
    outputSchema: { type: "object", required: ["period"] },
    eventType: "magpie.usage_queried",
    recordPayloadDigest: false,
    errorCodes: ["magpie_not_configured", "magpie_unreachable", "insufficient_scope"],
  }),
  operationSpec({
    id: "magpie.configure",
    kind: "command",
    title: "Configure Magpie Connection",
    description:
      "Configure Magpie gateway URL, API/Admin key, default model, and optional native Web Console credentials. Automatically makes Magpie available to Airalogy's unified AI Gateway.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "medium",
    redactInputPaths: ["api_key", "admin_key", "web_key"],
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        internal_url: nonBlankStr(512),
        public_url: strSchema(512, 0),
        web_url: strSchema(512, 0),
        web_key: strSchema(512, 0),
        api_key: strSchema(4096, 0),
        admin_key: strSchema(4096, 0),
        clear_admin_key: { type: "boolean" },
        clear_web_key: { type: "boolean" },
        default_model: strSchema(160, 0),
        notes: strSchema(1000, 0),
        verify: { type: "boolean" },
        require_reachable: { type: "boolean" },
        dry_run: { type: "boolean" },
      },
      ["request_key", "internal_url"],
    ),
    outputSchema: { type: "object", required: ["org_id", "internal_url", "reachable"] },
    eventType: "magpie.configured",
    errorCodes: ["insufficient_scope", "invalid_input", "magpie_unreachable"],
  }),
  operationSpec({
    id: "magpie.start_local",
    kind: "command",
    title: "Start Local Native Magpie Binary",
    description:
      "Start the locally installed native Magpie single binary (zero Docker) on 127.0.0.1, auto-provision control & web keys, and connect Airalogy's AI Gateway.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "medium",
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        api_port: { type: "integer", minimum: 1024, maximum: 65535 },
        web_port: { type: "integer", minimum: 1024, maximum: 65535 },
        default_model: strSchema(160, 0),
        force_local: { type: "boolean" },
        force_spawn: { type: "boolean" },
        dry_run: { type: "boolean" },
      },
      ["request_key"],
    ),
    outputSchema: { type: "object", required: ["started", "local_runtime"] },
    eventType: "magpie.local_started",
    errorCodes: [
      "insufficient_scope",
      "magpie_binary_not_installed",
      "magpie_external_active",
      "magpie_local_start_failed",
    ],
  }),
  operationSpec({
    id: "magpie.stop_local",
    kind: "command",
    title: "Stop Local Native Magpie Binary",
    description: "Gracefully stop the locally managed Magpie binary process (does not affect remote or Docker instances).",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        dry_run: { type: "boolean" },
      },
      ["request_key"],
    ),
    outputSchema: { type: "object", required: ["stopped", "local_runtime"] },
    eventType: "magpie.local_stopped",
    errorCodes: ["insufficient_scope"],
  }),
  operationSpec({
    id: "magpie.save_provider",
    kind: "command",
    title: "Add or Update Magpie Upstream Provider",
    description:
      "Register or update an upstream LLM provider in Magpie via /v1/magpie/admin/provider/save (Org Admin only).",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "medium",
    redactInputPaths: ["api_key"],
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        provider_id: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,63}$" },
        name: nonBlankStr(120),
        preset: strSchema(64, 0),
        api_key: strSchema(4096, 0),
        chat_url: strSchema(512, 0),
        responses_url: strSchema(512, 0),
        anthropic_url: strSchema(512, 0),
        gemini_url: strSchema(512, 0),
        models: stringListSchema(128, 160),
        routing: { type: "string", enum: ["", "smart", "order", "rotate", "usage", "pace", "weight"] },
        fallback: stringListSchema(32, 160),
        dry_run: { type: "boolean" },
      },
      ["request_key", "provider_id", "name"],
    ),
    outputSchema: { type: "object", required: ["provider_id", "saved"] },
    eventType: "magpie.provider_saved",
    errorCodes: [
      "insufficient_scope",
      "invalid_input",
      "magpie_not_configured",
      "magpie_admin_required",
      "magpie_upstream_error",
    ],
  }),
  operationSpec({
    id: "magpie.toggle_provider",
    kind: "command",
    title: "Enable, Disable, Test, or Delete Magpie Provider",
    description: "Run an administrative action (on, off, test, delete) on an upstream Magpie provider.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "medium",
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        provider_id: nonBlankStr(64),
        action: { type: "string", enum: ["on", "off", "test", "delete"] },
        dry_run: { type: "boolean" },
      },
      ["request_key", "provider_id", "action"],
    ),
    outputSchema: { type: "object", required: ["provider_id", "action", "ok"] },
    eventType: "magpie.provider_toggled",
    errorCodes: [
      "insufficient_scope",
      "magpie_not_configured",
      "magpie_admin_required",
      "magpie_upstream_error",
    ],
  }),
  operationSpec({
    id: "magpie.save_routing_group",
    kind: "command",
    title: "Manage Magpie Routing Group",
    description:
      "Create, update, toggle, or delete a Magpie routing group (e.g. group/lab-default with smart/order/rotate/pace fallback).",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "medium",
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        action: { type: "string", enum: ["create", "update", "delete", "switch"] },
        group_id: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,63}$" },
        name: strSchema(120, 0),
        members: stringListSchema(64, 160),
        routing: { type: "string", enum: ["smart", "order", "rotate", "usage", "pace"] },
        on: { type: "boolean" },
        dry_run: { type: "boolean" },
      },
      ["request_key", "action", "group_id"],
    ),
    outputSchema: { type: "object", required: ["group_id", "ref", "action", "ok"] },
    eventType: "magpie.routing_group_saved",
    errorCodes: [
      "insufficient_scope",
      "conflict",
      "magpie_not_configured",
      "magpie_admin_required",
      "magpie_upstream_error",
    ],
  }),
]);

export function createPlugin(): PluginDefinition {
  registerDiscoveredAiBackendProvider("magpie", {
    get() {
      const detected = getCachedDesktopMagpie();
      if (!detected?.detected) return null;
      return {
        baseUrl: `${detected.url}/v1`,
        apiKey: detected.keyless ? "sk-gateway-local" : undefined,
        defaultModel: detected.first_model || undefined,
        version: detected.version,
      };
    },
    async refresh() {
      await probeRunningDesktopMagpie();
    },
  });
  return definePlugin({
    enabledByDefault: false,
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    sqlMigrations: MAGPIE_SQL_MIGRATIONS,
    sidecarProxy: (proxyCtx) => resolveMagpieWebConsoleTarget(proxyCtx.secrets, proxyCtx.allowHostDefaults),
    handlers: {
      "magpie.status": handleStatus,
      "magpie.list_models": handleListModels,
      "magpie.get_usage": handleGetUsage,
      "magpie.configure": handleConfigure,
      "magpie.start_local": handleStartLocal,
      "magpie.stop_local": handleStopLocal,
      "magpie.save_provider": handleSaveProvider,
      "magpie.toggle_provider": handleToggleProvider,
      "magpie.save_routing_group": handleSaveRoutingGroup,
    },
  });
}

export { createPlugin as createMagpiePlugin, MagpieClient };
export default createPlugin;
