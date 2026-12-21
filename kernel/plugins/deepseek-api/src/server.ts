/**
 * Official L1 `airalogy.deepseek-api` Provider Plugin (`ADR-007` + `ADR-008`).
 *
 * First-class standalone DeepSeek Official API provider (peer to `airalogy.magpie` and
 * `airalogy.new-api`):
 * - Registers dynamically with `airalogy.ai-gateway/backends` (`category: "vendor_api"`,
 *   `fixed_base_url: "https://api.deepseek.com/v1"`, `priority: 5`) so enabling or disabling
 *   this plugin cleanly adds or removes DeepSeek across AI Gateway, Protocol LLM Reports, and
 *   Agent Co-Pilot with ZERO core coupling.
 * - Single-key setup (`DEEPSEEK_API_KEY`) unlocks BOTH:
 *     1. `https://api.deepseek.com/anthropic` — DeepSeek Harness native `deepseek-official` engine
 *        (1M context, 256K output, vision, KV-cache extensions, reasoningEffort, built-in web search).
 *     2. `https://api.deepseek.com/v1` — Protocol LLM Reports (`airalogy.llm`) & live `/models` discovery.
 * - Multi-key pool (`key_pool` table backed by AES-256-GCM org secrets) with primary selection,
 *   per-key enable/disable, connectivity verification, and live `/user/balance` telemetry.
 */

import {
  AI_GATEWAY_BACKENDS_POINT,
  commandsManifest,
  DEEPSEEK_DEFAULT_MODEL,
  DEEPSEEK_OFFICIAL_ANTHROPIC_URL,
  DEEPSEEK_OFFICIAL_BASE_URL,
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
  type AiGatewayModelDescriptor,
  type OperationContext,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";
import {
  consultOperation, prepareConsultation, researchOperation, researchSkills, researchTools, runResearchTool,
} from "./research.js";
import { DEEPSEEK_API_ICON } from "./icon.js";

const PLUGIN_ID = "airalogy.deepseek-api";
const RESOURCE_DOMAIN = `plugin:${PLUGIN_ID}`;
const PLUGIN_SCHEMA = "plugin_deepseek_api";

export const DEEPSEEK_CURATED_CATALOG: ReadonlyArray<AiGatewayModelDescriptor> = [
  {
    id: "deepseek-flash",
    label: "DeepSeek-V4.1-Flash",
    badge: "1M · Vision",
    context_window: "1M",
    vision: true,
    reasoning: true,
  },
  {
    id: "deepseek-v4-pro",
    label: "DeepSeek-V4-Pro",
    badge: "1M · Reasoning",
    context_window: "1M",
    vision: false,
    reasoning: true,
  },
];

function getEnv(ctx: OperationContext, name: string): string {
  if (ctx.host.extensions?.allowHostDefaults === false) return "";
  const proc = (
    globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }
  ).process;
  return (proc?.env?.[name] ?? "").trim();
}

function getApiRoot(ctx: OperationContext): string {
  const override = getEnv(ctx, "AIRALOGY_DEEPSEEK_API_BASE").replace(/\/+$/, "");
  return override || "https://api.deepseek.com";
}

function getOpenAiEndpoint(ctx: OperationContext): string {
  const override = getEnv(ctx, "AIRALOGY_DEEPSEEK_API_BASE").replace(/\/+$/, "");
  return override ? `${override}/v1` : DEEPSEEK_OFFICIAL_BASE_URL;
}

function getAnthropicEndpoint(ctx: OperationContext): string {
  const override = getEnv(ctx, "AIRALOGY_DEEPSEEK_API_BASE").replace(/\/+$/, "");
  return override ? `${override}/anthropic` : DEEPSEEK_OFFICIAL_ANTHROPIC_URL;
}

function nonBlankStr(maxLength = 160, minLength = 1): Record<string, unknown> {
  return { type: "string", minLength, maxLength, pattern: "\\S" };
}

function buildChildRequestKey(baseKey: string | null, suffix: string): string {
  const prefix = (baseKey ?? newUlidId("rk")).slice(0, 96);
  return `${prefix}:${suffix}`.slice(0, 128);
}

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => String(v ?? "").trim()).filter(Boolean))];
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const DEEPSEEK_API_SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_deepseek_api_core",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "${PLUGIN_SCHEMA}"`,
      `CREATE TABLE IF NOT EXISTS "${PLUGIN_SCHEMA}"."settings" (
    org_id VARCHAR(128) PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1,
    default_model VARCHAR(160) NOT NULL DEFAULT 'deepseek-flash',
    enabled_models_json TEXT NOT NULL DEFAULT '[]',
    custom_models_json TEXT NOT NULL DEFAULT '[]',
    discovered_models_json TEXT NOT NULL DEFAULT '[]',
    last_balance_json TEXT NOT NULL DEFAULT '',
    updated_by VARCHAR(160) NOT NULL,
    updated_at VARCHAR(64) NOT NULL
)`,
      `CREATE TABLE IF NOT EXISTS "${PLUGIN_SCHEMA}"."key_pool" (
    key_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    label VARCHAR(120) NOT NULL DEFAULT '',
    secret_key_name VARCHAR(64) NOT NULL,
    masked_preview VARCHAR(64) NOT NULL DEFAULT '',
    is_primary INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_status VARCHAR(32) NOT NULL DEFAULT 'untested',
    last_error TEXT NOT NULL DEFAULT '',
    last_tested_at VARCHAR(64) NOT NULL DEFAULT '',
    created_at VARCHAR(64) NOT NULL
)`,
      `CREATE INDEX IF NOT EXISTS "idx_deepseek_key_pool_org" ON "${PLUGIN_SCHEMA}"."key_pool" (org_id, is_primary DESC, created_at ASC)`,
    ],
  },
];

