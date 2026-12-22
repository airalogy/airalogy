/**
 * Server-side HTTP client for Magpie LLM Gateway & Management API (`airalogy.magpie`).
 *
 * Strictly adheres to Magpie's security model:
 * - Never sends browser headers (`Origin`, `Sec-Fetch-*`), so `/v1/magpie/admin/*` and
 *   `/v1/magpie/keys` accept authenticated server-to-server calls.
 * - Never requests or caches upstream provider secrets.
 * - Enforces http/https scheme validation and hard request timeouts.
 */

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { OperationError } from "@airalogy/plugin-sdk";

export interface MagpieClientConfig {
  readonly baseUrl: string;
  readonly adminKey?: string;
  readonly issuerKey?: string;
  readonly timeoutMs?: number;
}

export interface MagpieHello {
  readonly name: string;
  readonly version: string;
}

export interface MagpieModelEntry {
  readonly id: string;
  readonly display_name?: string;
  readonly owned_by?: string;
  readonly kind?: string;
  readonly reasoning?: boolean;
  readonly reasoning_levels?: string[];
  readonly context_window?: number;
  readonly max_output_tokens?: number;
  readonly modalities?: Record<string, unknown>;
}

export interface MagpieProviderSummary {
  readonly id: string;
  readonly name: string;
  readonly preset?: string;
  readonly on?: boolean;
  readonly disabled?: boolean;
  readonly chat?: string;
  readonly responses?: string;
  readonly anthropic?: string;
  readonly gemini?: string;
  readonly routing?: string;
  readonly models?: string[];
  readonly fallback?: string[];
  readonly accounts_count?: number;
  readonly raw: Record<string, unknown>;
}

export interface MagpieRoutingGroup {
  readonly id: string;
  readonly name: string;
  readonly members: string[];
  readonly routing: string;
  readonly disabled: boolean;
  readonly ref: string;
}

export interface MagpieGatewayKeyLimit {
  readonly period: "day" | "week" | "month" | "days" | "hours";
  readonly days?: number;
  readonly hours?: number;
  readonly tokens?: number;
  readonly cost?: number;
  readonly models?: string[];
}

export interface MagpieIssuedKeyResult {
  readonly id: string;
  readonly name: string;
  readonly key: string;
  readonly masked: string;
  readonly expires: string | null;
  readonly models: string[];
}

