import { seedLab, adminPassword } from "./labFixture.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it } from "vitest";
import {
  commandsManifest,
  definePlugin,
  objSchema,
  officialManifest,
  operationSpec,
  strSchema,
} from "@airalogy/plugin-sdk";
import { createApp } from "../src/index.js";

describe("@airalogy/server — Full-Stack TS Core, Next-Gen MCP Hub, Archives & Sandbox UI", () => {
  it("runs complete auth -> scoped token -> MCP (full + on-demand find_tools + QuickJS run_code) -> approval inbox -> .aira roundtrip -> CSP iframe sandbox", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-srv-test-"));

    // Register a miniature test domain plugin to exercise plugin SQL schema isolation & write_review approval inbox
    const testAnalysis = definePlugin({
      manifest: officialManifest({
        slug: "analysis",
        name: "Analysis",
        description: "Test analysis plugin",
        layer: "domain",
        postgresSchema: "plugin_analysis",
        hostCaps: ["storage:plugin:read", "storage:plugin:write", "events:publish"],
        domains: [{ domain_id: "plugin:airalogy.analysis", title: "Analysis", description: "Analysis" }],
        hasCommands: true,
      }),
      commandManifest: commandsManifest("airalogy.analysis", [
        operationSpec({
          id: "analysis.save_report",
          kind: "command",
          title: "Save Analysis Report",
          description: "Persist an analysis report linked to an immutable snapshot.",
          domain: "plugin:airalogy.analysis",
          riskLevel: "low",
          inputSchema: objSchema(
            {
              request_key: strSchema(128, 4),
              project_id: strSchema(128),
              title: strSchema(200),
              markdown: strSchema(20_000),
              dry_run: { type: "boolean" },
            },
            ["request_key", "project_id", "title", "markdown"],
          ),
        }),
        operationSpec({
          id: "analysis.list_reports",
          kind: "query",
          title: "List Analysis Reports",
          description: "List saved analysis reports in a project.",
          domain: "plugin:airalogy.analysis",
          inputSchema: objSchema({ project_id: strSchema(128) }, ["project_id"]),
        }),
      ]),
      handlers: {
        "analysis.save_report": async (ctx, args) => {
          const doc = {
            report_id: `rep_${Date.now()}`,
            project_id: args.project_id,
            title: args.title,
            markdown: args.markdown,
          };
          await ctx.host.storage.putDocument("reports", doc.report_id, doc, {
            orgId: ctx.orgId,
            projectId: ctx.projectId,
          });
          return doc;
        },
        "analysis.list_reports": async (ctx, args) => ({
          items: await ctx.host.storage.listDocuments("reports", {
            projectId: String(args.project_id),
          }),
        }),
      },
    });

    const handle = createApp(
      {
        databaseUrl: `sqlite:///${join(tmpDir, "test.db")}`,
        storageDir: join(tmpDir, "storage"),
        authRequired: true,
      },
      { plugins: [testAnalysis] },
    );

    try {
      await handle.startup();
      await seedLab(handle);
      const { app } = handle;

      // 1. Health check
      const healthRes = await app.request("/api/health");
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as Record<string, unknown>;
      expect(health.status).toBe("ok");
      expect(health.active_plugins).toBeUndefined();

      // 2. Login as seeded Lab Admin
      const loginRes = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@demo.lab", password: adminPassword }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

      const status = await app.request("/api/health", { headers: { Cookie: cookie } });
      const details = await status.json() as { active_plugins: string[] };
      expect(details.active_plugins).toEqual(expect.arrayContaining(["airalogy.core", "airalogy.analysis"]));

      // 3. Issue scoped Bearer token (write_direct on core, write_review on analysis)
      const tokRes = await app.request("/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "Agent Token",
          organization_id: "org_demo_lab",
          organization_access: "write_direct",
          project_scope: { mode: "all_in_org" },
          domain_grants: {
            org: "write_direct",
            protocols: "write_direct",
            records: "write_direct",
            "plugin:airalogy.analysis": "write_review",
          },
          direct_risk_ceiling: "medium",
          expires_in_days: 1,
        }),
      });
      expect(tokRes.status).toBe(201);
      const tokData = (await tokRes.json()) as { token_id: string; bearer_token: string };
      const mcpHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokData.bearer_token}`,
      };

      const mcpCall = async (
        method: string,
        params: Record<string, unknown> = {},
        query = "",
      ) => {
        const res = await app.request(`/api/mcp${query}`, {
          method: "POST",
          headers: mcpHeaders,
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        expect(res.status).toBe(200);
        return (await res.json()) as Record<string, unknown>;
      };

      // 4. MCP initialize + on-demand discovery + find_tools
      const init = await mcpCall("initialize");
      expect((init.result as Record<string, unknown>).protocolVersion).toBe("2025-03-26");

      const leanList = await mcpCall("tools/list", {}, "?mode=on-demand");
      const leanNames = ((leanList.result as { tools: Array<{ name: string }> }).tools).map(
        (t) => t.name,
      );
      expect(leanNames).toContain("find_tools");
      expect(leanNames).toContain("call_tool");
      expect(leanNames).toContain("run_code");
      expect(leanNames).not.toContain("analysis__save_report");

      const found = await mcpCall("tools/call", {
        name: "find_tools",
        arguments: { query: "analysis report" },
      });
      const foundSc = (found.result as { structuredContent: { matches: Array<{ name: string }> } })
        .structuredContent;
      expect(foundSc.matches.map((m) => m.name)).toContain("analysis__save_report");

      // 5. MCP QuickJS-WASM `run_code`: create project -> publish protocol -> import CSV -> create snapshot in ONE turn!
      const batch = await mcpCall("tools/call", {
        name: "run_code",
        arguments: {
          code: `
            const proj = await tools.org__create_project({
              request_key: "rk_proj_1",
              slug: "ts_native_lab",
              name: "TS Native Lab",
            });
            const projectId = proj.result.project_id;
            const aimd = "# PCR QC\\n- Sample: {{var|sample_id: str}}\\n- Conc: {{var|conc_ng_ul: decimal}}\\n- Pass: {{var|qc_pass: bool}}\\n";
            const toml = '[protocol]\\nid = "demo.pcr"\\nversion = "1.0.0"\\ntitle = "PCR QC"\\n\\n[[assigners]]\\nid = "eval_pass"\\nscope = "record"\\ntrigger_mode = "auto_readonly"\\noutputs = ["qc_pass"]\\nruntime = "expr-v1"\\nexpr = "conc_ng_ul >= 20"\\n';
            const pub = await tools.protocols__publish({
              request_key: "rk_pub_1",
              project_id: projectId,
              files: { "protocol.aimd": aimd, "protocol.toml": toml },
            });
            const imp = await tools.records__import_batch({
              request_key: "rk_imp_1",
              project_id: projectId,
              protocol_id: "demo.pcr",
              format: "csv",
              payload: "sample_id,conc_ng_ul\\nS1,42.5\\nS2,10.0\\n",
            });
            const snap = await tools.records__create_snapshot({
              request_key: "rk_snap_1",
              project_id: projectId,
              protocol_id: "demo.pcr",
            });
            // write_review command inside run_code still pauses in Approval Inbox!
            const pendingReport = await tools.analysis__save_report({
              request_key: "rk_rep_1",
              project_id: projectId,
              title: "Batch QC Report",
              markdown: "S1 PASS, S2 FAIL",
            });
            return {
              projectId,
              irDigest: pub.result.ir_digest,
              importedCount: imp.result.imported_count,
              s1Pass: imp.result.records[0].derived.qc_pass,
              s2Pass: imp.result.records[1].derived.qc_pass,
              snapshotId: snap.result.snapshot_id,
              pendingOpId: pendingReport.operation_id,
              pendingStatus: pendingReport.status,
            };
          `,
        },
      });
      const batchRes = (batch.result as { isError: boolean; structuredContent: { call_count: number; result: Record<string, unknown> } });
      expect(batchRes.isError).toBe(false);
      expect(batchRes.structuredContent.call_count).toBe(5);
      const out = batchRes.structuredContent.result;
      expect(out.importedCount).toBe(2);
      expect(out.s1Pass).toBe(true);
      expect(out.s2Pass).toBe(false);
      expect(out.pendingStatus).toBe("pending_approval");

      // 6. Lab Admin approves & executes bound ticket
      const approveRes = await app.request(
        `/api/approvals/${String(out.pendingOpId)}/approve-and-execute`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ note: "LGTM" }),
        },
      );
      expect(approveRes.status).toBe(200);

      // Verify report persisted via MCP
      const repList = await mcpCall("tools/call", {
        name: "analysis__list_reports",
        arguments: { project_id: out.projectId },
      });
      const repItems = (
        repList.result as { structuredContent: { result: { items: Array<{ title: string }> } } }
      ).structuredContent.result.items;
      expect(repItems).toHaveLength(1);
      expect(repItems[0]!.title).toBe("Batch QC Report");

      // 7. Export `.aira` portable archive and verify manifest + record count
      const airaRes = await app.request(
        `/api/projects/${String(out.projectId)}/protocols/demo.pcr/export.aira`,
        { headers: { Cookie: cookie } },
      );
      expect(airaRes.status).toBe(200);
      const zipFiles = unzipSync(new Uint8Array(await airaRes.arrayBuffer()));
      const manifest = JSON.parse(strFromU8(zipFiles["manifest.json"]!)) as Record<string, unknown>;
      expect(manifest.archive_version).toBe(2);
      expect(manifest.ir_digest).toBe(out.irDigest);
      expect(manifest.record_count).toBe(2);

      // 8. Opaque-origin CSP iframe sandbox serves strict CSP without allow-same-origin
      const sbxTokRes = await app.request("/api/sandbox/token", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ plugin_id: "airalogy.analysis", route_id: "main" }),
      });
      expect(sbxTokRes.status).toBe(200);
      const { iframe_url } = (await sbxTokRes.json()) as { iframe_url: string };
      const sbxPage = await app.request(iframe_url);
      expect(sbxPage.status).toBe(200);
      const csp = sbxPage.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("sandbox allow-scripts");
      expect(csp).not.toContain("allow-same-origin");
      expect(csp).toContain("connect-src 'none'");

      // 9. Revoke token -> immediate 401
      const revRes = await app.request(`/api/tokens/${tokData.token_id}/revoke`, {
        method: "POST",
        headers: { Cookie: cookie },
      });
      expect(revRes.status).toBe(200);
      const postRev = await app.request("/api/mcp", {
        method: "POST",
        headers: mcpHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      expect(postRev.status).toBe(401);
    } finally {
      await handle.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