interface SettingsRow {
  org_id: string;
  enabled: number;
  default_model: string;
  enabled_models_json: string;
  custom_models_json: string;
  discovered_models_json: string;
  last_balance_json: string;
  updated_by: string;
  updated_at: string;
}

interface KeyPoolRow {
  key_id: string;
  org_id: string;
  label: string;
  secret_key_name: string;
  masked_preview: string;
  is_primary: number;
  enabled: number;
  last_status: string;
  last_error: string;
  last_tested_at: string;
  created_at: string;
}

interface DeepSeekBalanceInfo {
  currency: string;
  total_balance: string;
  granted_balance?: string;
  topped_up_balance?: string;
}

interface DeepSeekBalanceSnapshot {
  is_available: boolean;
  balances: DeepSeekBalanceInfo[];
  summary: string;
  checked_at: string;
}

async function requireOrgAdmin(ctx: OperationContext): Promise<void> {
  const role = await ctx.host.coreRead.getRole(ctx.orgId, ctx.actorId);
  if (role !== "admin") {
    throw new OperationError(
      "insufficient_scope",
      "Organization administrator role is required to manage DeepSeek API keys and settings.",
      { statusCode: 403 },
    );
  }
}

async function resolveOrgSecretsSafe(ctx: OperationContext): Promise<Record<string, string>> {
  if (!ctx.host.projectSecrets) return {};
  try {
    return await ctx.host.projectSecrets.resolve(ctx.orgId, null);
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

async function readSettings(ctx: OperationContext): Promise<SettingsRow | null> {
  const rows = await ctx.host.storage.queryRows(
    `SELECT org_id, enabled, default_model, enabled_models_json, custom_models_json,
            discovered_models_json, last_balance_json, updated_by, updated_at
     FROM {{table:settings}}
     WHERE org_id = :org_id`,
    { org_id: ctx.orgId },
  );
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    org_id: String(r.org_id ?? ctx.orgId),
    enabled: Number(r.enabled ?? 1),
    default_model: String(r.default_model ?? DEEPSEEK_DEFAULT_MODEL) || DEEPSEEK_DEFAULT_MODEL,
    enabled_models_json: String(r.enabled_models_json ?? "[]"),
    custom_models_json: String(r.custom_models_json ?? "[]"),
    discovered_models_json: String(r.discovered_models_json ?? "[]"),
    last_balance_json: String(r.last_balance_json ?? ""),
    updated_by: String(r.updated_by ?? ""),
    updated_at: String(r.updated_at ?? ""),
  };
}

async function readKeyPool(ctx: OperationContext): Promise<KeyPoolRow[]> {
  const rows = await ctx.host.storage.queryRows(
    `SELECT key_id, org_id, label, secret_key_name, masked_preview, is_primary, enabled,
            last_status, last_error, last_tested_at, created_at
     FROM {{table:key_pool}}
     WHERE org_id = :org_id
     ORDER BY is_primary DESC, created_at ASC`,
    { org_id: ctx.orgId },
  );
  return rows.map((r) => ({
    key_id: String(r.key_id ?? ""),
    org_id: String(r.org_id ?? ctx.orgId),
    label: String(r.label ?? ""),
    secret_key_name: String(r.secret_key_name ?? ""),
    masked_preview: String(r.masked_preview ?? ""),
    is_primary: Number(r.is_primary ?? 0),
    enabled: Number(r.enabled ?? 1),
    last_status: String(r.last_status ?? "untested"),
    last_error: String(r.last_error ?? ""),
    last_tested_at: String(r.last_tested_at ?? ""),
    created_at: String(r.created_at ?? ""),
  }));
}

async function upsertSettings(
  ctx: OperationContext,
  data: {
    enabled: boolean;
    defaultModel: string;
    enabledModels: string[];
    customModels: string[];
    discoveredModels: string[];
    lastBalance: DeepSeekBalanceSnapshot | null;
  },
): Promise<void> {
  const now = utcNowIso();
  await ctx.host.storage.executeSql(
    `INSERT INTO {{table:settings}}
      (org_id, enabled, default_model, enabled_models_json, custom_models_json,
       discovered_models_json, last_balance_json, updated_by, updated_at)
     VALUES
      (:org_id, :enabled, :default_model, :enabled_models_json, :custom_models_json,
       :discovered_models_json, :last_balance_json, :updated_by, :updated_at)
     ON CONFLICT (org_id) DO UPDATE SET
      enabled = EXCLUDED.enabled,
      default_model = EXCLUDED.default_model,
      enabled_models_json = EXCLUDED.enabled_models_json,
      custom_models_json = EXCLUDED.custom_models_json,
      discovered_models_json = EXCLUDED.discovered_models_json,
      last_balance_json = EXCLUDED.last_balance_json,
      updated_by = EXCLUDED.updated_by,
      updated_at = EXCLUDED.updated_at`,
    {
      org_id: ctx.orgId,
      enabled: data.enabled ? 1 : 0,
      default_model: data.defaultModel || DEEPSEEK_DEFAULT_MODEL,
      enabled_models_json: JSON.stringify(data.enabledModels),
      custom_models_json: JSON.stringify(data.customModels),
      discovered_models_json: JSON.stringify(data.discoveredModels),
      last_balance_json: data.lastBalance ? JSON.stringify(data.lastBalance) : "",
      updated_by: ctx.actorId,
      updated_at: now,
    },
  );
}

async function probeDeepSeekModels(
  ctx: OperationContext,
  apiKey: string,
  timeoutMs = 5500,
): Promise<{ reachable: boolean; models: string[]; statusCode?: number; error: string | null }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const resp = await fetch(`${getOpenAiEndpoint(ctx)}/models`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
        "User-Agent": "Airalogy-DeepSeek-Plugin/2.1",
      },
      signal: ac.signal,
    });
    if (resp.status >= 400) {
      let detail = `HTTP ${resp.status}`;
      if (resp.status === 401) detail = "HTTP 401 Unauthorized (invalid API key)";
      else if (resp.status === 402) detail = "HTTP 402 Insufficient Balance";
      return { reachable: false, models: [], statusCode: resp.status, error: detail };
    }
    const body = (await resp.json().catch(() => ({}))) as { data?: Array<{ id?: unknown }> };
    const models = Array.isArray(body.data)
      ? body.data.map((m) => String(m.id ?? "").trim()).filter(Boolean)
      : [];
    return { reachable: true, models, statusCode: resp.status, error: null };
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

