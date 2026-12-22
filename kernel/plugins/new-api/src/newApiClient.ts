/**
 * Typed HTTP client for New API (QuantumNous/new-api) management & relay endpoints.
 *
 * Uses `node:http`/`node:https` for deterministic header control, strict timeouts,
 * and zero secret leakage in thrown errors.
 */

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { OperationError } from "@airalogy/plugin-sdk";

export interface NewApiClientConfig {
  readonly baseUrl: string;
  readonly accessToken?: string;
  readonly userId?: string;
  readonly timeoutMs?: number;
}

export interface NewApiStatusInfo {
  readonly version: string;
  readonly system_name: string;
  readonly quota_per_unit: number;
  readonly display_in_currency: boolean;
  readonly self_use_mode_enabled: boolean;
}

export interface NewApiSetupInfo {
  readonly initialized: boolean;
  readonly root_init: boolean;
  readonly database_type: string;
}

export interface NewApiGroupInfo {
  readonly id: string;
  readonly desc: string;
  readonly ratio: number | string;
}

export interface NewApiChannelSummary {
  readonly id: number;
  readonly name: string;
  readonly type: number;
  readonly status: number;
  readonly group: string;
  readonly models: string[];
  readonly base_url: string;
  readonly priority: number;
  readonly weight: number;
  readonly balance: number;
}

export interface NewApiTokenSummary {
  readonly id: number;
  readonly name: string;
  readonly key_masked: string;
  readonly status: number;
  readonly group: string;
  readonly remain_quota: number;
  readonly used_quota: number;
  readonly unlimited_quota: boolean;
  readonly expired_time: number;
  readonly model_limits_enabled: boolean;
  readonly model_limits: string[];
}

export interface NewApiCreatedTokenResult {
  readonly id: number;
  readonly name: string;
  readonly key: string;
  readonly masked: string;
  readonly group: string;
  readonly expired_time: number;
  readonly remain_quota: number;
  readonly unlimited_quota: boolean;
}

export interface NewApiUsageStats {
  readonly quota: number;
  readonly rpm: number;
  readonly tpm: number;
  readonly estimated_usd: number;
}

export function normalizeNewApiUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OperationError(
      "invalid_gateway_url",
      `Invalid New API URL '${trimmed}'. Expected http:// or https:// URL.`,
      { statusCode: 422 },
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new OperationError(
      "invalid_gateway_url",
      `New API URL must use http:// or https:// (got '${parsed.protocol}').`,
      { statusCode: 422 },
    );
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
}

export function maskApiKey(raw: string): string {
  const s = raw.trim();
  if (!s) return "—";
  if (s.length <= 12) return `${s.slice(0, 4)}…${s.slice(-2)}`;
  return `${s.slice(0, 8)}…${s.slice(-4)}`;
}

export function ensureSkPrefix(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  return s.startsWith("sk-") ? s : `sk-${s}`;
}

export function usdToNewApiQuota(usd: number, quotaPerUnit = 500_000): number {
  const unit = Number.isFinite(quotaPerUnit) && quotaPerUnit > 0 ? quotaPerUnit : 500_000;
  return Math.max(0, Math.round(usd * unit));
}

export function newApiQuotaToUsd(quota: number, quotaPerUnit = 500_000): number {
  const unit = Number.isFinite(quotaPerUnit) && quotaPerUnit > 0 ? quotaPerUnit : 500_000;
  return Number((quota / unit).toFixed(4));
}

interface RawHttpResponse {
  status: number;
  bodyText: string;
}

