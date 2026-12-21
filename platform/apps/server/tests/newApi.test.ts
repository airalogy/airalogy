import { seedLab, adminPassword, fixtureInvite } from "./labFixture.js";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";

interface MockNewApiToken {
  id: number;
  name: string;
  key: string;
  status: number;
  group: string;
  remain_quota: number;
  used_quota: number;
  unlimited_quota: boolean;
  expired_time: number;
  model_limits_enabled: boolean;
  model_limits: string;
}

interface MockNewApiState {
  pat: string;
  channels: Array<Record<string, unknown>>;
  tokens: Map<number, MockNewApiToken>;
  chatCalls: Array<{ auth: string; body: Record<string, unknown> }>;
  nextId: number;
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

async function startMockNewApi(pat: string): Promise<{
  url: string;
  state: MockNewApiState;
  close(): Promise<void>;
}> {
  const state: MockNewApiState = {
    pat,
    channels: [],
    tokens: new Map(),
    chatCalls: [],
    nextId: 10,
  };

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = req.method ?? "GET";
    const path = reqUrl.pathname;
    const auth = String(req.headers.authorization ?? "");
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";

    if (method === "GET" && path === "/api/status") {
      sendJson(res, 200, {
        success: true,
        data: {
          version: "v0.99.0-test",
          system_name: "New API Test Hub",
          quota_per_unit: 500_000,
          display_in_currency: true,
          self_use_mode_enabled: true,
        },
      });
      return;
    }

    if (method === "GET" && path === "/api/setup") {
      sendJson(res, 200, {
        success: true,
        data: { status: true, root_init: true, database_type: "sqlite" },
      });
      return;
    }

    if (method === "POST" && path === "/v1/chat/completions") {
      const body = await readJsonBody(req);
      state.chatCalls.push({ auth, body });
      sendJson(res, 200, {
        id: "chatcmpl_newapi_test",
        choices: [
          {
            message: {
              content: `# New API Routed Synthesis\n\nRouted via New API model **${String(body.model)}**.`,
            },
          },
        ],
      });
      return;
    }

    if (bearer !== state.pat) {
      sendJson(res, 401, { success: false, message: "Invalid New API access token" });
      return;
    }

    if (method === "GET" && (path === "/api/user/models" || path === "/api/channel/models_enabled")) {
      const models = new Set<string>(["gpt-4o-mini"]);
      for (const ch of state.channels) {
        for (const m of String(ch.models ?? "").split(",")) {
          const clean = m.trim();
          if (clean) models.add(clean);
        }
      }
      sendJson(res, 200, { success: true, data: [...models] });
      return;
    }

    if (method === "GET" && (path === "/api/user/groups" || path === "/api/group/")) {
      sendJson(res, 200, {
        success: true,
        data: {
          default: { desc: "Default Research Group", ratio: 1 },
          vip: { desc: "High-Throughput Compute", ratio: 0.8 },
        },
      });
      return;
    }

    if (method === "GET" && (path === "/api/usage/token/" || path === "/api/data/self")) {
      sendJson(res, 200, {
        success: true,
        data: { quota: 250_000, rpm: 12, tpm: 4800 },
      });
      return;
    }

    if (method === "GET" && path === "/api/channel/") {
      sendJson(res, 200, {
        success: true,
        data: { items: state.channels, total: state.channels.length },
      });
      return;
    }

    if (method === "POST" && path === "/api/channel/") {
      const body = await readJsonBody(req);
      const rawChannel =
        body.channel && typeof body.channel === "object"
          ? (body.channel as Record<string, unknown>)
          : body;
      const entry = {
        id: state.nextId++,
        name: String(rawChannel.name ?? "Channel"),
        type: Number(rawChannel.type ?? 1),
        status: 1,
        group: String(rawChannel.group ?? "default"),
        models: String(rawChannel.models ?? ""),
        base_url: String(rawChannel.base_url ?? ""),
      };
      state.channels.push(entry);
      sendJson(res, 200, { success: true, message: "" });
      return;
    }

    if (method === "POST" && path === "/api/token/") {
      const body = await readJsonBody(req);
      const id = state.nextId++;
      const secretKey = `sk-newapitoken${id}abcdef1234567890abcdef123456`;
      const tok: MockNewApiToken = {
        id,
        name: String(body.name ?? `tok_${id}`),
        key: secretKey,
        status: 1,
        group: String(body.group ?? "default"),
        remain_quota: Number(body.remain_quota ?? 0),
        used_quota: 0,
        unlimited_quota: Boolean(body.unlimited_quota ?? false),
        expired_time: Number(body.expired_time ?? -1),
        model_limits_enabled: Boolean(body.model_limits_enabled ?? false),
        model_limits: String(body.model_limits ?? ""),
      };
      state.tokens.set(id, tok);
      sendJson(res, 200, { success: true, message: "" });
      return;
    }

    if (method === "GET" && (path === "/api/token/search" || path === "/api/token/")) {
      const kw = (reqUrl.searchParams.get("keyword") ?? "").trim();
      const all = [...state.tokens.values()].reverse();
      const items = kw ? all.filter((t) => t.name.includes(kw)) : all;
      sendJson(res, 200, {
        success: true,
        data: {
          items: items.map((t) => ({
            ...t,
            key: `${t.key.slice(0, 6)}****${t.key.slice(-4)}`,
          })),
        },
      });
      return;
    }

    const revealMatch = /^\/api\/token\/(\d+)\/key$/.exec(path);
    if (method === "POST" && revealMatch) {
      const id = Number(revealMatch[1]);
      const tok = state.tokens.get(id);
      if (!tok) {
        sendJson(res, 404, { success: false, message: "Token not found" });
        return;
      }
      sendJson(res, 200, { success: true, data: { key: tok.key } });
      return;
    }

    sendJson(res, 404, { success: false, message: `Unhandled mock New API route: ${method} ${path}` });
  });

  await new Promise<void>((resolveReady) => {
    server.listen(0, "127.0.0.1", () => resolveReady());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind mock New API server");
  return {
    url: `http://127.0.0.1:${addr.port}`,
    state,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}

describe("Standalone New API Plugin (`airalogy.new-api`) & Unified AI Gateway Coexistence E2E", () => {
  it(
    "configures New API once, auto-provisions encrypted relay key, dispatches airalogy.llm directly without per-project binding, and toggles independently alongside Magpie",
    async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-newapi-"));
      const patSecret = "pat_newapi_test_root_secret_888";
      const mock = await startMockNewApi(patSecret);

      const prevPat = process.env.AIRALOGY_NEW_API_ACCESS_TOKEN;
      const prevUrl = process.env.AIRALOGY_NEW_API_URL;
      process.env.AIRALOGY_NEW_API_ACCESS_TOKEN = patSecret;
      delete process.env.AIRALOGY_NEW_API_URL;

      const handle = createApp(
        {
          databaseUrl: `sqlite:///${join(tmpDir, "newapi.db")}`,
          storageDir: join(tmpDir, "storage"),
          authRequired: true,
        },
        { autoDiscoverPlugins: true },
      );

      try {
        await handle.startup();
        await seedLab(handle);
        await handle.runtime.setPluginEnabled("airalogy.new-api", { enabled: true });
        const { app, runtime } = handle;

        await runtime.setPluginEnabled("airalogy.magpie", { enabled: true });
        // Unified AI Gateway, Magpie, and New API all coexist cleanly as distinct plugins
        expect(runtime.host.isEnabled("airalogy.ai-gateway")).toBe(true);
        expect(runtime.host.isEnabled("airalogy.magpie")).toBe(true);
        expect(runtime.host.isEnabled("airalogy.new-api")).toBe(true);
        expect(runtime.host.isEnabled("airalogy.llm")).toBe(true);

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
            email: "newapi-researcher@demo.lab",
            display_name: "Dr. NewAPI",
            password: "researcher-password-123",
            invite: await fixtureInvite(handle, "newapi-researcher@demo.lab", "researcher"),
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
          request_key: "rk_na_pa",
          slug: "na_proj_a",
          name: "NewAPI Project A",
        });
        const projectA = String((pA.data.result as Record<string, unknown>).project_id);

        // 1. Offline degraded status before configuration
        const initStatus = await callCmd("new_api.status", {});
        expect(initStatus.status).toBe(200);
        expect(
          ((initStatus.data.result as Record<string, unknown>).connection as Record<string, unknown>)
            .configured,
        ).toBe(false);

        // 2. Fail-closed RBAC: researcher cannot configure New API
        const deniedCfg = await callCmd(
          "new_api.configure",
          { request_key: "rk_na_denied", internal_url: mock.url },
          researcherCookie,
        );
        expect(deniedCfg.status).toBe(403);

        // 3. Admin configures New API ONCE -> verifies /api/status, auto-provisions sk-... relay key, and stores encrypted org secrets!
        const cfgRes = await callCmd("new_api.configure", {
          request_key: "rk_na_cfg",
          internal_url: mock.url,
          public_url: "https://new-api.demo.lab",
          console_url: "https://new-api.demo.lab",
          default_model: "deepseek-chat",
          default_group: "default",
          verify: true,
        });
        expect(cfgRes.status, JSON.stringify(cfgRes.data)).toBe(200);
        expect((cfgRes.data.result as Record<string, unknown>).reachable).toBe(true);
        expect((cfgRes.data.result as Record<string, unknown>).api_key_configured).toBe(true);

        // Zero plaintext keys in plugin_new_api SQL tables
        const storedConn = await runtime.db.queryAll(`SELECT * FROM "plugin_new_api__gateway_connections"`);
        expect(JSON.stringify(storedConn)).not.toContain("sk-newapitoken");

        // 4. Admin adds an upstream channel; upstream secret must be redacted from audit events
        const upstreamCanary = "sk-upstream-newapi-canary-555";
        const chRes = await callCmd("new_api.create_channel", {
          request_key: "rk_na_ch1",
          name: "DeepSeek Direct",
          channel_type: 1,
          api_key: upstreamCanary,
          base_url: "https://api.deepseek.com",
          models: ["deepseek-chat", "deepseek-reasoner"],
          group: "default",
        });
        expect(chRes.status).toBe(200);
        expect(mock.state.channels).toHaveLength(1);

        const auditText = await (
          await app.request("/api/audit-events?limit=20", { headers: { Cookie: adminCookie } })
        ).text();
        expect(auditText).not.toContain(upstreamCanary);

        // 5. Unified AI Gateway automatically activates New API with ZERO bind_project call!
        const gwOverview = await callCmd("ai_gateway.list", {});
        expect(gwOverview.status).toBe(200);
        const eff = (gwOverview.data.result as Record<string, unknown>).effective as Record<
          string,
          unknown
        >;
        expect(eff.ready).toBe(true);
        expect(eff.backend_id).toBe("new-api");
        expect(eff.model).toBe("deepseek-chat");

        // 6. Live end-to-end airalogy.llm remote job routed directly through New API!
        const protoPub = await callCmd("protocols.publish", {
          request_key: "rk_na_pub_proto",
          project_id: projectA,
          files: {
            "protocol.aimd": "# New API LLM Test\n\nBatch: {{var|record_batch_number}}\n\nReport: {{var|report}}",
            "protocol.toml": [
              "[protocol]",
              'id = "demo.newapi-report"',
              'version = "1.0.0"',
              'title = "New API LLM Report Test"',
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
          request_key: "rk_na_llm_job",
          project_id: projectA,
          protocol_id: "demo.newapi-report",
          assigner_id: "get_report",
          data: { record_batch_number: "NA_2026_01" },
          derived: {},
        });
        expect(jobSub.status).toBe(200);
        const jobId = String((jobSub.data.result as Record<string, unknown>).job_id);

        let jobState: Record<string, unknown> | null = null;
        for (let i = 0; i < 40; i += 1) {
          const poll = await callCmd("jobs.get", { project_id: projectA, job_id: jobId });
          jobState = poll.data.result as Record<string, unknown>;
          if (jobState.status === "succeeded" || jobState.status === "failed") break;
          await new Promise((r) => setTimeout(r, 80));
        }
        expect(jobState?.status).toBe("succeeded");
        expect(mock.state.chatCalls).toHaveLength(1);
        expect(mock.state.chatCalls[0]!.auth).toMatch(/^Bearer sk-newapitoken/);
        expect(mock.state.chatCalls[0]!.body.model).toBe("deepseek-chat");
        expect(String((jobState?.outputs as Record<string, unknown>)?.report)).toContain(
          "New API Routed Synthesis",
        );

        // 7. Independence Test: disabling `airalogy.magpie` does NOT affect `airalogy.new-api`, `airalogy.ai-gateway`, or `airalogy.llm`!
        const disableMagpie = await app.request("/api/plugins/airalogy.magpie/disable", {
          method: "POST",
          headers: { Cookie: adminCookie },
        });
        expect(disableMagpie.status).toBe(200);
        expect(runtime.host.isEnabled("airalogy.magpie")).toBe(false);
        expect(runtime.host.isEnabled("airalogy.ai-gateway")).toBe(true);
        expect(runtime.host.isEnabled("airalogy.new-api")).toBe(true);
        expect(runtime.host.isEnabled("airalogy.llm")).toBe(true);

        const gwWithoutMagpie = await callCmd("ai_gateway.list", {});
        expect(gwWithoutMagpie.status).toBe(200);
        const backendIds = (
          (gwWithoutMagpie.data.result as Record<string, unknown>).backends as Array<
            Record<string, unknown>
          >
        ).map((b) => b.backend_id);
        expect(backendIds).toEqual(["deepseek", "direct", "new-api"]);

        // Re-enable Magpie and verify MCP discovers `new_api__*` tools
        await app.request("/api/plugins/airalogy.magpie/enable", {
          method: "POST",
          headers: { Cookie: adminCookie },
        });
        const tokResp = await app.request("/api/tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie },
          body: JSON.stringify({
            name: "MCP New API Discovery Token",
            organization_access: "read",
            project_scope: { mode: "selected", project_ids: [projectA] },
            domain_grants: { "plugin:airalogy.new-api": "read" },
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
            params: { name: "find_tools", arguments: { query: "new api models" } },
          }),
        });
        expect(mcpFind.status).toBe(200);
        expect(JSON.stringify(await mcpFind.json())).toContain("new_api__list_models");
      } finally {
        if (prevPat === undefined) delete process.env.AIRALOGY_NEW_API_ACCESS_TOKEN;
        else process.env.AIRALOGY_NEW_API_ACCESS_TOKEN = prevPat;
        if (prevUrl === undefined) delete process.env.AIRALOGY_NEW_API_URL;
        else process.env.AIRALOGY_NEW_API_URL = prevUrl;
        await handle.shutdown();
        await mock.close();
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it(
    "auto-detects, starts, configures, and cleanly stops a native local New API single binary (zero Docker) with scrubbed env and Admin RBAC",
    async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-newapi-local-"));
      const stubBin = join(tmpDir, "new-api");
      const envCapture = join(tmpDir, "child-env.json");
      const port = 39300;

      writeFileSync(
        stubBin,
        `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
fs.writeFileSync(${JSON.stringify(envCapture)}, JSON.stringify({
  AIRALOGY_SECRET_KEY: process.env.AIRALOGY_SECRET_KEY || null,
  HOST: process.env.HOST || null,
  PORT: process.env.PORT || null,
  SQLITE_PATH: process.env.SQLITE_PATH || null,
  SESSION_SECRET_LEN: (process.env.SESSION_SECRET || "").length,
}));
const srv = http.createServer((req, res) => {
  if (req.url === "/api/status") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ success: true, data: { version: "v1.0.0-native-stub", system_name: "New API Native", quota_per_unit: 500000 } }));
    return;
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ success: true, data: {} }));
});
srv.listen(Number(process.env.PORT || ${port}), process.env.HOST || "127.0.0.1");
process.on("SIGTERM", () => srv.close(() => process.exit(0)));
`,
        { encoding: "utf8", mode: 0o755 },
      );
      chmodSync(stubBin, 0o755);

      const saved = {
        AIRALOGY_NEW_API_BIN: process.env.AIRALOGY_NEW_API_BIN,
        AIRALOGY_NEW_API_DATA_DIR: process.env.AIRALOGY_NEW_API_DATA_DIR,
        AIRALOGY_SECRET_KEY: process.env.AIRALOGY_SECRET_KEY,
      };
      process.env.AIRALOGY_NEW_API_BIN = stubBin;
      process.env.AIRALOGY_NEW_API_DATA_DIR = join(tmpDir, "new-api-data");
      process.env.AIRALOGY_SECRET_KEY = "canary-secret-must-never-leak-to-newapi";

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
        await handle.runtime.setPluginEnabled("airalogy.new-api", { enabled: true });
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
            email: "local-newapi-researcher@demo.lab",
            display_name: "Local Researcher",
            password: "researcher-password-123",
            invite: await fixtureInvite(handle, "local-newapi-researcher@demo.lab", "researcher"),
          }),
        });
        expect(resLogin.status).toBe(201);
        const researcherCookie = resLogin.headers.get("set-cookie")!.split(";")[0]!;

        const st1 = await app.request("/api/commands/new_api.status", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie },
          body: JSON.stringify({}),
        });
        expect(st1.status).toBe(200);
        const lr1 = ((await st1.json()) as { result: { local_runtime: Record<string, unknown> } }).result
          .local_runtime;
        expect(lr1.installed).toBe(true);
        expect(lr1.deployment_mode).toBe("local_ready");

        const denied = await app.request("/api/commands/new_api.start_local", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: researcherCookie },
          body: JSON.stringify({ request_key: "rk_napi_res_deny", port }),
        });
        expect(denied.status).toBe(403);

        const started = await app.request("/api/commands/new_api.start_local", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie },
          body: JSON.stringify({ request_key: "rk_napi_local_start", port }),
        });
        expect(started.status).toBe(200);
        const startRes = ((await started.json()) as { result: Record<string, unknown> }).result;
        expect(startRes.started).toBe(true);
        expect((startRes.local_runtime as Record<string, unknown>).deployment_mode).toBe("local_managed");

        const dumpedEnv = JSON.parse(readFileSync(envCapture, "utf8")) as Record<string, unknown>;
        expect(dumpedEnv.AIRALOGY_SECRET_KEY).toBeNull();
        expect(dumpedEnv.HOST).toBe("127.0.0.1");
        expect(dumpedEnv.PORT).toBe(String(port));
        expect(Number(dumpedEnv.SESSION_SECRET_LEN)).toBeGreaterThanOrEqual(24);

        const stopped = await app.request("/api/commands/new_api.stop_local", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie },
          body: JSON.stringify({ request_key: "rk_napi_local_stop" }),
        });
        expect(stopped.status).toBe(200);
        const stopRes = ((await stopped.json()) as { result: Record<string, unknown> }).result;
        expect(stopRes.stopped).toBe(true);
        expect((stopRes.local_runtime as Record<string, unknown>).running).toBe(false);
      } finally {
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
});