async function probeDeepSeekBalance(
  ctx: OperationContext,
  apiKey: string,
  timeoutMs = 4500,
): Promise<DeepSeekBalanceSnapshot | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const resp = await fetch(`${getApiRoot(ctx)}/user/balance`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
        "User-Agent": "Airalogy-DeepSeek-Plugin/2.1",
      },
      signal: ac.signal,
    });
    if (!resp.ok) return null;
    const raw = (await resp.json().catch(() => null)) as {
      is_available?: unknown;
      balance_infos?: Array<{
        currency?: unknown;
        total_balance?: unknown;
        granted_balance?: unknown;
        topped_up_balance?: unknown;
      }>;
    } | null;
    if (!raw || typeof raw !== "object") return null;
    const isAvailable = raw.is_available !== false;
    const infos: DeepSeekBalanceInfo[] = Array.isArray(raw.balance_infos)
      ? raw.balance_infos
          .map((item) => ({
            currency: String(item.currency ?? "").trim() || "CNY",
            total_balance: String(item.total_balance ?? "0.00").trim(),
            ...(item.granted_balance !== undefined
              ? { granted_balance: String(item.granted_balance) }
              : {}),
            ...(item.topped_up_balance !== undefined
              ? { topped_up_balance: String(item.topped_up_balance) }
              : {}),
          }))
          .filter((b) => Boolean(b.total_balance))
      : [];
    const summary = infos.length
      ? infos.map((b) => `${b.currency} ${b.total_balance}`).join(" · ")
      : isAvailable
        ? "Available"
        : "Balance exhausted";
    return {
      is_available: isAvailable,
      balances: infos,
      summary,
      checked_at: utcNowIso(),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface CatalogModelEntry {
  id: string;
  label: string;
  badge: string;
  context_window: string;
  vision: boolean;
  reasoning: boolean;
  source: "curated" | "discovered" | "custom";
  enabled: boolean;
  is_default: boolean;
}

function buildModelCatalog(params: {
  defaultModel: string;
  enabledModels: string[];
  customModels: string[];
  discoveredModels: string[];
}): CatalogModelEntry[] {
  const defaultId = params.defaultModel || DEEPSEEK_DEFAULT_MODEL;
  const enabledSet = new Set(params.enabledModels);
  const filterByEnabled = enabledSet.size > 0;
  const seen = new Set<string>();
  const out: CatalogModelEntry[] = [];

  const isModelEnabled = (id: string) =>
    !filterByEnabled || enabledSet.has(id) || id === defaultId;

  for (const curated of DEEPSEEK_CURATED_CATALOG) {
    seen.add(curated.id);
    out.push({
      id: curated.id,
      label: curated.label ?? curated.id,
      badge: curated.badge ?? "",
      context_window: curated.context_window ?? "1M",
      vision: Boolean(curated.vision),
      reasoning: Boolean(curated.reasoning),
      source: "curated",
      enabled: isModelEnabled(curated.id),
      is_default: curated.id === defaultId,
    });
  }

  for (const id of params.discoveredModels) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: id,
      badge: id.includes("reasoner") ? "Reasoning" : "API",
      context_window: id.includes("v4") || id.includes("flash") ? "1M" : "128K",
      vision: false,
      reasoning: id.includes("reasoner") || id.includes("r1"),
      source: "discovered",
      enabled: isModelEnabled(id),
      is_default: id === defaultId,
    });
  }

  for (const id of params.customModels) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: id,
      badge: "Custom",
      context_window: "",
      vision: false,
      reasoning: false,
      source: "custom",
      enabled: isModelEnabled(id),
      is_default: id === defaultId,
    });
  }

  return out;
}

/**
 * Re-synchronizes the active `DEEPSEEK_API_KEY` org secret from the highest-priority enabled row
 * in `key_pool` so `resolveAiGatewayRuntime`, `airalogy.llm`, and `DeepSeek Harness` resolve
 * instantly with zero extra DB queries.
 */
async function syncPrimaryKeySecret(
  ctx: OperationContext,
  keys: KeyPoolRow[],
  secrets: Record<string, string>,
): Promise<KeyPoolRow | null> {
  const enabledKeys = keys.filter((k) => k.enabled === 1 && Boolean(secrets[k.secret_key_name]));
  let primary = enabledKeys.find((k) => k.is_primary === 1) ?? enabledKeys[0] ?? null;

  if (primary && primary.is_primary !== 1) {
    await ctx.host.storage.executeSql(
      `UPDATE {{table:key_pool}} SET is_primary = 0 WHERE org_id = :org_id`,
      { org_id: ctx.orgId },
    );
    await ctx.host.storage.executeSql(
      `UPDATE {{table:key_pool}} SET is_primary = 1 WHERE key_id = :key_id AND org_id = :org_id`,
      { key_id: primary.key_id, org_id: ctx.orgId },
    );
    primary = { ...primary, is_primary: 1 };
  }

  const activeRawKey = primary ? (secrets[primary.secret_key_name] ?? "") : "";
  await setOrDeleteOrgSecret(ctx, "ds_primary_key", "DEEPSEEK_API_KEY", activeRawKey);
  return primary;
}

