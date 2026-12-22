import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AI_GATEWAY_BACKENDS_POINT,
  DEEPSEEK_DEFAULT_MODEL,
  DEEPSEEK_OFFICIAL_BASE_URL,
  resolveAiGatewayRuntime,
} from "@airalogy/plugin-sdk";
import {
  agentAdapter,
  buildDshPatchYaml,
  parseDshJsonStream,
} from "../../../../kernel/plugins/agent-deepseek-harness/src/server.js";
import { PLUGIN_MANIFEST as DEEPSEEK_API_MANIFEST } from "../../../../kernel/plugins/deepseek-api/src/server.js";
import { createApp } from "../src/index.js";

describe("Standalone DeepSeek Provider Plugin (`airalogy.deepseek-api`) & Native DeepSeek Harness (dsh --json + session reuse)", () => {
  it("resolves single DEEPSEEK_API_KEY via vendor-neutral extension contract (and removes it cleanly when plugin is absent)", () => {
    const extList = (
      (DEEPSEEK_API_MANIFEST.contributes as { extensions?: Array<Record<string, unknown>> })
        .extensions ?? []
    ).map((e) => ({
      point: String(e.point ?? AI_GATEWAY_BACKENDS_POINT),
      id: String(e.id ?? "deepseek"),
      plugin_id: "airalogy.deepseek-api",
      data: (e.data as Record<string, unknown>) ?? {},
    }));

    // Without the plugin extension, resolveAiGatewayRuntime is 100% vendor-neutral
    const withoutPlugin = resolveAiGatewayRuntime({
      secrets: { DEEPSEEK_API_KEY: "sk-deepseek-unit-test-123456" },
      extensions: [],
      env: {},
    });
    expect(withoutPlugin.ready).toBe(false);

    // With airalogy.deepseek-api extension enabled, single key resolves immediately
    const resolved = resolveAiGatewayRuntime({
      secrets: { DEEPSEEK_API_KEY: "sk-deepseek-unit-test-123456" },
      extensions: extList,
      env: {},
    });
    expect(resolved.ready).toBe(true);
    expect(resolved.backendId).toBe("deepseek");
    expect(resolved.backendTitle).toBe("DeepSeek");
    expect(resolved.baseUrl).toBe(DEEPSEEK_OFFICIAL_BASE_URL);
    expect(resolved.model).toBe(DEEPSEEK_DEFAULT_MODEL);

    const envResolved = resolveAiGatewayRuntime({
      secrets: {},
      extensions: extList,
      env: { DEEPSEEK_API_KEY: "sk-deepseek-env-key-999999", DEEPSEEK_MODEL: "deepseek-v4-pro" },
    });
    expect(envResolved.ready).toBe(true);
    expect(envResolved.backendId).toBe("deepseek");
    expect(envResolved.model).toBe("deepseek-v4-pro");

    // Paused toggle (DEEPSEEK_ENABLED=false) takes it offline without deleting saved keys
    const paused = resolveAiGatewayRuntime({
      secrets: { DEEPSEEK_API_KEY: "sk-deepseek-unit-test-123456", DEEPSEEK_ENABLED: "false" },
      extensions: extList,
      env: {},
    });
    expect(paused.ready).toBe(false);
  });

  it("generates native deepseek-official Cordis patch & parses dsh --json stream with usage, thinking, and sessionId", () => {
    const tmp = mkdtempSync(join(tmpdir(), "airalogy-dsh-unit-"));
    try {
      const patchOfficial = buildDshPatchYaml({
        driverId: "deepseek-harness",
        binaryPath: "/usr/local/bin/dsh",
        workDir: join(tmp, "work"),
        scratchDir: join(tmp, "scratch"),
        prompt: "Test prompt",
        permissionMode: "workspace-write",
        baseUrl: DEEPSEEK_OFFICIAL_BASE_URL,
        apiKey: "sk-ds-native-key",
        model: "deepseek-v4-pro",
        backendId: "deepseek",
        reasoningEffort: "high",
        mcpUrl: "http://127.0.0.1:8000/api/mcp",
        mcpToken: "tok_mcp_123",
        baseEnv: {},
      });
      expect(patchOfficial).toContain("provider: deepseek-official");
      expect(patchOfficial).toContain('model: "deepseek-v4-pro"');
      expect(patchOfficial).toContain('reasoningEffort: "high"');
      expect(patchOfficial).not.toContain("llm-pi-ai");
      expect(patchOfficial).toContain("airalogy-mcp-server");

      const patchCustom = buildDshPatchYaml({
        driverId: "deepseek-harness",
        binaryPath: "/usr/local/bin/dsh",
        workDir: join(tmp, "work"),
        scratchDir: join(tmp, "scratch"),
        prompt: "Test prompt",
        permissionMode: "read-only",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "sk-local-no-auth",
        model: "qwen2.5:14b",
        backendId: "direct",
        baseEnv: {},
      });
      expect(patchCustom).toContain("id: llm-pi-ai");
      expect(patchCustom).toContain("provider: airalogy-gateway");

      const ndjson = [
        JSON.stringify({ type: "session", sessionId: "session-abc-123", cwd: "/tmp/work" }),
        JSON.stringify({ type: "status", phase: "turn_start", turn: 1 }),
        JSON.stringify({ type: "thinking", text: "Checking PCR annealing temperatures..." }),
        JSON.stringify({
          type: "tool_call",
          callId: "call_1",
          tool: "mcp__airalogy__protocols__list",
          input: {},
        }),
        JSON.stringify({
          type: "tool_result",
          callId: "call_1",
          status: "completed",
          result: "ok",
        }),
        JSON.stringify({ type: "text", text: "Found 2 published protocols." }),
        JSON.stringify({
          type: "status",
          phase: "step_end",
          turn: 1,
          step: 1,
          usage: {
            inputTokens: 2000,
            outputTokens: 400,
            cacheReadTokens: 1600,
            reasoningTokens: 250,
            totalTokens: 2400,
          },
        }),
        JSON.stringify({
          type: "final",
          sessionId: "session-abc-123",
          reason: { kind: "completed" },
          text: "# Summary\n\nFound 2 published protocols.",
        }),
      ].join("\n");

      const parsedStream = parseDshJsonStream(ndjson);
      expect(parsedStream.isJsonStream).toBe(true);
      expect(parsedStream.sessionId).toBe("session-abc-123");
      expect(parsedStream.latestThinking).toBe("Checking PCR annealing temperatures...");
      expect(parsedStream.usage?.cache_read_tokens).toBe(1600);

      const prepared = agentAdapter.prepareCommand({
        driverId: "deepseek-harness",
        binaryPath: "/usr/local/bin/dsh",
        workDir: join(tmp, "work"),
        scratchDir: tmp,
        prompt: "Analyze",
        permissionMode: "workspace-write",
        baseUrl: DEEPSEEK_OFFICIAL_BASE_URL,
        apiKey: "sk-ds-native-key",
        model: "deepseek-flash",
        backendId: "deepseek",
        sessionId: "session-abc-123",
        persistentHomeDir: join(tmp, "dsh-home"),
        baseEnv: {},
      });
      expect(prepared.args).toContain("--json");
      expect(prepared.args).toContain("--session-id");
      expect(prepared.args).toContain("session-abc-123");
      expect(prepared.env.DEEPSEEK_API_KEY).toBe("sk-ds-native-key");
      expect(prepared.env.AIRALOGY_AGENT_API_KEY).toBeUndefined();

      const progress = agentAdapter.parseProgress?.(ndjson.split("\n").slice(0, 4).join("\n"));
      expect(progress?.thinking).toBe("Checking PCR annealing temperatures...");
      expect(progress?.activeTool).toBe("mcp__airalogy__protocols__list");

      const output = agentAdapter.parseOutput(
        { exitCode: 0, stdout: ndjson, stderr: "", durationMs: 420, timedOut: false },
        prepared,
      );
      expect(output.ok).toBe(true);
      expect(output.sessionId).toBe("session-abc-123");
      expect(output.numTurns).toBe(1);
      expect(output.outputMarkdown).toBe("# Summary\n\nFound 2 published protocols.");
      expect(output.usage?.input_tokens).toBe(2000);
      expect(output.costUsd).toBeGreaterThan(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("runs single-key DeepSeek setup -> native dsh --json Turn 1 -> persistent --session-id Turn 2 with stable cwd", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-ds-e2e-"));
    const captureFile = join(tmpDir, "dsh-invocations.jsonl");
    const dshStubPath = join(tmpDir, "dsh");
    writeFileSync(
      dshStubPath,
      `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("0.3.0-test");
  process.exit(0);
}
const patchIdx = args.indexOf("--patch");
const patchText = patchIdx >= 0 ? fs.readFileSync(args[patchIdx + 1], "utf8") : "";
const sessIdx = args.indexOf("--session-id");
const resumedSession = sessIdx >= 0 ? args[sessIdx + 1] : null;
const dshHome = process.env.DSH_HOME || "";
if (dshHome) {
  fs.mkdirSync(path.join(dshHome, "sessions"), { recursive: true });
}
fs.appendFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
  args,
  cwd: process.cwd(),
  dshHome,
  resumedSession,
  hasDeepSeekKey: process.env.DEEPSEEK_API_KEY === "sk-deepseek-single-key-e2e",
  hasGenericKey: Boolean(process.env.AIRALOGY_AGENT_API_KEY),
  patchText,
}) + "\\n");

const sid = resumedSession || "session-dsh-e2e-001";
console.log(JSON.stringify({ type: "session", sessionId: sid, cwd: process.cwd() }));
console.log(JSON.stringify({ type: "thinking", text: "Reasoning via DeepSeek V4 Pro..." }));
console.log(JSON.stringify({
  type: "status",
  phase: "step_end",
  turn: 1,
  step: 1,
  usage: { inputTokens: 1200, outputTokens: 250, cacheReadTokens: resumedSession ? 1000 : 0, totalTokens: 1450 },
}));
console.log(JSON.stringify({
  type: "final",
  sessionId: sid,
  reason: { kind: "completed" },
  text: resumedSession ? "Turn 2 resumed session cleanly." : "Turn 1 answered with DeepSeek Official.",
}));
`,
      { encoding: "utf8", mode: 0o755 },
    );
    chmodSync(dshStubPath, 0o755);

    const savedEnv = {
      AIRALOGY_DSH_BIN: process.env.AIRALOGY_DSH_BIN,
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      AIRALOGY_LLM_BASE_URL: process.env.AIRALOGY_LLM_BASE_URL,
      AIRALOGY_LLM_API_KEY: process.env.AIRALOGY_LLM_API_KEY,
    };
    process.env.AIRALOGY_DSH_BIN = dshStubPath;
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.AIRALOGY_LLM_BASE_URL;
    delete process.env.AIRALOGY_LLM_API_KEY;

    const { clearProviderDetectionCache } = await import(
      "../../../../kernel/plugins/agent-runtime/src/server.js"
    );
    clearProviderDetectionCache();

    const handle = createApp(
      {
        databaseUrl: `sqlite:///${join(tmpDir, "ds.db")}`,
        storageDir: join(tmpDir, "storage"),
        authRequired: false,
      },
      { autoDiscoverPlugins: true },
    );

    try {
      await handle.startup();
      const app = handle.app;
      const postCmd = async (op: string, body: Record<string, unknown>) => {
        const res = await app.request(`/api/commands/${op}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: res.status, data: (await res.json()) as Record<string, unknown> };
      };

      const projRes = await postCmd("org.create_project", {
        request_key: "rk_ds_proj",
        slug: "ds_lab",
        name: "DeepSeek Lab",
      });
      expect(projRes.status).toBe(200);
      const projectId = String((projRes.data.result as { project_id: string }).project_id);

      // Configure ONLY a single DeepSeek API key via standalone airalogy.deepseek-api plugin!
      const mockApi = createServer((req, res) => {
        if (req.url === "/v1/models") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }] }));
          return;
        }
        if (req.url === "/user/balance") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              is_available: true,
              balance_infos: [{ currency: "CNY", total_balance: "88.50" }],
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((resolve) => mockApi.listen(0, "127.0.0.1", resolve));
      const mockPort = (mockApi.address() as { port: number }).port;
      const prevApiBase = process.env.AIRALOGY_DEEPSEEK_API_BASE;
      process.env.AIRALOGY_DEEPSEEK_API_BASE = `http://127.0.0.1:${mockPort}`;

      try {
        const cfgRes = await postCmd("deepseek_api.configure", {
          request_key: "rk_ds_cfg",
          api_key: "sk-deepseek-single-key-e2e",
          label: "Lab Primary",
          default_model: "deepseek-v4-pro",
          verify: true,
        });
        expect(cfgRes.status, JSON.stringify(cfgRes.data)).toBe(200);
        const dsStatus = cfgRes.data.result as Record<string, unknown>;
        expect(dsStatus.ready).toBe(true);
        expect(dsStatus.default_model).toBe("deepseek-v4-pro");
        expect((dsStatus.balance as { summary?: string })?.summary).toBe("CNY 88.50");
        expect(Array.isArray(dsStatus.keys) && dsStatus.keys.length).toBe(1);

        // AI Gateway automatically discovers airalogy.deepseek-api as active vendor_api backend
        const gwRes = await postCmd("ai_gateway.list", { project_id: projectId });
        expect(gwRes.status).toBe(200);
        const eff = (gwRes.data.result as { effective: Record<string, unknown> }).effective;
        expect(eff.ready).toBe(true);
        expect(eff.backend_id).toBe("deepseek");
        expect(eff.model).toBe("deepseek-v4-pro");
        const dsEntry = (
          gwRes.data.result as { backends: Array<Record<string, unknown>> }
        ).backends.find((b) => b.backend_id === "deepseek");
        expect(dsEntry?.category).toBe("vendor_api");
        expect(dsEntry?.plugin_id).toBe("airalogy.deepseek-api");
        expect(dsEntry?.balance_summary).toBe("CNY 88.50");

        // agents.list exposes backend_id='deepseek', model_groups, and plugin-driven quick_connect
        const listRes = await postCmd("agents.list", { project_id: projectId, refresh: true });
        expect(listRes.status).toBe(200);
        const binding = (listRes.data.result as { gateway_binding: Record<string, unknown> })
          .gateway_binding;
        expect(binding.configured).toBe(true);
        expect(binding.backend_id).toBe("deepseek");
        expect(binding.research_tools).toMatchObject({ operation: "deepseek_api.research" });
        expect(binding.available_models).toContain("deepseek-flash");
        expect(binding.available_models).toContain("deepseek-v4-pro");
        expect((binding.quick_connect as { operation?: string } | null)?.operation).toBe(
          "deepseek_api.configure",
        );
      } finally {
        await new Promise<void>((resolve) => mockApi.close(() => resolve()));
        if (prevApiBase === undefined) delete process.env.AIRALOGY_DEEPSEEK_API_BASE;
        else process.env.AIRALOGY_DEEPSEEK_API_BASE = prevApiBase;
      }

      // Turn 1
      const t1 = await postCmd("agents.send_message", {
        request_key: "rk_ds_t1",
        project_id: projectId,
        driver_id: "deepseek-harness",
        model: "deepseek-v4-pro",
        reasoning_effort: "high",
        prompt: "Summarize PCR controls",
        wait_for_completion: true,
        enable_loopback_mcp: false,
      });
      expect(t1.status, JSON.stringify(t1.data)).toBe(200);
      const t1Res = t1.data.result as Record<string, unknown>;
      expect(t1Res.status).toBe("succeeded");
      expect(t1Res.output_markdown).toBe("Turn 1 answered with DeepSeek Official.");
      const threadId = String(t1Res.thread_id);

      // Turn 2 on same thread -> MUST reuse sessionId AND keep identical cwd!
      const t2 = await postCmd("agents.send_message", {
        request_key: "rk_ds_t2",
        project_id: projectId,
        thread_id: threadId,
        driver_id: "deepseek-harness",
        model: "deepseek-v4-pro",
        prompt: "Now list reagent dilutions",
        wait_for_completion: true,
        enable_loopback_mcp: false,
      });
      expect(t2.status, JSON.stringify(t2.data)).toBe(200);
      const t2Res = t2.data.result as Record<string, unknown>;
      expect(t2Res.status).toBe("succeeded");
      expect(t2Res.output_markdown).toBe("Turn 2 resumed session cleanly.");

      const invocations = readFileSync(captureFile, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(invocations.length).toBe(2);
      expect(invocations[0]!.hasDeepSeekKey).toBe(true);
      expect(invocations[0]!.hasGenericKey).toBe(false);
      expect(String(invocations[0]!.patchText)).toContain("provider: deepseek-official");
      expect(String(invocations[0]!.patchText)).toContain('reasoningEffort: "high"');
      expect(invocations[0]!.resumedSession).toBeNull();
      expect(invocations[1]!.resumedSession).toBe("session-dsh-e2e-001");
      expect(invocations[1]!.cwd).toBe(invocations[0]!.cwd);
      expect(invocations[1]!.dshHome).toBe(invocations[0]!.dshHome);

      // Verify usage persisted on assistant message in thread detail
      const thr = await postCmd("agents.get_thread", { project_id: projectId, thread_id: threadId });
      const msgs = (thr.data.result as { messages: Array<{ role: string; context?: Record<string, unknown> }> }).messages;
      const lastAsst = msgs.filter((m) => m.role === "assistant").pop();
      expect((lastAsst?.context?.usage as Record<string, unknown> | undefined)?.cache_read_tokens).toBe(1000);

      // Multi-key pool: add a backup key, switch primary, and disable/re-enable airalogy.deepseek-api independently!
      const backupRes = await postCmd("deepseek_api.configure", {
        request_key: "rk_ds_backup",
        api_key: "sk-deepseek-backup-key-9999",
        label: "Backup Key",
        make_primary: false,
      });
      expect(backupRes.status).toBe(200);
      const keysAfterAdd = (backupRes.data.result as { keys: Array<{ key_id: string; is_primary: boolean; label: string }> }).keys;
      expect(keysAfterAdd.length).toBe(2);
      const backupKey = keysAfterAdd.find((k) => k.label === "Backup Key")!;
      expect(backupKey.is_primary).toBe(false);

      const promoteRes = await postCmd("deepseek_api.configure", {
        request_key: "rk_ds_promote",
        set_primary_key_id: backupKey.key_id,
      });
      expect(promoteRes.status).toBe(200);
      expect((promoteRes.data.result as { active_key_masked: string }).active_key_masked).toContain("9999");

      // Disabling airalogy.deepseek-api removes it from ai_gateway.list without affecting other plugins
      const disRes = await app.request("/api/plugins/airalogy.deepseek-api/disable", { method: "POST" });
      expect(disRes.status).toBe(200);
      const gwDisabled = await postCmd("ai_gateway.list", { project_id: projectId });
      const backendIdsDisabled = (
        gwDisabled.data.result as { backends: Array<{ backend_id: string }> }
      ).backends.map((b) => b.backend_id);
      expect(backendIdsDisabled).not.toContain("deepseek");
      expect(backendIdsDisabled).toContain("direct");

      // Re-enabling immediately restores DeepSeek in AI Gateway
      const enRes = await app.request("/api/plugins/airalogy.deepseek-api/enable", { method: "POST" });
      expect(enRes.status).toBe(200);
      const gwRestored = await postCmd("ai_gateway.list", { project_id: projectId });
      const backendIdsRestored = (
        gwRestored.data.result as { backends: Array<{ backend_id: string }> }
      ).backends.map((b) => b.backend_id);
      expect(backendIdsRestored).toContain("deepseek");
    } finally {
      await handle.runtime.shutdown();
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      clearProviderDetectionCache();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
