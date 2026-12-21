/**
 * Thin Platform Core Hono HTTP Application (ADR-008).
 *
 * Wires Auth/RBAC, ExtensionHost, CommandRouter, Global Approval Inbox,
 * Portable `.aira` Archives, Streamable HTTP MCP Hub (`/api/mcp`),
 * Opaque-Origin CSP Sandbox UI (`/_sandbox/plugin/*`), and Single-Port Static Web Hosting.
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import {
  ACCESS_RANK,
  attenuateCapability,
  canPrincipalAttest,
  resolveLineageRoot,
} from "@airalogy/extension-host";
import { newUlidId, OperationError, utcNowIso } from "@airalogy/plugin-sdk";
import { validateTokenGrant, type FactAttestation } from "@airalogy/spec";
import { DEFAULT_LANGUAGE, isLanguagePreferences } from "@airalogy/spec/language";
import { exportProtocolAira, importProtocolAira } from "./archives.js";
import { accountKeyProviders, requireKeyProvider } from "./accountCredentials.js";
import { requireRole } from "./auth.js";
import { createConfig, type PlatformConfig } from "./config.js";
import { parseWorldTime, projectWorld, historicalPages } from "./core/world.js";
import { normalizeProjectMetadata, parseProjectMetadataJson } from "./core/orgOps.js";
import {
  buildContainerContextPayload,
  renderContainerSkillMarkdown,
} from "./containerContext.js";
import { eventCursor, workspaceStream, type WorkspaceEventMessage } from "./events.js";
import { handleMcpJsonRpc } from "./mcp.js";
import { PlatformRuntime, type PlatformRuntimeOptions } from "./runtime.js";
import {
  renderSandboxBootstrapHtml,
  SANDBOX_IFRAME_CSP,
  signSandboxToken,
  verifySandboxToken,
} from "./sandboxUi.js";
import { forwardPluginSidecarProxy } from "./sidecarProxy.js";
import {
  renderVisualSnapshotPng,
  renderVisualSnapshotSvg,
  type BrowserVisualSyncInput,
  type VisualSnapshot,
} from "./visual.js";

const SAFE_INLINE_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "text/csv",
  "application/json",
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/mp4",
  "audio/webm",
]);

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

function sanitizeDispositionFilename(filename: string): string {
  return (filename || "artifact.bin").replace(/["\\\r\n]/g, "_");
}

export interface ServerAppHandle {
  readonly app: Hono;
  readonly runtime: PlatformRuntime;
  startup(): Promise<void>;
  shutdown(): Promise<void>;
}

export function createApp(
  configOverrides?: Partial<PlatformConfig>,
  runtimeOptions?: PlatformRuntimeOptions,
): ServerAppHandle {
  const cfg = createConfig(configOverrides);
  const runtime = new PlatformRuntime(cfg, runtimeOptions);
  const app = new Hono();

  app.use(
    "/api/*",
    cors({
      origin: (origin) => {
        if (!origin) return null;
        if (cfg.corsOrigins.includes(origin)) return origin;
        return null;
      },
      credentials: true,
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "Last-Event-ID", "X-MCP-Mode", "X-Airalogy-Org", "X-Airalogy-User", "X-Airalogy-Pass", "X-Airalogy-As-Of", "X-Airalogy-Clock"],
    }),
  );

  const scopedRequest = (c: Context) =>
    c.req.header("authorization") !== undefined || c.req.header("X-Airalogy-Pass") !== undefined;

  const artifactPath = (path: string) => /^\/api\/artifacts\/[^/]+(?:\/content)?$/.test(path);
  const worldTime = (c: Context) => {
    const link = artifactPath(c.req.path);
    return parseWorldTime(
      c.req.header("X-Airalogy-As-Of") ?? (link ? c.req.query("asOf") : undefined),
      c.req.header("X-Airalogy-Clock") ?? (link ? c.req.query("clock") : undefined),
    );
  };

  // CORS alone does not prevent a foreign form from submitting a write with ambient cookies.
  app.use("*", async (c, next) => {
    const path = c.req.path;
    if (path.startsWith("/api/") || path.startsWith("/_plugin_proxy/")) {
      c.header("Cache-Control", "no-store");
      if (worldTime(c)) {
        // Signed-in reads only. The command router checks the operation and every nested query.
        const read =
          c.req.method === "GET" &&
          (artifactPath(path) ||
            /^\/api\/(auth\/me|ui\/bootstrap|orgs\/directory|orgs\/[^/]+\/projects)$/.test(path));
        const command = c.req.method === "POST" && /^\/api\/commands\/[^/]+$/.test(path);
        const sandbox = c.req.method === "POST" && path === "/api/sandbox/token";
        if (scopedRequest(c) || (!read && !command && !sandbox))
          throw new OperationError("history_read_only", "This workspace is read-only.", { statusCode: 403 });
      }
      if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
        const origin = c.req.header("Origin");
        const referer = c.req.header("Referer");
        let source = origin;
        if (source === undefined && referer) {
          try { source = new URL(referer).origin; } catch { source = "null"; }
        }
        if (source !== undefined
          ? (source !== new URL(c.req.url).origin && !cfg.corsOrigins.includes(source))
          : c.req.header("Sec-Fetch-Site") === "cross-site") {
          throw new OperationError("untrusted_origin", "Request origin is not allowed.", { statusCode: 403 });
        }
      }
      if (c.req.header("X-Airalogy-Pass") !== undefined &&
          (c.req.header("authorization") !== undefined ||
           !(/^\/api\/(?:ui\/bootstrap|capabilities\/inspect|orgs\/[^/]+\/projects|commands\/[^/]+|artifacts(?:\/.*)?)$/.test(path)))) {
        throw new OperationError("insufficient_scope", "This action is unavailable on a project pass.", { statusCode: 403 });
      }
    }
    if ((path.startsWith("/api/") && path !== "/api/health") ||
        path.startsWith("/_sandbox/") || path.startsWith("/_plugin_proxy/")) {
      await runtime.syncPluginStates();
    }
    await next();
  });

  app.onError((err, c) => {
    if (err instanceof OperationError) {
      return c.json(err.toDict(), err.statusCode as 400);
    }
    const message = err instanceof Error ? err.message : String(err);
    return c.json(
      { error: { code: "internal_server_error", message, details: {} } },
      500,
    );
  });

  const setSessionCookie = (c: Context, token: string): void => {
    setCookie(c, cfg.sessionCookieName, token, {
      httpOnly: true,
      sameSite: "Lax",
      secure: new URL(c.req.url).protocol === "https:" ||
        !["localhost", "127.0.0.1", "[::1]"].includes(new URL(c.req.url).hostname) ||
        process.env.AIRALOGY_SECURE_COOKIES === "1",
      maxAge: cfg.sessionTtlDays * 86400,
      path: "/",
    });
  };

  const getSessionUser = async (c: Context) => {
    if (c.req.header("authorization") !== undefined) {
      throw new OperationError("account_required", "Use a signed-in account for this action.", { statusCode: 403 });
    }
    const user = await runtime.resolveSessionUser(getCookie(c, cfg.sessionCookieName));
    const expectedAccount = c.req.header("X-Airalogy-User");
    if (expectedAccount && user && user.user_id !== expectedAccount) {
      throw new OperationError("account_changed", "Your account changed. Reload this tab before continuing.", { statusCode: 409 });
    }
    // A second tab may still be displaying the previous lab. Never apply its edits here.
    const expected =
      c.req.header("X-Airalogy-Org") ??
      (artifactPath(c.req.path) && worldTime(c) ? c.req.query("lab") : undefined);
    // Visiting another historical lab must not switch the signed-in session.
    if (expected && user && user.org_id !== expected && worldTime(c)) {
      const member = await runtime.db.queryOne<{ role: string; member_name: string | null }>(
        "SELECT role,member_name FROM core_org_memberships WHERE user_id=:uid AND org_id=:org AND disabled_at IS NULL",
        { uid: user.user_id, org: expected },
      );
      if (!member)
        throw new OperationError("insufficient_scope", "Active membership required.", { statusCode: 403 });
      return { ...user, ...member, org_id: expected };
    }
    if (expected && user && user.org_id !== expected) {
      throw new OperationError("workspace_changed", "Your active lab changed. Reload this tab before continuing.", { statusCode: 409 });
    }
    return user;
  };

  const requireAccount = async (c: Context) => {
    const user = await getSessionUser(c);
    if (!user || c.req.header("authorization")) {
      throw new OperationError("authentication_required", "Sign in to manage your labs.", { statusCode: 401 });
    }
    return user;
  };

  const resolveScope = async (c: Context) => {
    const pass = c.req.header("X-Airalogy-Pass");
    if (pass === undefined) return runtime.authenticateBearer(c.req.header("authorization"));
    return runtime.webPass(pass, await requireAccount(c));
  };

  const limitAuth = (c: Context) => {
    const server = c.env as { requestIP?: (req: Request) => { address: string } | null; incoming?: { socket?: { remoteAddress?: string } } } | undefined;
    const peer = server?.requestIP?.(c.req.raw)?.address ?? server?.incoming?.socket?.remoteAddress ?? "local";
    return runtime.auth.limitAttempts("peer:" + peer, 100);
  };

  const assertOrg = (requested: string, active: string) => {
    if (requested !== active) {
      throw new OperationError("insufficient_scope", "This resource belongs to a different lab.", { statusCode: 403 });
    }
  };

  const resolveArtifactCaller = async (
    c: Context,
  ): Promise<{ orgId: string; grant: Record<string, unknown> }> => {
    const authHeader = scopedRequest(c);
    if (authHeader) {
      const { grant } = await resolveScope(c);
      return { orgId: String(grant.organization_id), grant };
    }
    const user = await getSessionUser(c);
    requireRole(user, new Set(["admin", "researcher", "viewer"]), cfg.authRequired);
    if (user) {
      return { orgId: user.org_id, grant: await runtime.resolveUserGrant(user) };
    }
    return {
      orgId: cfg.defaultOrgId,
      grant: runtime.buildRoleGrant(cfg.defaultOrgId, "admin"),
    };
  };

  // ------------------------------------------------------------------
  // Health
  // ------------------------------------------------------------------
  const pluginHostForCaller = async (c: Context) => {
    if (scopedRequest(c)) {
      const { grant } = await resolveScope(c);
      return runtime.forOrg(String(grant.organization_id)).host;
    }
    const user = await getSessionUser(c);
    requireRole(user, new Set(["admin", "researcher", "viewer"]), cfg.authRequired);
    return runtime.forOrg(user?.org_id ?? cfg.defaultOrgId).host;
  };

  app.get("/api/health", async (c) => {
    if (cfg.authRequired && !scopedRequest(c) && !(await getSessionUser(c))) {
      return c.json({ status: "ok", auth_required: true });
    }
    return c.json({
      status: "ok",
      version: cfg.version,
      runtime: typeof (globalThis as Record<string, unknown>).Bun !== "undefined" ? "bun" : "node",
      dialect: runtime.db.dialect,
      auth_required: cfg.authRequired,
      active_plugins: (await pluginHostForCaller(c))
        .listPlugins()
        .filter((p) => Boolean(p.enabled))
        .map((p) => p.id),
    });
  });

  // ------------------------------------------------------------------
  // Authentication & Session Management
  // ------------------------------------------------------------------
  const readLanguage = async (userId: string) => {
    const row = await runtime.db.queryOne<{ preferences_json: string }>(
      "SELECT preferences_json FROM core_language_preferences WHERE user_id = :id", { id: userId },
    );
    if (!row) return DEFAULT_LANGUAGE;
    try {
      const value: unknown = JSON.parse(row.preferences_json);
      return isLanguagePreferences(value) ? value : DEFAULT_LANGUAGE;
    } catch {
      return DEFAULT_LANGUAGE;
    }
  };

  app.put("/api/auth/language", async c => {
    if (scopedRequest(c)) throw new OperationError("account_required", "Use a signed-in account.", { statusCode: 403 });
    const user = await requireAccount(c);
    const value: unknown = await c.req.json().catch(() => null);
    if (!isLanguagePreferences(value)) {
      throw new OperationError("invalid_input", "Invalid language preferences.", { statusCode: 422 });
    }
    await runtime.db.execute(
      `INSERT INTO core_language_preferences (user_id, preferences_json) VALUES (:id, :prefs)
       ON CONFLICT (user_id) DO UPDATE SET preferences_json = excluded.preferences_json`,
      { id: user.user_id, prefs: JSON.stringify(value) },
    );
    return c.json({ language: value });
  });

  app.get("/api/auth/me", async (c) => {
    const user = await getSessionUser(c);
    return c.json({
      authenticated: user !== null,
      auth_required: cfg.authRequired,
      user,
    });
  });

  app.post("/api/auth/register", async (c) => {
    await limitAuth(c);
    const body = await c.req.json() as Record<string, unknown>;
    if (body.role !== undefined || body.org_id !== undefined || body.organization_id !== undefined) {
      throw new OperationError("invalid_registration_scope", "Use a lab invitation to join an existing lab.", { statusCode: 403 });
    }
    const { user, token } = await runtime.auth.register({
      email: String(body.email ?? ""), displayName: String(body.display_name ?? ""),
      password: typeof body.password === "string" ? body.password : "",
      labName: typeof body.lab_name === "string" ? body.lab_name : undefined,
      invite: typeof body.invite === "string" ? body.invite : undefined,
    });
    await runtime.auth.revokeSession(getCookie(c, cfg.sessionCookieName));
    setSessionCookie(c, token);
    return c.json({ authenticated: true, user }, 201);
  });

  app.post("/api/auth/invitations", async c => {
    const user = await requireAccount(c);
    requireRole(user, new Set(["admin"]), true);
    const body = await c.req.json() as Record<string, unknown>;
    const invite = await runtime.auth.issueLink({
      purpose: "join", orgId: user.org_id, actor: user.email,
      email: String(body.email ?? ""), role: String(body.role ?? "researcher"),
    });
    await runtime.events.emit({ eventType: "org.invite_created", actorId: user.email, resourceDomain: "org",
      orgId: user.org_id, payload: { role: body.role, expires_at: invite.expires_at } });
    return c.json(invite, 201);
  });

  app.post("/api/auth/invitations/accept", async c => {
    const user = await requireAccount(c);
    const { code } = await c.req.json() as { code?: string };
    const org = await runtime.auth.acceptInvite(getCookie(c, cfg.sessionCookieName)!, user, String(code ?? ""));
    return c.json({ org_id: org });
  });

  app.post("/api/auth/reset", async c => {
    await limitAuth(c);
    const body = await c.req.json() as Record<string, unknown>;
    await runtime.auth.resetPassword(String(body.code ?? ""), typeof body.password === "string" ? body.password : "");
    return c.json({ reset: true });
  });

  app.post("/api/auth/project-pass", async c => {
    const user = await requireAccount(c);
    const { code } = await c.req.json() as { code?: string };
    const pass = await runtime.redeemWebPass(String(code ?? ""), user);
    return c.json({ token_id: pass.tokenId });
  });

  app.post("/api/auth/login", async (c) => {
    await limitAuth(c);
    const body = (await c.req.json()) as Record<string, unknown>;
    const { user, token } = await runtime.auth.login({
      email: String(body.email ?? ""),
      password: String(body.password ?? ""),
    });
    await runtime.auth.revokeSession(getCookie(c, cfg.sessionCookieName));
    setSessionCookie(c, token);
    return c.json({ authenticated: true, user });
  });

  app.post("/api/auth/logout", async (c) => {
    await runtime.auth.revokeSession(getCookie(c, cfg.sessionCookieName));
    deleteCookie(c, cfg.sessionCookieName, { path: "/" });
    return c.json({ authenticated: false });
  });

  app.get("/api/auth/users", async (c) => {
    const user = await getSessionUser(c);
    requireRole(user, new Set(["admin", "researcher", "viewer"]), cfg.authRequired);
    return c.json({ items: await runtime.auth.listUsers(user?.org_id ?? cfg.defaultOrgId) });
  });

  app.patch("/api/auth/users/:userId", async (c) => {
    const actor = await getSessionUser(c);
    requireRole(actor, new Set(["admin"]), cfg.authRequired);
    const userId = c.req.param("userId");
    const body = (await c.req.json()) as Record<string, unknown>;
    const updated = await runtime.auth.updateUserByAdmin(
      userId,
      {
        role: typeof body.role === "string" ? body.role : undefined,
        disabled: typeof body.disabled === "boolean" ? body.disabled : undefined,
        displayName: typeof body.display_name === "string" ? body.display_name : undefined,
      },
      actor?.user_id ?? null,
      actor?.org_id ?? cfg.defaultOrgId,
    );
    await runtime.events.emit({
      eventType: "org.member_updated",
      actorId: actor?.email ?? "admin@demo.lab",
      resourceDomain: "org",
      orgId: actor?.org_id ?? cfg.defaultOrgId,
      payload: {
        user_id: userId,
        role: updated.role,
        disabled: Boolean(updated.disabled_at),
      },
    });
    return c.json({ user: updated });
  });

  app.patch("/api/auth/me", async (c) => {
    const user = await getSessionUser(c);
    if (!user) {
      throw new OperationError(
        "authentication_required",
        "Sign in first to update your personal profile or password.",
        { statusCode: 401 },
      );
    }
    const body = (await c.req.json()) as Record<string, unknown>;
    const updated = await runtime.auth.updateProfile(user.user_id, user.org_id, {
      displayName: typeof body.display_name === "string" ? body.display_name : undefined,
      currentPassword: typeof body.current_password === "string" ? body.current_password : undefined,
      newPassword: typeof body.new_password === "string" ? body.new_password : undefined,
    });
    if (updated.token) setSessionCookie(c, updated.token);
    return c.json({ authenticated: true, user: updated.user });
  });

  app.get("/api/auth/credentials", async c => {
    const user = await requireAccount(c);
    const providers = accountKeyProviders(runtime.forOrg(user.org_id).host)
      .map(({ plugin_id, provider, prefix }) => ({ plugin_id, provider, prefix }));
    return c.json({ providers, items: await runtime.secrets.listAccountKeys(user.user_id) });
  });

  app.post("/api/auth/credentials", async c => {
    const user = await requireAccount(c);
    const body = await c.req.json<Record<string, unknown>>();
    const provider = requireKeyProvider(runtime.forOrg(user.org_id).host, String(body.plugin_id));
    const key = typeof body.api_key === "string" ? body.api_key.trim() : "";
    if (key.length > 4096 || !key.startsWith(provider.prefix) || !/^[a-zA-Z0-9_-]{12,}$/.test(key.slice(provider.prefix.length))) {
      throw new OperationError("invalid_key", `Enter a ${provider.provider} API key starting with ${provider.prefix}.`, { statusCode: 422 });
    }
    await runtime.auth.rejectLoginPassword(user.user_id, key);
    const item = await runtime.secrets.saveAccountKey(user.user_id, provider.plugin_id, provider.provider, key);
    return c.json({ item }, 201);
  });

  app.delete("/api/auth/credentials/:id", async c => {
    const user = await requireAccount(c);
    await runtime.secrets.removeAccountKey(user.user_id, c.req.param("id"));
    return c.json({ removed: true });
  });

  app.post("/api/auth/credentials/:id/reveal", async c => {
    const user = await requireAccount(c);
    await limitAuth(c);
    const body = await c.req.json<Record<string, unknown>>();
    await runtime.auth.confirmPassword(user.user_id, typeof body.password === "string" ? body.password : "");
    const key = await runtime.secrets.readAccountKey(user.user_id, c.req.param("id"), String(body.plugin_id));
    return c.json({ api_key: key });
  });

  app.post("/api/auth/credentials/:id/connect", async c => {
    const user = await requireAccount(c);
    requireRole(user, new Set(["admin"]), true);
    const body = await c.req.json<Record<string, unknown>>();
    if (body.org_id !== user.org_id || body.share_with_lab !== true || typeof body.verify !== "boolean") {
      throw new OperationError("confirm_lab", "Confirm which lab should use this key.", { statusCode: 409 });
    }
    const lab = runtime.forOrg(user.org_id);
    const provider = requireKeyProvider(lab.host, String(body.plugin_id));
    const key = await runtime.secrets.readAccountKey(user.user_id, c.req.param("id"), provider.plugin_id);
    await runtime.auth.rejectLoginPassword(user.user_id, key);
    const result = await lab.router.invoke(provider.operation, {
      request_key: newUlidId("connect"), api_key: key, verify: body.verify, make_primary: body.make_primary === true,
    }, {
      grant: await runtime.resolveUserGrant(user), actorId: user.email, orgId: user.org_id, projectId: null,
      sourceChannel: "web", projectDirectCeiling: await runtime.resolveProjectCeiling(null), commitCount: 0,
    });
    return c.json({ status: result.status });
  });

  app.get("/api/auth/sessions", async (c) => {
    const user = await requireAccount(c);
    const currentRawToken = getCookie(c, cfg.sessionCookieName) ?? null;
    const items = await runtime.auth.listSessionsForUser(user.user_id, currentRawToken);
    return c.json({ items });
  });

  app.post("/api/auth/sessions/:sessionId/revoke", async (c) => {
    const user = await getSessionUser(c);
    if (!user) {
      throw new OperationError("authentication_required", "Please sign in first.", {
        statusCode: 401,
      });
    }
    const sessionId = c.req.param("sessionId");
    const revokedAt = await runtime.auth.revokeSessionById(user.user_id, sessionId);
    return c.json({ session_id: sessionId, revoked_at: revokedAt });
  });

  // ------------------------------------------------------------------
  // UI Bootstrap & Plugins
  // ------------------------------------------------------------------
  app.get("/api/ui/bootstrap", async (c) => {
    const authHeader = scopedRequest(c);
    let bearerAuthed: Awaited<ReturnType<typeof runtime.authenticateBearer>> | null = null;
    if (authHeader) {
      bearerAuthed = await resolveScope(c);
    }
    const user = bearerAuthed ? null : await getSessionUser(c);
    if (!bearerAuthed) requireRole(user, new Set(["admin", "researcher", "viewer"]), cfg.authRequired);
    const isHandoffGuest = bearerAuthed?.voucherKind === "handoff";
    const requestedProjectId = (c.req.query("project_id") ?? "").trim() || null;
    const orgId = bearerAuthed
      ? String(bearerAuthed.grant.organization_id ?? cfg.defaultOrgId)
      : (user?.org_id ?? cfg.defaultOrgId);

    const effectiveGrant = bearerAuthed
      ? bearerAuthed.grant
      : user
        ? await runtime.resolveUserGrant(user, requestedProjectId)
        : runtime.buildRoleGrant(orgId, "admin");
    const time = worldTime(c);
    if (time) {
      if (!user)
        throw new OperationError("authentication_required", "Sign in to view history.", { statusCode: 401 });
      const host = (await runtime.routerAt(orgId, time)).host;
      const world = await projectWorld(runtime.db, orgId, user, time, effectiveGrant, await runtime.userGrantResolver(user));
      const language = await readLanguage(user.user_id);
      const name = String(world.lab?.name ?? (language.ui === "zh-CN" ? "实验室历史" : "Lab history"));
      const organization = { id: orgId, name, slug: String(world.lab?.slug ?? "") };
      const domains = Object.entries(effectiveGrant.domain_grants as Record<string, string>);
      return c.json({
        ...host.uiBootstrapPayload(),
        utilities: {},
        world: { ...world, pages: historicalPages(host) },
        organizations: [{ ...organization, role: "viewer" }],
        language,
        organization,
        auth: { authenticated: true, auth_required: cfg.authRequired, user },
        capabilities: {
          role: "viewer",
          is_org_admin: false,
          is_project_steward: false,
          can_manage_org: false,
          can_manage_plugins: false,
          can_manage_project: false,
          direct_risk_ceiling: "none",
          domain_grants: Object.fromEntries(domains.map(([k, v]) => [k, v === "none" ? "none" : "read"])),
        },
        pending_approvals_count: 0,
        project_pending_approvals_count: 0,
      });
    }
    const effectiveRole = bearerAuthed
      ? (isHandoffGuest ? "guest" : "token")
      : (user?.role ?? (cfg.authRequired ? "anonymous" : "admin"));
    const isOrgAdmin = effectiveRole === "admin";

    let isProjectSteward = isOrgAdmin;
    if (!isProjectSteward && requestedProjectId && user) {
      const stewardRow = await runtime.db.queryOne<{ stewardship: string }>(
        `SELECT stewardship FROM core_project_principals
         WHERE org_id = :org_id AND project_id = :pid AND (principal_id = :uid OR principal_id = :email)
         LIMIT 1`,
        { org_id: orgId, pid: requestedProjectId, uid: user.user_id, email: user.email },
      );
      isProjectSteward = stewardRow?.stewardship === "steward";
    }

    const rawPending = isHandoffGuest
      ? []
      : await runtime.opStore.listOperations({ status: "pending_approval", orgId });
    const scope = effectiveGrant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
    const visiblePending = rawPending.filter((item) => {
      const pid = typeof item.project_id === "string" ? item.project_id : null;
      if (!pid) return true;
      if (!scope || scope.mode === "all_in_org") return true;
      if (scope.mode === "none") return false;
      return (scope.project_ids ?? []).includes(pid);
    });
    const projectPendingCount = requestedProjectId
      ? visiblePending.filter((item) => item.project_id === requestedProjectId).length
      : 0;

    const orgRow = await runtime.db.queryOne<{ id: string; name: string; slug: string; example_intro?: string }>(
      "SELECT id, name, slug, example_intro FROM core_organizations WHERE id = :id",
      { id: orgId },
    );
    const domainGrants =
      (effectiveGrant.domain_grants as Record<string, string> | undefined) ?? {};
    return c.json({
      ...runtime.forOrg(orgId).host.uiBootstrapPayload(),
      organizations: user ? await runtime.auth.listOrganizations(user.user_id) : [],
      language: user ? await readLanguage(user.user_id) : DEFAULT_LANGUAGE,
      organization: {
        id: orgRow?.id ?? cfg.defaultOrgId,
        name: orgRow?.name ?? cfg.defaultOrgName,
        slug: orgRow?.slug ?? "demo-lab",
        ...(orgRow?.example_intro ? { example_intro: orgRow.example_intro } : {}),
      },
      auth: {
        authenticated: user !== null || bearerAuthed !== null,
        auth_required: cfg.authRequired,
        user,
      },
      capabilities: {
        role: effectiveRole,
        is_org_admin: isOrgAdmin,
        is_project_steward: isProjectSteward,
        can_manage_org: isOrgAdmin,
        can_manage_plugins: isOrgAdmin,
        can_manage_project: isOrgAdmin || isProjectSteward,
        direct_risk_ceiling: String(effectiveGrant.direct_risk_ceiling ?? "none"),
        domain_grants: domainGrants,
      },
      pending_approvals_count: visiblePending.length,
      project_pending_approvals_count: projectPendingCount,
    });
  });

  app.get("/api/capabilities/inspect", async (c) => {
    const authed = await resolveScope(c);
    const grant = authed.grant;
    const projectScope = grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
    const scopedProjectId =
      projectScope?.mode === "selected" && Array.isArray(projectScope.project_ids) && projectScope.project_ids.length > 0
        ? String(projectScope.project_ids[0])
        : null;
    let projectName: string | null = null;
    if (scopedProjectId) {
      const proj = await runtime.db.queryOne<{ name: string }>(
        "SELECT name FROM core_projects WHERE id = :id AND org_id = :org_id",
        { id: scopedProjectId, org_id: String(grant.organization_id ?? cfg.defaultOrgId) },
      );
      projectName = proj?.name ?? null;
    }
    const constraints = (grant.resource_constraints ?? {}) as {
      protocol_ids?: string[];
      isolation_mode?: string;
    };
    const domainGrants = (grant.domain_grants ?? {}) as Record<string, string>;
    const lifecycle = (grant.lifecycle ?? {}) as { max_commits?: number };
    const isolationMode = constraints.isolation_mode === "self_submitted_only" ? "self_submitted_only" : "none";
    const recAccess = String(domainGrants.records ?? "none");
    const protoAccess = String(domainGrants.protocols ?? "none");
    const preset =
      isolationMode === "self_submitted_only"
        ? "blind_sample_run"
        : recAccess === "write_review" || protoAccess === "write_review"
          ? "co_author_propose"
          : (recAccess === "read" || recAccess === "none") && (protoAccess === "read" || protoAccess === "none")
            ? "peer_review_readonly"
            : "custom";
    const canWriteRecords = ["write_review", "write_verified", "write_direct"].includes(recAccess);
    const canWriteProtocols = ["write_review", "write_verified", "write_direct"].includes(protoAccess);
    const maxCommits = typeof lifecycle.max_commits === "number" ? lifecycle.max_commits : null;
    const quotaExhausted = maxCommits !== null && authed.commitsUsed >= maxCommits;
    return c.json({
      token_id: authed.tokenId,
      name: authed.name,
      voucher_kind: authed.voucherKind,
      preset,
      org_id: String(grant.organization_id ?? cfg.defaultOrgId),
      project_id: scopedProjectId,
      project_name: projectName,
      protocol_ids: Array.isArray(constraints.protocol_ids) ? constraints.protocol_ids.map(String) : [],
      isolation_mode: isolationMode,
      commits_used: authed.commitsUsed,
      max_commits: maxCommits,
      quota_exhausted: quotaExhausted,
      expires_at: typeof grant.expires_at === "string" ? grant.expires_at : null,
      can_write_records: canWriteRecords && !quotaExhausted,
      can_write_protocols: canWriteProtocols && !quotaExhausted,
      read_only: (!canWriteRecords && !canWriteProtocols) || quotaExhausted,
    });
  });

  app.get("/api/orgs", async (c) => {
    const user = await requireAccount(c);
    return c.json({ items: await runtime.auth.listOrganizations(user.user_id) });
  });

  app.get("/api/orgs/directory", async (c) => {
    if (scopedRequest(c)) throw new OperationError("account_required", "Use a signed-in account.", { statusCode: 403 });
    const user = await requireAccount(c);
    const time = worldTime(c);
    if (time) {
      const items = [];
      for (const lab of await runtime.auth.listOrganizations(user.user_id)) {
        const principal = { ...user, org_id: lab.id, role: lab.role, member_name: null };
        const resolveGrant = await runtime.userGrantResolver(principal);
        const snapshot = await projectWorld(
          runtime.db,
          lab.id,
          principal,
          time,
          resolveGrant(),
          resolveGrant,
        );
        if (!snapshot.lab && !snapshot.projects.length) continue;
        items.push({
          id: lab.id,
          name: snapshot.lab?.name ?? "",
          slug: snapshot.lab?.slug ?? "",
          role: "viewer",
          member_name: null,
          member_count: snapshot.members.length,
          projects: snapshot.projects.map(({ project_id, slug, name, protocol_count, record_count }) => ({
            project_id,
            slug,
            name,
            protocol_count,
            record_count,
          })),
        });
      }
      return c.json({ items });
    }
    return c.json({ items: await runtime.auth.labDirectory(user) });
  });

  app.post("/api/orgs", async (c) => {
    const user = await requireAccount(c);
    const body = (await c.req.json()) as Record<string, unknown>;
    const organization = await runtime.auth.createOrganization(
      getCookie(c, cfg.sessionCookieName)!, user, typeof body.name === "string" ? body.name : "",
    );
    await runtime.events.emit({
      eventType: "org.created", actorId: user.email, resourceDomain: "org",
      orgId: organization.id, payload: { name: organization.name },
    });
    return c.json({ organization }, 201);
  });

  app.post("/api/orgs/:orgId/switch", async (c) => {
    const user = await requireAccount(c);
    const orgId = c.req.param("orgId");
    await runtime.auth.switchOrganization(getCookie(c, cfg.sessionCookieName)!, user, orgId);
    return c.json({ org_id: orgId });
  });

  app.patch("/api/orgs/:orgId", async (c) => {
    const actor = await getSessionUser(c);
    requireRole(actor, new Set(["admin"]), cfg.authRequired);
    const orgId = c.req.param("orgId");
    assertOrg(orgId, actor?.org_id ?? cfg.defaultOrgId);
    const body = (await c.req.json()) as Record<string, unknown>;
    const nextName = String(body.name ?? "").trim();
    if (!nextName || nextName.length > 180) {
      throw new OperationError(
        "invalid_org_name",
        "Organization name must be between 1 and 180 characters.",
        { statusCode: 422 },
      );
    }
    const existing = await runtime.db.queryOne<{ id: string; slug: string }>(
      "SELECT id, slug FROM core_organizations WHERE id = :id",
      { id: orgId },
    );
    if (!existing) {
      throw new OperationError("org_not_found", `Organization '${orgId}' not found.`, {
        statusCode: 404,
      });
    }
    await runtime.db.execute("UPDATE core_organizations SET name = :name WHERE id = :id", {
      name: nextName,
      id: orgId,
    });
    await runtime.events.emit({
      eventType: "org.updated",
      actorId: actor?.email ?? "admin@demo.lab",
      resourceDomain: "org",
      orgId,
      payload: { name: nextName },
    });
    return c.json({ id: existing.id, slug: existing.slug, name: nextName });
  });

  app.get("/api/plugins", async (c) => c.json({ items: (await pluginHostForCaller(c)).listPlugins() }));

  app.post("/api/plugins/:pluginId/enable", async (c) => {
    const user = await getSessionUser(c);
    requireRole(user, new Set(["admin"]), cfg.authRequired);
    if (c.req.header("authorization")) throw new OperationError("insufficient_scope", "Use a lab admin session to manage plugins.", { statusCode: 403 });
    const pluginId = c.req.param("pluginId");
    await runtime.setPluginEnabled(pluginId, {
      orgId: user?.org_id ?? cfg.defaultOrgId,
      enabled: true,
      actorId: user?.user_id ?? "user_lab_admin",
    });
    return c.json({ plugin_id: pluginId, enabled: true });
  });

  app.post("/api/plugins/:pluginId/disable", async (c) => {
    const user = await getSessionUser(c);
    requireRole(user, new Set(["admin"]), cfg.authRequired);
    if (c.req.header("authorization")) throw new OperationError("insufficient_scope", "Use a lab admin session to manage plugins.", { statusCode: 403 });
    const pluginId = c.req.param("pluginId");
    const cascade = c.req.query("cascade") === "true";
    const disabledIds = await runtime.setPluginEnabled(pluginId, {
      orgId: user?.org_id ?? cfg.defaultOrgId,
      enabled: false,
      actorId: user?.user_id ?? "user_lab_admin",
      cascade,
    });
    return c.json({ plugin_id: pluginId, enabled: false, disabled_plugins: disabledIds });
  });

  // ------------------------------------------------------------------
  // Projects, Tokens, Artifacts
  // ------------------------------------------------------------------
  app.get("/api/orgs/:orgId/projects", async (c) => {
    const orgId = c.req.param("orgId");
    const authHeader = scopedRequest(c);
    let callerGrant: Record<string, unknown>;
    let sessionUser: { user_id: string; email: string } | null = null;
    if (authHeader) {
      const authed = await resolveScope(c);
      if (String(authed.grant.organization_id ?? "") !== orgId) {
        return c.json({ items: [] });
      }
      callerGrant = authed.grant;
    } else {
      const user = await getSessionUser(c);
      requireRole(user, new Set(["admin", "researcher", "viewer"]), cfg.authRequired);
      assertOrg(orgId, user?.org_id ?? cfg.defaultOrgId);
      sessionUser = user;
      callerGrant = user
        ? await runtime.resolveUserGrant(user)
        : runtime.buildRoleGrant(orgId, "admin");
    }
    const time = worldTime(c);
    if (time) {
      const user = await requireAccount(c);
      const world = await projectWorld(runtime.db, orgId, user, time, callerGrant, await runtime.userGrantResolver(user));
      return c.json({ items: world.projects });
    }
    const scope = callerGrant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
    const allowedSet = scope?.mode === "selected" ? new Set(scope.project_ids ?? []) : null;

    const [rows, protoStats, recStats, secretStats, principalStats, myPrincipalRows] = await Promise.all([
      runtime.db.queryAll<{
        id: string;
        org_id: string;
        slug: string;
        name: string;
        description: string;
        direct_risk_ceiling: string;
        visibility: string | null;
        restricted_protocols_json: string | null;
        metadata_json?: string | null;
        created_at: string;
      }>("SELECT * FROM core_projects WHERE org_id = :org_id ORDER BY created_at DESC", {
        org_id: orgId,
      }),
      runtime.db.queryAll<{ project_id: string; cnt: number; last_at: string | null }>(
        `SELECT v.project_id, COUNT(DISTINCT v.protocol_id) AS cnt, MAX(v.created_at) AS last_at
         FROM core_protocol_versions v LEFT JOIN core_reference_datasets d USING (org_id, project_id, protocol_id)
         WHERE v.org_id = :org_id AND d.protocol_id IS NULL GROUP BY v.project_id`,
        { org_id: orgId },
      ),
      runtime.db.queryAll<{ project_id: string; cnt: number; last_at: string | null }>(
        `SELECT project_id, COUNT(DISTINCT record_id) AS cnt, MAX(created_at) AS last_at
         FROM core_record_revisions WHERE org_id = :org_id GROUP BY project_id`,
        { org_id: orgId },
      ),
      runtime.db.queryAll<{ project_id: string; cnt: number; last_at: string | null }>(
        `SELECT project_id, COUNT(*) AS cnt, MAX(updated_at) AS last_at
         FROM core_project_secrets WHERE org_id = :org_id GROUP BY project_id`,
        { org_id: orgId },
      ),
      runtime.db.queryAll<{ project_id: string; total_cnt: number; steward_cnt: number }>(
        `SELECT project_id, COUNT(*) AS total_cnt,
                SUM(CASE WHEN stewardship = 'steward' THEN 1 ELSE 0 END) AS steward_cnt
         FROM core_project_principals WHERE org_id = :org_id GROUP BY project_id`,
        { org_id: orgId },
      ),
      sessionUser
        ? runtime.db.queryAll<{ project_id: string; stewardship: string }>(
            `SELECT project_id, stewardship FROM core_project_principals
             WHERE org_id = :org_id AND (principal_id = :uid OR principal_id = :email)`,
            { org_id: orgId, uid: sessionUser.user_id, email: sessionUser.email },
          )
        : Promise.resolve([] as Array<{ project_id: string; stewardship: string }>),
    ]);
    const protoByProj = new Map(protoStats.map((s) => [s.project_id, s]));
    const recByProj = new Map(recStats.map((s) => [s.project_id, s]));
    const secretByProj = new Map(secretStats.map((s) => [s.project_id, s]));
    const prinByProj = new Map(principalStats.map((s) => [s.project_id, s]));
    const myStewardshipByProj = new Map(
      myPrincipalRows.map((m) => [
        m.project_id,
        m.stewardship === "steward" ? ("steward" as const) : ("participant" as const),
      ]),
    );
    const visibleRows = rows.filter((r) => {
      if (scope?.mode === "none") return false;
      if (allowedSet && !allowedSet.has(r.id)) return false;
      return true;
    });
    const items = visibleRows.map((r) => {
      const ps = protoByProj.get(r.id);
      const rs = recByProj.get(r.id);
      const ss = secretByProj.get(r.id);
      const prs = prinByProj.get(r.id);
      const myStewardship = myStewardshipByProj.get(r.id) ?? null;
      const timestamps = [r.created_at, ps?.last_at, rs?.last_at, ss?.last_at].filter(
        (t): t is string => typeof t === "string" && t.length > 0,
      );
      timestamps.sort();
      let restrictedProtocols: string[] = [];
      try {
        restrictedProtocols = JSON.parse(r.restricted_protocols_json || "[]") as string[];
      } catch {
        restrictedProtocols = [];
      }
      return {
        project_id: r.id,
        org_id: r.org_id,
        slug: r.slug,
        name: r.name,
        description: r.description,
        direct_risk_ceiling: r.direct_risk_ceiling,
        visibility: r.visibility || "open",
        restricted_protocols: restrictedProtocols,
        metadata: parseProjectMetadataJson(r.metadata_json),
        my_stewardship: myStewardship,
        principal_count: Number(prs?.total_cnt ?? 0),
        steward_count: Number(prs?.steward_cnt ?? 0),
        created_at: r.created_at,
        protocol_count: Number(ps?.cnt ?? 0),
        record_count: Number(rs?.cnt ?? 0),
        secret_count: Number(ss?.cnt ?? 0),
        last_activity_at: timestamps[timestamps.length - 1] ?? r.created_at,
      };
    });
    if (sessionUser && myStewardshipByProj.size > 0) {
      const rankOf = (s: "steward" | "participant" | null) =>
        s === "steward" ? 0 : s === "participant" ? 1 : 2;
      items.sort((a, b) => rankOf(a.my_stewardship) - rankOf(b.my_stewardship));
    }
    return c.json({ items });
  });

  app.patch("/api/orgs/:orgId/projects/:projectId", async (c) => {
    const actor = await getSessionUser(c);
    requireRole(actor, new Set(["admin", "researcher"]), cfg.authRequired);
    const orgId = c.req.param("orgId");
    assertOrg(orgId, actor?.org_id ?? cfg.defaultOrgId);
    const projectId = c.req.param("projectId");
    if (actor && actor.role !== "admin") {
      const stewardRow = await runtime.db.queryOne<{ stewardship: string }>(
        `SELECT stewardship FROM core_project_principals
         WHERE org_id = :org_id AND project_id = :pid AND (principal_id = :uid OR principal_id = :email)
         LIMIT 1`,
        { org_id: orgId, pid: projectId, uid: actor.user_id, email: actor.email },
      );
      if (stewardRow?.stewardship !== "steward") {
        throw new OperationError(
          "insufficient_role",
          "Only an organization administrator or project steward can update project settings.",
          { statusCode: 403 },
        );
      }
    }
    const existing = await runtime.db.queryOne<{
      id: string;
      org_id: string;
      slug: string;
      name: string;
      description: string;
      direct_risk_ceiling: string;
      metadata_json?: string | null;
      created_at: string;
    }>("SELECT * FROM core_projects WHERE id = :id AND org_id = :org_id", {
      id: projectId,
      org_id: orgId,
    });
    if (!existing) {
      throw new OperationError("project_not_found", `Project '${projectId}' not found.`, {
        statusCode: 404,
      });
    }
    const body = (await c.req.json()) as Record<string, unknown>;
    const allowedCeilings = new Set(["none", "low", "medium", "high"]);
    const nextCeiling =
      body.direct_risk_ceiling !== undefined
        ? String(body.direct_risk_ceiling)
        : existing.direct_risk_ceiling;
    if (!allowedCeilings.has(nextCeiling)) {
      throw new OperationError(
        "invalid_risk_ceiling",
        "direct_risk_ceiling must be one of none, low, medium, high.",
        { statusCode: 422 },
      );
    }
    const nextName = typeof body.name === "string" ? body.name.trim() : existing.name;
    if (body.name !== undefined && (typeof body.name !== "string" || !nextName || Array.from(nextName).length > 200)) {
      throw new OperationError("invalid_project_name", "Enter a project name of 1 to 200 characters.", { statusCode: 422 });
    }
    const nextDesc =
      body.description !== undefined ? String(body.description) : existing.description;
    const nextMetadata =
      body.metadata !== undefined
        ? normalizeProjectMetadata(body.metadata)
        : parseProjectMetadataJson(existing.metadata_json);

    await runtime.db.execute(
      `UPDATE core_projects
       SET name = COALESCE(:name, name), description = COALESCE(:description, description),
           direct_risk_ceiling = COALESCE(:ceiling, direct_risk_ceiling), metadata_json = COALESCE(:metadata_json, metadata_json)
       WHERE id = :id AND org_id = :org_id`,
      {
        name: body.name === undefined ? null : nextName,
        description: body.description === undefined ? null : nextDesc,
        ceiling: body.direct_risk_ceiling === undefined ? null : nextCeiling,
        metadata_json: body.metadata === undefined ? null : JSON.stringify(nextMetadata),
        id: projectId,
        org_id: orgId,
      },
    );
    await runtime.events.emit({
      eventType: "org.project_policy_updated",
      actorId: actor?.email ?? "admin@demo.lab",
      resourceDomain: "org",
      orgId,
      projectId,
      payload: { name: nextName, direct_risk_ceiling: nextCeiling },
    });
    return c.json({
      project_id: existing.id,
      org_id: existing.org_id,
      slug: existing.slug,
      name: nextName,
      description: nextDesc,
      direct_risk_ceiling: nextCeiling,
      metadata: nextMetadata,
      created_at: existing.created_at,
    });
  });

  app.get("/api/tokens", async (c) => {
    const user = await getSessionUser(c);
    requireRole(user, new Set(["admin", "researcher", "viewer"]), cfg.authRequired);
    const callerOrgId = user?.org_id ?? cfg.defaultOrgId;
    const scope = (c.req.query("scope") ?? "all").toLowerCase();
    const projectIdFilter = (c.req.query("project_id") ?? "").trim();
    const voucherKindFilter = (c.req.query("voucher_kind") ?? "").trim().toLowerCase();
    const rows = await runtime.db.queryAll<{
      token_id: string;
      name: string;
      org_id: string;
      grant_json: string;
      created_by: string;
      voucher_kind: string | null;
      commits_used: number | null;
      created_at: string;
      revoked_at: string | null;
    }>("SELECT * FROM core_scoped_tokens WHERE org_id = :org_id ORDER BY created_at DESC", {
      org_id: callerOrgId,
    });
    const callerEmail = user?.email ?? (!cfg.authRequired ? "admin@demo.lab" : null);
    let parsed = rows.map((r) => ({
      row: r,
      voucherKind: r.voucher_kind ?? "api_token",
      grant: JSON.parse(r.grant_json) as Record<string, unknown>,
    }));
    if (scope === "mine" || (user && user.role !== "admin")) {
      parsed = callerEmail ? parsed.filter((item) => item.row.created_by === callerEmail) : [];
    }
    if (voucherKindFilter) {
      parsed = parsed.filter((item) => item.voucherKind.toLowerCase() === voucherKindFilter);
    }
    if (projectIdFilter) {
      parsed = parsed.filter((item) => {
        const ps = item.grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
        return ps?.mode === "selected" && Array.isArray(ps.project_ids) && ps.project_ids.includes(projectIdFilter);
      });
    }
    return c.json({
      items: parsed.map(({ row: r, voucherKind, grant }) => ({
        token_id: r.token_id,
        name: r.name,
        org_id: r.org_id,
        voucher_kind: voucherKind,
        commits_used: Number(r.commits_used ?? 0),
        grant,
        created_by: r.created_by,
        created_at: r.created_at,
        revoked_at: r.revoked_at ?? null,
      })),
    });
  });

  app.post("/api/tokens", async (c) => {
    const user = await getSessionUser(c);
    requireRole(user, new Set(["admin", "researcher"]), cfg.authRequired);
    const body = (await c.req.json()) as Record<string, unknown>;
    const tokenId = newUlidId("tok");
    const expiresInDays = Math.min(90, Math.max(1, Number(body.expires_in_days ?? 30)));
    const expiresAt = new Date(Date.now() + expiresInDays * 86_400_000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    const orgId = user?.org_id ?? cfg.defaultOrgId;
    assertOrg(String(body.organization_id ?? orgId), orgId);
    const callerGrant = user
      ? await runtime.resolveUserGrant(user)
      : runtime.buildRoleGrant(orgId, "admin");
    const reqActorKind =
      typeof body.actor_kind === "string" ? body.actor_kind : "external_agent";
    const reqLineageRoot =
      typeof body.lineage_root === "string" && body.lineage_root.trim()
        ? body.lineage_root.trim()
        : `lin_tok_${tokenId}`;

    // Enforce Monotonic Attenuation Law against the creator's effective capability envelope
    const grant = attenuateCapability(
      callerGrant,
      {
        token_id: tokenId,
        organization_id: orgId,
        organization_access: String(body.organization_access ?? "read"),
        project_scope:
          (body.project_scope as
            | { mode: "none" | "all_in_org" }
            | { mode: "selected"; project_ids: string[] }
            | undefined) ?? { mode: "all_in_org" },
        domain_grants: (body.domain_grants as Record<string, string> | undefined) ?? {},
        direct_risk_ceiling: String(body.direct_risk_ceiling ?? "medium"),
        expires_at: expiresAt,
        ...(typeof body.principal_id === "string" && body.principal_id.trim()
          ? { principal_id: body.principal_id.trim() }
          : {}),
        issued_by: user?.email ?? "admin@demo.lab",
        actor_kind: reqActorKind,
        ...(Array.isArray(body.can_attest_facts)
          ? { can_attest_facts: (body.can_attest_facts as unknown[]).map(String) }
          : {}),
        ...(body.resource_constraints && typeof body.resource_constraints === "object"
          ? { resource_constraints: body.resource_constraints as Record<string, unknown> }
          : {}),
        ...(body.lifecycle && typeof body.lifecycle === "object"
          ? { lifecycle: body.lifecycle as { max_commits?: number; auto_revoke_on_exhaustion?: boolean } }
          : {}),
      },
      { independentLineageRoot: reqLineageRoot },
    );
    const issues = validateTokenGrant(grant);
    if (issues.length > 0) {
      throw new OperationError(
        "invalid_token_grant",
        `Invalid token grant: ${issues[0]!.path}: ${issues[0]!.message}`,
        { statusCode: 422 },
      );
    }
    const rawSecret = `aira2_${randomBytes(32).toString("base64url")}`;
    const secretHash = `sha256:${createHash("sha256").update(rawSecret, "utf8").digest("hex")}`;
    const name = String(body.name ?? "Scoped Agent Token").trim();
    const voucherKind =
      typeof body.voucher_kind === "string" && body.voucher_kind.trim()
        ? body.voucher_kind.trim()
        : "api_token";
    await runtime.db.execute(
      `INSERT INTO core_scoped_tokens
        (token_id, org_id, name, secret_sha256, grant_json, voucher_kind, commits_used, created_by, created_at)
       VALUES
        (:token_id, :org_id, :name, :secret_sha256, :grant_json, :voucher_kind, 0, :created_by, :created_at)`,
      {
        token_id: tokenId,
        org_id: orgId,
        name,
        secret_sha256: secretHash,
        grant_json: JSON.stringify(grant),
        voucher_kind: voucherKind,
        created_by: user?.email ?? "admin@demo.lab",
        created_at: utcNowIso(),
      },
    );
    return c.json(
      {
        token_id: tokenId,
        name,
        voucher_kind: voucherKind,
        bearer_token: rawSecret,
        grant,
      },
      201,
    );
  });

  app.post("/api/tokens/:tokenId/revoke", async (c) => {
    const user = await getSessionUser(c);
    requireRole(user, new Set(["admin", "researcher"]), cfg.authRequired);
    const tokenId = c.req.param("tokenId");
    const row = await runtime.db.queryOne<{
      token_id: string;
      org_id: string;
      created_by: string;
      grant_json: string;
    }>(
      "SELECT token_id, org_id, created_by, grant_json FROM core_scoped_tokens WHERE token_id = :id",
      { id: tokenId },
    );
    if (!row || row.org_id !== (user?.org_id ?? cfg.defaultOrgId)) {
      throw new OperationError("token_not_found", `Token '${tokenId}' not found.`, {
        statusCode: 404,
      });
    }
    if (user && user.role !== "admin" && row.created_by !== user.email) {
      let isProjectSteward = false;
      try {
        const grant = JSON.parse(row.grant_json) as {
          project_scope?: { mode?: string; project_ids?: string[] };
        };
        const projectIds =
          grant.project_scope?.mode === "selected" && Array.isArray(grant.project_scope.project_ids)
            ? grant.project_scope.project_ids
            : [];
        if (projectIds.length === 1) {
          const stewardRows = await runtime.db.queryAll<{ principal_id: string }>(
            `SELECT principal_id FROM core_project_principals
             WHERE org_id = :org_id AND project_id = :pid AND stewardship = 'steward'`,
            { org_id: row.org_id, pid: projectIds[0]! },
          );
          const candidates = new Set([user.email, user.user_id]);
          isProjectSteward = stewardRows.some((s) => candidates.has(s.principal_id));
        }
      } catch {
        isProjectSteward = false;
      }
      if (!isProjectSteward) {
        throw new OperationError(
          "token_revoke_forbidden",
          "Only an organization admin, project manager, or the key creator can revoke this access key.",
          { statusCode: 403 },
        );
      }
    }
    const now = utcNowIso();
    await runtime.db.execute(
      "UPDATE core_scoped_tokens SET revoked_at = :now WHERE token_id = :id",
      { now, id: tokenId },
    );
    return c.json({ token_id: tokenId, revoked_at: now });
  });

  app.post("/api/artifacts", async (c) => {
    const authHeader = scopedRequest(c);
    let actor = "admin@demo.lab";
    let orgId = cfg.defaultOrgId;
    let bearerGrant: Record<string, unknown> | null = null;
    let sessionUser: Awaited<ReturnType<typeof getSessionUser>> = null;
    if (authHeader) {
      const authed = await resolveScope(c);
      actor = authed.actorId;
      orgId = String(authed.grant.organization_id);
      bearerGrant = authed.grant;
      const domainGrants = (authed.grant.domain_grants as Record<string, string> | undefined) ?? {};
      const uploadDomains = [
        "records",
        "plugin:airalogy.files",
        "plugin:airalogy.correspondence",
        "plugin:airalogy.knowledge",
        "plugin:airalogy.meetings",
      ];
      const orgRank = ACCESS_RANK[String(authed.grant.organization_access ?? "none")] ?? 0;
      const hasWriteDomain =
        orgRank >= ACCESS_RANK.write_review! ||
        uploadDomains.some((dom) => (ACCESS_RANK[String(domainGrants[dom] ?? "none")] ?? 0) >= ACCESS_RANK.write_review!);
      if (!hasWriteDomain) {
        throw new OperationError(
          "insufficient_scope",
          "Bearer token lacks write permission to upload artifacts.",
          { statusCode: 403 },
        );
      }
    } else {
      sessionUser = await getSessionUser(c);
      requireRole(sessionUser, new Set(["admin", "researcher"]), cfg.authRequired);
      actor = sessionUser?.email ?? "admin@demo.lab";
      if (sessionUser) {
        orgId = sessionUser.org_id;
      }
    }

    const form = await c.req.formData();
    const fileEntry = form.get("file");
    if (!fileEntry || typeof fileEntry === "string") {
      throw new OperationError("invalid_input", "Missing multipart 'file' upload.", {
        statusCode: 422,
      });
    }
    if (fileEntry.size > cfg.maxArtifactBytes) {
      throw new OperationError(
        "artifact_too_large",
        `Uploaded file exceeds maximum allowed size of ${cfg.maxArtifactBytes} bytes.`,
        { statusCode: 413, details: { max_bytes: cfg.maxArtifactBytes, size_bytes: fileEntry.size } },
      );
    }
    const formOrg = form.get("org_id");
    if (typeof formOrg === "string" && formOrg.trim()) {
      const requestedOrg = formOrg.trim();
      if (requestedOrg !== orgId) {
        throw new OperationError(
          "insufficient_scope",
          "Cannot upload artifacts into a different organization.",
          { statusCode: 403 },
        );
      }
    }
    const formProj = form.get("project_id");
    const projectId = typeof formProj === "string" && formProj.trim() ? formProj.trim() : null;

    if (bearerGrant) {
      const scope = bearerGrant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
      if (projectId === null) {
        if (!scope || scope.mode === "selected" || scope.mode === "none") {
          throw new OperationError(
            "insufficient_scope",
            "Project-scoped Bearer token must specify an authorized project_id when uploading artifacts.",
            { statusCode: 403 },
          );
        }
      } else {
        const visible = await runtime.isProjectVisibleToGrant(orgId, projectId, bearerGrant);
        const proj = visible ? await runtime.coreRead.getProject(projectId) : null;
        if (!visible || !proj || String(proj.org_id) !== orgId) {
          throw new OperationError(
            "insufficient_scope",
            `Bearer token is not authorized to upload artifacts to project '${projectId}'.`,
            { statusCode: 403 },
          );
        }
      }
    } else if (projectId !== null) {
      const userGrant = sessionUser ? await runtime.resolveUserGrant(sessionUser, projectId) : runtime.buildRoleGrant(orgId, "admin");
      const visible = await runtime.isProjectVisibleToGrant(orgId, projectId, userGrant);
      const proj = visible ? await runtime.coreRead.getProject(projectId) : null;
      if (!visible || !proj || String(proj.org_id) !== orgId) {
        throw new OperationError(
          "insufficient_scope",
          `User is not authorized to upload artifacts to project '${projectId}'.`,
          { statusCode: 403 },
        );
      }
    }

    const raw = new Uint8Array(await fileEntry.arrayBuffer());
    if (raw.byteLength > cfg.maxArtifactBytes) {
      throw new OperationError(
        "artifact_too_large",
        `Uploaded file exceeds maximum allowed size of ${cfg.maxArtifactBytes} bytes.`,
        { statusCode: 413, details: { max_bytes: cfg.maxArtifactBytes, size_bytes: raw.byteLength } },
      );
    }
    const meta = await runtime.artifacts.putBytes(raw, {
      filename: fileEntry.name || "upload.bin",
      mediaType: fileEntry.type || "application/octet-stream",
      orgId,
      projectId,
      uploadedBy: actor,
    });
    return c.json(meta, 201);
  });

  async function artifactAt(c: Context, meta: Record<string, unknown>) {
    const asOf = worldTime(c);
    if (!asOf) return meta;
    const user = await requireAccount(c),
      projectId = String(meta.project_id);
    const result = await (
      await runtime.routerAt(user.org_id, asOf)
    ).invoke(
      "artifacts.get_meta",
      { project_id: projectId, artifact_id: meta.artifact_id },
      {
        orgId: user.org_id,
        sessionUserId: user.user_id,
        actorId: user.email,
        projectId,
        asOf,
        grant: await runtime.resolveUserGrant(user, projectId),
        sourceChannel: "web",
      },
    );
    const artifact = (result.result as { artifact?: Record<string, unknown> })?.artifact;
    if (!artifact || artifact.sha256 !== meta.sha256)
      throw new OperationError("artifact_not_found", "Artifact unavailable.", { statusCode: 404 });
    return artifact;
  }
  app.get("/api/artifacts/:artifactId", async (c) => {
    const { orgId: callerOrgId, grant } = await resolveArtifactCaller(c);
    const meta = await runtime.artifacts.getMeta(c.req.param("artifactId"));
    if (!meta || meta.org_id !== callerOrgId) {
      throw new OperationError("artifact_not_found", "Artifact not found.", { statusCode: 404 });
    }
    const metaProjId = typeof meta.project_id === "string" ? meta.project_id : null;
    if (!(await runtime.isProjectVisibleToGrant(callerOrgId, metaProjId, grant))) {
      throw new OperationError("artifact_not_found", "Artifact not found.", { statusCode: 404 });
    }
    return c.json(await artifactAt(c,meta));
  });

  app.get("/api/artifacts/:artifactId/content", async (c) => {
    const { orgId: callerOrgId, grant } = await resolveArtifactCaller(c);
    const artifactId = c.req.param("artifactId");
    const meta = await runtime.artifacts.getMeta(artifactId);
    if (!meta || meta.org_id !== callerOrgId) {
      throw new OperationError("artifact_not_found", "Artifact not found.", { statusCode: 404 });
    }
    const metaProjId = typeof meta.project_id === "string" ? meta.project_id : null;
    if (!(await runtime.isProjectVisibleToGrant(callerOrgId, metaProjId, grant))) {
      throw new OperationError("artifact_not_found", "Artifact not found.", { statusCode: 404 });
    }
    await artifactAt(c,meta);
    const raw = await runtime.artifacts.readBytes(artifactId);
    const mediaType = String(meta.media_type).split(";")[0]!.trim().toLowerCase();
    const safeName = sanitizeDispositionFilename(String(meta.filename));
    const isSafeInline = SAFE_INLINE_MEDIA_TYPES.has(mediaType);
    const disposition = isSafeInline ? "inline" : "attachment";
    const headers: Record<string, string> = {
      "Content-Type": String(meta.media_type),
      "Content-Disposition": `${disposition}; filename="${safeName}"`,
      "X-Content-Type-Options": "nosniff",
    };
    if (!isSafeInline) {
      headers["Content-Security-Policy"] = "sandbox";
    }
    return new Response(Buffer.from(raw), { status: 200, headers });
  });

  // ------------------------------------------------------------------
  // Portable Native 2.0 `.aira` Archives
  // ------------------------------------------------------------------
  const requireArchiveProject = async (c: Context, write: boolean) => {
    const user = await getSessionUser(c);
    requireRole(user, new Set(write ? ["admin", "researcher"] : ["admin", "researcher", "viewer"]), cfg.authRequired);
    const orgId = user?.org_id ?? cfg.defaultOrgId;
    const projectId = c.req.param("projectId")!;
    const grant = user ? await runtime.resolveUserGrant(user, projectId) : runtime.buildRoleGrant(orgId, "admin");
    if (!(await runtime.isProjectVisibleToGrant(orgId, projectId, grant))) {
      throw new OperationError("project_not_found", "Project not found.", { statusCode: 404 });
    }
    return user;
  };

  app.get("/api/projects/:projectId/protocols/:protocolId/export.aira", async (c) => {
    const user = await requireArchiveProject(c, false);
    const { data, filename } = await exportProtocolAira({
      db: runtime.db,
      artifacts: runtime.artifacts,
      projectId: c.req.param("projectId"),
      protocolId: c.req.param("protocolId"),
      version: c.req.query("version") ?? null,
      host: runtime.forOrg(user?.org_id ?? cfg.defaultOrgId).host,
    });
    return new Response(Buffer.from(data), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${sanitizeDispositionFilename(filename)}"`,
      },
    });
  });

  app.post("/api/projects/:projectId/import-aira", async (c) => {
    const user = await requireArchiveProject(c, true);
    const form = await c.req.formData();
    const fileEntry = form.get("file");
    if (!fileEntry || typeof fileEntry === "string") {
      throw new OperationError("invalid_aira_archive", "Missing multipart 'file' upload.", {
        statusCode: 422,
      });
    }
    const raw = new Uint8Array(await fileEntry.arrayBuffer());
    const result = await importProtocolAira({
      db: runtime.db,
      artifacts: runtime.artifacts,
      events: runtime.events,
      storageDir: cfg.storageDir,
      projectId: c.req.param("projectId"),
      orgId: user?.org_id ?? cfg.defaultOrgId,
      actorId: user?.email ?? "admin@demo.lab",
      archiveBytes: raw,
      typeRegistry: runtime.forOrg(user?.org_id ?? cfg.defaultOrgId).host.activeTypeRegistry(),
      blockValidators: runtime.forOrg(user?.org_id ?? cfg.defaultOrgId).host.activeBlockValidators(),
      host: runtime.forOrg(user?.org_id ?? cfg.defaultOrgId).host,
      allowAutoRegisterDeclarativePacks: user ? user.role === "admin" : !cfg.authRequired,
    });
    return c.json(result, 201);
  });

  // ------------------------------------------------------------------
  // Actor-Symmetric Fact Verification & Approval Inbox (ADR-009)
  // ------------------------------------------------------------------
  const resolveApprovalCaller = async (
    c: Context,
    targetProjectId?: string | null,
  ): Promise<{
    actorId: string;
    principalId: string;
    actorKind: string;
    lineageRoot: string;
    orgId: string;
    grant: Record<string, unknown>;
    role: string | null;
  }> => {
    const authHeader = scopedRequest(c);
    if (authHeader) {
      const authed = await resolveScope(c);
      const principalId =
        typeof authed.grant.principal_id === "string" && authed.grant.principal_id.trim()
          ? authed.grant.principal_id.trim()
          : authed.actorId;
      const actorKind =
        typeof authed.grant.actor_kind === "string" ? authed.grant.actor_kind : "external_agent";
      return {
        actorId: authed.actorId,
        principalId,
        actorKind,
        lineageRoot: resolveLineageRoot(authed.grant, authed.actorId),
        orgId: String(authed.grant.organization_id),
        grant: authed.grant,
        role: null,
      };
    }
    const user = await getSessionUser(c);
    requireRole(user, new Set(["admin", "researcher", "viewer"]), cfg.authRequired);
    if (user) {
      const grant = await runtime.resolveUserGrant(user, targetProjectId);
      return {
        actorId: user.email,
        principalId: user.user_id,
        actorKind: "human",
        lineageRoot: resolveLineageRoot(grant, user.user_id),
        orgId: user.org_id,
        grant,
        role: user.role,
      };
    }
    const fallbackGrant = runtime.buildRoleGrant(cfg.defaultOrgId, "admin");
    return {
      actorId: "admin@demo.lab",
      principalId: "usr_01jfk7000000000000000admin",
      actorKind: "human",
      lineageRoot: resolveLineageRoot(fallbackGrant, "admin@demo.lab"),
      orgId: cfg.defaultOrgId,
      grant: fallbackGrant,
      role: "admin",
    };
  };

  app.get("/api/approvals", async (c) => {
    const requestedProjectId = (c.req.query("project_id") ?? "").trim() || null;
    const caller = await resolveApprovalCaller(c, requestedProjectId);
    const statusParam = c.req.query("status") ?? "pending_approval";
    const items = await runtime.opStore.listOperations({
      status: statusParam === "all" ? null : statusParam,
      orgId: caller.orgId,
    });
    const scope = caller.grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
    const filtered = items.filter((item) => {
      const pid = typeof item.project_id === "string" ? item.project_id : null;
      if (requestedProjectId) {
        return pid === requestedProjectId;
      }
      if (!pid) return true;
      if (!scope || scope.mode === "all_in_org") return true;
      if (scope.mode === "none") return false;
      return (scope.project_ids ?? []).includes(pid);
    });
    return c.json({ items: filtered });
  });

  app.post("/api/approvals/:operationId/approve", async (c) => {
    const opId = c.req.param("operationId");
    const existing = await runtime.opStore.getOperation(opId);
    const ticketProjId = existing && typeof existing.project_id === "string" ? existing.project_id : null;
    const caller = await resolveApprovalCaller(c, ticketProjId);
    if (existing) assertOrg(String(existing.org_id), caller.orgId);
    if (caller.role === "viewer" && !canPrincipalAttest(caller.grant, [String(existing?.resource_domain ?? "org")])) {
      throw new OperationError("insufficient_role", "Role 'viewer' is not permitted for this action.", {
        statusCode: 403,
      });
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const approver = caller.actorId || String(body.approver_id ?? "admin@demo.lab");
    const attestation =
      body.attestation && typeof body.attestation === "object"
        ? (body.attestation as Partial<FactAttestation>)
        : null;
    const res = await runtime.forOrg(caller.orgId).router.approveOperation(opId, {
      approverId: approver,
      note: typeof body.note === "string" ? body.note : null,
      grant: caller.grant,
      lineageRoot: caller.lineageRoot,
      principalId: caller.principalId,
      actorKind: caller.actorKind,
      attestation,
    });
    return c.json(res);
  });

  app.post("/api/approvals/:operationId/approve-and-execute", async (c) => {
    const opId = c.req.param("operationId");
    const existing = await runtime.opStore.getOperation(opId);
    const ticketProjId = existing && typeof existing.project_id === "string" ? existing.project_id : null;
    const caller = await resolveApprovalCaller(c, ticketProjId);
    if (existing) assertOrg(String(existing.org_id), caller.orgId);
    if (caller.role === "viewer" && !canPrincipalAttest(caller.grant, [String(existing?.resource_domain ?? "org")])) {
      throw new OperationError("insufficient_role", "Role 'viewer' is not permitted for this action.", {
        statusCode: 403,
      });
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const approver = caller.actorId || String(body.approver_id ?? "admin@demo.lab");
    const attestation =
      body.attestation && typeof body.attestation === "object"
        ? (body.attestation as Partial<FactAttestation>)
        : null;
    const res = await runtime.db.transaction(async () => {
      const ticket = await runtime.forOrg(caller.orgId).router.approveOperation(opId, {
        approverId: approver,
        note: typeof body.note === "string" ? body.note : null,
        grant: caller.grant,
        lineageRoot: caller.lineageRoot,
        principalId: caller.principalId,
        actorKind: caller.actorKind,
        attestation,
      });
      const execGrant = runtime.buildRoleGrant(String(ticket.org_id), caller.role ?? "admin", caller.principalId);
      const projId = typeof ticket.project_id === "string" ? ticket.project_id : null;
      const ceiling = await runtime.resolveProjectCeiling(projId);
      return runtime.forOrg(caller.orgId).router.invoke(String(ticket.operation_spec_id), {}, {
        grant: execGrant,
        actorId: approver,
        orgId: String(ticket.org_id),
        projectId: projId,
        sourceChannel: caller.actorKind === "human" ? "web" : "mcp",
        projectDirectCeiling: ceiling,
        approvedOperationId: opId,
        onVoucherCommit: (tid) => runtime.incrementVoucherCommit(tid),
      });
    });
    return c.json(res);
  });

  app.post("/api/approvals/:operationId/reject", async (c) => {
    const opId = c.req.param("operationId");
    const existing = await runtime.opStore.getOperation(opId);
    const ticketProjId = existing && typeof existing.project_id === "string" ? existing.project_id : null;
    const caller = await resolveApprovalCaller(c, ticketProjId);
    if (existing) assertOrg(String(existing.org_id), caller.orgId);
    if (caller.role === "viewer" && !canPrincipalAttest(caller.grant, [String(existing?.resource_domain ?? "org")])) {
      throw new OperationError("insufficient_role", "Role 'viewer' is not permitted for this action.", {
        statusCode: 403,
      });
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const approver = caller.actorId || String(body.approver_id ?? "admin@demo.lab");
    const res = await runtime.forOrg(caller.orgId).router.rejectOperation(opId, {
      approverId: approver,
      note: typeof body.note === "string" ? body.note : null,
    });
    return c.json(res);
  });

  app.post("/api/approvals/:operationId/refresh-preview", async (c) => {
    const opId = c.req.param("operationId");
    const existing = await runtime.opStore.getOperation(opId);
    const ticketProjId = existing && typeof existing.project_id === "string" ? existing.project_id : null;
    const caller = await resolveApprovalCaller(c, ticketProjId);
    if (existing) assertOrg(String(existing.org_id), caller.orgId);
    if (caller.role === "viewer" && !canPrincipalAttest(caller.grant, [String(existing?.resource_domain ?? "org")])) {
      throw new OperationError("insufficient_role", "Role 'viewer' is not permitted for this action.", {
        statusCode: 403,
      });
    }
    const ceiling = await runtime.resolveProjectCeiling(ticketProjId);
    const res = await runtime.forOrg(caller.orgId).router.refreshOperationPreview(opId, {
      actorId: caller.actorId || "admin@demo.lab",
      orgId: caller.orgId,
      grant: caller.grant,
      sourceChannel: caller.actorKind === "human" ? "web" : "mcp",
      projectDirectCeiling: ceiling,
    });
    return c.json(res);
  });

  // Real-time Workspace SSE Event Bus (eliminates stale approval/publish snapshots across clients)
  app.get("/api/events", async (c) => {
    const projectId = c.req.query("project_id") ?? null;
    const { orgId, actorId } = await resolveCallerGrantAndActor(c, projectId);
    const authorize = async () => {
      const caller = await resolveCallerGrantAndActor(c, projectId);
      if (caller.orgId !== orgId || caller.actorId !== actorId ||
          !await runtime.isProjectVisibleToGrant(orgId, projectId, caller.grant))
        throw new OperationError("insufficient_scope", "Project events unavailable.", { statusCode: 403 });
      const scope = caller.grant.project_scope as { mode?: string; project_ids?: string[] };
      return (ev: WorkspaceEventMessage) => {
        if (ev.recipient && (ev.recipient !== actorId || scopedRequest(c))) return false;
        if (ev.org_id !== orgId) return false;
        if (!ev.project_id) return !scopedRequest(c) || ev.type === "workspace.mutated";
        return scope?.mode === "all_in_org" ||
          (scope?.mode === "selected" && Boolean(scope.project_ids?.includes(ev.project_id)));
      };
    };
    await authorize();
    const cursor = await eventCursor(runtime.db, orgId, c.req.header("Last-Event-ID"));
    const stream = workspaceStream(runtime.db, orgId, projectId, cursor, c.req.raw.signal, authorize);
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "X-Accel-Buffering": "no",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  });

  // ------------------------------------------------------------------
  // Unified Command Gateway & Next-Gen Streamable HTTP MCP Hub
  // ------------------------------------------------------------------
  const resolveCallerGrantAndActor = async (
    c: Context,
    targetProjectId?: string | null,
  ): Promise<{
    actorId: string;
    grant: Record<string, unknown>;
    orgId: string;
    commitCount: number;
    sessionUserId?: string;
  }> => {
    const authHeader = scopedRequest(c);
    if (authHeader) {
      const authed = await resolveScope(c);
      return {
        actorId: authed.actorId,
        grant: authed.grant,
        orgId: String(authed.grant.organization_id),
        commitCount: authed.commitsUsed,
      };
    }
    const user = await getSessionUser(c);
    if (user) {
      return {
        actorId: user.email,
        sessionUserId: user.user_id,
        grant: await runtime.resolveUserGrant(user, targetProjectId),
        orgId: user.org_id,
        commitCount: 0,
      };
    }
    if (cfg.authRequired) {
      throw new OperationError(
        "authentication_required",
        "Please sign in or pass a scoped Bearer token.",
        { statusCode: 401 },
      );
    }
    return {
      actorId: "admin@demo.lab",
      grant: runtime.buildRoleGrant(cfg.defaultOrgId, "admin"),
      orgId: cfg.defaultOrgId,
      commitCount: 0,
    };
  };

  app.post("/api/capabilities/jit", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const targetProjectId = String(body.target_project_id ?? "");
    const { actorId, grant, orgId, commitCount } = await resolveCallerGrantAndActor(c, targetProjectId);
    const res = await runtime.forOrg(orgId).router.invoke(
      "capabilities.request_jit",
      {
        request_key: String(body.request_key ?? `jit_${newUlidId()}`),
        target_project_id: targetProjectId,
        access: body.access === "write_review" ? "write_review" : "read",
        ...(Array.isArray(body.domains) ? { domains: body.domains } : {}),
        ...(typeof body.ttl_minutes === "number" ? { ttl_minutes: body.ttl_minutes } : {}),
      },
      {
        grant,
        actorId,
        orgId,
        projectId: null,
        sourceChannel: "web",
        projectDirectCeiling: "high",
        commitCount,
        onVoucherCommit: (tid) => runtime.incrementVoucherCommit(tid),
      },
    );
    return c.json(res, 201);
  });

  const formatVisualHttpResponse = async (
    c: Context,
    snapshot: VisualSnapshot,
    format: string,
  ): Promise<Response> => {
    if (format === "markdown" || format === "md") {
      return new Response(`${snapshot.markdown_wireframe}\n`, {
        status: 200,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "X-Airalogy-Snapshot-Id": snapshot.snapshot_id,
        },
      });
    }
    if (format === "svg") {
      let svgBytes: Uint8Array;
      if (snapshot.visual_media.svg_inline) {
        svgBytes = new TextEncoder().encode(snapshot.visual_media.svg_inline);
      } else if (snapshot.visual_media.svg_artifact_id) {
        svgBytes = await runtime.artifacts.readBytes(snapshot.visual_media.svg_artifact_id);
      } else {
        svgBytes = new TextEncoder().encode(renderVisualSnapshotSvg(snapshot));
      }
      return new Response(Buffer.from(svgBytes), {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Content-Security-Policy": "sandbox",
          "X-Content-Type-Options": "nosniff",
          "X-Airalogy-Snapshot-Id": snapshot.snapshot_id,
        },
      });
    }
    if (format === "png") {
      let pngBytes: Uint8Array;
      if (snapshot.visual_media.png_artifact_id) {
        pngBytes = await runtime.artifacts.readBytes(snapshot.visual_media.png_artifact_id);
      } else if (snapshot.visual_media._mcp_images?.[0]?.data) {
        pngBytes = new Uint8Array(Buffer.from(snapshot.visual_media._mcp_images[0].data, "base64"));
      } else {
        pngBytes = await renderVisualSnapshotPng(snapshot);
      }
      return new Response(Buffer.from(pngBytes), {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "X-Content-Type-Options": "nosniff",
          "X-Airalogy-Snapshot-Id": snapshot.snapshot_id,
        },
      });
    }
    const { _mcp_images: _omitMcp, ...cleanMedia } = snapshot.visual_media;
    return c.json({ ...snapshot, visual_media: cleanMedia });
  };

  app.post("/api/commands/:operationSpecId", async (c) => {
    const payload = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const opSpecId = c.req.param("operationSpecId");
    const projectId = typeof payload.project_id === "string" ? payload.project_id : null;
    let grantProjectId = projectId;
    if (!grantProjectId && opSpecId === "approvals.attest_and_commit" && typeof payload.operation_id === "string") {
      const targetTicket = await runtime.opStore.getOperation(payload.operation_id);
      if (targetTicket && typeof targetTicket.project_id === "string") {
        grantProjectId = targetTicket.project_id;
      }
    }
    const { actorId, grant, orgId, commitCount, sessionUserId } = await resolveCallerGrantAndActor(c, grantProjectId);
    const asOf = worldTime(c);
    if (
      asOf &&
      (!sessionUserId || !(await runtime.isProjectVisibleToGrant(orgId, projectId, grant)))
    )
      throw new OperationError("history_read_only", "A visible project and signed-in session are required.", {
        statusCode: 403,
      });
    // Password managers can fill service fields even when autocomplete is off.
    // Reject the account password before handing credentials to a provider.
    if (!scopedRequest(c)) {
      for (const value of [payload.api_key, payload.direct_api_key, payload.web_key, payload.access_token]) {
        if (typeof value !== "string" || !value.trim()) continue;
        const user = await getSessionUser(c);
        if (user) await runtime.auth.rejectLoginPassword(user.user_id, value.trim());
      }
    }
    const ceiling = await runtime.resolveProjectCeiling(projectId);
    const parentRunId =
      typeof grant.parent_run_id === "string" && grant.parent_run_id ? grant.parent_run_id : null;
    const fallbackProj =
      projectId ??
      (grant.project_scope as { project_ids?: string[] } | undefined)?.project_ids?.[0] ??
      null;
    try {
      const router = await runtime.routerAt(orgId, asOf);
      const res = await router.invoke(opSpecId, payload, {
        asOf,
        sessionUserId,
        grant,
        actorId,
        orgId,
        projectId,
        sourceChannel: "web",
        projectDirectCeiling: ceiling,
        commitCount,
        onVoucherCommit: (tid) => runtime.incrementVoucherCommit(tid),
      });
      if (!parentRunId && scopedRequest(c)) runtime.forOrg(orgId).visual.follow.observe(grant, opSpecId, payload, res);
      if (parentRunId) {
        runtime.forOrg(orgId).loopbackTokens.recordRunActivity({
          runId: parentRunId,
          toolName: opSpecId,
          operationId: opSpecId,
          args: payload,
          status: res.status === "pending_approval" ? "pending_approval" : "executed",
          result: res,
          fallbackProjectId: fallbackProj,
        });
      }
      return c.json(res);
    } catch (err) {
      if (parentRunId) {
        runtime.forOrg(orgId).loopbackTokens.recordRunActivity({
          runId: parentRunId,
          toolName: opSpecId,
          operationId: opSpecId,
          args: payload,
          status: "error",
          errorMessage: err instanceof Error ? err.message : String(err),
          fallbackProjectId: fallbackProj,
        });
      }
      throw err;
    }
  });

  // ------------------------------------------------------------------
  // Agent Visual Lens REST Endpoints (`/api/visual/*`)
  // ------------------------------------------------------------------
  app.post("/api/visual/follow", async (c) => {
    const user = await getSessionUser(c);
    if (!user || scopedRequest(c)) throw new OperationError("account_required", "Sign in to follow an agent.", { statusCode: 403 });
    const body = await c.req.json() as Record<string, unknown>;
    if (typeof body?.project_id !== "string" || !body.project_id || typeof body.tab !== "string" ||
        !/^[a-zA-Z0-9-]{32,64}$/.test(body.tab)) throw new OperationError("invalid_input", "Choose a project and a tab.", { statusCode: 400 });
    const projectId = body.project_id;
    const grant = await runtime.resolveUserGrant(user, projectId);
    const visual = runtime.forOrg(user.org_id).visual;
    visual.assertGrantAllowsSnapshot(grant, { orgId: user.org_id, projectId, viewId: "project_overview" });
    const tab = createHash("sha256").update(getCookie(c, cfg.sessionCookieName)!).update(body.tab).digest("hex");
    return c.json(await visual.follow.browser(user.email, user.org_id, projectId, tab, body));
  });

  app.post("/api/visual/sessions/sync", async (c) => {
    const { actorId, grant, orgId } = await resolveCallerGrantAndActor(c);
    runtime.forOrg(orgId).visual.assertGrantAllowsSnapshot(grant, { orgId, viewId: "projects" });
    const body = (await c.req.json()) as BrowserVisualSyncInput;
    const synced = await runtime.forOrg(orgId).visual.syncBrowserSnapshot({
      orgId,
      actorId,
      input: {
        ...body,
        user_agent: body.user_agent ?? c.req.header("user-agent") ?? undefined,
      },
    });
    return c.json({
      session_id: synced.session_id,
      snapshot_id: synced.snapshot.snapshot_id,
      captured_at: synced.snapshot.captured_at,
      pending_capture_request: synced.pending_capture_request,
      pending_cues: synced.pending_cues,
      visual_media: {
        svg_artifact_id: synced.snapshot.visual_media.svg_artifact_id ?? null,
        svg_url: synced.snapshot.visual_media.svg_url ?? null,
        png_artifact_id: synced.snapshot.visual_media.png_artifact_id ?? null,
        png_url: synced.snapshot.visual_media.png_url ?? null,
      },
    });
  });

  app.post("/api/visual/cues", async (c) => {
    const { actorId, grant, orgId } = await resolveCallerGrantAndActor(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const kindRaw = String(body.kind ?? "highlight");
    const kind = (
      kindRaw === "navigate" || kindRaw === "suggest_values" ? kindRaw : "highlight"
    ) as "highlight" | "navigate" | "suggest_values";
    const toneRaw = String(body.tone ?? "info");
    const tone = (
      toneRaw === "warning" || toneRaw === "error" ? toneRaw : "info"
    ) as "info" | "warning" | "error";
    const paired = runtime.forOrg(orgId).visual.follow.cue(grant, body);
    if (paired) return c.json(paired, 201);
    const res = runtime.forOrg(orgId).visual.enqueueVisualCue({
      orgId,
      actorId,
      grant,
      kind,
      tone,
      message: String(body.message ?? ""),
      projectId: typeof body.project_id === "string" ? body.project_id : null,
      sessionId: typeof body.session_id === "string" ? body.session_id : null,
      targetRef: typeof body.target_ref === "string" ? body.target_ref : null,
      targetLabel: typeof body.target_label === "string" ? body.target_label : null,
      deepLink: typeof body.deep_link === "string" ? body.deep_link : null,
      suggestedValues:
        body.suggested_values && typeof body.suggested_values === "object" && !Array.isArray(body.suggested_values)
          ? (body.suggested_values as Record<string, unknown>)
          : null,
    });
    if (typeof grant.parent_run_id === "string" && grant.parent_run_id) {
      const fallbackProj =
        (typeof body.project_id === "string" ? body.project_id : null) ??
        (grant.project_scope as { project_ids?: string[] } | undefined)?.project_ids?.[0] ??
        null;
      runtime.forOrg(orgId).loopbackTokens.recordRunActivity({
        runId: grant.parent_run_id,
        toolName: "ui.send_cue",
        operationId: "ui.send_cue",
        args: body,
        status: "executed",
        result: res as unknown as Record<string, unknown>,
        fallbackProjectId: fallbackProj,
      });
    }
    return c.json(res, 201);
  });

  app.get("/api/visual/sessions", async (c) => {
    const { grant, orgId } = await resolveCallerGrantAndActor(c);
    runtime.forOrg(orgId).visual.assertGrantAllowsSnapshot(grant, { orgId, viewId: "projects" });
    const scope = grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
    const items = runtime.forOrg(orgId).visual.listActiveSessions(orgId).filter((s) => {
      if (!s.project_id) return true;
      if (!scope || scope.mode === "all_in_org") return true;
      if (scope.mode === "none") return false;
      return Array.isArray(scope.project_ids) && scope.project_ids.includes(s.project_id);
    });
    return c.json({ items });
  });

  app.get("/api/visual/active", async (c) => {
    const { actorId, grant, orgId } = await resolveCallerGrantAndActor(c);
    const format = (c.req.query("format") ?? "json").toLowerCase();
    const includeImage = format === "png" || c.req.query("include_image") === "true";
    const freshCapture = c.req.query("fresh") === "true";
    const origin = new URL(c.req.url).origin;
    const snapshot = await runtime.forOrg(orgId).visual.getActivePage({
      orgId,
      actorId,
      grant,
      sessionId: c.req.query("session_id") ?? null,
      projectId: c.req.query("project_id") ?? null,
      freshCapture,
      includeImage,
      waitMs: c.req.query("wait_ms") ? Number(c.req.query("wait_ms")) : undefined,
      baseUrl: origin,
    });
    return formatVisualHttpResponse(c, snapshot, format);
  });

  app.post("/api/visual/render", async (c) => {
    const { actorId, grant, orgId } = await resolveCallerGrantAndActor(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const format = String(body.format ?? c.req.query("format") ?? "json").toLowerCase();
    const projectId = typeof body.project_id === "string" && body.project_id ? body.project_id : null;
    const viewRaw = typeof body.view === "string" ? body.view : projectId ? "overview" : "projects";
    const view = (
      ["projects", "overview", "protocol", "record", "approvals"].includes(viewRaw)
        ? viewRaw
        : "projects"
    ) as "projects" | "overview" | "protocol" | "record" | "approvals";
    const includeImage = format === "png" || Boolean(body.include_image ?? false);
    const origin = new URL(c.req.url).origin;
    const snapshot = await runtime.forOrg(orgId).visual.renderServerPage({
      orgId,
      actorId,
      grant,
      view,
      projectId,
      protocolId: typeof body.protocol_id === "string" ? body.protocol_id : null,
      version: typeof body.version === "string" ? body.version : null,
      recordId: typeof body.record_id === "string" ? body.record_id : null,
      includeImage,
      renderer: body.renderer === "browser_png" ? "browser_png" : "fast_svg",
      baseUrl: origin,
    });
    return formatVisualHttpResponse(c, snapshot, format);
  });

  app.get("/api/visual/snapshots", async (c) => {
    const { grant, orgId } = await resolveCallerGrantAndActor(c);
    const items = await runtime.forOrg(orgId).visual.listSnapshots({
      orgId,
      grant,
      projectId: c.req.query("project_id") ?? null,
      viewId: c.req.query("view_id") ?? null,
      pinnedOnly: c.req.query("pinned_only") === "true",
      limit: c.req.query("limit") ? Number(c.req.query("limit")) : 20,
    });
    return c.json({
      active_sessions: runtime.forOrg(orgId).visual.listActiveSessions(orgId),
      items,
    });
  });

  app.get("/api/visual/snapshots/:snapshotId", async (c) => {
    const { grant, orgId } = await resolveCallerGrantAndActor(c);
    const format = (c.req.query("format") ?? "json").toLowerCase();
    const includeImage = format === "png" || c.req.query("include_image") === "true";
    const snapshot = await runtime.forOrg(orgId).visual.getSnapshot({
      orgId,
      grant,
      snapshotId: c.req.param("snapshotId"),
      includeImage,
    });
    return formatVisualHttpResponse(c, snapshot, format);
  });

  app.get("/api/container/context", async (c) => {
    const { grant, orgId } = await resolveCallerGrantAndActor(c);
    const origin = new URL(c.req.url).origin;
    const payload = buildContainerContextPayload(
      {
        host: runtime.forOrg(orgId).host,
        grant,
        orgId,
        baseUrl: origin,
        query: c.req.query("query") ?? undefined,
        pluginId: c.req.query("plugin_id") ?? undefined,
        includeThirdParty: c.req.query("include_third_party") === "true",
      },
      cfg.version,
    );
    return c.json(payload);
  });

  app.get("/api/skills/container.md", async (c) => {
    const { grant, orgId } = await resolveCallerGrantAndActor(c);
    const origin = new URL(c.req.url).origin;
    const payload = buildContainerContextPayload(
      {
        host: runtime.forOrg(orgId).host,
        grant,
        orgId,
        baseUrl: origin,
        query: c.req.query("query") ?? undefined,
        pluginId: c.req.query("plugin_id") ?? undefined,
        includeThirdParty: c.req.query("include_third_party") === "true",
      },
      cfg.version,
    );
    const md = renderContainerSkillMarkdown(payload, { baseUrl: origin, includeFrontmatter: true });
    return new Response(`${md}\n`, {
      status: 200,
      headers: { "Content-Type": "text/markdown; charset=utf-8" },
    });
  });

  app.post("/api/mcp", async (c) => {
    const { actorId, grant } = await runtime.authenticateBearer(c.req.header("authorization"));
    const lab = runtime.forOrg(String(grant.organization_id));
    const body = (await c.req.json()) as Record<string, unknown>;
    // Streamable HTTP notifications have no JSON-RPC response (including
    // notifications/initialized). A response with id:null breaks strict clients.
    if (body?.jsonrpc === "2.0" && !("id" in body) &&
        typeof body.method === "string" && body.method.startsWith("notifications/")) {
      return c.body(null, 202);
    }
    const modeQuery = c.req.query("mode") ?? c.req.header("x-mcp-mode");
    const mode = modeQuery === "on-demand" ? "on-demand" : "full";
    const origin = new URL(c.req.url).origin;
    const response = await handleMcpJsonRpc(body, {
      host: lab.host,
      router: lab.router,
      sandbox: runtime.quickjs,
      grant,
      actorId,
      serverVersion: cfg.version,
      mode,
      baseUrl: origin,
      loopbackTokens: lab.loopbackTokens,
      artifacts: runtime.artifacts,
      isProjectVisibleToGrant: (o, p, g) => runtime.isProjectVisibleToGrant(o, p, g),
      resolveProjectCeiling: (pid) => runtime.resolveProjectCeiling(pid),
      getTokenCommitCount: (tid) => runtime.getTokenCommitCount(tid),
      onVoucherCommit: (tid) => runtime.incrementVoucherCommit(tid),
    });
    return c.json(response);
  });

  app.get("/api/audit-events", async (c) => {
    const user = await getSessionUser(c);
    requireRole(user, new Set(["admin", "researcher", "viewer"]), cfg.authRequired);
    const callerOrgId = user?.org_id ?? cfg.defaultOrgId;
    const projectId = (c.req.query("project_id") ?? "").trim() || null;
    const limit = Math.min(500, Math.max(1, Number(c.req.query("limit") ?? 50)));
    const rows = await runtime.db.queryAll<{
      event_id: string;
      event_type: string;
      actor_id: string;
      resource_domain: string;
      org_id: string | null;
      project_id: string | null;
      operation_id: string | null;
      payload_json: string;
      created_at: string;
    }>(
      projectId
        ? `SELECT * FROM core_audit_events WHERE org_id = :org_id AND project_id = :project_id ORDER BY created_at DESC LIMIT :limit`
        : `SELECT * FROM core_audit_events WHERE org_id = :org_id ORDER BY created_at DESC LIMIT :limit`,
      projectId ? { org_id: callerOrgId, project_id: projectId, limit } : { org_id: callerOrgId, limit },
    );
    return c.json({
      items: rows.map((r) => ({
        event_id: r.event_id,
        event_type: r.event_type,
        actor_id: r.actor_id,
        resource_domain: r.resource_domain,
        org_id: r.org_id,
        project_id: r.project_id,
        operation_id: r.operation_id,
        payload: JSON.parse(r.payload_json),
        created_at: r.created_at,
      })),
    });
  });

  // ------------------------------------------------------------------
  // Opaque-Origin CSP Iframe Sandbox for Third-Party Plugin UIs
  // ------------------------------------------------------------------
  app.post("/api/sandbox/token", async (c) => {
    const user = await getSessionUser(c);
    requireRole(user, new Set(["admin", "researcher", "viewer"]), cfg.authRequired);
    const body = (await c.req.json()) as Record<string, unknown>;
    const pluginId = String(body.plugin_id ?? "");
    const routeId = String(body.route_id ?? "");
    const orgId = user?.org_id ?? cfg.defaultOrgId;
    const time = worldTime(c);
    if (time) {
      const host = (await runtime.routerAt(orgId, time)).host;
      const projectId = typeof body.project_id === "string" ? body.project_id : null;
      if (!user || !projectId || !historicalPages(host).includes(routeId) ||
          !host.activeWebRoutes().some(r => r.plugin_id===pluginId && r.menu_id===routeId && r.sandbox_mode==="csp-iframe") ||
          !(await runtime.isProjectVisibleToGrant(orgId,projectId,await runtime.resolveUserGrant(user,projectId)))) {
        throw new OperationError("insufficient_scope","Historical page unavailable.",{statusCode:403});
      }
    }
    if (!pluginId || !routeId || !runtime.forOrg(orgId).host.isEnabled(pluginId)) {
      throw new OperationError("plugin_not_found", `Active plugin '${pluginId}' not found.`, {
        statusCode: 404,
      });
    }
    const token = signSandboxToken(cfg.sandboxHmacSecret, {
      orgId,
      pluginId,
      routeId,
      projectId: typeof body.project_id === "string" ? body.project_id : null,
      readOnly: !!time || user?.role === "viewer",
      exp: Date.now() + 15 * 60_000,
    });
    return c.json({
      token,
      iframe_url: `/_sandbox/plugin/${token}/index.html`,
    });
  });

  app.get("/_sandbox/plugin/:token/index.html", (c) => {
    const verified = verifySandboxToken(cfg.sandboxHmacSecret, c.req.param("token"));
    if (!verified || !runtime.forOrg(verified.orgId ?? cfg.defaultOrgId).host.isEnabled(verified.pluginId)) {
      return c.text("Invalid or expired plugin sandbox token.", 403);
    }
    const pageKey = `${verified.pluginId}:${verified.routeId}`;
    const page = runtime.sandboxPages.get(pageKey) ?? {
      title: `${verified.pluginId} (${verified.routeId})`,
      inlineScript: `
        document.getElementById("plugin-root").innerHTML =
          "<p>Isolated third-party plugin <strong>" + window.AiralogySandboxHost.pluginId +
          "</strong> loaded inside an opaque-origin CSP iframe (cookies/DOM inaccessible).</p>";
      `,
    };
    const html = renderSandboxBootstrapHtml({
      pluginId: verified.pluginId,
      routeId: verified.routeId,
      title: page.title,
      inlineScript: page.inlineScript,
      readOnly: verified.readOnly,
    });
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": SANDBOX_IFRAME_CSP,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  });

  // ------------------------------------------------------------------
  // Authenticated Same-Origin Reverse Proxy for Official Plugin Sidecar UIs
  // ------------------------------------------------------------------
  app.get("/_plugin_proxy/:pluginId", (c) => {
    const pid = c.req.param("pluginId");
    const q = new URL(c.req.url).search;
    return c.redirect(`/_plugin_proxy/${encodeURIComponent(pid)}/${q}`, 308);
  });

  app.all("/_plugin_proxy/:pluginId/*", async (c) => {
    const pluginId = c.req.param("pluginId");
    const resolver = runtime.sidecarProxies.get(pluginId);
    const user = await getSessionUser(c);
    if (!resolver || !runtime.forOrg(user?.org_id ?? cfg.defaultOrgId).host.isEnabled(pluginId)) {
      throw new OperationError(
        "sidecar_proxy_not_found",
        `Active plugin '${pluginId}' does not expose a sidecar web console.`,
        { statusCode: 404 },
      );
    }

    if (cfg.authRequired && !user) {
      throw new OperationError(
        "authentication_required",
        "Sign in as an authorized user to access this plugin console.",
        { statusCode: 401 },
      );
    }
    const role = user?.role ?? "admin";
    const orgId = user?.org_id ?? cfg.defaultOrgId;
    const actorId = user?.email ?? "admin@demo.lab";
    const orgSecrets = await runtime.secrets
      .resolveOrgSecrets({ orgId })
      .catch(() => ({} as Record<string, string>));

    const target = await resolver({ orgId, actorId, role, pluginId, secrets: orgSecrets, allowHostDefaults: orgId === cfg.defaultOrgId });
    if (!target) {
      throw new OperationError(
        "sidecar_proxy_not_configured",
        `Sidecar web console for plugin '${pluginId}' is not configured.`,
        { statusCode: 503 },
      );
    }

    const allowed = new Set<string>(target.allowedRoles ?? ["admin"]);
    requireRole(user, allowed, cfg.authRequired);

    const prefix = `/_plugin_proxy/${pluginId}`;
    const rawPath = c.req.path;
    const subPath = rawPath.startsWith(prefix) ? rawPath.slice(prefix.length) || "/" : "/";

    return forwardPluginSidecarProxy({
      request: c.req.raw,
      pluginId,
      subPath,
      target,
    });
  });

  // ------------------------------------------------------------------
  // Optional Single-Port Static Web Shell Hosting
  // ------------------------------------------------------------------
  if (cfg.webDistDir && existsSync(cfg.webDistDir)) {
    const distRoot = resolve(cfg.webDistDir);
    app.get("*", (c) => {
      const reqPath = c.req.path;
      if (
        reqPath.startsWith("/api/") ||
        reqPath.startsWith("/_sandbox/") ||
        reqPath.startsWith("/_plugin_proxy/")
      ) {
        return c.json({ error: { code: "not_found", message: "Route not found" } }, 404);
      }
      const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
      const candidate = resolve(distRoot, rel);
      const target =
        candidate.startsWith(distRoot) && existsSync(candidate) && statSync(candidate).isFile()
          ? candidate
          : join(distRoot, "index.html");
      if (!existsSync(target)) {
        return c.text("Web Shell assets not found", 404);
      }
      const mime = STATIC_MIME[extname(target).toLowerCase()] ?? "application/octet-stream";
      return new Response(readFileSync(target), {
        status: 200,
        headers: {
          "Content-Type": mime,
          "X-Content-Type-Options": "nosniff",
        },
      });
    });
  } else {
    app.get("/", c => c.json({
      mode: "api-only",
      health: "/api/health",
      message: "Use --web-dir to serve a built Web Shell. The single-lab distribution includes the Web Shell, plugins and worker files.",
    }));
  }

  return {
    app,
    runtime,
    startup: () => runtime.startup(),
    shutdown: () => runtime.shutdown(),
  };
}