function buildStatusPayload(ctx: OperationContext, params: {
  callerIsAdmin: boolean;
  settings: SettingsRow | null;
  keys: KeyPoolRow[];
  secrets: Record<string, string>;
}): Record<string, unknown> {
  const enabled = params.settings ? params.settings.enabled === 1 : params.secrets.DEEPSEEK_ENABLED !== "false";
  const defaultModel =
    params.settings?.default_model ||
    params.secrets.DEEPSEEK_DEFAULT_MODEL ||
    getEnv(ctx, "DEEPSEEK_MODEL") ||
    DEEPSEEK_DEFAULT_MODEL;
  const enabledModels = safeJsonParse<string[]>(params.settings?.enabled_models_json, []);
  const customModels = safeJsonParse<string[]>(params.settings?.custom_models_json, []);
  const discoveredModels = safeJsonParse<string[]>(params.settings?.discovered_models_json, []);
  const lastBalance = safeJsonParse<DeepSeekBalanceSnapshot | null>(
    params.settings?.last_balance_json,
    null,
  );

  const envKey = getEnv(ctx, "DEEPSEEK_API_KEY");
  const orgKey = (params.secrets.DEEPSEEK_API_KEY ?? "").trim();

  const poolItems = params.keys.map((k) => ({
    key_id: k.key_id,
    label: k.label || "DeepSeek API Key",
    masked_preview: k.masked_preview || maskGatewayApiKey(params.secrets[k.secret_key_name] ?? ""),
    is_primary: k.is_primary === 1,
    enabled: k.enabled === 1,
    last_status: k.last_status,
    last_error: k.last_error || null,
    last_tested_at: k.last_tested_at || null,
    created_at: k.created_at,
    source: "key_pool" as const,
  }));

  // If a raw org secret DEEPSEEK_API_KEY exists outside key_pool (e.g., pre-upgrade), surface it
  const hasPoolBacking = poolItems.some((k) => k.enabled && Boolean(k.masked_preview));
  const legacyOrgKey = !hasPoolBacking && Boolean(orgKey);
  const activeKey = orgKey || (poolItems.length === 0 ? envKey : "");
  const activeMasked = maskGatewayApiKey(activeKey);
  const configured = Boolean(activeKey) || poolItems.length > 0;
  const ready = enabled && Boolean(activeKey);

  const models = buildModelCatalog({
    defaultModel,
    enabledModels,
    customModels,
    discoveredModels,
  });

  const primaryRow = poolItems.find((k) => k.is_primary && k.enabled) ?? poolItems[0] ?? null;
  const reachable =
    primaryRow?.last_status === "ok"
      ? true
      : primaryRow?.last_status === "error"
        ? false
        : null;

  return {
    caller_is_admin: params.callerIsAdmin,
    research_enabled: params.secrets.DEEPSEEK_RESEARCH_ENABLED !== "false",
    enabled,
    configured,
    ready,
    default_model: defaultModel,
    active_key_masked: activeMasked,
    source:
      poolItems.length > 0 || legacyOrgKey
        ? "org_secrets"
        : envKey
          ? "environment"
          : "unconfigured",
    env_key_detected: Boolean(envKey),
    env_key_masked: envKey ? maskGatewayApiKey(envKey) : "",
    legacy_org_key_present: legacyOrgKey,
    docs_url: "https://platform.deepseek.com",
    endpoints: {
      anthropic: getAnthropicEndpoint(ctx),
      openai: getOpenAiEndpoint(ctx),
    },
    connection: {
      reachable,
      error: primaryRow?.last_error ?? null,
      version: null,
    },
    balance: lastBalance,
    keys: poolItems,
    models: models.filter((m) => m.enabled).map((m) => m.id),
    catalog: models,
    updated_at: params.settings?.updated_at || null,
  };
}

// ---------------------------------------------------------------------------
// Operation Handlers
// ---------------------------------------------------------------------------

async function handleStatus(
  ctx: OperationContext,
  _args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const [role, secrets, settings, keys] = await Promise.all([
    ctx.host.coreRead.getRole(ctx.orgId, ctx.actorId),
    resolveOrgSecretsSafe(ctx),
    readSettings(ctx),
    readKeyPool(ctx),
  ]);
  return buildStatusPayload(ctx, {
    callerIsAdmin: role === "admin",
    settings,
    keys,
    secrets,
  });
}

async function handleResearch(ctx: OperationContext, args: Record<string, unknown>) {
  if (!ctx.sessionUserId || ctx.sessionUserId !== ctx.principalId || ctx.actorKind !== "human" ||
      ctx.sourceChannel !== "web" || ctx.callChain.length !== 1 || ctx.dryRun || args.lab_id !== ctx.orgId) {
    throw new OperationError("insufficient_scope", "Sign in to this lab to use research tools.", { statusCode: 403 });
  }
  return runWithLabConnection(ctx, args, ctx.actorId);
}

async function handleConsult(ctx: OperationContext, args: Record<string, unknown>) {
  const input = await prepareConsultation(ctx, args);
  return runWithLabConnection(ctx, input, ctx.agentTurn!.actorId);
}