export function normalizeGatewayUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OperationError("invalid_input", `Invalid Magpie gateway URL '${trimmed}'.`, {
      statusCode: 422,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new OperationError(
      "invalid_input",
      "Magpie gateway URL must use http:// or https:// protocol.",
      { statusCode: 422 },
    );
  }
  return trimmed.replace(/\/+$/, "");
}

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 12) return "••••••••";
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-4)}`;
}

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (typeof obj.error === "string" && obj.error.trim()) return obj.error.trim();
    if (obj.error && typeof obj.error === "object") {
      const nested = (obj.error as Record<string, unknown>).message;
      if (typeof nested === "string" && nested.trim()) return nested.trim();
    }
    if (typeof obj.message === "string" && obj.message.trim()) return obj.message.trim();
  }
  return fallback;
}

export class MagpieClient {
  private readonly baseUrl: string;
  private readonly adminKey: string;
  private readonly issuerKey: string;
  private readonly timeoutMs: number;

  constructor(config: MagpieClientConfig) {
    this.baseUrl = normalizeGatewayUrl(config.baseUrl);
    this.adminKey = (config.adminKey ?? "").trim();
    this.issuerKey = (config.issuerKey ?? "").trim() || this.adminKey;
    this.timeoutMs = Math.max(1000, config.timeoutMs ?? 8000);
  }

  private async requestJson<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    options?: {
      authMode?: "none" | "admin" | "issuer";
      body?: unknown;
      timeoutMs?: number;
    },
  ): Promise<T> {
    if (!this.baseUrl) {
      throw new OperationError(
        "magpie_not_configured",
        "Magpie gateway URL is not configured. Set AIRALOGY_MAGPIE_URL or run magpie.configure.",
        { statusCode: 503 },
      );
    }

    const authMode = options?.authMode ?? "none";
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "Airalogy-Magpie-Plugin/2.1",
    };

    if (authMode === "admin") {
      if (!this.adminKey) {
        throw new OperationError(
          "magpie_admin_required",
          "Magpie Admin Gateway Key is not configured (set AIRALOGY_MAGPIE_ADMIN_KEY or configure in Magpie settings).",
          { statusCode: 503 },
        );
      }
      headers.Authorization = `Bearer ${this.adminKey}`;
    } else if (authMode === "issuer" && this.issuerKey) {
      headers.Authorization = `Bearer ${this.issuerKey}`;
    } else if (authMode === "none" && this.issuerKey) {
      headers.Authorization = `Bearer ${this.issuerKey}`;
    }

    let bodyText: string | undefined;
    if (options?.body !== undefined) {
      headers["Content-Type"] = "application/json";
      bodyText = JSON.stringify(options.body);
    }

    const target = new URL(`${this.baseUrl}${path}`);
    const timeoutMs = options?.timeoutMs ?? this.timeoutMs;
    const isHttps = target.protocol === "https:";
    const reqFn = isHttps ? httpsRequest : httpRequest;

    if (bodyText !== undefined) {
      headers["Content-Length"] = String(Buffer.byteLength(bodyText, "utf8"));
    }

    let statusCode: number;
    let rawText: string;
    try {
      const resp = await new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
        const req = reqFn(
          target,
          {
            method,
            headers,
            timeout: timeoutMs,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer | string) => {
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            });
            res.on("end", () => {
              resolve({
                statusCode: res.statusCode ?? 502,
                body: Buffer.concat(chunks).toString("utf8"),
              });
            });
            res.on("error", reject);
          },
        );
        req.on("timeout", () => {
          req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
        });
        req.on("error", reject);
        if (bodyText !== undefined) {
          req.write(bodyText, "utf8");
        }
        req.end();
      });
      statusCode = resp.statusCode;
      rawText = resp.body;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new OperationError(
        "magpie_unreachable",
        `Unable to reach Magpie gateway at ${this.baseUrl}: ${reason}`,
        { statusCode: 502, details: { base_url: this.baseUrl, path } },
      );
    }

    let parsed: unknown = null;
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { message: rawText.slice(0, 300) };
      }
    }

    if (statusCode < 200 || statusCode >= 300) {
      const msg = extractErrorMessage(
        parsed,
        `Magpie returned HTTP ${statusCode} for ${method} ${path}`,
      );
      const code =
        statusCode === 401 || statusCode === 403
          ? "magpie_auth_failed"
          : statusCode === 404
            ? "not_found"
            : statusCode === 409
              ? "conflict"
              : "magpie_upstream_error";
      throw new OperationError(code, msg, {
        statusCode: statusCode >= 400 && statusCode < 500 ? statusCode : 502,
        details: { path, upstream_status: statusCode },
      });
    }

    return (parsed ?? {}) as T;
  }

  async hello(): Promise<MagpieHello> {
    const res = await this.requestJson<Record<string, unknown>>("GET", "/api/hello", {
      authMode: "none",
      timeoutMs: 3500,
    });
    return {
      name: String(res.name ?? "magpie"),
      version: String(res.version ?? "unknown"),
    };
  }

  async listModels(kind = "all"): Promise<MagpieModelEntry[]> {
    const qs = kind ? `?kind=${encodeURIComponent(kind)}` : "";
    const res = await this.requestJson<{ data?: Array<Record<string, unknown>> }>(
      "GET",
      `/v1/models${qs}`,
      { authMode: "none" },
    );
    const items = Array.isArray(res.data) ? res.data : [];
    return items.map((m) => ({
      id: String(m.id ?? ""),
      display_name: typeof m.display_name === "string" ? m.display_name : undefined,
      owned_by: typeof m.owned_by === "string" ? m.owned_by : undefined,
      kind: typeof m.kind === "string" ? m.kind : "chat",
      reasoning: Boolean(m.reasoning),
      reasoning_levels: Array.isArray(m.reasoning_levels)
        ? m.reasoning_levels.map(String)
        : undefined,
      context_window: typeof m.context_window === "number" ? m.context_window : undefined,
      max_output_tokens: typeof m.max_output_tokens === "number" ? m.max_output_tokens : undefined,
      modalities:
        m.modalities && typeof m.modalities === "object"
          ? (m.modalities as Record<string, unknown>)
          : undefined,
    }));
  }

  async listProviders(): Promise<MagpieProviderSummary[]> {
    const res = await this.requestJson<Record<string, unknown>>(
      "GET",
      "/v1/magpie/admin/providers",
      { authMode: "admin" },
    );
    const rawList = Array.isArray(res.providers)
      ? (res.providers as Array<Record<string, unknown>>)
      : Array.isArray(res)
        ? (res as Array<Record<string, unknown>>)
        : [];
    return rawList.map((p) => {
      const sanitized: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(p)) {
        if (/^(key|secret|secretAccessKey|sessionToken|password)$/i.test(k)) continue;
        sanitized[k] = v;
      }
      const disabled = Boolean(p.disabled ?? (p.on === false));
      return {
        id: String(p.id ?? ""),
        name: String(p.name ?? p.id ?? ""),
        preset: typeof p.preset === "string" ? p.preset : undefined,
        on: !disabled,
        disabled,
        chat: typeof p.chat === "string" ? p.chat : undefined,
        responses: typeof p.responses === "string" ? p.responses : undefined,
        anthropic: typeof p.anthropic === "string" ? p.anthropic : undefined,
        gemini: typeof p.gemini === "string" ? p.gemini : undefined,
        routing: typeof p.routing === "string" ? p.routing : undefined,
        models: Array.isArray(p.models) ? p.models.map(String) : undefined,
        fallback: Array.isArray(p.fallback) ? p.fallback.map(String) : undefined,
        accounts_count: Array.isArray(p.accounts)
          ? p.accounts.length
          : Array.isArray(p.keys)
            ? p.keys.length + 1
            : undefined,
        raw: sanitized,
      };
    });
  }

  async saveProvider(input: {
    id: string;
    name: string;
    preset?: string;
    key?: string;
    chat?: string;
    responses?: string;
    anthropic?: string;
    gemini?: string;
    models?: string[];
    routing?: string;
    fallback?: string[];
  }): Promise<Record<string, unknown>> {
    const payload: Record<string, unknown> = {
      id: input.id,
      name: input.name,
    };
    if (input.preset) payload.preset = input.preset;
    if (input.key) payload.key = input.key;
    if (input.chat) payload.chat = input.chat;
    if (input.responses) payload.responses = input.responses;
    if (input.anthropic) payload.anthropic = input.anthropic;
    if (input.gemini) payload.gemini = input.gemini;
    if (input.models && input.models.length > 0) payload.models = input.models;
    if (input.routing) payload.routing = input.routing;
    if (input.fallback && input.fallback.length > 0) payload.fallback = input.fallback;
    return this.requestJson<Record<string, unknown>>("POST", "/v1/magpie/admin/provider/save", {
      authMode: "admin",
      body: payload,
    });
  }

  async providerAction(
    action: "on" | "off" | "delete" | "test",
    providerId: string,
  ): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/v1/magpie/admin/provider/${action}`,
      {
        authMode: "admin",
        body: { id: providerId },
      },
    );
  }

  async listRoutingGroups(): Promise<MagpieRoutingGroup[]> {
    const res = await this.requestJson<{ groups?: Array<Record<string, unknown>> }>(
      "GET",
      "/v1/magpie/admin/routing-groups",
      { authMode: "admin" },
    );
    const list = Array.isArray(res.groups) ? res.groups : [];
    return list.map((g) => {
      const id = String(g.id ?? "");
      return {
        id,
        name: String(g.name ?? id),
        members: Array.isArray(g.members) ? g.members.map(String) : [],
        routing: String(g.routing ?? "smart"),
        disabled: Boolean(g.disabled ?? (g.on === false)),
        ref: id.startsWith("group/") ? id : `group/${id}`,
      };
    });
  }

  async routingGroupAction(
    action: "create" | "update" | "delete" | "switch",
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>(
      "POST",
      `/v1/magpie/admin/routing-groups/${action}`,
      {
        authMode: "admin",
        body,
      },
    );
  }

  async createPersistentGatewayKey(params: {
    name: string;
    models?: string[];
    limit?: MagpieGatewayKeyLimit;
    maxConcurrency?: number;
    readOnly?: boolean;
  }): Promise<MagpieIssuedKeyResult> {
    const addRes = await this.requestJson<{
      secret?: string;
      keys?: Array<Record<string, unknown>>;
    }>("POST", "/v1/magpie/admin/gateway-keys/add-key", {
      authMode: "admin",
      body: {
        name: params.name,
        readOnly: Boolean(params.readOnly),
      },
    });
    const secret = String(addRes.secret ?? "").trim();
    const keys = Array.isArray(addRes.keys) ? addRes.keys : [];
    const created =
      [...keys].reverse().find((k) => String(k.name ?? "") === params.name) ??
      keys[keys.length - 1];
    const keyId = String(created?.id ?? "");
    if (!keyId || !secret) {
      throw new OperationError(
        "magpie_upstream_error",
        "Magpie created a gateway key without returning its ID or secret.",
        { statusCode: 502 },
      );
    }

    if (params.models && params.models.length > 0) {
      await this.requestJson("POST", "/v1/magpie/admin/gateway-keys/models-key", {
        authMode: "admin",
        body: { key: keyId, models: params.models },
      });
    }
    if (params.limit && (params.limit.cost || params.limit.tokens)) {
      await this.requestJson("POST", "/v1/magpie/admin/gateway-keys/limit-key", {
        authMode: "admin",
        body: { key: keyId, limit: params.limit },
      });
    }
    if (params.maxConcurrency && params.maxConcurrency > 0) {
      await this.requestJson("POST", "/v1/magpie/admin/gateway-keys/concurrency-key", {
        authMode: "admin",
        body: { key: keyId, maxConcurrency: params.maxConcurrency },
      });
    }

    return {
      id: keyId,
      name: params.name,
      key: secret,
      masked: String(created?.masked ?? maskSecret(secret)),
      expires: null,
      models: params.models ?? [],
    };
  }

  async getUsageSummary(): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>("GET", "/v1/magpie/usage", {
      authMode: "none",
    });
  }

  async getUsageRequests(period = "7d", limit = 25): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>(
      "GET",
      `/v1/magpie/usage/requests?period=${encodeURIComponent(period)}&limit=${encodeURIComponent(String(limit))}`,
      { authMode: "none" },
    );
  }

  async getQuotas(): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>("GET", "/v1/magpie/quotas", {
      authMode: "none",
    });
  }
}
