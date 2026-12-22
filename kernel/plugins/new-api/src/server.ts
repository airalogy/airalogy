/**
 * Official `airalogy.new-api` Plugin (`ADR-007` + `ADR-008`).
 *
 * Pure New API (`QuantumNous/new-api`) sidecar integration (peer to `airalogy.magpie`):
 * - Embeds the authentic native New API React/TanStack Router console via `console_url`
 * - Provides programmatic channel, model, group, and usage operations (`new_api.*`)
 * - Registers automatically with `airalogy.ai-gateway/backends` and stores encrypted org-level
 *   gateway secrets (`NEW_API_BASE_URL`, `NEW_API_API_KEY`, `NEW_API_DEFAULT_MODEL`) so Airalogy
 *   (`airalogy.llm` & `airalogy.agents`) calls New API directly once configured — zero manual
 *   per-project binding or duplicate Airalogy bridge UI.
 */

import {
  AI_GATEWAY_BACKENDS_POINT,
  commandsManifest,
  definePlugin,
  extension,
  maskGatewayApiKey,
  newUlidId,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  strSchema,
  utcNowIso,
  type OperationContext,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";
import { NEW_API_ICON } from "./icon.js";
import {
  getLocalNewApiStatus,
  startLocalNewApi,
  stopLocalNewApi,
} from "./localProcess.js";
import {
  NewApiClient,
  normalizeNewApiUrl,
  type NewApiChannelSummary,
  type NewApiGroupInfo,
  type NewApiUsageStats,
} from "./newApiClient.js";

const PLUGIN_ID = "airalogy.new-api";
const RESOURCE_DOMAIN = `plugin:${PLUGIN_ID}`;
const PLUGIN_SCHEMA = "plugin_new_api";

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

export const NEW_API_SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_new_api_core",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "${PLUGIN_SCHEMA}"`,
      `CREATE TABLE IF NOT EXISTS "${PLUGIN_SCHEMA}"."gateway_connections" (
    org_id VARCHAR(128) PRIMARY KEY,
    internal_url VARCHAR(512) NOT NULL,
    public_url VARCHAR(512) NOT NULL,
    console_url VARCHAR(512) NOT NULL DEFAULT '',
    default_model VARCHAR(160) NOT NULL DEFAULT '',
    default_group VARCHAR(64) NOT NULL DEFAULT 'default',
    airalogy_public_url VARCHAR(512) NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    updated_by VARCHAR(160) NOT NULL,
    updated_at VARCHAR(64) NOT NULL
)`,
    ],
  },
];