async function runWithLabConnection(ctx: OperationContext, args: Record<string, unknown>, actor: string) {
  const role = await ctx.host.coreRead.getRole(ctx.orgId, actor);
  if (role !== "admin" && role !== "researcher") {
    throw new OperationError("insufficient_scope", "Only lab researchers and admins can use research tools.", { statusCode: 403 });
  }
  const [secrets, settings] = await Promise.all([resolveOrgSecretsSafe(ctx), readSettings(ctx)]);
  const apiKey = secrets.DEEPSEEK_API_KEY?.trim();
  if (!apiKey || settings?.enabled === 0 || secrets.DEEPSEEK_ENABLED === "false" ||
      secrets.DEEPSEEK_RESEARCH_ENABLED === "false") {
    throw new OperationError("deepseek_not_configured", "Ask your lab admin to enable Co-Pilot skills and voice in AI settings.", { statusCode: 403 });
  }

  const defaultModel = settings?.default_model || secrets.DEEPSEEK_DEFAULT_MODEL || DEEPSEEK_DEFAULT_MODEL;
  const model = typeof args.model === "string" ? args.model : defaultModel;
  const catalog = buildModelCatalog({
    defaultModel,
    enabledModels: safeJsonParse<string[]>(settings?.enabled_models_json, []),
    customModels: safeJsonParse<string[]>(settings?.custom_models_json, []),
    discoveredModels: safeJsonParse<string[]>(settings?.discovered_models_json, []),
  });
  const selected = catalog.find((m) => m.id === model && m.enabled);
  if ((args.action === "web" || args.action === "document") && !selected) {
    throw new OperationError("invalid_input", "Choose a model enabled for this lab.", { statusCode: 400 });
  }
  return runResearchTool(args, { apiKey, root: getApiRoot(ctx), model, vision: Boolean(selected?.vision) });
}

async function handleListModels(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  const refresh = Boolean(args.refresh ?? false);
  const [secrets, settings, keys] = await Promise.all([
    resolveOrgSecretsSafe(ctx),
    readSettings(ctx),
    readKeyPool(ctx),
  ]);

  let discoveredModels = safeJsonParse<string[]>(settings?.discovered_models_json, []);
  const enabledModels = safeJsonParse<string[]>(settings?.enabled_models_json, []);
  const customModels = safeJsonParse<string[]>(settings?.custom_models_json, []);
  const defaultModel =
    settings?.default_model ||
    secrets.DEEPSEEK_DEFAULT_MODEL ||
    getEnv(ctx, "DEEPSEEK_MODEL") ||
    DEEPSEEK_DEFAULT_MODEL;
  const activeKey = (secrets.DEEPSEEK_API_KEY ?? "").trim() || getEnv(ctx, "DEEPSEEK_API_KEY");

  if (refresh && activeKey) {
    const probe = await probeDeepSeekModels(ctx, activeKey, 5000);
    if (probe.reachable && probe.models.length > 0) {
      discoveredModels = [...new Set(probe.models)];
      await upsertSettings(ctx, {
        enabled: settings ? settings.enabled === 1 : true,
        defaultModel,
        enabledModels,
        customModels,
        discoveredModels,
        lastBalance: safeJsonParse<DeepSeekBalanceSnapshot | null>(
          settings?.last_balance_json,
          null,
        ),
      });
    }
  }

  const catalog = buildModelCatalog({
    defaultModel,
    enabledModels,
    customModels,
    discoveredModels,
  });

  const enabledItems = catalog
    .filter((m) => m.enabled)
    .filter((m) => !query || m.id.toLowerCase().includes(query) || m.label.toLowerCase().includes(query));

  return {
    configured: Boolean(activeKey) || keys.length > 0,
    count: enabledItems.length,
    items: enabledItems,
  };
}

