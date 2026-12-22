import { seedLab, adminPassword } from "./labFixture.js";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/index.js";

function writeExecutableScript(dir: string, filename: string, body: string): string {
  const filePath = join(dir, filename);
  writeFileSync(filePath, `#!/usr/bin/env node\n${body}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(filePath, 0o755);
  return filePath;
}

describe("External AI Agent Runtime Plugin (`airalogy.agents`) End-to-End", () => {
  it(
    "executes DeepSeek Harness (dsh), Claude Code, and Codex drivers in scrubbed workspaces with project secrets, stages protocol artifacts for remote-job assigners, blocks secret leaks, and works even when airalogy.llm is disabled",
    async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-agents-e2e-"));
      const binDir = join(tmpDir, "bins");
      const captureFile = join(tmpDir, "captured-invocations.jsonl");
      const { mkdirSync } = await import("node:fs");
      mkdirSync(binDir, { recursive: true });

      const stubHelper = `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log(DRIVER_VERSION);
  process.exit(0);
}
const envDump = {
  AIRALOGY_SECRET_KEY: process.env.AIRALOGY_SECRET_KEY || null,
  AIRALOGY_MAGPIE_ADMIN_KEY: process.env.AIRALOGY_MAGPIE_ADMIN_KEY || null,
  AIRALOGY_NEW_API_ACCESS_TOKEN: process.env.AIRALOGY_NEW_API_ACCESS_TOKEN || null,
  AIRALOGY_AGENT_API_KEY: process.env.AIRALOGY_AGENT_API_KEY || null,
  ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL || null,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || null,
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL || null,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY || null,
};
let patchContents = null;
const patchIdx = args.indexOf("--patch");
if (patchIdx >= 0 && args[patchIdx + 1] && fs.existsSync(args[patchIdx + 1])) {
  patchContents = fs.readFileSync(args[patchIdx + 1], "utf8");
}
const hasRecordJson = fs.existsSync(path.join(process.cwd(), "inputs", "record_data.json"));
fs.appendFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
  driver: DRIVER_NAME,
  args,
  cwd: process.cwd(),
  hasRecordJson,
  env: envDump,
  patchContents,
}) + "\\n");
`;

      const dshStub = writeExecutableScript(
        binDir,
        "dsh",
        `const DRIVER_NAME = "dsh"; const DRIVER_VERSION = "0.2.2-test";\n${stubHelper}
console.log("# DSH Analysis\\n\\nVerified staged record_data.json=" + hasRecordJson);
`,
      );

      const claudeStub = writeExecutableScript(
        binDir,
        "claude",
        `const DRIVER_NAME = "claude"; const DRIVER_VERSION = "2.1.0-test";\n${stubHelper}
console.log(JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: false,
  num_turns: 2,
  session_id: "sess_claude_test_1",
  total_cost_usd: 0.0123,
  usage: { input_tokens: 400, output_tokens: 120 },
  result: "# Claude Code Synthesis\\n\\nAutonomous analysis completed (record_data=" + hasRecordJson + ")."
}));
`,
      );

      const codexStub = writeExecutableScript(
        binDir,
        "codex",
        `const DRIVER_NAME = "codex"; const DRIVER_VERSION = "0.42.0-test";\n${stubHelper}