interface ResolvedNewApiConfig {
  readonly source: "organization" | "environment" | "unconfigured";
  readonly internalUrl: string;
  readonly publicUrl: string;
  readonly consoleUrl: string;
  readonly defaultModel: string;
  readonly defaultGroup: string;
  readonly notes: string;
  readonly apiKey: string;
  readonly accessToken: string;
  readonly userId: string;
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

async function resolveNewApiConfig(ctx: OperationContext): Promise<ResolvedNewApiConfig> {
  const env = ctx.host.extensions?.allowHostDefaults === false ? () => "" : getEnv;
  const [rows, secrets] = await Promise.all([
    ctx.host.storage.queryRows(
      "SELECT * FROM {{table:gateway_connections}} WHERE org_id = :org_id LIMIT 1",
      { org_id: ctx.orgId },
    ),
    resolveOrgSecretsSafe(ctx),
  ]);
  const row = rows[0];
  const accessToken =
    (secrets.NEW_API_ACCESS_TOKEN ?? "").trim() || env("AIRALOGY_NEW_API_ACCESS_TOKEN");
  const apiKey = (secrets.NEW_API_API_KEY ?? "").trim() || env("AIRALOGY_NEW_API_RELAY_KEY");
  const userId = (secrets.NEW_API_USER_ID ?? "").trim() || env("AIRALOGY_NEW_API_USER_ID");
  const envPublic = env("AIRALOGY_NEW_API_PUBLIC_URL");
  const envConsole = env("AIRALOGY_NEW_API_WEB_URL") || envPublic;

  if (row && String(row.internal_url ?? "").trim()) {
    const internalUrl = normalizeNewApiUrl(String(row.internal_url));
    const publicUrl = String(row.public_url ?? "").trim()
      ? normalizeNewApiUrl(String(row.public_url))
      : envPublic
        ? normalizeNewApiUrl(envPublic)
        : internalUrl;
    const consoleUrl = String(row.console_url ?? "").trim()
      ? normalizeNewApiUrl(String(row.console_url))
      : envConsole
        ? normalizeNewApiUrl(envConsole)
        : publicUrl;
    return {
      source: "organization",
      internalUrl,
      publicUrl,
      consoleUrl,
      defaultModel:
        String(row.default_model ?? "").trim() ||
        (secrets.NEW_API_DEFAULT_MODEL ?? "").trim() ||
        env("AIRALOGY_NEW_API_DEFAULT_MODEL"),
      defaultGroup: String(row.default_group ?? "").trim() || "default",
      notes: String(row.notes ?? ""),
      apiKey,
      accessToken,
      userId,
      updatedBy: row.updated_by ? String(row.updated_by) : null,
      updatedAt: row.updated_at ? String(row.updated_at) : null,
    };
  }

  const envUrl = env("AIRALOGY_NEW_API_URL");
  if (envUrl) {
    const internalUrl = normalizeNewApiUrl(envUrl);
    const publicUrl = envPublic ? normalizeNewApiUrl(envPublic) : internalUrl;
    const consoleUrl = envConsole ? normalizeNewApiUrl(envConsole) : publicUrl;
    return {
      source: "environment",
      internalUrl,
      publicUrl,
      consoleUrl,
      defaultModel: env("AIRALOGY_NEW_API_DEFAULT_MODEL"),
      defaultGroup: env("AIRALOGY_NEW_API_DEFAULT_GROUP") || "default",
      notes: "Loaded from AIRALOGY_NEW_API_URL environment configuration.",
      apiKey,
      accessToken,
      userId,
      updatedBy: null,
      updatedAt: null,
    };
  }

  return {
    source: "unconfigured",
    internalUrl: "",
    publicUrl: "",
    consoleUrl: envConsole ? normalizeNewApiUrl(envConsole) : "",
    defaultModel: env("AIRALOGY_NEW_API_DEFAULT_MODEL"),
    defaultGroup: "default",
    notes: "",
    apiKey,
    accessToken,
    userId,
    updatedBy: null,
    updatedAt: null,
  };
}

function buildClient(cfg: ResolvedNewApiConfig): NewApiClient {
  if (!cfg.internalUrl) {
    throw new OperationError(
      "new_api_not_configured",
      "New API gateway is not configured yet. Configure AIRALOGY_NEW_API_URL or run `new_api.configure` as an Org Admin.",
      { statusCode: 412 },
    );
  }
  return new NewApiClient({
    baseUrl: cfg.internalUrl,
    accessToken: cfg.accessToken,
    userId: cfg.userId,
  });
}

async function requireOrgAdmin(ctx: OperationContext): Promise<void> {
  const role = await ctx.host.coreRead.getRole(ctx.orgId, ctx.actorId);
  if (role !== "admin") {
    throw new OperationError(
      "insufficient_scope",
      "Organization Admin role is required for New API administration.",
      { statusCode: 403 },
    );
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

// ---------------------------------------------------------------------------
// Operation Handlers
// ---------------------------------------------------------------------------

async function handleStatus(
  ctx: OperationContext,
  _args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const [cfg, coreRole, localStatus] = await Promise.all([
    resolveNewApiConfig(ctx),
    ctx.host.coreRead.getRole(ctx.orgId, ctx.actorId),
    ctx.host.extensions?.allowHostDefaults === false
      ? { installed: false, running: false, shared_host_restricted: true }
      : getLocalNewApiStatus(),
  ]);

  const callerIsAdmin = coreRole === "admin";
  let reachable = false;
  let version: string | null = null;
  let systemName: string | null = null;
  let quotaPerUnit = 500_000;
  let setupInitialized: boolean | null = null;
  let connectionError: string | null = null;
  let models: string[] = [];
  let groups: NewApiGroupInfo[] = [];
  let channels: NewApiChannelSummary[] = [];
  let usage: NewApiUsageStats | null = null;
  let apiAuthVerified = false;

  if (cfg.internalUrl) {
    const client = buildClient(cfg);
    try {
      const [status, setupRes] = await Promise.all([
        client.getStatus(),
        client.getSetup().catch(() => null),
      ]);
      reachable = true;
      version = status.version;
      systemName = status.system_name;
      quotaPerUnit = status.quota_per_unit;
      setupInitialized = setupRes ? setupRes.initialized : null;
    } catch (err) {
      connectionError = err instanceof Error ? err.message : String(err);
    }

    if (reachable && cfg.accessToken) {
      const [modelsRes, groupsRes, usageRes, channelsRes] = await Promise.allSettled([
        client.listModels(),
        client.listGroups(),
        client.getUsageStats({ isAdmin: callerIsAdmin, quotaPerUnit }),
        callerIsAdmin ? client.listChannels(0, 50) : Promise.resolve([] as NewApiChannelSummary[]),
      ]);
      if (modelsRes.status === "fulfilled") {
        models = modelsRes.value;
        apiAuthVerified = true;
      }
      if (groupsRes.status === "fulfilled") {
        groups = groupsRes.value;
        apiAuthVerified = true;
      }
      if (usageRes.status === "fulfilled") {
        usage = usageRes.value;
        apiAuthVerified = true;
      }
      if (channelsRes.status === "fulfilled") {
        channels = channelsRes.value;
      }
    }
  }

  const deploymentMode = localStatus.running
    ? "local_managed"
    : reachable
      ? "external"
      : localStatus.installed
        ? "local_ready"
        : "uninstalled";
  return {
    backend_id: "new-api",
    title: "New API",
    caller_is_admin: callerIsAdmin,
    local_runtime: {
      ...localStatus,
      deployment_mode: deploymentMode,
    },
    web_console: {
      available: Boolean(cfg.consoleUrl),
      allowed: callerIsAdmin,
      console_url: cfg.consoleUrl,
      embed_mode: "same-site-origin-iframe",
    },
    connection: {
      configured: Boolean(cfg.internalUrl),
      ready: Boolean(cfg.internalUrl && cfg.apiKey),
      reachable,
      source: cfg.source,
      internal_url: cfg.internalUrl,
      public_url: cfg.publicUrl,
      base_url: cfg.internalUrl ? `${cfg.internalUrl}/v1` : "",
      console_url: cfg.consoleUrl,
      default_model: cfg.defaultModel,
      default_group: cfg.defaultGroup,
      notes: cfg.notes,
      version,
      system_name: systemName,
      quota_per_unit: quotaPerUnit,
      setup_initialized: setupInitialized,
      api_key_configured: Boolean(cfg.apiKey),
      api_key_masked: maskGatewayApiKey(cfg.apiKey),
      access_token_configured: Boolean(cfg.accessToken),
      api_auth_verified: apiAuthVerified,
      error: connectionError,
      updated_by: cfg.updatedBy,
      updated_at: cfg.updatedAt,
    },
    models,
    groups,
    channels,
    usage,
  };
}

async function handleListModels(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const cfg = await resolveNewApiConfig(ctx);
  if (!cfg.internalUrl) {
    return { configured: false, count: 0, items: [] };
  }
  const client = buildClient(cfg);
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  const all = await client.listModels();
  const filtered = query ? all.filter((m) => m.toLowerCase().includes(query)) : all;
  return {
    configured: true,
    gateway_url: cfg.publicUrl,
    count: filtered.length,
    items: filtered.map((id) => ({ id })),
  };
}

async function handleGetUsage(
  ctx: OperationContext,
  _args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const cfg = await resolveNewApiConfig(ctx);
  const client = buildClient(cfg);
  const role = await ctx.host.coreRead.getRole(ctx.orgId, ctx.actorId);
  const status = await client.getStatus();
  const stats = await client.getUsageStats({
    isAdmin: role === "admin",
    quotaPerUnit: status.quota_per_unit,
  });
  return {
    quota_per_unit: status.quota_per_unit,
    stats,
  };
}

async function handleConfigure(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);
  const existing = await resolveNewApiConfig(ctx);

  const internalUrl = normalizeNewApiUrl(String(args.internal_url ?? ""));
  if (!internalUrl) {
    throw new OperationError("invalid_input", "internal_url is required.", { statusCode: 422 });
  }
  const publicUrl = args.public_url ? normalizeNewApiUrl(String(args.public_url)) : internalUrl;
  const consoleUrl = args.console_url ? normalizeNewApiUrl(String(args.console_url)) : publicUrl;
  const defaultModel =
    args.default_model !== undefined ? String(args.default_model).trim() : existing.defaultModel;
  const defaultGroup =
    typeof args.default_group === "string" && args.default_group.trim()
      ? args.default_group.trim()
      : existing.defaultGroup || "default";
  const notes = args.notes !== undefined ? String(args.notes).trim() : existing.notes;
  const providedApiKey = typeof args.api_key === "string" ? args.api_key.trim() : "";
  const providedAccessToken =
    typeof args.access_token === "string" ? args.access_token.trim() : "";
  const providedUserId = typeof args.user_id === "string" ? args.user_id.trim() : "";
  const verify = args.verify !== false;

  const effectiveAccessToken = providedAccessToken || existing.accessToken;
  const effectiveUserId = providedUserId || existing.userId;
  let effectiveApiKey = providedApiKey || existing.apiKey;

  let reachable = false;
  let version: string | null = null;
  let systemName: string | null = null;
  let verifyError: string | null = null;

  const client = new NewApiClient({
    baseUrl: internalUrl,
    accessToken: effectiveAccessToken,
    userId: effectiveUserId,
  });

  if (verify) {
    try {
      const status = await client.getStatus();
      reachable = true;
      version = status.version;
      systemName = status.system_name;
    } catch (err) {
      verifyError = err instanceof Error ? err.message : String(err);
      if (args.require_reachable === true) {
        throw err;
      }
    }
  }

  // If no explicit sk-... relay key was supplied, automatically provision one via New API PAT when possible!
  if (!ctx.dryRun && !providedApiKey && !existing.apiKey && effectiveAccessToken && reachable) {
    try {
      const created = await client.createTokenAndRevealKey({
        name: `airalogy-relay-${ctx.orgId}`.slice(0, 48),
        remainQuota: 0,
        unlimitedQuota: true,
        expiredTime: -1,
        models: [],
        group: defaultGroup,
      });
      effectiveApiKey = created.key;
    } catch {
      // Admin can supply an sk-... key manually if PAT lacks token-create privilege
    }
  }

  let resolvedDefaultModel = defaultModel;
  if (!resolvedDefaultModel && reachable && effectiveAccessToken) {
    try {
      const discovered = await client.listModels();
      if (discovered.length > 0) {
        resolvedDefaultModel = discovered[0]!;
      }
    } catch {
      // ignore optional model auto-detection failure
    }
  }

  const now = utcNowIso();
  if (!ctx.dryRun) {
    await ctx.host.storage.executeSql(
      `INSERT INTO {{table:gateway_connections}}
        (org_id, internal_url, public_url, console_url, default_model, default_group, airalogy_public_url, notes, updated_by, updated_at)
       VALUES
        (:org_id, :internal_url, :public_url, :console_url, :default_model, :default_group, '', :notes, :updated_by, :updated_at)
       ON CONFLICT (org_id) DO UPDATE SET
        internal_url = EXCLUDED.internal_url,
        public_url = EXCLUDED.public_url,
        console_url = EXCLUDED.console_url,
        default_model = EXCLUDED.default_model,
        default_group = EXCLUDED.default_group,
        notes = EXCLUDED.notes,
        updated_by = EXCLUDED.updated_by,
        updated_at = EXCLUDED.updated_at`,
      {
        org_id: ctx.orgId,
        internal_url: internalUrl,
        public_url: publicUrl,
        console_url: consoleUrl,
        default_model: resolvedDefaultModel,
        default_group: defaultGroup,
        notes,
        updated_by: ctx.actorId,
        updated_at: now,
      },
    );

    await setOrDeleteOrgSecret(ctx, "napi_url", "NEW_API_BASE_URL", `${internalUrl}/v1`);
    if (resolvedDefaultModel || args.default_model !== undefined) {
      await setOrDeleteOrgSecret(ctx, "napi_model", "NEW_API_DEFAULT_MODEL", resolvedDefaultModel);
    }
    if (effectiveApiKey) {
      await setOrDeleteOrgSecret(ctx, "napi_key", "NEW_API_API_KEY", effectiveApiKey);
    }
    if (providedAccessToken) {
      await setOrDeleteOrgSecret(ctx, "napi_pat", "NEW_API_ACCESS_TOKEN", providedAccessToken);
    }
    if (providedUserId) {
      await setOrDeleteOrgSecret(ctx, "napi_uid", "NEW_API_USER_ID", providedUserId);
    }
  }

  return {
    org_id: ctx.orgId,
    internal_url: internalUrl,
    public_url: publicUrl,
    base_url: `${internalUrl}/v1`,
    console_url: consoleUrl,
    default_model: resolvedDefaultModel,
    default_group: defaultGroup,
    api_key_configured: Boolean(effectiveApiKey),
    api_key_masked: maskGatewayApiKey(effectiveApiKey),
    reachable,
    version,
    system_name: systemName,
    error: verifyError,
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
  const [cfg, localBefore] = await Promise.all([
    resolveNewApiConfig(ctx),
    getLocalNewApiStatus(),
  ]);

  if (!localBefore.installed) {
    throw new OperationError(
      "new_api_binary_not_installed",
      "Native 'new-api' binary was not found. Install it to ~/.local/bin/new-api (or set AIRALOGY_NEW_API_BIN), or connect an external/Docker New API URL.",
      { statusCode: 422 },
    );
  }

  const forceLocal = Boolean(args.force_local ?? false);
  if (!localBefore.running && !forceLocal && cfg.internalUrl) {
    try {
      await buildClient(cfg).getStatus();
      throw new OperationError(
        "new_api_external_active",
        `An external New API instance is already reachable at ${cfg.internalUrl}. Stop it first or pass force_local=true to switch to the local native binary.`,
        { statusCode: 409 },
      );
    } catch (err) {
      if (err instanceof OperationError) throw err;
      // External URL is unreachable -> safe to launch local binary
    }
  }

  const port = typeof args.port === "number" ? args.port : undefined;
  if (ctx.dryRun) {
    return {
      dry_run: true,
      started: false,
      local_runtime: {
        ...localBefore,
        port: port ?? localBefore.port,
        deployment_mode: localBefore.running ? "local_managed" : "local_ready",
      },
    };
  }

  let launched;
  try {
    launched = await startLocalNewApi({ port });
  } catch (err) {
    throw new OperationError(
      "new_api_local_start_failed",
      err instanceof Error ? err.message : String(err),
      { statusCode: 500 },
    );
  }

  const configured = await handleConfigure(ctx, {
    request_key: buildChildRequestKey(ctx.requestKey, "local_cfg"),
    internal_url: launched.internalUrl,
    public_url: launched.internalUrl,
    console_url: launched.consoleUrl,
    ...(typeof args.default_model === "string" && args.default_model.trim()
      ? { default_model: args.default_model.trim() }
      : {}),
    notes: "Managed local native New API binary (zero Docker).",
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
    const cur = await getLocalNewApiStatus();
    return {
      dry_run: true,
      stopped: false,
      local_runtime: {
        ...cur,
        deployment_mode: cur.running ? "local_managed" : cur.installed ? "local_ready" : "uninstalled",
      },
    };
  }
  const { stopped, status } = await stopLocalNewApi();
  return {
    stopped,
    local_runtime: {
      ...status,
      deployment_mode: status.installed ? "local_ready" : "uninstalled",
    },
  };
}

async function handleCreateChannel(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);
  const cfg = await resolveNewApiConfig(ctx);
  const client = buildClient(cfg);
  const name = String(args.name ?? "").trim();
  const apiKey = String(args.api_key ?? "").trim();
  const models = normalizeStringArray(args.models);
  if (!name || !apiKey || models.length === 0) {
    throw new OperationError("invalid_input", "name, api_key, and non-empty models[] are required.", {
      statusCode: 422,
    });
  }
  const channelType = Number(args.channel_type ?? 1);
  const baseUrl = typeof args.base_url === "string" ? args.base_url.trim() : "";
  const group = typeof args.group === "string" && args.group.trim() ? args.group.trim() : "default";
  const priority = Number(args.priority ?? 0);
  const weight = Number(args.weight ?? 0);

  if (!ctx.dryRun) {
    await client.createChannel({
      name,
      type: channelType,
      key: apiKey,
      baseUrl,
      models,
      group,
      priority,
      weight,
    });
  }

  return {
    name,
    channel_type: channelType,
    models,
    group,
    created: true,
  };
}

// ---------------------------------------------------------------------------
// Manifest & Plugin Definition
// ---------------------------------------------------------------------------

const DESCRIPTION =
  "New API (QuantumNous/new-api) multi-channel LLM hub plugin for Airalogy 2.1, embedding the native New API console and plugging automatically into Airalogy's unified AI Gateway.";

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "new-api",
  name: "New API",
  description: DESCRIPTION,
  icon: NEW_API_ICON,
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
      title: "New API",
      description: "Configure and operate the New API sidecar and its embedded native Web UI.",
    },
  ],
  postgresSchema: PLUGIN_SCHEMA,
  migrationsDir: "migrations",
  extensions: [
    extension(AI_GATEWAY_BACKENDS_POINT, "new-api", {
      backend_id: "new-api",
      title: "New API",
      description: "Multi-channel LLM aggregation, quota & token management sidecar (QuantumNous/new-api).",
      category: "gateway_sidecar",
      icon: NEW_API_ICON,
      route_hash: "#new-api",
      status_operation: "new_api.status",
      models_operation: "new_api.list_models",
      secret_prefix: "NEW_API",
      env_url_var: "AIRALOGY_NEW_API_URL",
      env_url_append_v1: true,
      env_key_vars: ["AIRALOGY_NEW_API_RELAY_KEY"],
      env_model_var: "AIRALOGY_NEW_API_DEFAULT_MODEL",
      priority: 30,
    }),
  ],
  webRoutes: [
    {
      path: "/projects/:projectId/new-api",
      entry_esm: "@airalogy/plugin-new-api",
      contract: "dom-mount-v1",
      required_domain: RESOURCE_DOMAIN,
    },
  ],
  menus: [
    {
      id: "project_new_api",
      slot: "project.sidebar",
      group: "tools",
      label: "New API",
      icon: "activity",
      route_path: "/projects/:projectId/new-api",
      order: 245,
    },
  ],
  hasCommands: true,
});