async function handleConfigure(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);

  const [initialSecrets, existingSettings, existingKeys] = await Promise.all([
    resolveOrgSecretsSafe(ctx),
    readSettings(ctx),
    readKeyPool(ctx),
  ]);

  let enabled = existingSettings ? existingSettings.enabled === 1 : initialSecrets.DEEPSEEK_ENABLED !== "false";
  let defaultModel =
    existingSettings?.default_model ||
    initialSecrets.DEEPSEEK_DEFAULT_MODEL ||
    DEEPSEEK_DEFAULT_MODEL;
  let enabledModels = safeJsonParse<string[]>(existingSettings?.enabled_models_json, []);
  let customModels = safeJsonParse<string[]>(existingSettings?.custom_models_json, []);
  let discoveredModels = safeJsonParse<string[]>(existingSettings?.discovered_models_json, []);
  let lastBalance = safeJsonParse<DeepSeekBalanceSnapshot | null>(
    existingSettings?.last_balance_json,
    null,
  );

  if (typeof args.enabled === "boolean") {
    enabled = args.enabled;
  }
  if (typeof args.default_model === "string" && args.default_model.trim()) {
    defaultModel = args.default_model.trim();
  }
  if (Array.isArray(args.enabled_models)) {
    enabledModels = normalizeStringList(args.enabled_models);
  }
  if (typeof args.add_custom_model === "string" && args.add_custom_model.trim()) {
    const modelId = args.add_custom_model.trim();
    if (!customModels.includes(modelId)) customModels = [...customModels, modelId];
    if (enabledModels.length > 0 && !enabledModels.includes(modelId)) {
      enabledModels = [...enabledModels, modelId];
    }
  }
  if (typeof args.remove_custom_model === "string" && args.remove_custom_model.trim()) {
    const modelId = args.remove_custom_model.trim();
    customModels = customModels.filter((m) => m !== modelId);
    enabledModels = enabledModels.filter((m) => m !== modelId);
    if (defaultModel === modelId) defaultModel = DEEPSEEK_DEFAULT_MODEL;
  }

  const incomingKey = typeof args.api_key === "string" ? args.api_key.trim() : "";
  if (incomingKey && !/^sk-[a-zA-Z0-9_-]{12,}$/.test(incomingKey)) {
    throw new OperationError("invalid_api_key", "Enter a DeepSeek API key starting with sk-.", { statusCode: 422 });
  }
  const incomingLabel = typeof args.label === "string" ? args.label.trim() : "";
  const verify = Boolean(args.verify ?? false);
  const makePrimary = args.make_primary !== false;
  const clearAllKeys = Boolean(args.clear_all_keys ?? false);

  let verifiedStatus: "untested" | "ok" = "untested";
  let verifiedAt = "";

  if (verify) {
    const keyToVerify =
      incomingKey ||
      (initialSecrets.DEEPSEEK_API_KEY ?? "").trim() ||
      getEnv(ctx, "DEEPSEEK_API_KEY");
    if (!keyToVerify) {
      throw new OperationError(
        "invalid_input",
        "Enter a DeepSeek API key before verifying.",
        { statusCode: 422 },
      );
    }
    const probe = await probeDeepSeekModels(ctx, keyToVerify, 6000);
    if (!probe.reachable) {
      throw new OperationError(
        "deepseek_unreachable",
        `DeepSeek API key check failed (${probe.error ?? "connection error"}). Verify your key at platform.deepseek.com.`,
        { statusCode: 422 },
      );
    }
    verifiedStatus = "ok";
    verifiedAt = utcNowIso();
    if (probe.models.length > 0) {
      discoveredModels = [...new Set([...discoveredModels, ...probe.models])];
    }
    const bal = await probeDeepSeekBalance(ctx, keyToVerify, 4000);
    if (bal) lastBalance = bal;
  }

  if (!ctx.dryRun) {
    const now = utcNowIso();
    const secretsMutable: Record<string, string> = { ...initialSecrets };

    // Handle clear all keys
    if (clearAllKeys) {
      for (const k of existingKeys) {
        await setOrDeleteOrgSecret(ctx, `rm_${k.key_id.slice(-8)}`, k.secret_key_name, "");
        delete secretsMutable[k.secret_key_name];
      }
      await ctx.host.storage.executeSql(
        `DELETE FROM {{table:key_pool}} WHERE org_id = :org_id`,
        { org_id: ctx.orgId },
      );
      await setOrDeleteOrgSecret(ctx, "ds_clear_primary", "DEEPSEEK_API_KEY", "");
      delete secretsMutable.DEEPSEEK_API_KEY;
    }

    // Handle adding a new key to the pool
    if (incomingKey) {
      const keyId = newUlidId("dsk");
      const suffix = keyId.replace(/^dsk_/, "").slice(-16).toUpperCase();
      const secretKeyName = `DEEPSEEK_POOL_${suffix}`;
      const shouldBePrimary = makePrimary || existingKeys.length === 0;
      if (shouldBePrimary) {
        await ctx.host.storage.executeSql(
          `UPDATE {{table:key_pool}} SET is_primary = 0 WHERE org_id = :org_id`,
          { org_id: ctx.orgId },
        );
      }
      await setOrDeleteOrgSecret(ctx, `add_${suffix.slice(-6)}`, secretKeyName, incomingKey);
      secretsMutable[secretKeyName] = incomingKey;

      const label =
        incomingLabel || (existingKeys.length === 0 ? "Primary DeepSeek Key" : `DeepSeek Key #${existingKeys.length + 1}`);
      await ctx.host.storage.executeSql(
        `INSERT INTO {{table:key_pool}}
          (key_id, org_id, label, secret_key_name, masked_preview, is_primary, enabled,
           last_status, last_error, last_tested_at, created_at)
         VALUES
          (:key_id, :org_id, :label, :secret_key_name, :masked_preview, :is_primary, 1,
           :last_status, '', :last_tested_at, :created_at)`,
        {
          key_id: keyId,
          org_id: ctx.orgId,
          label,
          secret_key_name: secretKeyName,
          masked_preview: maskGatewayApiKey(incomingKey),
          is_primary: shouldBePrimary ? 1 : 0,
          last_status: verifiedStatus,
          last_tested_at: verifiedAt,
          created_at: now,
        },
      );
    }

    // Handle set primary key
    if (typeof args.set_primary_key_id === "string" && args.set_primary_key_id.trim()) {
      const targetId = args.set_primary_key_id.trim();
      await ctx.host.storage.executeSql(
        `UPDATE {{table:key_pool}} SET is_primary = 0 WHERE org_id = :org_id`,
        { org_id: ctx.orgId },
      );
      await ctx.host.storage.executeSql(
        `UPDATE {{table:key_pool}} SET is_primary = 1, enabled = 1 WHERE key_id = :key_id AND org_id = :org_id`,
        { key_id: targetId, org_id: ctx.orgId },
      );
    }

    // Handle toggle key enabled state
    if (typeof args.toggle_key_id === "string" && args.toggle_key_id.trim()) {
      const targetId = args.toggle_key_id.trim();
      const target = existingKeys.find((k) => k.key_id === targetId);
      if (target) {
        const nextEnabled =
          typeof args.toggle_key_enabled === "boolean"
            ? args.toggle_key_enabled
            : target.enabled !== 1;
        await ctx.host.storage.executeSql(
          `UPDATE {{table:key_pool}} SET enabled = :enabled WHERE key_id = :key_id AND org_id = :org_id`,
          { enabled: nextEnabled ? 1 : 0, key_id: targetId, org_id: ctx.orgId },
        );
      }
    }

    // Handle remove key
    if (typeof args.remove_key_id === "string" && args.remove_key_id.trim()) {
      const targetId = args.remove_key_id.trim();
      const target = existingKeys.find((k) => k.key_id === targetId);
      if (target) {
        await setOrDeleteOrgSecret(ctx, `del_${targetId.slice(-6)}`, target.secret_key_name, "");
        delete secretsMutable[target.secret_key_name];
        await ctx.host.storage.executeSql(
          `DELETE FROM {{table:key_pool}} WHERE key_id = :key_id AND org_id = :org_id`,
          { key_id: targetId, org_id: ctx.orgId },
        );
      }
    }

    // Re-read key pool & sync active DEEPSEEK_API_KEY + DEEPSEEK_ENABLED + DEEPSEEK_DEFAULT_MODEL
    const nextKeys = await readKeyPool(ctx);
    const hasKeyMutation =
      Boolean(incomingKey) ||
      clearAllKeys ||
      Boolean(args.set_primary_key_id) ||
      Boolean(args.toggle_key_id) ||
      Boolean(args.remove_key_id);
    if (hasKeyMutation) {
      await syncPrimaryKeySecret(ctx, nextKeys, secretsMutable);
    }

    if (typeof args.research_enabled === "boolean") {
      await setOrDeleteOrgSecret(ctx, "research_enabled", "DEEPSEEK_RESEARCH_ENABLED", args.research_enabled ? "" : "false");
    }
    await setOrDeleteOrgSecret(ctx, "ds_enabled", "DEEPSEEK_ENABLED", enabled ? "" : "false");
    await setOrDeleteOrgSecret(ctx, "ds_model", "DEEPSEEK_DEFAULT_MODEL", defaultModel);
    await upsertSettings(ctx, {
      enabled,
      defaultModel,
      enabledModels,
      customModels,
      discoveredModels,
      lastBalance,
    });
  }

  const [refreshedSecrets, refreshedSettings, refreshedKeys] = await Promise.all([
    resolveOrgSecretsSafe(ctx),
    readSettings(ctx),
    readKeyPool(ctx),
  ]);
  return buildStatusPayload(ctx, {
    callerIsAdmin: true,
    settings: refreshedSettings,
    keys: refreshedKeys,
    secrets: refreshedSecrets,
  });
}