async function rawNodeHttpRequest(
  url: string,
  options: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
  },
): Promise<RawHttpResponse> {
  const target = new URL(url);
  const reqFn = target.protocol === "https:" ? httpsRequest : httpRequest;
  const payload = options.body !== undefined ? Buffer.from(options.body, "utf8") : null;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "Airalogy/2.1-NewApiPlugin",
    ...options.headers,
  };
  if (payload !== null) {
    headers["Content-Length"] = String(payload.byteLength);
  }

  return new Promise<RawHttpResponse>((resolveRes, rejectRes) => {
    const req = reqFn(
      target,
      {
        method: options.method,
        headers,
        timeout: options.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on("end", () => {
          resolveRes({
            status: res.statusCode ?? 0,
            bodyText: Buffer.concat(chunks).toString("utf8"),
          });
        });
        res.on("error", rejectRes);
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Request timed out after ${options.timeoutMs}ms`));
    });
    req.on("error", rejectRes);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

interface NewApiEnvelope<T = unknown> {
  success?: boolean;
  message?: string;
  data?: T;
  code?: string;
}

export class NewApiClient {
  private readonly baseUrl: string;
  private readonly accessToken: string;
  private readonly userId: string;
  private readonly timeoutMs: number;

  constructor(cfg: NewApiClientConfig) {
    this.baseUrl = normalizeNewApiUrl(cfg.baseUrl);
    this.accessToken = (cfg.accessToken ?? "").trim();
    this.userId = (cfg.userId ?? "").trim();
    this.timeoutMs = cfg.timeoutMs ?? 15_000;
  }

  private async requestJson<T = unknown>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    opts?: { body?: unknown; requireAuth?: boolean },
  ): Promise<T> {
    if (opts?.requireAuth && !this.accessToken) {
      throw new OperationError(
        "new_api_auth_required",
        "New API access token (`AIRALOGY_NEW_API_ACCESS_TOKEN`) is required for this management operation.",
        { statusCode: 412 },
      );
    }

    const headers: Record<string, string> = {};
    if (this.accessToken) {
      headers.Authorization = `Bearer ${this.accessToken}`;
    }
    if (this.userId) {
      headers["New-Api-User"] = this.userId;
    }
    let bodyText: string | undefined;
    if (opts?.body !== undefined) {
      headers["Content-Type"] = "application/json";
      bodyText = JSON.stringify(opts.body);
    }

    let raw: RawHttpResponse;
    try {
      raw = await rawNodeHttpRequest(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: bodyText,
        timeoutMs: this.timeoutMs,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new OperationError(
        "new_api_unreachable",
        `Failed to reach New API at ${this.baseUrl}${path}: ${msg}`,
        { statusCode: 502 },
      );
    }

    let parsed: NewApiEnvelope<T> | null = null;
    try {
      parsed = raw.bodyText ? (JSON.parse(raw.bodyText) as NewApiEnvelope<T>) : {};
    } catch {
      parsed = null;
    }

    if (raw.status < 200 || raw.status >= 300) {
      const detail =
        parsed?.message || raw.bodyText.slice(0, 240) || `HTTP ${raw.status}`;
      throw new OperationError(
        raw.status === 401 || raw.status === 403 ? "new_api_auth_rejected" : "new_api_upstream_error",
        `New API ${method} ${path} failed (${raw.status}): ${detail}`,
        { statusCode: raw.status === 401 || raw.status === 403 ? raw.status : 502 },
      );
    }

    if (parsed && parsed.success === false) {
      throw new OperationError(
        "new_api_upstream_error",
        `New API ${method} ${path} rejected: ${parsed.message || "operation failed"}`,
        { statusCode: 502 },
      );
    }

    return (parsed && "data" in parsed ? parsed.data : parsed) as T;
  }

  async getStatus(): Promise<NewApiStatusInfo> {
    const data = await this.requestJson<Record<string, unknown>>("GET", "/api/status");
    return {
      version: String(data?.version ?? "dev"),
      system_name: String(data?.system_name ?? "New API"),
      quota_per_unit: Number(data?.quota_per_unit ?? 500_000) || 500_000,
      display_in_currency: Boolean(data?.display_in_currency ?? true),
      self_use_mode_enabled: Boolean(data?.self_use_mode_enabled ?? false),
    };
  }

  async getSetup(): Promise<NewApiSetupInfo> {
    const data = await this.requestJson<Record<string, unknown>>("GET", "/api/setup");
    return {
      initialized: Boolean(data?.status ?? false),
      root_init: Boolean(data?.root_init ?? false),
      database_type: String(data?.database_type ?? "sqlite"),
    };
  }

  async listModels(): Promise<string[]> {
    const models = new Set<string>();
    const [userRes, enabledRes] = await Promise.allSettled([
      this.requestJson<unknown>("GET", "/api/user/models", { requireAuth: true }),
      this.requestJson<unknown>("GET", "/api/channel/models_enabled", { requireAuth: true }),
    ]);
    for (const res of [enabledRes, userRes]) {
      if (res.status === "fulfilled" && Array.isArray(res.value)) {
        for (const m of res.value) {
          const s = String(m ?? "").trim();
          if (s) models.add(s);
        }
      }
    }
    if (models.size === 0 && userRes.status === "rejected" && enabledRes.status === "rejected") {
      throw userRes.reason;
    }
    return [...models].sort();
  }

  async listGroups(): Promise<NewApiGroupInfo[]> {
    const raw = await this.requestJson<Record<string, Record<string, unknown>>>(
      "GET",
      "/api/user/self/groups",
      { requireAuth: true },
    );
    if (!raw || typeof raw !== "object") return [];
    return Object.entries(raw)
      .map(([id, meta]) => ({
        id,
        desc: String(meta?.desc ?? id),
        ratio:
          typeof meta?.ratio === "number" || typeof meta?.ratio === "string"
            ? meta.ratio
            : 1,
      }))
      .sort((a, b) => (a.id === "default" ? -1 : b.id === "default" ? 1 : a.id.localeCompare(b.id)));
  }

  async listChannels(page = 0, pageSize = 50): Promise<NewApiChannelSummary[]> {
    const data = await this.requestJson<Record<string, unknown> | Array<Record<string, unknown>>>(
      "GET",
      `/api/channel/?p=${page}&page_size=${pageSize}`,
      { requireAuth: true },
    );
    const items = Array.isArray(data)
      ? data
      : Array.isArray((data as Record<string, unknown>)?.items)
        ? ((data as Record<string, unknown>).items as Array<Record<string, unknown>>)
        : [];
    return items.map((c) => ({
      id: Number(c.id ?? 0),
      name: String(c.name ?? ""),
      type: Number(c.type ?? 1),
      status: Number(c.status ?? 1),
      group: String(c.group ?? "default"),
      models: String(c.models ?? "")
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean),
      base_url: String(c.base_url ?? ""),
      priority: Number(c.priority ?? 0),
      weight: Number(c.weight ?? 0),
      balance: Number(c.balance ?? 0),
    }));
  }

  async createChannel(input: {
    name: string;
    type: number;
    key: string;
    baseUrl?: string;
    models: string[];
    group?: string;
    priority?: number;
    weight?: number;
  }): Promise<void> {
    await this.requestJson("POST", "/api/channel/", {
      requireAuth: true,
      body: {
        mode: "single",
        channel: {
          name: input.name,
          type: input.type,
          key: input.key,
          base_url: input.baseUrl ?? "",
          models: input.models.join(","),
          group: input.group || "default",
          groups: [input.group || "default"],
          priority: input.priority ?? 0,
          weight: input.weight ?? 0,
        },
      },
    });
  }

  async listTokens(page = 0, pageSize = 50): Promise<NewApiTokenSummary[]> {
    const data = await this.requestJson<Record<string, unknown> | Array<Record<string, unknown>>>(
      "GET",
      `/api/token/?p=${page}&page_size=${pageSize}`,
      { requireAuth: true },
    );
    const items = Array.isArray(data)
      ? data
      : Array.isArray((data as Record<string, unknown>)?.items)
        ? ((data as Record<string, unknown>).items as Array<Record<string, unknown>>)
        : [];
    return items.map((t) => ({
      id: Number(t.id ?? 0),
      name: String(t.name ?? ""),
      key_masked: String(t.key ?? ""),
      status: Number(t.status ?? 1),
      group: String(t.group ?? "default"),
      remain_quota: Number(t.remain_quota ?? 0),
      used_quota: Number(t.used_quota ?? 0),
      unlimited_quota: Boolean(t.unlimited_quota ?? false),
      expired_time: Number(t.expired_time ?? -1),
      model_limits_enabled: Boolean(t.model_limits_enabled ?? false),
      model_limits: String(t.model_limits ?? "")
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean),
    }));
  }

  async createTokenAndRevealKey(input: {
    name: string;
    remainQuota: number;
    unlimitedQuota: boolean;
    expiredTime: number;
    models?: string[];
    group?: string;
  }): Promise<NewApiCreatedTokenResult> {
    const safeName = input.name.trim().slice(0, 50);
    const models = (input.models ?? []).map((m) => m.trim()).filter(Boolean);
    const group = (input.group ?? "").trim() || "default";

    const addData = await this.requestJson<Record<string, unknown> | null>("POST", "/api/token/", {
      requireAuth: true,
      body: {
        name: safeName,
        remain_quota: input.unlimitedQuota ? 0 : Math.max(0, Math.round(input.remainQuota)),
        unlimited_quota: input.unlimitedQuota,
        expired_time: input.expiredTime,
        model_limits_enabled: models.length > 0,
        model_limits: models.join(","),
        group,
        allow_ips: "",
      },
    });

    // Some deployments return token metadata directly; standard New API requires searching & revealing key
    if (addData && typeof addData === "object" && Number(addData.id) > 0 && typeof addData.key === "string" && addData.key.length > 8) {
      const fullKey = ensureSkPrefix(addData.key);
      return {
        id: Number(addData.id),
        name: safeName,
        key: fullKey,
        masked: maskApiKey(fullKey),
        group,
        expired_time: input.expiredTime,
        remain_quota: input.remainQuota,
        unlimited_quota: input.unlimitedQuota,
      };
    }

    const searchData = await this.requestJson<Record<string, unknown> | Array<Record<string, unknown>>>(
      "GET",
      `/api/token/search?keyword=${encodeURIComponent(safeName)}&p=0&page_size=20`,
      { requireAuth: true },
    );
    const searchItems = Array.isArray(searchData)
      ? searchData
      : Array.isArray((searchData as Record<string, unknown>)?.items)
        ? ((searchData as Record<string, unknown>).items as Array<Record<string, unknown>>)
        : [];
    const matched = searchItems
      .filter((t) => String(t.name ?? "") === safeName)
      .sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0))[0];

    if (!matched || Number(matched.id ?? 0) <= 0) {
      throw new OperationError(
        "new_api_token_lookup_failed",
        `Created New API token '${safeName}' but could not locate its token ID to reveal its key.`,
        { statusCode: 502 },
      );
    }

    const tokenId = Number(matched.id);
    const keyResp = await this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/token/${tokenId}/key`,
      { requireAuth: true, body: {} },
    );
    const fullKey = ensureSkPrefix(String(keyResp?.key ?? ""));
    if (!fullKey) {
      throw new OperationError(
        "new_api_key_reveal_failed",
        `New API did not return a secret key for token #${tokenId}. Ensure the PAT has 'api_key:reveal' scope.`,
        { statusCode: 502 },
      );
    }

    return {
      id: tokenId,
      name: safeName,
      key: fullKey,
      masked: maskApiKey(fullKey),
      group: String(matched.group ?? group),
      expired_time: Number(matched.expired_time ?? input.expiredTime),
      remain_quota: Number(matched.remain_quota ?? input.remainQuota),
      unlimited_quota: Boolean(matched.unlimited_quota ?? input.unlimitedQuota),
    };
  }

  async deleteToken(tokenId: number): Promise<void> {
    await this.requestJson("DELETE", `/api/token/${tokenId}`, { requireAuth: true });
  }

  async getUsageStats(opts: { isAdmin: boolean; quotaPerUnit: number }): Promise<NewApiUsageStats> {
    const path = opts.isAdmin ? "/api/log/stat" : "/api/log/self/stat";
    const data = await this.requestJson<Record<string, unknown>>("GET", path, {
      requireAuth: true,
    });
    const quota = Number(data?.quota ?? 0);
    return {
      quota,
      rpm: Number(data?.rpm ?? 0),
      tpm: Number(data?.tpm ?? 0),
      estimated_usd: newApiQuotaToUsd(quota, opts.quotaPerUnit),
    };
  }
}