const outIdx = args.indexOf("-o");
if (outIdx >= 0 && args[outIdx + 1]) {
  fs.writeFileSync(args[outIdx + 1], "# Codex Exec Result\\n\\nExecuted safely in read-only sandbox.");
}
console.error("session id: sess_codex_99\\ntokens used\\n1,234");
`,
      );

      const savedEnv = {
        AIRALOGY_DSH_BIN: process.env.AIRALOGY_DSH_BIN,
        AIRALOGY_CLAUDE_BIN: process.env.AIRALOGY_CLAUDE_BIN,
        AIRALOGY_CODEX_BIN: process.env.AIRALOGY_CODEX_BIN,
        AIRALOGY_DSH_WEB_URL: process.env.AIRALOGY_DSH_WEB_URL,
        AIRALOGY_SECRET_KEY: process.env.AIRALOGY_SECRET_KEY,
        AIRALOGY_MAGPIE_ADMIN_KEY: process.env.AIRALOGY_MAGPIE_ADMIN_KEY,
        AIRALOGY_NEW_API_ACCESS_TOKEN: process.env.AIRALOGY_NEW_API_ACCESS_TOKEN,
      };
      process.env.AIRALOGY_DSH_BIN = dshStub;
      process.env.AIRALOGY_CLAUDE_BIN = claudeStub;
      process.env.AIRALOGY_CODEX_BIN = codexStub;
      process.env.AIRALOGY_DSH_WEB_URL = "http://127.0.0.1:13080/?token=test-launch-token";
      process.env.AIRALOGY_SECRET_KEY = "canary-master-secret-must-never-leak";
      process.env.AIRALOGY_MAGPIE_ADMIN_KEY = "canary-magpie-admin-must-never-leak";
      process.env.AIRALOGY_NEW_API_ACCESS_TOKEN = "canary-newapi-pat-must-never-leak";

      const handle = createApp(
        {
          databaseUrl: `sqlite:///${join(tmpDir, "agents.db")}`,
          storageDir: join(tmpDir, "storage"),
          authRequired: true,
        },
        { autoDiscoverPlugins: true },
      );

      try {
        await handle.startup();
        await seedLab(handle);
        const { app, runtime } = handle;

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
          const data = (await res.json()) as Record<string, unknown>;
          return { status: res.status, data };
        };

        const pA = await callCmd("org.create_project", {
          request_key: "rk_ag_pa",
          slug: "ag_proj_a",
          name: "Agents Project A",
        });
        const projectA = String((pA.data.result as Record<string, unknown>).project_id);

        const pB = await callCmd("org.create_project", {
          request_key: "rk_ag_pb",
          slug: "ag_proj_b",
          name: "Agents Project B",
        });
        const projectB = String((pB.data.result as Record<string, unknown>).project_id);

        // Sync project gateway secrets (simulating Magpie / New API project binding)
        const projectKey = "sk-project-scoped-gateway-key-7777";
        for (const [k, v] of [
          ["LLM_BASE_URL", "http://127.0.0.1:13425/v1"],
          ["LLM_API_KEY", projectKey],
          ["LLM_MODEL", "upstream-relay/glm-5.3-flash"],
        ] as const) {
          const s = await callCmd("secrets.set", {
            request_key: `rk_sec_${k}`,
            project_id: projectA,
            secret_key: k,
            value: v,
          });
          expect(s.status).toBe(200);
        }

        // 0. Verify each agent is registered as its OWN independent plugin with a brand avatar and ZERO sidebar chat page
        const pluginsById = Object.fromEntries(
          runtime.host.listPlugins().map((p) => [String(p.id), p]),
        );
        for (const agentPluginId of [
          "airalogy.agent.deepseek-harness",
          "airalogy.agent.claude-code",
          "airalogy.agent.codex",
          "airalogy.agent.gemini-cli",
          "airalogy.agent.opencode",
        ]) {
          const summary = pluginsById[agentPluginId] as Record<string, unknown> | undefined;
          expect(summary, `${agentPluginId} must be registered`).toBeTruthy();
          expect(String(summary?.icon ?? "")).toMatch(/^data:image\/svg\+xml;base64,/);
          const contribs = summary?.contributions as { pages?: string[] } | undefined;
          expect(contribs?.pages ?? []).toEqual([]);
        }
        // Headless runtime itself also has an avatar and zero sidebar menu pages
        expect(String((pluginsById["airalogy.agents"] as Record<string, unknown>)?.icon ?? "")).toMatch(
          /^data:image\/svg\+xml;base64,/,
        );
        expect(
          ((pluginsById["airalogy.agents"] as Record<string, unknown>)?.contributions as {
            pages?: string[];
          })?.pages ?? [],
        ).toEqual([]);
        // Unified AI Gateway has its SVG avatar, while Magpie & New API carry official PNG brand avatars
        expect(String((pluginsById["airalogy.ai-gateway"] as Record<string, unknown>)?.icon ?? "")).toMatch(
          /^data:image\/svg\+xml;base64,/,
        );
        expect(String((pluginsById["airalogy.magpie"] as Record<string, unknown>)?.icon ?? "")).toMatch(
          /^data:image\/png;base64,/,
        );
        expect(String((pluginsById["airalogy.new-api"] as Record<string, unknown>)?.icon ?? "")).toMatch(
          /^data:image\/png;base64,/,
        );

        // 1. Overview dynamically discovers enabled agent provider plugins, versions, dsh web URL, and synced gateway binding
        const overviewRes = await callCmd("agents.list", { project_id: projectA, refresh: true });
        expect(overviewRes.status).toBe(200);
        const ov = overviewRes.data.result as {
          dsh_web_console: { available: boolean; console_url: string };
          gateway_binding: { configured: boolean; source: string; default_model: string };
          drivers: Array<{
            driver_id: string;
            plugin_id: string;
            job_type: string;
            installed: boolean;
            version: string | null;
          }>;
        };
        expect(ov.dsh_web_console.available).toBe(true);
        expect(ov.gateway_binding.configured).toBe(true);
        expect(ov.gateway_binding.source).toBe("project_secrets");
        expect(ov.gateway_binding.default_model).toBe("upstream-relay/glm-5.3-flash");
        const byId = Object.fromEntries(ov.drivers.map((d) => [d.driver_id, d]));
        expect(byId["deepseek-harness"]?.plugin_id).toBe("airalogy.agent.deepseek-harness");
        expect(byId["deepseek-harness"]?.job_type).toBe("airalogy.agent.deepseek-harness/run");
        expect(byId["deepseek-harness"]?.installed).toBe(true);
        expect(byId["deepseek-harness"]?.version).toBe("0.2.2-test");
        expect(byId["claude-code"]?.plugin_id).toBe("airalogy.agent.claude-code");
        expect(byId["claude-code"]?.installed).toBe(true);
        expect(byId["codex"]?.plugin_id).toBe("airalogy.agent.codex");
        expect(byId["codex"]?.installed).toBe(true);

        // 2. Run DeepSeek Harness (`dsh`), Claude Code (`claude`), and Codex (`codex`) tasks!
        const dshArgs = {
          request_key: "rk_run_dsh",
          project_id: projectA,
          driver_id: "deepseek-harness",
          prompt: "Analyze batch yield trends",
          permission_mode: "read-only",
        };
        const failure = vi.spyOn(runtime.opStore, "saveOperation").mockRejectedValueOnce(new Error("journal unavailable"));
        try {
          expect((await callCmd("agents.run_task", dshArgs)).status).toBe(500);
          expect(failure).toHaveBeenCalledOnce();
        } finally {
          failure.mockRestore();
        }
        expect(await runtime.db.queryAll(`SELECT * FROM "plugin_agents__agent_runs"`)).toEqual([]);
        expect(existsSync(captureFile)).toBe(false);
        const dshRun = await callCmd("agents.run_task", dshArgs);
        expect(dshRun.status, JSON.stringify(dshRun.data)).toBe(200);
        const dshOut = dshRun.data.result as Record<string, unknown>;
        expect(dshOut.status).toBe("succeeded");
        expect(String(dshOut.output_markdown)).toContain("# DSH Analysis");
        expect((await callCmd("agents.run_task", dshArgs)).data)
          .toMatchObject({ idempotent_replay: true, result: dshOut });

        const claudeRun = await callCmd("agents.run_task", {
          request_key: "rk_run_claude",
          project_id: projectA,
          driver_id: "claude-code",
          prompt: "Summarize kinetics",
          permission_mode: "read-only",
        });
        expect(claudeRun.status).toBe(200);
        const claudeOut = claudeRun.data.result as Record<string, unknown>;
        expect(claudeOut.status).toBe("succeeded");
        expect(claudeOut.session_id).toBe("sess_claude_test_1");
        expect(claudeOut.cost_usd).toBe(0.0123);
        expect(String(claudeOut.output_markdown)).toContain("# Claude Code Synthesis");

        const codexRun = await callCmd("agents.run_task", {
          request_key: "rk_run_codex",
          project_id: projectA,
          driver_id: "codex",
          prompt: "Audit protocol formulas",
          permission_mode: "read-only",
        });
        expect(codexRun.status).toBe(200);
        const codexOut = codexRun.data.result as Record<string, unknown>;
        expect(codexOut.status).toBe("succeeded");
        expect(codexOut.session_id).toBe("sess_codex_99");
        expect((codexOut.usage as Record<string, unknown>).total_tokens).toBe(1234);
        expect(String(codexOut.output_markdown)).toContain("# Codex Exec Result");

        // 3. Fail-closed cross-project isolation on agents.get_run
        const crossGet = await callCmd("agents.get_run", {
          project_id: projectB,
          run_id: dshOut.run_id,
        });
        expect(crossGet.status).toBe(403);

        // 3b. Disabling an individual agent plugin (`airalogy.agent.codex`) immediately removes it from routing & fails closed
        const disableCodex = await app.request("/api/plugins/airalogy.agent.codex/disable", {
          method: "POST",
          headers: { Cookie: adminCookie },
        });
        expect(disableCodex.status).toBe(200);
        const blockedCodexRun = await callCmd("agents.run_task", {
          request_key: "rk_run_codex_disabled",
          project_id: projectA,
          driver_id: "codex",
          prompt: "Should be rejected when plugin is disabled",
        });
        expect(blockedCodexRun.status).toBe(422);
        // Re-enable Codex cleanly
        const enableCodex = await app.request("/api/plugins/airalogy.agent.codex/enable", {
          method: "POST",
          headers: { Cookie: adminCookie },
        });
        expect(enableCodex.status).toBe(200);

        // 4. Protocol remote-job (`airalogy.agent.deepseek-harness/run`) replaces weak airalogy.llm & stages record_data.json!
        // First disable `airalogy.llm` to prove independent agent plugins work 100% independently!
        const disableLlm = await app.request("/api/plugins/airalogy.llm/disable", {
          method: "POST",
          headers: { Cookie: adminCookie },
        });
        expect(disableLlm.status).toBe(200);
        expect(runtime.host.isEnabled("airalogy.llm")).toBe(false);

        const pubRes = await callCmd("protocols.publish", {
          request_key: "rk_pub_agent_proto",
          project_id: projectA,
          files: {
            "protocol.aimd": "# Autonomous Agent Protocol\n\nBatch: {{var|batch}}\n\nReport: {{var|report}}",
            "protocol.toml": [
              "[protocol]",
              'id = "demo.agent-assigner"',
              'version = "1.0.0"',
              'title = "Autonomous Agent Protocol"',
              "",
              "[vars.batch]",
              'type = "airalogy.core/string"',
              "",
              "[vars.report]",
              'type = "airalogy.core/string"',
              "",
              "[[assigners]]",
              'id = "agent_analyze"',
              'scope = "record"',
              'trigger_mode = "manual"',
              'runtime = "remote-job"',
              'queue = "agent-runs"',
              'job_type = "airalogy.agent.deepseek-harness/run"',
              "timeout_ms = 30000",
              'inputs = ["batch"]',
              'outputs = ["report"]',
            ].join("\n"),
          },
        });
        expect(pubRes.status, JSON.stringify(pubRes.data)).toBe(200);

        const jobSub = await callCmd("jobs.submit", {
          request_key: "rk_submit_agent_job",
          project_id: projectA,
          protocol_id: "demo.agent-assigner",
          assigner_id: "agent_analyze",
          data: { batch: "AGENT_BATCH_01" },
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
        expect(String((jobState?.outputs as Record<string, unknown>)?.report)).toContain(
          "Verified staged record_data.json=true",
        );

        // 5. Verify scrubbed environment & zero secret leakage across ALL invocations!
        expect(existsSync(captureFile)).toBe(true);
        const records = readFileSync(captureFile, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as Record<string, unknown>);
        expect(records.length).toBe(4);
        for (const rec of records) {
          const env = rec.env as Record<string, string | null>;
          expect(env.AIRALOGY_SECRET_KEY).toBeNull();
          expect(env.AIRALOGY_MAGPIE_ADMIN_KEY).toBeNull();
          expect(env.AIRALOGY_NEW_API_ACCESS_TOKEN).toBeNull();
        }
        const dshRec = records.find((r) => r.driver === "dsh")!;
        expect((dshRec.env as Record<string, string>).AIRALOGY_AGENT_API_KEY).toBe(projectKey);
        expect(String(dshRec.patchContents)).toContain("http://127.0.0.1:13425/v1");
        expect(String(dshRec.patchContents)).not.toContain(projectKey); // zero plaintext key in YAML file!

        const claudeRec = records.find((r) => r.driver === "claude")!;
        expect((claudeRec.env as Record<string, string>).ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:13425");
        expect((claudeRec.env as Record<string, string>).ANTHROPIC_API_KEY).toBe(projectKey);

        const codexRec = records.find((r) => r.driver === "codex")!;
        expect((codexRec.env as Record<string, string>).OPENAI_API_KEY).toBe(projectKey);

        // Zero plaintext key persisted in plugin_agents DB
        const dbRuns = await runtime.db.queryAll(`SELECT * FROM "plugin_agents__agent_runs"`);
        expect(JSON.stringify(dbRuns)).not.toContain(projectKey);
      } finally {
        for (const [k, v] of Object.entries(savedEnv)) {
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
    "drives multi-turn Co-Pilot threads on default DeepSeek Harness (dsh) with live Loopback MCP stage_target streaming, mid-thread driver swap to Claude Code, and active run cancellation",
    async () => {
      const { createServer } = await import("node:net");
      const { mkdirSync } = await import("node:fs");
      const { startServer } = await import("../src/index.js");

      const freePort = await new Promise<number>((resolvePort, rejectPort) => {
        const probe = createServer();
        probe.listen(0, "127.0.0.1", () => {
          const addr = probe.address();
          const p = typeof addr === "object" && addr ? addr.port : 0;
          probe.close(() => resolvePort(p));
        });
        probe.on("error", rejectPort);
      });

      const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-copilot-e2e-"));
      const binDir = join(tmpDir, "bins");
      const historyCapturePath = join(tmpDir, "claude-history.txt");
      mkdirSync(binDir, { recursive: true });

      // Real subprocess stub for `dsh` that calls live `/api/mcp` mid-flight using its ephemeral loopback token!
      const dshCopilotStub = writeExecutableScript(
        binDir,
        "dsh",
        `const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("0.3.0-copilot");
  process.exit(0);
}
const promptArg = args[args.length - 1] || "";
if (promptArg.includes("SLOW_TASK_FOR_CANCEL")) {
  setTimeout(() => { console.log("should not finish"); process.exit(0); }, 10000);
  return;
}
const patchIdx = args.indexOf("--patch");
const patchText = patchIdx >= 0 ? fs.readFileSync(args[patchIdx + 1], "utf8") : "";
const urlMatch = /url:\\s*"([^"]+)"/.exec(patchText);
const mcpUrl = urlMatch ? urlMatch[1] : "";
const mcpToken = process.env.AIRALOGY_MCP_TOKEN || "";
const projMatch = /project_id="([^"]+)"/.exec(promptArg);
const projectId = projMatch ? projMatch[1] : "";

async function callMcp(id, name, toolArgs) {
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + mcpToken,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: toolArgs },
    }),
  });
  return res.json();
}

(async () => {
  await callMcp(1, "protocols__get", { project_id: projectId, protocol_id: "demo.copilot-pcr" });
  // Pause briefly while running so polling clients observe live mid-flight stage_target!
  await new Promise((r) => setTimeout(r, 220));
  await callMcp(2, "ui__send_cue", {
    project_id: projectId,
    kind: "highlight",
    target_ref: "@w1",
    message: "Verify annealing temperature field",
  });
  await callMcp(3, "protocols__publish", {
    request_key: "rk_dsh_propose_v2",
    project_id: projectId,
    files: {
      "protocol.aimd": "# Co-Pilot Proposed PCR v2\\n\\nTemp: {{var|anneal_temp}}\\n",
      "protocol.toml": "[protocol]\\nid = \\"demo.copilot-pcr\\"\\nversion = \\"2.0.0\\"\\ntitle = \\"Co-Pilot Proposed PCR v2\\"\\n\\n[vars.anneal_temp]\\ntype = \\"airalogy.core/number\\"\\n",
    },
  });
  console.log("# DSH Co-Pilot Turn 1\\n\\nInspected **demo.copilot-pcr** and proposed v2.0.0 in Approval Inbox.");
})();
`,
      );

      // Subprocess stub for `claude` that verifies `inputs/CONVERSATION_HISTORY.md` staged from Turn 1!
      const claudeCopilotStub = writeExecutableScript(
        binDir,
        "claude",
        `const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("2.1.0-copilot");
  process.exit(0);
}
const mcpIdx = args.indexOf("--mcp-config");
if (mcpIdx >= 0 && args[mcpIdx + 2] !== "--") {
  console.error("Invalid MCP configuration: positional prompt must follow -- after --mcp-config");
  process.exit(1);
}
const histFile = path.join(process.cwd(), "inputs", "CONVERSATION_HISTORY.md");
if (fs.existsSync(histFile)) {
  fs.writeFileSync(${JSON.stringify(historyCapturePath)}, fs.readFileSync(histFile, "utf8"), "utf8");
}
console.log(JSON.stringify({
  type: "result",
  is_error: false,
  session_id: "sess_claude_turn2",
  result: "# Claude Code Turn 2\\n\\nContinued seamlessly from DSH Turn 1 history."
}));
`,
      );

      const savedEnv = {
        AIRALOGY_DSH_BIN: process.env.AIRALOGY_DSH_BIN,
        AIRALOGY_CLAUDE_BIN: process.env.AIRALOGY_CLAUDE_BIN,
        AIRALOGY_LLM_BASE_URL: process.env.AIRALOGY_LLM_BASE_URL,
        AIRALOGY_LLM_API_KEY: process.env.AIRALOGY_LLM_API_KEY,
        AIRALOGY_LLM_MODEL: process.env.AIRALOGY_LLM_MODEL,
      };
      process.env.AIRALOGY_DSH_BIN = dshCopilotStub;
      process.env.AIRALOGY_CLAUDE_BIN = claudeCopilotStub;
      process.env.AIRALOGY_LLM_BASE_URL = "http://127.0.0.1:13425/v1";
      process.env.AIRALOGY_LLM_API_KEY = "sk-test-copilot-gateway-key";
      process.env.AIRALOGY_LLM_MODEL = "deepseek-chat";

      const { clearProviderDetectionCache } = await import("../../../../kernel/plugins/agent-runtime/src/server.js");
      clearProviderDetectionCache();

      const options = {
          host: "127.0.0.1",
          port: freePort,
          databaseUrl: `sqlite:///${join(tmpDir, "copilot.db")}`,
          storageDir: join(tmpDir, "storage"),
          webDistDir: null,
      };
      // Seed the isolated host lab that owns the test provider configuration.
      const seed = createApp(options);
      await seed.startup();
      try { await seedLab(seed); } finally { await seed.shutdown(); }
      const srv = await startServer(options, { autoDiscoverPlugins: true });
      const login = await fetch(`${srv.url}/api/auth/login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@demo.lab", password: adminPassword }),
      });
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

      const postCmd = async (opId: string, body: Record<string, unknown>) => {
        const res = await fetch(`${srv.url}/api/commands/${opId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify(body),
        });
        return { status: res.status, data: (await res.json()) as Record<string, unknown> };
      };

      try {
        const projRes = await postCmd("org.create_project", {
          request_key: "rk_copilot_proj",
          slug: "copilot-lab",
          name: "Co-Pilot Lab",
        });
        expect(projRes.status).toBe(200);
        const projectId = String((projRes.data.result as Record<string, unknown>).project_id);

        const pubRes = await postCmd("protocols.publish", {
          request_key: "rk_seed_pcr",
          project_id: projectId,
          files: {
            "protocol.aimd": "# Seed PCR\n\nTemp: {{var|anneal_temp}}\n",
            "protocol.toml":
              '[protocol]\nid = "demo.copilot-pcr"\nversion = "1.0.0"\ntitle = "Seed PCR"\n\n[vars.anneal_temp]\ntype = "airalogy.core/number"\n',
          },
        });
        expect(pubRes.status).toBe(200);

        // 1. Turn 1: omit driver_id -> defaults to `deepseek-harness` (`dsh`) and returns immediately (`running`)
        const send1 = await postCmd("agents.send_message", {
          request_key: "rk_chat_turn_1",
          project_id: projectId,
          permission_mode: "workspace-write",
          prompt: "Inspect demo.copilot-pcr, highlight annealing temp, and propose v2.0.0",
          page_context: { view_id: "project_overview" },
        });
        expect(send1.status, JSON.stringify(send1.data)).toBe(200);
        const turn1Init = send1.data.result as Record<string, unknown>;
        expect(turn1Init.driver_id).toBe("deepseek-harness");
        expect(turn1Init.status).toBe("running");
        const threadId = String(turn1Init.thread_id);

        // Poll mid-flight and until completion
        let sawMidFlightStageTarget = false;
        let finalMessages: Array<Record<string, unknown>> = [];
        for (let i = 0; i < 50; i += 1) {
          const thrPoll = await postCmd("agents.get_thread", {
            project_id: projectId,
            thread_id: threadId,
          });
          expect(thrPoll.status).toBe(200);
          const thrResult = thrPoll.data.result as {
            active_run_id: string | null;
            latest_stage_target: { view_id?: string } | null;
            messages: Array<Record<string, unknown>>;
          };
          if (thrResult.active_run_id && thrResult.latest_stage_target?.view_id === "project_protocols") {
            sawMidFlightStageTarget = true;
          }
          finalMessages = thrResult.messages;
          if (!thrResult.active_run_id) break;
          await new Promise((r) => setTimeout(r, 45));
        }

        expect(sawMidFlightStageTarget).toBe(true);
        expect(finalMessages.length).toBe(2);
        const asst1 = finalMessages[1]!;
        expect(asst1.status).toBe("succeeded");
        expect(String(asst1.content_markdown)).toContain("# DSH Co-Pilot Turn 1");
        const acts1 = asst1.activities as Array<{
          operation_id: string;
          status: string;
          approval_operation_id?: string | null;
          approval_preview?: {
            headline: string;
            irreversible_note?: string | null;
            rows: Array<{ resource: string; action: string; count: number; examples: string }>;
          } | null;
          stage_target?: { view_id: string; protocol_id?: string; cue?: { kind: string } } | null;
        }>;
        expect(acts1.length).toBe(3);
        expect(acts1[0]?.operation_id).toBe("protocols.get");
        expect(acts1[0]?.stage_target?.view_id).toBe("project_protocols");
        expect(acts1[0]?.stage_target?.protocol_id).toBe("demo.copilot-pcr");
        expect(acts1[1]?.operation_id).toBe("ui.send_cue");
        expect(acts1[1]?.stage_target?.cue?.kind).toBe("highlight");
        expect(acts1[2]?.operation_id).toBe("protocols.publish");
        expect(acts1[2]?.status).toBe("pending_approval");
        expect(acts1[2]?.approval_operation_id).toBeTruthy();
        expect(acts1[2]?.approval_preview?.rows.length).toBeGreaterThanOrEqual(2);
        expect(acts1[2]?.approval_preview?.irreversible_note).toContain("immutable IR digest");
        expect(acts1[2]?.stage_target?.view_id).toBe("approvals");

        // 2. Turn 2: hot-swap replaceable agent base to `claude-code` in the same thread!
        const send2 = await postCmd("agents.send_message", {
          request_key: "rk_chat_turn_2",
          project_id: projectId,
          thread_id: threadId,
          driver_id: "claude-code",
          prompt: "Summarize what DSH proposed in the previous turn",
          wait_for_completion: true,
        });
        expect(send2.status, JSON.stringify(send2.data)).toBe(200);
        const turn2Done = send2.data.result as Record<string, unknown>;
        expect(turn2Done.driver_id).toBe("claude-code");
        expect(turn2Done.status).toBe("succeeded");
        expect(String(turn2Done.output_markdown)).toContain("# Claude Code Turn 2");

        expect(existsSync(historyCapturePath)).toBe(true);
        const stagedHistory = readFileSync(historyCapturePath, "utf8");
        expect(stagedHistory).toContain("Inspect demo.copilot-pcr");
        expect(stagedHistory).toContain("# DSH Co-Pilot Turn 1");

        // 3. Test live cancellation via `agents.cancel_run`
        const sendSlow = await postCmd("agents.send_message", {
          request_key: "rk_chat_slow_cancel",
          project_id: projectId,
          thread_id: threadId,
          driver_id: "deepseek-harness",
          prompt: "SLOW_TASK_FOR_CANCEL",
        });
        expect(sendSlow.status).toBe(200);
        const slowRunId = String((sendSlow.data.result as Record<string, unknown>).run_id);

        const cancelRes = await postCmd("agents.cancel_run", {
          request_key: "rk_cancel_slow",
          project_id: projectId,
          run_id: slowRunId,
        });
        expect(cancelRes.status).toBe(200);
        expect((cancelRes.data.result as Record<string, unknown>).cancelled).toBe(true);

        let cancelledRun: Record<string, unknown> | null = null;
        for (let i = 0; i < 40; i += 1) {
          const pollRun = await postCmd("agents.get_run", {
            project_id: projectId,
            run_id: slowRunId,
          });
          cancelledRun = pollRun.data.result as Record<string, unknown>;
          if (cancelledRun.status !== "running") break;
          await new Promise((r) => setTimeout(r, 80));
        }
        expect(cancelledRun?.status).toBe("cancelled");
      } finally {
        clearProviderDetectionCache();
        for (const [k, v] of Object.entries(savedEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        await srv.stop();
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it(
    "stages attached benchtop artifacts & explicit agent skills into sandbox, rejects dangling artifacts fail-closed, and enables read-only cross-project warehouse queries while keeping writes jailed",
    async () => {
      const { createServer } = await import("node:net");
      const { startServer } = await import("../src/index.js");
      const freePort = await new Promise<number>((resolvePort, rejectPort) => {
        const probe = createServer();
        probe.listen(0, "127.0.0.1", () => {
          const addr = probe.address();
          const p = typeof addr === "object" && addr ? addr.port : 0;
          probe.close(() => resolvePort(p));
        });
        probe.on("error", rejectPort);
      });

      const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-decision-support-"));
      const capturePath = join(tmpDir, "sandbox-capture.json");

      const stubBin = writeExecutableScript(
        tmpDir,
        "dsh-ds-stub",
        `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("dsh-ds-stub 1.0.0");
  process.exit(0);
}
const promptText = args[args.length - 1] || "";
const patchIdx = args.indexOf("--patch");
const patchText = patchIdx >= 0 ? fs.readFileSync(args[patchIdx + 1], "utf8") : "";
const urlMatch = /url:\\s*"([^"]+)"/.exec(patchText);
const mcpUrl = urlMatch ? urlMatch[1] : "";
const mcpToken = process.env.AIRALOGY_MCP_TOKEN || "";
const manifestPath = path.join(process.cwd(), "inputs", "artifacts", "MANIFEST.json");
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : null;
const firstEntry = manifest && Array.isArray(manifest.artifacts) ? manifest.artifacts[0] : null;
const artPath = firstEntry ? path.join(process.cwd(), "inputs", "artifacts", firstEntry.staged_filename) : null;
const artContent = artPath && fs.existsSync(artPath) ? fs.readFileSync(artPath, "utf8") : null;

async function run() {
  let warehouseRes = null;
  let crossWriteStatus = null;
  if (mcpUrl && mcpToken) {
    const whResp = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + mcpToken },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "org__query_records_warehouse", arguments: { protocol_id: "qc.assay" } },
      }),
    });
    warehouseRes = await whResp.json();

    const targetOtherProj = (promptText.match(/OTHER_PROJ=(proj_[a-z0-9]+)/) || [])[1];
    if (targetOtherProj) {
      const cwResp = await fetch(mcpUrl.replace(/\\/api\\/mcp.*/, "/api/commands/protocols.publish"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + mcpToken },
        body: JSON.stringify({
          request_key: "rk_illegal_cross_write",
          project_id: targetOtherProj,
          files: { "protocol.aimd": "# x", "protocol.toml": "[protocol]\\nid=\\"x\\"\\nversion=\\"1.0.0\\"\\ntitle=\\"x\\"\\n" },
        }),
      });
      crossWriteStatus = cwResp.status;
    }
  }
  fs.writeFileSync(
    ${JSON.stringify(capturePath)},
    JSON.stringify({ promptText, artContent, manifest, warehouseRes, crossWriteStatus }),
    "utf8",
  );
  console.log("# Decision Support Complete\\n\\nParsed staged file and queried cross-study warehouse.");
}
run().catch((err) => { console.error(err); process.exit(1); });
`,
      );

      const savedEnv = {
        AIRALOGY_DSH_BIN: process.env.AIRALOGY_DSH_BIN,
        AIRALOGY_LLM_BASE_URL: process.env.AIRALOGY_LLM_BASE_URL,
        AIRALOGY_LLM_API_KEY: process.env.AIRALOGY_LLM_API_KEY,
        AIRALOGY_LLM_MODEL: process.env.AIRALOGY_LLM_MODEL,
      };
      process.env.AIRALOGY_DSH_BIN = stubBin;
      process.env.AIRALOGY_LLM_BASE_URL = "http://127.0.0.1:13425/v1";
      process.env.AIRALOGY_LLM_API_KEY = "sk-test-ds-key";
      process.env.AIRALOGY_LLM_MODEL = "deepseek-chat";

      const { clearProviderDetectionCache } = await import("../../../../kernel/plugins/agent-runtime/src/server.js");
      clearProviderDetectionCache();

      const options = {
          host: "127.0.0.1",
          port: freePort,
          databaseUrl: `sqlite:///${join(tmpDir, "ds.db")}`,
          storageDir: join(tmpDir, "storage"),
          webDistDir: null,
      };
      // Seed the isolated host lab that owns the test provider configuration.
      const seed = createApp(options);
      await seed.startup();
      try { await seedLab(seed); } finally { await seed.shutdown(); }
      const srv = await startServer(options, { autoDiscoverPlugins: true });
      const login = await fetch(`${srv.url}/api/auth/login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@demo.lab", password: adminPassword }),
      });
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

      const postCmd = async (opId: string, body: Record<string, unknown>) => {
        const res = await fetch(`${srv.url}/api/commands/${opId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify(body),
        });
        return { status: res.status, data: (await res.json()) as Record<string, unknown> };
      };

      try {
        // 1. Verify official skills exist in /api/container/context
        const ctxResp = await fetch(`${srv.url}/api/container/context`, { headers: { Cookie: cookie } });
        expect(ctxResp.status).toBe(200);
        const ctxData = (await ctxResp.json()) as {
          skills: Array<{ id: string; plugin_id: string }>;
        };
        expect(ctxData.skills.some((s) => s.plugin_id === "airalogy.core" && s.id === "data-ingestion")).toBe(true);
        expect(ctxData.skills.some((s) => s.plugin_id === "airalogy.analysis" && s.id === "decision-support")).toBe(true);

        // 2. Seed two studies (projects) with committed records in the same organization
        const p1Res = await postCmd("org.create_project", {
          request_key: "rk_ds_p1",
          slug: "study-2025",
          name: "Study 2025",
        });
        const p2Res = await postCmd("org.create_project", {
          request_key: "rk_ds_p2",
          slug: "study-2026",
          name: "Study 2026",
        });
        const proj1 = String((p1Res.data.result as Record<string, unknown>).project_id);
        const proj2 = String((p2Res.data.result as Record<string, unknown>).project_id);

        const protoFiles = {
          "protocol.aimd": "# QC Assay\n\nYield: {{var|yield_pct: decimal}}\n",
          "protocol.toml":
            '[protocol]\nid = "qc.assay"\nversion = "1.0.0"\ntitle = "QC Assay"\n',
        };
        expect((await postCmd("protocols.publish", { request_key: "rk_pub_1", project_id: proj1, files: protoFiles })).status).toBe(200);
        expect((await postCmd("protocols.publish", { request_key: "rk_pub_2", project_id: proj2, files: protoFiles })).status).toBe(200);

        const rec1 = await postCmd("records.import_batch", {
          request_key: "rk_rec_1",
          project_id: proj1,
          protocol_id: "qc.assay",
          format: "csv",
          lifecycle_state: "committed",
          payload: "yield_pct\n91.5\n",
        });
        expect(rec1.status, JSON.stringify(rec1.data)).toBe(200);
        const rec2 = await postCmd("records.import_batch", {
          request_key: "rk_rec_2",
          project_id: proj2,
          protocol_id: "qc.assay",
          format: "csv",
          lifecycle_state: "committed",
          payload: "yield_pct\n95.5\n",
        });
        expect(rec2.status, JSON.stringify(rec2.data)).toBe(200);

        // 3. Direct warehouse query aggregates both projects + computes numeric summary
        const wh = await postCmd("org.query_records_warehouse", { protocol_id: "qc.assay" });
        expect(wh.status, JSON.stringify(wh.data)).toBe(200);
        const whResult = wh.data.result as {
          total_matched: number;
          projects_covered: Array<{ slug: string }>;
          field_summaries: Record<string, { count: number; min: number; max: number; mean: number }>;
        };
        expect(whResult.total_matched).toBe(2);
        expect(whResult.projects_covered.map((p) => p.slug).sort()).toEqual(["study-2025", "study-2026"]);
        expect(whResult.field_summaries.yield_pct).toMatchObject({
          count: 2,
          min: 91.5,
          max: 95.5,
          mean: 93.5,
        });

        // 4. Dangling artifact_id is rejected fail-closed (422)
        const badArt = await postCmd("agents.send_message", {
          request_key: "rk_bad_art",
          project_id: proj1,
          prompt: "Inspect missing file",
          artifact_ids: ["art_01000000000000000000000000"],
        });
        expect(badArt.status).toBe(422);

        // 5. Upload real benchtop CSV and dispatch agents.send_message with artifact_ids + skill_id
        const form = new FormData();
        form.append("file", new Blob(["well,yield_pct\nA1,92.4\n"], { type: "text/csv" }), "plate_qc.csv");
        form.append("org_id", "org_demo_lab");
        form.append("project_id", proj1);
        const upResp = await fetch(`${srv.url}/api/artifacts`, { method: "POST", headers: { Cookie: cookie }, body: form });
        expect(upResp.status).toBe(201);
        const uploaded = (await upResp.json()) as { artifact_id: string };

        const msgRes = await postCmd("agents.send_message", {
          request_key: "rk_ds_msg",
          project_id: proj1,
          driver_id: "deepseek-harness",
          permission_mode: "workspace-write",
          prompt: `Analyze plate_qc.csv and trends OTHER_PROJ=${proj2}`,
          artifact_ids: [uploaded.artifact_id],
          skill_id: "airalogy.core/data-ingestion",
          wait_for_completion: true,
        });
        expect(msgRes.status, JSON.stringify(msgRes.data)).toBe(200);
        expect(existsSync(capturePath)).toBe(true);

        const cap = JSON.parse(readFileSync(capturePath, "utf8")) as {
          promptText: string;
          artContent: string | null;
          manifest: { artifacts?: Array<{ staged_filename?: string; artifact_id?: string; original_filename?: string }> } | null;
          warehouseRes: { result?: { structuredContent?: { result?: { total_matched?: number } } } };
          crossWriteStatus: number | null;
        };
        // Staged file exists with exact bytes via anti-collision filename and MANIFEST.json
        expect(cap.manifest?.artifacts?.[0]?.artifact_id).toBe(uploaded.artifact_id);
        expect(cap.manifest?.artifacts?.[0]?.original_filename).toBe("plate_qc.csv");
        expect(cap.manifest?.artifacts?.[0]?.staged_filename?.endsWith("__plate_qc.csv")).toBe(true);
        expect(cap.artContent).toBe("well,yield_pct\nA1,92.4\n");
        // Official skill guidance injected into agent prompt
        expect(cap.promptText).toContain("Benchtop Data Ingestion & Structuring");
        // Ephemeral loopback token CAN read cross-project warehouse
        expect(cap.warehouseRes?.result?.structuredContent?.result?.total_matched).toBe(2);
        // Ephemeral loopback token CANNOT write to another project (403 Fail-Closed!)
        expect(cap.crossWriteStatus).toBe(403);
      } finally {
        clearProviderDetectionCache();
        for (const [k, v] of Object.entries(savedEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        await srv.stop();
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