async function handleTestConnection(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await requireOrgAdmin(ctx);

  const [secrets, existingSettings, keys] = await Promise.all([
    resolveOrgSecretsSafe(ctx),
    readSettings(ctx),
    readKeyPool(ctx),
  ]);

  const requestedKeyId =
    typeof args.key_id === "string" && args.key_id.trim() ? args.key_id.trim() : null;
  const targetRow = requestedKeyId
    ? keys.find((k) => k.key_id === requestedKeyId) ?? null
    : keys.find((k) => k.is_primary === 1 && k.enabled === 1) ??
      keys.find((k) => k.enabled === 1) ??
      null;

  const rawKey = targetRow
    ? (secrets[targetRow.secret_key_name] ?? "").trim()
    : (secrets.DEEPSEEK_API_KEY ?? "").trim() || getEnv(ctx, "DEEPSEEK_API_KEY");

  if (!rawKey) {
    throw new OperationError(
      "deepseek_not_configured",
      "No DeepSeek API key is configured yet. Paste a key from platform.deepseek.com first.",
      { statusCode: 412 },
    );
  }

  const started = Date.now();
  const [modelsProbe, balance] = await Promise.all([
    probeDeepSeekModels(ctx, rawKey, 6000),
    probeDeepSeekBalance(ctx, rawKey, 4500),
  ]);
  const latencyMs = Date.now() - started;
  const testedAt = utcNowIso();

  if (!ctx.dryRun && targetRow) {
    await ctx.host.storage.executeSql(
      `UPDATE {{table:key_pool}}
       SET last_status = :status, last_error = :error, last_tested_at = :tested_at
       WHERE key_id = :key_id AND org_id = :org_id`,
      {
        status: modelsProbe.reachable ? "ok" : "error",
        error: modelsProbe.error ?? "",
        tested_at: testedAt,
        key_id: targetRow.key_id,
        org_id: ctx.orgId,
      },
    );
  }

  if (!ctx.dryRun && (modelsProbe.models.length > 0 || balance)) {
    const prevDiscovered = safeJsonParse<string[]>(existingSettings?.discovered_models_json, []);
    const nextDiscovered =
      modelsProbe.models.length > 0
        ? [...new Set([...prevDiscovered, ...modelsProbe.models])]
        : prevDiscovered;
    await upsertSettings(ctx, {
      enabled: existingSettings ? existingSettings.enabled === 1 : true,
      defaultModel:
        existingSettings?.default_model ||
        secrets.DEEPSEEK_DEFAULT_MODEL ||
        DEEPSEEK_DEFAULT_MODEL,
      enabledModels: safeJsonParse<string[]>(existingSettings?.enabled_models_json, []),
      customModels: safeJsonParse<string[]>(existingSettings?.custom_models_json, []),
      discoveredModels: nextDiscovered,
      lastBalance:
        balance ??
        safeJsonParse<DeepSeekBalanceSnapshot | null>(existingSettings?.last_balance_json, null),
    });
  }

  if (!modelsProbe.reachable) {
    throw new OperationError(
      "deepseek_unreachable",
      `DeepSeek API verification failed (${modelsProbe.error ?? "connection failed"}).`,
      { statusCode: 502 },
    );
  }

  const balNote = balance ? ` · Balance: ${balance.summary}` : "";
  return {
    ok: true,
    key_id: targetRow?.key_id ?? null,
    latency_ms: latencyMs,
    models_count: modelsProbe.models.length,
    models: modelsProbe.models,
    balance,
    message: `Connected to DeepSeek API (${latencyMs}ms · ${modelsProbe.models.length} model(s)${balNote})`,
  };
}

// ---------------------------------------------------------------------------
// Manifest & Plugin Definition
// ---------------------------------------------------------------------------

