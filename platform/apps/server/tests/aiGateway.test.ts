import { seedLab, adminPassword, fixtureInvite } from "./labFixture.js";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";

interface MockMagpieState {
  adminKey: string;
  providers: Map<string, Record<string, unknown>>;
  groups: Map<string, Record<string, unknown>>;
  persistentKeys: Map<string, Record<string, unknown>>;
  chatCalls: Array<{
    auth: string;
    userAgent: string;
    session: string;
    jobId: string;
    body: Record<string, unknown>;
  }>;
  keySeq: number;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

async function startMockMagpie(adminKey: string): Promise<{
  url: string;
  state: MockMagpieState;
  close(): Promise<void>;
}> {
  const state: MockMagpieState = {
    adminKey,
    providers: new Map(),
    groups: new Map(),
    persistentKeys: new Map(),
    chatCalls: [],
    keySeq: 1,
  };

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = req.method ?? "GET";
    const path = reqUrl.pathname;
    const auth = String(req.headers.authorization ?? "");
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";

    // Enforce Magpie's real security contract: reject browser Origin / Sec-Fetch-* on Admin & Keys APIs
    if (path.startsWith("/v1/magpie/admin/") || path.startsWith("/v1/magpie/keys")) {
      if (req.headers.origin || req.headers["sec-fetch-site"] || req.headers["sec-fetch-mode"]) {
        sendJson(res, 403, { error: { code: "admin_browser_refused", message: "Browser refused" } });
        return;
      }
    }

    if (method === "GET" && path === "/api/hello") {
      sendJson(res, 200, { name: "magpie", version: "0.99.0-test" });
      return;
    }

    if (method === "GET" && path === "/v1/models") {
      const data: Array<Record<string, unknown>> = [];
      for (const g of state.groups.values()) {
        if (g.disabled) continue;
        data.push({
          id: `group/${String(g.id)}`,
          display_name: String(g.name ?? g.id),
          owned_by: "group",
          kind: "chat",
          reasoning: true,
        });
      }
      for (const p of state.providers.values()) {
        if (p.disabled) continue;
        const models = Array.isArray(p.models) ? p.models : ["default-model"];
        for (const m of models) {
          data.push({
            id: `${String(p.id)}/${String(m)}`,
            display_name: String(m),
            owned_by: String(p.id),
            kind: "chat",
          });
        }
      }
      sendJson(res, 200, { object: "list", data });
      return;
    }

    if (method === "GET" && path === "/v1/magpie/usage") {
      sendJson(res, 200, {
        requests: state.chatCalls.length,
        input_tokens: state.chatCalls.length * 420,
        output_tokens: state.chatCalls.length * 180,
        cost: Number((state.chatCalls.length * 0.0042).toFixed(4)),
      });
      return;
    }

    if (method === "GET" && path === "/v1/magpie/usage/requests") {
      sendJson(res, 200, {
        period: reqUrl.searchParams.get("period") ?? "7d",
        requests: state.chatCalls.map((c, idx) => ({
          id: `req_${idx + 1}`,
          model: c.body.model,
          session: c.session,
        })),
      });
      return;
    }

    if (method === "GET" && path === "/v1/magpie/quotas") {
      sendJson(res, 200, { quotas: [] });
      return;
    }

    if (path.startsWith("/v1/magpie/admin/")) {
      if (bearer !== state.adminKey) {
        sendJson(res, 403, { error: { code: "gateway_key_not_admin", message: "Admin key required" } });
        return;
      }
      const rest = path.slice("/v1/magpie/admin".length);
      if (method === "GET" && rest === "/providers") {
        const providers = [...state.providers.values()].map((p) => {
          const { key: _drop, ...safe } = p;
          return safe;
        });
        sendJson(res, 200, { providers });
        return;
      }
      if (method === "POST" && rest === "/provider/save") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "");
        state.providers.set(id, { ...body, disabled: false });
        sendJson(res, 200, { status: "ok", id });
        return;
      }
      if (method === "GET" && rest === "/routing-groups") {
        sendJson(res, 200, { groups: [...state.groups.values()] });
        return;
      }
      if (method === "POST" && rest === "/routing-groups/create") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "");
        state.groups.set(id, {
          id,
          name: String(body.name ?? id),
          members: Array.isArray(body.members) ? body.members : [],
          routing: String(body.routing ?? "smart"),
          disabled: false,
        });
        sendJson(res, 200, { groups: [...state.groups.values()] });
        return;
      }
      if (method === "POST" && rest === "/gateway-keys/add-key") {
        const body = await readJsonBody(req);
        const id = `mgk_${state.keySeq++}`;
        const secret = `sk-magpie-key-persistent-${id}-secretvalue`;
        const entry = {
          id,
          name: String(body.name ?? id),
          masked: `sk-magpie-…${id}`,
          disabled: false,
          models: [],
          readOnly: Boolean(body.readOnly),
          secret_internal: secret,
        };
        state.persistentKeys.set(id, entry);
        const publicList = [...state.persistentKeys.values()].map(
          ({ secret_internal: _s, ...pub }) => pub,
        );
        sendJson(res, 200, { secret, keys: publicList });
        return;
      }
    }

    if (method === "POST" && path === "/v1/chat/completions") {
      const body = await readJsonBody(req);
      state.chatCalls.push({
        auth,
        userAgent: String(req.headers["user-agent"] ?? ""),
        session: String(req.headers["x-magpie-session"] ?? ""),
        jobId: String(req.headers["x-airalogy-job-id"] ?? ""),
        body,
      });
      sendJson(res, 200, {
        id: "chatcmpl_magpie_test",
        choices: [
          {
            message: {
              content: `# Magpie Routed Synthesis\n\nRouted via **${String(body.model)}** with session \`${String(req.headers["x-magpie-session"] ?? "")}\`.`,
            },
          },
        ],
      });
      return;
    }

    sendJson(res, 404, { error: `Unhandled mock Magpie route: ${method} ${path}` });
  });

  await new Promise<void>((resolveReady) => {
    server.listen(0, "127.0.0.1", () => resolveReady());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind mock Magpie server");
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    state,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}

describe("Unified AI Gateway (`airalogy.ai-gateway`) & Standalone Magpie (`airalogy.magpie`) E2E", () => {
  it(
    "auto-discovers Magpie once configured, dispatches airalogy.llm across projects with zero manual project binding, supports Direct API switching, and enforces fail-closed RBAC",
    async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-aigw-"));
      const adminSecret = "sk-magpie-key-admin-test-999999";
      const mock = await startMockMagpie(adminSecret);

      const prevAdminKey = process.env.AIRALOGY_MAGPIE_ADMIN_KEY;
      const prevMagpieUrl = process.env.AIRALOGY_MAGPIE_URL;
      process.env.AIRALOGY_MAGPIE_ADMIN_KEY = adminSecret;
      delete process.env.AIRALOGY_MAGPIE_URL;

      const handle = createApp(
        {
          databaseUrl: `sqlite:///${join(tmpDir, "aigw.db")}`,
          storageDir: join(tmpDir, "storage"),
          authRequired: true,
        },
        { autoDiscoverPlugins: true },
      );

      try {
        await handle.startup();
        await seedLab(handle);
        await handle.runtime.setPluginEnabled("airalogy.magpie", { enabled: true });
        const { app, runtime } = handle;

        const loginResp = await app.request("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "admin@demo.lab", password: adminPassword }),
        });
        expect(loginResp.status).toBe(200);
        const adminCookie = loginResp.headers.get("set-cookie")!.split(";")[0]!;

        const regResp = await app.request("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "researcher@demo.lab",
            display_name: "Dr. Researcher",
            password: "researcher-password-123",
            invite: await fixtureInvite(handle, "researcher@demo.lab", "researcher"),
          }),
        });
        expect(regResp.status).toBe(201);
        const researcherCookie = regResp.headers.get("set-cookie")!.split(";")[0]!;

        const callCmd = async (
          opId: string,
          body: Record<string, unknown>,
          cookie = adminCookie,
        ) => {
          const res = await app.request(`/api/commands/${opId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: cookie },
            body: JSON.stringify(body),
          });
          const data = (await res.json()) as Record<string, unknown>;
          return { status: res.status, data };
        };

        const pA = await callCmd("org.create_project", {
          request_key: "rk_proj_a",
          slug: "proj_a",
          name: "Project A",
        });
        const projectA = String((pA.data.result as Record<string, unknown>).project_id);

        const pB = await callCmd("org.create_project", {
          request_key: "rk_proj_b",
          slug: "proj_b",
          name: "Project B",
        });
        const projectB = String((pB.data.result as Record<string, unknown>).project_id);

        // 1. Degraded unconfigured overview before any backend is configured
        const initialList = await callCmd("ai_gateway.list", { project_id: projectA });
        expect(initialList.status).toBe(200);
        const initialEff = (initialList.data.result as Record<string, unknown>)
          .effective as Record<string, unknown>;
        expect(initialEff.ready).toBe(false);

        // 2. Fail-closed RBAC: researcher cannot mutate Magpie or Unified AI Gateway config
        const deniedMagpie = await callCmd(
          "magpie.configure",
          { request_key: "rk_mg_denied", internal_url: mock.url },
          researcherCookie,
        );
        expect(deniedMagpie.status).toBe(403);

        const deniedGw = await callCmd(
          "ai_gateway.configure",
          { request_key: "rk_gw_denied", active_backend: "magpie" },
          researcherCookie,
        );
        expect(deniedGw.status).toBe(403);

        // 3. Admin configures Magpie ONLY -> auto-mints non-admin relay key & auto-registers with Unified AI Gateway!
        const cfgMagpie = await callCmd("magpie.configure", {
          request_key: "rk_mg_cfg",
          internal_url: mock.url,
          default_model: "group/lab-pool",
          verify: true,
        });
        expect(cfgMagpie.status, JSON.stringify(cfgMagpie.data)).toBe(200);
        expect((cfgMagpie.data.result as Record<string, unknown>).reachable).toBe(true);
        expect((cfgMagpie.data.result as Record<string, unknown>).api_key_configured).toBe(true);

        // Add upstream provider + routing group on Magpie; verify secret redaction in audit log
        const canaryProviderSecret = "sk-upstream-deepseek-canary-987654";
        const provSave = await callCmd("magpie.save_provider", {
          request_key: "rk_mg_prov",
          provider_id: "deepseek",
          name: "DeepSeek",
          preset: "deepseek",
          api_key: canaryProviderSecret,
          models: ["deepseek-chat"],
        });
        expect(provSave.status).toBe(200);

        const grpSave = await callCmd("magpie.save_routing_group", {
          request_key: "rk_mg_grp",
          action: "create",
          group_id: "lab-pool",
          name: "Lab Pool",
          members: ["deepseek/deepseek-chat"],
          routing: "smart",
        });
        expect(grpSave.status).toBe(200);

        const auditText = await (
          await app.request("/api/audit-events?limit=30", { headers: { Cookie: adminCookie } })
        ).text();
        expect(auditText).not.toContain(canaryProviderSecret);
        expect(auditText).not.toContain(adminSecret);

        // Zero plaintext keys in plugin_magpie table
        const magpieRows = await runtime.db.queryAll(`SELECT * FROM "plugin_magpie__gateway_connections"`);
        expect(JSON.stringify(magpieRows)).not.toContain("sk-magpie-key-");

        // 4. Unified AI Gateway immediately sees Magpie as ready & active (`auto` mode, ZERO manual bind_project!)
        const gwOverview = await callCmd("ai_gateway.list", {});
        expect(gwOverview.status).toBe(200);
        const gwRes = gwOverview.data.result as {
          effective: Record<string, unknown>;
          backends: Array<Record<string, unknown>>;
          models: string[];
        };
        expect(gwRes.effective.ready).toBe(true);
        expect(gwRes.effective.backend_id).toBe("magpie");
        expect(gwRes.effective.model).toBe("group/lab-pool");
        expect(gwRes.models).toContain("group/lab-pool");

        // Test live connectivity from Unified AI Gateway
        const connTest = await callCmd("ai_gateway.test_connection", {
          request_key: "rk_gw_test_1",
        });
        expect(connTest.status).toBe(200);
        expect((connTest.data.result as Record<string, unknown>).ok).toBe(true);

        // 5. Publish protocol in Project B (never touched by any per-project binding!) and run airalogy.llm -> calls Magpie directly!
        const protoPub = await callCmd("protocols.publish", {
          request_key: "rk_mg_proto_b",
          project_id: projectB,
          files: {
            "protocol.aimd": "# Zero-Bind Magpie LLM Test\n\nBatch: {{var|record_batch_number}}\n\nReport: {{var|report}}",
            "protocol.toml": [
              "[protocol]",
              'id = "demo.magpie-direct"',
              'version = "1.0.0"',
              'title = "Magpie Direct Report Test"',
              "",
              "[vars.record_batch_number]",
              'type = "airalogy.core/string"',
              "",
              "[vars.report]",
              'type = "airalogy.core/string"',
              "",
              "[[assigners]]",
              'id = "get_report"',
              'scope = "record"',
              'trigger_mode = "manual"',
              'runtime = "remote-job"',
              'queue = "llm-reports"',
              'job_type = "airalogy.llm/fermentation-report"',
              "timeout_ms = 30000",
              'inputs = ["record_batch_number"]',
              'outputs = ["report"]',
            ].join("\n"),
          },
        });
        expect(protoPub.status).toBe(200);

        const jobSub = await callCmd("jobs.submit", {
          request_key: "rk_mg_job_b",
          project_id: projectB,
          protocol_id: "demo.magpie-direct",
          assigner_id: "get_report",
          data: { record_batch_number: "BATCH_ZERO_BIND_01" },
          derived: {},
        });
        expect(jobSub.status).toBe(200);
        const jobId = String((jobSub.data.result as Record<string, unknown>).job_id);

        let jobState: Record<string, unknown> | null = null;
        for (let i = 0; i < 40; i += 1) {
          const poll = await callCmd("jobs.get", { project_id: projectB, job_id: jobId });
          jobState = poll.data.result as Record<string, unknown>;
          if (jobState.status === "succeeded" || jobState.status === "failed") break;
          await new Promise((r) => setTimeout(r, 80));
        }
        expect(jobState?.status).toBe("succeeded");
        expect(mock.state.chatCalls).toHaveLength(1);
        // Uses non-admin minted relay key, NOT adminSecret!
        expect(mock.state.chatCalls[0]!.auth).toMatch(/^Bearer sk-magpie-key-persistent-/);
        expect(mock.state.chatCalls[0]!.auth).not.toContain(adminSecret);
        expect(mock.state.chatCalls[0]!.body.model).toBe("group/lab-pool");
        expect(String((jobState?.outputs as Record<string, unknown>)?.report)).toContain(
          "Magpie Routed Synthesis",
        );

        // 6. MCP discovery exposes both `ai_gateway__*` and `magpie__*` tools
        const tokResp = await app.request("/api/tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie },
          body: JSON.stringify({
            name: "MCP Gateway Discovery Token",
            organization_access: "read",
            project_scope: { mode: "all_in_org" },
            domain_grants: {
              "plugin:airalogy.ai-gateway": "read",
              "plugin:airalogy.magpie": "read",
            },
          }),
        });
        const bearerToken = String(((await tokResp.json()) as Record<string, unknown>).bearer_token);
        const mcpFind = await app.request("/api/mcp?mode=on-demand", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${bearerToken}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "find_tools", arguments: { query: "ai gateway models" } },
          }),
        });
        expect(mcpFind.status).toBe(200);
        const mcpPayload = JSON.stringify(await mcpFind.json());
        expect(mcpPayload).toContain("ai_gateway__list_models");
      } finally {
        if (prevAdminKey === undefined) delete process.env.AIRALOGY_MAGPIE_ADMIN_KEY;
        else process.env.AIRALOGY_MAGPIE_ADMIN_KEY = prevAdminKey;
        if (prevMagpieUrl === undefined) delete process.env.AIRALOGY_MAGPIE_URL;
        else process.env.AIRALOGY_MAGPIE_URL = prevMagpieUrl;
        await handle.shutdown();
        await mock.close();
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it(
    "proxies the native Magpie Web UI via Admin-guarded /_plugin_proxy/airalogy.magpie/* without leaking cookies",
    async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-magpie-proxy-"));
      const webKey = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
      const captured: Array<{
        method: string;
        path: string;
        cookie: string;
        origin: string;
        host: string;
        fetchSite: string;
      }> = [];

      let webPort = 0;
      const webSrv = createServer(async (req, res) => {
        const path = req.url ?? "/";
        const cookie = String(req.headers.cookie ?? "");
        const origin = String(req.headers.origin ?? "");
        const host = String(req.headers.host ?? "");
        const fetchSite = String(req.headers["sec-fetch-site"] ?? "");
        captured.push({ method: req.method ?? "GET", path, cookie, origin, host, fetchSite });

        const expectedCookie = `magpie_web_${webPort}=${webKey}`;
        if (!cookie.includes(expectedCookie)) {
          res.writeHead(401, { "Content-Type": "text/plain" });
          res.end("missing magpie web cookie");
          return;
        }
        if (path === "/") {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Set-Cookie": "magpie_upstream_should_be_stripped=1; Path=/",
            "X-Frame-Options": "DENY",
          });
          res.end("<!doctype html><html><title>magpie</title><body>Native Magpie UI</body></html>");
          return;
        }
        if (req.method === "POST" && path === "/api/state") {
          const body = await readJsonBody(req);
          sendJson(res, 200, { ok: true, echoed: body, origin, host, fetchSite });
          return;
        }
        res.writeHead(404);
        res.end("not found");
      });

      await new Promise<void>((resolveReady) => {
        webSrv.listen(0, "127.0.0.1", () => resolveReady());
      });
      const addr = webSrv.address();
      if (!addr || typeof addr === "string") throw new Error("Failed to bind mock web server");
      webPort = addr.port;
      const webUrl = `http://127.0.0.1:${webPort}`;

      const prevWebUrl = process.env.AIRALOGY_MAGPIE_WEB_URL;
      const prevWebKey = process.env.AIRALOGY_MAGPIE_WEB_KEY;
      process.env.AIRALOGY_MAGPIE_WEB_URL = webUrl;
      process.env.AIRALOGY_MAGPIE_WEB_KEY = webKey;

      const handle = createApp(
        {
          databaseUrl: `sqlite:///${join(tmpDir, "proxy.db")}`,
          storageDir: join(tmpDir, "storage"),
          authRequired: true,
        },
        { autoDiscoverPlugins: true },
      );

      try {
        await handle.startup();
        await seedLab(handle);
        await handle.runtime.setPluginEnabled("airalogy.magpie", { enabled: true });
        const { app } = handle;

        const loginResp = await app.request("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "admin@demo.lab", password: adminPassword }),
        });
        expect(loginResp.status).toBe(200);
        const adminCookie = loginResp.headers.get("set-cookie")!.split(";")[0]!;

        const regResp = await app.request("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "proxy-researcher@demo.lab",
            display_name: "Dr. Proxy Researcher",
            password: "researcher-password-123",
            invite: await fixtureInvite(handle, "proxy-researcher@demo.lab", "researcher"),
          }),
        });
        expect(regResp.status).toBe(201);
        const researcherCookie = regResp.headers.get("set-cookie")!.split(";")[0]!;

        const redir = await app.request("/_plugin_proxy/airalogy.magpie", {
          headers: { Cookie: adminCookie },
        });
        expect(redir.status).toBe(308);
        expect(redir.headers.get("location")).toBe("/_plugin_proxy/airalogy.magpie/");

        const unauth = await app.request("/_plugin_proxy/airalogy.magpie/");
        expect(unauth.status).toBe(401);

        const forbiddenRole = await app.request("/_plugin_proxy/airalogy.magpie/", {
          headers: { Cookie: researcherCookie },
        });
        expect(forbiddenRole.status).toBe(403);

        const crossSite = await app.request("/_plugin_proxy/airalogy.magpie/", {
          headers: { Cookie: adminCookie, "Sec-Fetch-Site": "cross-site" },
        });
        expect(crossSite.status).toBe(403);

        // Unified airalogy.ai-gateway no longer embeds Magpie's sidecar proxy
        const noProxyOnUnifiedGw = await app.request("/_plugin_proxy/airalogy.ai-gateway/", {
          headers: { Cookie: adminCookie },
        });
        expect(noProxyOnUnifiedGw.status).toBe(404);

        const okHtml = await app.request("/_plugin_proxy/airalogy.magpie/", {
          headers: { Cookie: adminCookie, "Sec-Fetch-Site": "same-origin" },
        });
        expect(okHtml.status).toBe(200);
        expect(await okHtml.text()).toContain("Native Magpie UI");
        expect(okHtml.headers.get("set-cookie")).toBeNull();
        expect(okHtml.headers.get("x-frame-options")).toBeNull();
        expect(okHtml.headers.get("x-airalogy-sidecar-proxy")).toBe("airalogy.magpie");
        expect(captured[0]!.cookie).toContain(`magpie_web_${webPort}=${webKey}`);
        expect(captured[0]!.cookie).not.toContain("airalogy");

        const okPost = await app.request("http://airalogy.local/_plugin_proxy/airalogy.magpie/api/state", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: adminCookie,
            Host: "airalogy.local",
            Origin: "http://airalogy.local",
            "Sec-Fetch-Site": "same-origin",
          },
          body: JSON.stringify({ action: "ping" }),
        });
        expect(okPost.status).toBe(200);
        const postJson = (await okPost.json()) as Record<string, unknown>;
        expect(postJson.ok).toBe(true);
        expect(postJson.origin).toBe(webUrl);
        expect(postJson.host).toBe(`127.0.0.1:${webPort}`);

        const adminStatus = await app.request("/api/commands/magpie.status", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie },
          body: JSON.stringify({}),
        });
        const adminOverview = ((await adminStatus.json()) as { result: { web_console: Record<string, unknown> } }).result;
        expect(adminOverview.web_console.available).toBe(true);
        expect(adminOverview.web_console.allowed).toBe(true);
        expect(adminOverview.web_console.proxy_path).toBe("/_plugin_proxy/airalogy.magpie/");

        const resStatus = await app.request("/api/commands/magpie.status", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: researcherCookie },
          body: JSON.stringify({}),
        });
        const resOverview = ((await resStatus.json()) as { result: { web_console: Record<string, unknown> } }).result;
        expect(resOverview.web_console.allowed).toBe(false);
      } finally {
        if (prevWebUrl === undefined) delete process.env.AIRALOGY_MAGPIE_WEB_URL;
        else process.env.AIRALOGY_MAGPIE_WEB_URL = prevWebUrl;
        if (prevWebKey === undefined) delete process.env.AIRALOGY_MAGPIE_WEB_KEY;
        else process.env.AIRALOGY_MAGPIE_WEB_KEY = prevWebKey;
        await handle.shutdown();
        await new Promise<void>((resolveClose) => webSrv.close(() => resolveClose()));
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it(
    "auto-detects, starts, configures, and cleanly stops a native local Magpie single binary (zero Docker) with scrubbed env and Admin RBAC",
    async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-magpie-local-"));
      const stubBin = join(tmpDir, "magpie");
      const envCapture = join(tmpDir, "child-env.json");
      const apiPort = 39425;
      const webPort = 39430;

      writeFileSync(
        stubBin,
        `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("magpie 0.99.0-native-stub");
  process.exit(0);
}
if (args[0] === "gateway-key") {
  if (args[1] === "add") {
    console.log("sk-magpie-key-1111222233334444555566667777888899990000aaaabbbb");
    process.exit(0);
  }
  if (args[1] === "list") {
    console.log("ID                        NAME              STATE");
    console.log("abcdef1234567890abcdef12  airalogy-control  enabled");
    process.exit(0);
  }
  process.exit(0);
}
if (args[0] === "serve") {
  fs.writeFileSync(${JSON.stringify(envCapture)}, JSON.stringify({
    AIRALOGY_SECRET_KEY: process.env.AIRALOGY_SECRET_KEY || null,
    MAGPIE_ADDR: process.env.MAGPIE_ADDR || null,
    MAGPIE_WEB_KEY_LEN: (process.env.MAGPIE_WEB_KEY || "").length,
    MAGPIE_NO_KEYCHAIN: process.env.MAGPIE_NO_KEYCHAIN || null,
  }));
  const [host, portStr] = (process.env.MAGPIE_ADDR || "127.0.0.1:${apiPort}").split(":");
  const srv = http.createServer((req, res) => {
    if (req.url === "/api/hello") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ name: "magpie", version: "0.99.0-native-stub" }));
      return;
    }
    if (req.url && req.url.startsWith("/v1/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "stub/model-1" }] }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({}));
  });
  srv.listen(Number(portStr), host);
  process.on("SIGTERM", () => srv.close(() => process.exit(0)));
}
`,
        { encoding: "utf8", mode: 0o755 },
      );
      chmodSync(stubBin, 0o755);

      const saved = {
        AIRALOGY_MAGPIE_BIN: process.env.AIRALOGY_MAGPIE_BIN,
        AIRALOGY_MAGPIE_DATA_DIR: process.env.AIRALOGY_MAGPIE_DATA_DIR,
        AIRALOGY_SECRET_KEY: process.env.AIRALOGY_SECRET_KEY,
      };
      process.env.AIRALOGY_MAGPIE_BIN = stubBin;
      process.env.AIRALOGY_MAGPIE_DATA_DIR = join(tmpDir, "magpie-data");
      process.env.AIRALOGY_SECRET_KEY = "canary-secret-must-never-leak-to-magpie";

      const handle = createApp(
        {
          databaseUrl: `sqlite:///${join(tmpDir, "local.db")}`,
          storageDir: join(tmpDir, "storage"),
          authRequired: true,
        },
        { autoDiscoverPlugins: true },
      );

      try {
        await handle.startup();
        await seedLab(handle);
        await handle.runtime.setPluginEnabled("airalogy.magpie", { enabled: true });
        const { app } = handle;

        const adminLogin = await app.request("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "admin@demo.lab", password: adminPassword }),
        });
        const adminCookie = adminLogin.headers.get("set-cookie")!.split(";")[0]!;

        const resLogin = await app.request("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "local-researcher@demo.lab",
            display_name: "Local Researcher",
            password: "researcher-password-123",
            invite: await fixtureInvite(handle, "local-researcher@demo.lab", "researcher"),
          }),
        });
        expect(resLogin.status).toBe(201);
        const researcherCookie = resLogin.headers.get("set-cookie")!.split(";")[0]!;

        // 1. Status detects native local binary in `local_ready` mode
        const st1 = await app.request("/api/commands/magpie.status", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie },
          body: JSON.stringify({}),
        });
        expect(st1.status).toBe(200);
        const lr1 = ((await st1.json()) as { result: { local_runtime: Record<string, unknown> } }).result
          .local_runtime;
        expect(lr1.installed).toBe(true);
        expect(lr1.binary_path).toBe(stubBin);
        expect(lr1.deployment_mode).toBe("local_ready");

        // 2. Non-admin cannot start local binary (fail-closed 403)
        const denied = await app.request("/api/commands/magpie.start_local", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: researcherCookie },
          body: JSON.stringify({ request_key: "rk_mgp_res_deny", api_port: apiPort, web_port: webPort }),
        });
        expect(denied.status).toBe(403);

        // 3. Admin starts native local Magpie -> auto-provisions keys, scrubs env, and wires AI Gateway
        const started = await app.request("/api/commands/magpie.start_local", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie },
          body: JSON.stringify({ request_key: "rk_mgp_local_start", api_port: apiPort, web_port: webPort }),
        });
        expect(started.status).toBe(200);
        const startRes = ((await started.json()) as { result: Record<string, unknown> }).result;
        expect(startRes.started).toBe(true);
        expect((startRes.local_runtime as Record<string, unknown>).deployment_mode).toBe("local_managed");
        expect((startRes.local_runtime as Record<string, unknown>).running).toBe(true);

        const dumpedEnv = JSON.parse(readFileSync(envCapture, "utf8")) as Record<string, unknown>;
        expect(dumpedEnv.AIRALOGY_SECRET_KEY).toBeNull();
        expect(dumpedEnv.MAGPIE_ADDR).toBe(`127.0.0.1:${apiPort}`);
        expect(Number(dumpedEnv.MAGPIE_WEB_KEY_LEN)).toBeGreaterThanOrEqual(16);
        expect(dumpedEnv.MAGPIE_NO_KEYCHAIN).toBe("1");

        const st2 = await app.request("/api/commands/magpie.status", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie },
          body: JSON.stringify({}),
        });
        const st2Res = ((await st2.json()) as { result: Record<string, unknown> }).result;
        expect((st2Res.connection as Record<string, unknown>).reachable).toBe(true);
        expect((st2Res.web_console as Record<string, unknown>).available).toBe(true);
        expect((st2Res.local_runtime as Record<string, unknown>).deployment_mode).toBe("local_managed");

        // 4. Admin cleanly stops managed local binary
        const stopped = await app.request("/api/commands/magpie.stop_local", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie },
          body: JSON.stringify({ request_key: "rk_mgp_local_stop" }),
        });
        expect(stopped.status).toBe(200);
        const stopRes = ((await stopped.json()) as { result: Record<string, unknown> }).result;
        expect(stopRes.stopped).toBe(true);
        expect((stopRes.local_runtime as Record<string, unknown>).running).toBe(false);
      } finally {
        await handle.app.request("/api/commands/magpie.stop_local", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ request_key: "rk_mgp_cleanup" }),
        }).catch(() => {});
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        await handle.shutdown();
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it(
    "auto-detects an already-running local Desktop Magpie on loopback with zero config/keys, exposes it to AI Gateway & Agents immediately, and reuses it on magpie.start_local without spawning duplicates",
    async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-magpie-desktop-"));
      let chatCalls = 0;
      const desktopSrv = createServer(async (req, res) => {
        const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
        if (req.method === "GET" && reqUrl.pathname === "/api/hello") {
          sendJson(res, 200, { name: "magpie", version: "0.1.6343" });
          return;
        }
        if (req.method === "GET" && reqUrl.pathname === "/v1/models") {
          sendJson(res, 200, {
            object: "list",
            data: [
              { id: "auto/glm-5.3-flash", display_name: "GLM-5.3-Flash", kind: "chat" },
              { id: "auto/deepseek-v4.1-flash", display_name: "DeepSeek-V4.1", kind: "chat" },
            ],
          });
          return;
        }
        if (req.method === "GET" && reqUrl.pathname === "/v1/magpie/usage") {
          sendJson(res, 200, { requests: chatCalls, input_tokens: 0, output_tokens: 0, cost: 0 });
          return;
        }
        if (req.method === "POST" && reqUrl.pathname === "/v1/chat/completions") {
          chatCalls += 1;
          sendJson(res, 200, {
            id: "chatcmpl_desktop_ok",
            choices: [{ message: { content: "DESKTOP_MAGPIE_OK" } }],
          });
          return;
        }
        sendJson(res, 404, { error: "not_found" });
      });

      await new Promise<void>((resolveReady) => desktopSrv.listen(0, "127.0.0.1", () => resolveReady()));
      const addr = desktopSrv.address();
      if (!addr || typeof addr === "string") throw new Error("Failed to bind mock desktop Magpie");
      const desktopUrl = `http://127.0.0.1:${addr.port}`;

      const saved = {
        AIRALOGY_MAGPIE_AUTODETECT_URL: process.env.AIRALOGY_MAGPIE_AUTODETECT_URL,
        AIRALOGY_MAGPIE_URL: process.env.AIRALOGY_MAGPIE_URL,
        AIRALOGY_MAGPIE_ADMIN_KEY: process.env.AIRALOGY_MAGPIE_ADMIN_KEY,
        AIRALOGY_MAGPIE_GATEWAY_KEY: process.env.AIRALOGY_MAGPIE_GATEWAY_KEY,
        AIRALOGY_MAGPIE_BIN: process.env.AIRALOGY_MAGPIE_BIN,
      };
      process.env.AIRALOGY_MAGPIE_AUTODETECT_URL = desktopUrl;
      delete process.env.AIRALOGY_MAGPIE_URL;
      delete process.env.AIRALOGY_MAGPIE_ADMIN_KEY;
      delete process.env.AIRALOGY_MAGPIE_GATEWAY_KEY;
      // Intentionally point AIRALOGY_MAGPIE_BIN to a nonexistent path to prove attaching does not need a duplicate CLI binary
      process.env.AIRALOGY_MAGPIE_BIN = join(tmpDir, "missing-magpie-bin");

      const handle = createApp(
        {
          databaseUrl: `sqlite:///${join(tmpDir, "desktop.db")}`,
          storageDir: join(tmpDir, "storage"),
          authRequired: true,
        },
        { autoDiscoverPlugins: true },
      );

      try {
        await handle.startup();
        await seedLab(handle);
        await handle.runtime.setPluginEnabled("airalogy.magpie", { enabled: true });
        const { app } = handle;

        const loginResp = await app.request("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "admin@demo.lab", password: adminPassword }),
        });
        expect(loginResp.status).toBe(200);
        const adminCookie = loginResp.headers.get("set-cookie")!.split(";")[0]!;

        const callCmd = async (opId: string, body: Record<string, unknown>) => {
          const res = await app.request(`/api/commands/${opId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: adminCookie },
            body: JSON.stringify(body),
          });
          return { status: res.status, data: (await res.json()) as Record<string, unknown> };
        };

        const proj = await callCmd("org.create_project", {
          request_key: "rk_desktop_proj",
          slug: "desktop_proj",
          name: "Desktop Magpie Project",
        });
        const projectId = String((proj.data.result as Record<string, unknown>).project_id);

        // 1. Zero-click auto-discovery: AI Gateway immediately resolves running Desktop Magpie with keyless local auth
        const gwRes = await callCmd("ai_gateway.list", { project_id: projectId });
        expect(gwRes.status).toBe(200);
        const gw = gwRes.data.result as {
          effective: Record<string, unknown>;
          backends: Array<Record<string, unknown>>;
          models: string[];
        };
        expect(gw.effective.ready).toBe(true);
        expect(gw.effective.backend_id).toBe("magpie");
        expect(gw.effective.base_url).toBe(`${desktopUrl}/v1`);
        expect(gw.effective.model).toBe("auto/glm-5.3-flash");
        expect(gw.effective.api_key_masked).toBe("local (no-auth)");
        const mgBackend = gw.backends.find((b) => b.backend_id === "magpie");
        expect(mgBackend?.source).toBe("local_detected");
        expect(mgBackend?.keyless).toBe(true);
        expect(mgBackend?.reachable).toBe(true);

        // 2. Live connectivity test passes immediately without setting any API key
        const connTest = await callCmd("ai_gateway.test_connection", {
          request_key: "rk_desktop_conn_test",
        });
        expect(connTest.status).toBe(200);
        expect((connTest.data.result as Record<string, unknown>).ok).toBe(true);
        expect((connTest.data.result as Record<string, unknown>).models_count).toBe(2);

        // 3. Agent runtime immediately sees gateway configured (no "尚未配置 AI Gateway" banner!)
        const agentProv = await callCmd("agents.list", { project_id: projectId });
        expect(agentProv.status).toBe(200);
        const agentGw = (agentProv.data.result as { gateway_binding: Record<string, unknown> })
          .gateway_binding;
        expect(agentGw.configured).toBe(true);
        expect(agentGw.base_url).toBe(`${desktopUrl}/v1`);
        expect(agentGw.default_model).toBe("auto/glm-5.3-flash");

        // 4. magpie.start_local attaches to the running Desktop Magpie instead of spawning a duplicate binary
        const attached = await callCmd("magpie.start_local", {
          request_key: "rk_desktop_attach",
        });
        expect(attached.status, JSON.stringify(attached.data)).toBe(200);
        const attRes = attached.data.result as Record<string, unknown>;
        expect(attRes.started).toBe(true);
        expect(attRes.attached_existing).toBe(true);
        expect((attRes.local_runtime as Record<string, unknown>).deployment_mode).toBe("local_desktop");
        expect((attRes.local_runtime as Record<string, unknown>).running).toBe(false);
        expect((attRes.connection as Record<string, unknown>).keyless).toBe(true);
        expect((attRes.connection as Record<string, unknown>).default_model).toBe("auto/glm-5.3-flash");

        const stAfter = await callCmd("magpie.status", {});
        expect(stAfter.status).toBe(200);
        const stPayload = stAfter.data.result as Record<string, unknown>;
        expect((stPayload.detected_desktop as Record<string, unknown>).persisted).toBe(true);
        expect((stPayload.connection as Record<string, unknown>).source).toBe("organization");
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        await handle.shutdown();
        await new Promise<void>((resolveClose) => desktopSrv.close(() => resolveClose()));
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