export const COMMAND_MANIFEST: Record<string, unknown> = commandsManifest(PLUGIN_ID, [
  operationSpec({
    id: "new_api.status",
    kind: "query",
    title: "New API Connection & Console Status",
    description:
      "Retrieve New API connection status, embedded console URL, available models, groups, channels, and usage stats.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema({}, []),
    outputSchema: { type: "object", required: ["connection", "web_console", "models"] },
    eventType: "new_api.status_queried",
    recordPayloadDigest: false,
    errorCodes: ["insufficient_scope"],
  }),
  operationSpec({
    id: "new_api.list_models",
    kind: "query",
    title: "List New API Models",
    description: "List enabled models exposed by the connected New API gateway.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema({ query: strSchema(120, 0) }, []),
    outputSchema: { type: "object", required: ["items"] },
    eventType: "new_api.models_listed",
    recordPayloadDigest: false,
    errorCodes: ["new_api_unreachable", "new_api_auth_required", "insufficient_scope"],
  }),
  operationSpec({
    id: "new_api.get_usage",
    kind: "query",
    title: "Query New API Usage Stats",
    description: "Query quota consumption, RPM, TPM, and estimated USD spend from New API.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema({}, []),
    outputSchema: { type: "object", required: ["stats"] },
    eventType: "new_api.usage_queried",
    recordPayloadDigest: false,
    errorCodes: ["new_api_unreachable", "new_api_auth_required", "insufficient_scope"],
  }),
  operationSpec({
    id: "new_api.configure",
    kind: "command",
    title: "Configure New API Connection",
    description:
      "Configure New API URL, relay API key (or management PAT for automatic relay token provisioning), console URL, and default model. Automatically makes New API available to Airalogy's unified AI Gateway.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "medium",
    redactInputPaths: ["api_key", "access_token"],
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        internal_url: nonBlankStr(512),
        public_url: strSchema(512, 0),
        console_url: strSchema(512, 0),
        api_key: strSchema(512, 0),
        access_token: strSchema(512, 0),
        user_id: strSchema(64, 0),
        default_model: strSchema(160, 0),
        default_group: strSchema(64, 0),
        notes: strSchema(1000, 0),
        verify: { type: "boolean" },
        require_reachable: { type: "boolean" },
        dry_run: { type: "boolean" },
      },
      ["request_key", "internal_url"],
    ),
    outputSchema: { type: "object", required: ["internal_url", "public_url", "reachable"] },
    eventType: "new_api.configured",
    errorCodes: ["insufficient_scope", "invalid_input", "invalid_gateway_url", "new_api_unreachable"],
  }),
  operationSpec({
    id: "new_api.start_local",
    kind: "command",
    title: "Start Local Native New API Binary",
    description:
      "Start the locally installed native New API single binary (zero Docker) on 127.0.0.1 with isolated SQLite storage and connect Airalogy's AI Gateway.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "medium",
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        port: { type: "integer", minimum: 1024, maximum: 65535 },
        default_model: strSchema(160, 0),
        force_local: { type: "boolean" },
        dry_run: { type: "boolean" },
      },
      ["request_key"],
    ),
    outputSchema: { type: "object", required: ["started", "local_runtime"] },
    eventType: "new_api.local_started",
    errorCodes: [
      "insufficient_scope",
      "new_api_binary_not_installed",
      "new_api_external_active",
      "new_api_local_start_failed",
    ],
  }),
  operationSpec({
    id: "new_api.stop_local",
    kind: "command",
    title: "Stop Local Native New API Binary",
    description: "Gracefully stop the locally managed New API binary process (does not affect remote or Docker instances).",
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
    eventType: "new_api.local_stopped",
    errorCodes: ["insufficient_scope"],
  }),
  operationSpec({
    id: "new_api.create_channel",
    kind: "command",
    title: "Create New API Upstream Channel",
    description:
      "Register an upstream LLM provider channel in New API (Org Admin only; upstream api_key is never persisted in Airalogy).",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "medium",
    redactInputPaths: ["api_key"],
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        name: nonBlankStr(120),
        channel_type: { type: "integer", minimum: 1, maximum: 200 },
        api_key: nonBlankStr(512),
        base_url: strSchema(512, 0),
        models: stringListSchema(128, 160),
        group: strSchema(64, 0),
        priority: { type: "integer", minimum: -1000, maximum: 100000 },
        weight: { type: "integer", minimum: 0, maximum: 10000 },
        dry_run: { type: "boolean" },
      },
      ["request_key", "name", "api_key", "models"],
    ),
    outputSchema: { type: "object", required: ["name", "created"] },
    eventType: "new_api.channel_created",
    errorCodes: ["insufficient_scope", "new_api_not_configured", "new_api_auth_required", "new_api_upstream_error"],
  }),
]);

export function createPlugin(): PluginDefinition {
  return definePlugin({
    enabledByDefault: false,
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    sqlMigrations: NEW_API_SQL_MIGRATIONS,
    handlers: {
      "new_api.status": handleStatus,
      "new_api.list_models": handleListModels,
      "new_api.get_usage": handleGetUsage,
      "new_api.configure": handleConfigure,
      "new_api.start_local": handleStartLocal,
      "new_api.stop_local": handleStopLocal,
      "new_api.create_channel": handleCreateChannel,
    },
  });
}

export { createPlugin as createNewApiPlugin, NewApiClient };
export default createPlugin;