const DESCRIPTION =
  "Official DeepSeek API provider plugin for Airalogy 2.1 — single-key setup, multi-key pool, 1M-context models, live balance check, and native dual-protocol endpoints (Anthropic for DeepSeek Harness + OpenAI for Protocol LLM).";

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "deepseek-api",
  name: "DeepSeek",
  description: DESCRIPTION,
  icon: DEEPSEEK_API_ICON,
  version: "1.0.0",
  kind: "domain",
  layer: "foundation",
  trustTier: "official_isolated",
  deps: [pluginDep("airalogy.core"), pluginDep("airalogy.ai-gateway")],
  agentSkills: researchSkills,
  hostCaps: [
    "artifacts:read",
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
      title: "DeepSeek API Provider",
      description:
        "Manage DeepSeek API keys, 1M-context model catalog, dual endpoints, and live account balance.",
    },
  ],
  postgresSchema: PLUGIN_SCHEMA,
  migrationsDir: "migrations",
  extensions: [
    extension(AI_GATEWAY_BACKENDS_POINT, "deepseek", {
      backend_id: "deepseek",
      title: "DeepSeek",
      description:
        "Official DeepSeek API — paste a single API key to unlock DeepSeek Harness (1M context, native vision, KV cache, web search) and protocol LLM reports.",
      category: "vendor_api",
      icon: DEEPSEEK_API_ICON,
      docs_url: "https://platform.deepseek.com",
      route_hash: "#deepseek-api",
      status_operation: "deepseek_api.status",
      models_operation: "deepseek_api.list_models",
      quick_connect_operation: "deepseek_api.configure",
      research_tools: researchTools,
      account_key_prefix: "sk-",
      secret_prefix: "DEEPSEEK",
      fixed_base_url: DEEPSEEK_OFFICIAL_BASE_URL,
      default_model: DEEPSEEK_DEFAULT_MODEL,
      protocol_endpoints: {
        openai: DEEPSEEK_OFFICIAL_BASE_URL,
        anthropic: DEEPSEEK_OFFICIAL_ANTHROPIC_URL,
      },
      catalog_models: [...DEEPSEEK_CURATED_CATALOG],
      env_key_vars: ["DEEPSEEK_API_KEY"],
      env_model_var: "DEEPSEEK_MODEL",
      priority: 5,
    }),
  ],
  webRoutes: [
    {
      path: "/projects/:projectId/deepseek-api",
      entry_esm: "@airalogy/plugin-deepseek-api",
      contract: "dom-mount-v1",
      required_domain: RESOURCE_DOMAIN,
    },
  ],
  menus: [
    {
      id: "project_deepseek_api",
      slot: "project.sidebar",
      group: "tools",
      label: "DeepSeek",
      icon: "sparkles",
      route_path: "/projects/:projectId/deepseek-api",
      order: 241,
    },
  ],
  hasCommands: true,
});

export const COMMAND_MANIFEST: Record<string, unknown> = commandsManifest(PLUGIN_ID, [
  researchOperation(RESOURCE_DOMAIN),
  consultOperation(RESOURCE_DOMAIN),
  operationSpec({
    id: "deepseek_api.status",
    kind: "query",
    title: "DeepSeek API Provider Status",
    description:
      "Inspect DeepSeek API provider health, masked key pool, enabled 1M models, dual endpoints, and cached account balance.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema({}, []),
    outputSchema: {
      type: "object",
      required: ["enabled", "configured", "ready", "default_model", "keys", "catalog"],
    },
    eventType: "deepseek_api.status_queried",
    recordPayloadDigest: false,
    errorCodes: ["insufficient_scope"],
  }),
  operationSpec({
    id: "deepseek_api.list_models",
    kind: "query",
    title: "List DeepSeek API Models",
    description: "List enabled curated, discovered, and custom DeepSeek models (optionally refreshing /models).",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema(
      {
        query: strSchema(120, 0),
        refresh: { type: "boolean" },
      },
      [],
    ),
    outputSchema: { type: "object", required: ["items"] },
    eventType: "deepseek_api.models_listed",
    recordPayloadDigest: false,
    errorCodes: ["insufficient_scope"],
  }),
  operationSpec({
    id: "deepseek_api.configure",
    kind: "command",
    title: "Configure DeepSeek API Keys & Models",
    description:
      "Add, verify, prioritize, toggle, or remove encrypted DeepSeek API keys, toggle provider availability, and select default or custom models (Org Admin only).",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "medium",
    redactInputPaths: ["api_key"],
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        api_key: strSchema(4096, 0),
        label: strSchema(120, 0),
        make_primary: { type: "boolean" },
        verify: { type: "boolean" },
        enabled: { type: "boolean" },
        research_enabled: { type: "boolean" },
        default_model: strSchema(160, 0),
        enabled_models: {
          type: "array",
          maxItems: 64,
          items: nonBlankStr(160),
        },
        add_custom_model: strSchema(160, 0),
        remove_custom_model: strSchema(160, 0),
        set_primary_key_id: strSchema(64, 0),
        toggle_key_id: strSchema(64, 0),
        toggle_key_enabled: { type: "boolean" },
        remove_key_id: strSchema(64, 0),
        clear_all_keys: { type: "boolean" },
        dry_run: { type: "boolean" },
      },
      ["request_key"],
    ),
    outputSchema: { type: "object", required: ["enabled", "configured", "ready", "keys"] },
    eventType: "deepseek_api.configured",
    errorCodes: ["insufficient_scope", "invalid_input", "deepseek_unreachable"],
  }),
  operationSpec({
    id: "deepseek_api.test_connection",
    kind: "command",
    title: "Test DeepSeek API Key & Balance",
    description:
      "Verify live DeepSeek API connectivity against /v1/models and inspect /user/balance telemetry (Org Admin only).",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "write_direct",
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: nonBlankStr(128, 4),
        key_id: strSchema(64, 0),
        dry_run: { type: "boolean" },
      },
      ["request_key"],
    ),
    outputSchema: { type: "object", required: ["ok", "latency_ms"] },
    eventType: "deepseek_api.connection_tested",
    errorCodes: ["insufficient_scope", "deepseek_not_configured", "deepseek_unreachable"],
  }),
]);

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    sqlMigrations: DEEPSEEK_API_SQL_MIGRATIONS,
    handlers: {
      "deepseek_api.status": handleStatus,
      [researchTools.operation]: handleResearch,
      [researchTools.agent_operation]: handleConsult,
      "deepseek_api.list_models": handleListModels,
      "deepseek_api.configure": handleConfigure,
      "deepseek_api.test_connection": handleTestConnection,
    },
  });
}

export { createPlugin as createDeepSeekApiPlugin };
export default createPlugin;
