import { seedLab, fixtureInvite } from "./labFixture.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createApp,
  detectLocalSvgRasterizer,
  encodeVisualWireframePng,
  rasterizeSvgToPng,
  redactVisualSecrets,
  renderVisualSnapshotPng,
  renderVisualSnapshotSvg,
} from "../src/index.js";
import { runCli } from "../../cli/src/main.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const SAMPLE_AIMD = `# PCR Visual Inspection Test

Measure DNA concentration and verify calibration.

- Sample ID: {{var|sample_id: str}}
- Concentration: {{var|conc_ng_ul: decimal}}
- QC Pass: {{var|qc_pass: bool}}
`;

const SAMPLE_TOML = `[protocol]
id = "demo.visual-pcr"
version = "1.0.0"
title = "PCR Visual Inspection Test"

[[assigners]]
id = "eval_pass"
scope = "record"
trigger_mode = "auto_readonly"
outputs = ["qc_pass"]
runtime = "expr-v1"
expr = "conc_ng_ul >= 20"
`;

describe("Agent Visual Lens — Live Browser Sync, Headless Renderer, Multimodal MCP, Security & CLI", () => {
  it("redacts scoped Bearer tokens and API keys from visual text and wireframes", () => {
    const dirty =
      "Header Authorization: Bearer aira2_secretToken1234567890 and key sk-proj1234567890abcdefghijkl";
    const clean = redactVisualSecrets(dirty);
    expect(clean).not.toContain("aira2_secretToken1234567890");
    expect(clean).not.toContain("sk-proj1234567890abcdefghijkl");
    expect(clean).toContain("[REDACTED]");
  });

  it("serves live browser visual sync, headless protocol/record/inbox renders, multimodal MCP PNG blocks, and fail-closed project/domain guards", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-visual-test-"));
    const handle = createApp({
      databaseUrl: `sqlite:///${join(tmpDir, "visual.db")}`,
      storageDir: join(tmpDir, "storage"),
      authRequired: true,
    });
    await handle.startup();
    await seedLab(handle);

    try {
      // 1. Register first admin account
      const regRes = await handle.app.request("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "visual-admin@demo.lab",
          display_name: "Visual Admin",
          password: " CorrectHorseBatteryStaple1! ",
          invite: await fixtureInvite(handle, "visual-admin@demo.lab", "admin"),
        }),
      });
      expect(regRes.status).toBe(201);
      const cookie = (regRes.headers.get("set-cookie") ?? "").split(";")[0]!;
      const webHeaders = { "Content-Type": "application/json", Cookie: cookie };

      // 2. Create two projects: projA (allowed) and projB (restricted)
      const createProj = async (slug: string, name: string): Promise<string> => {
        const res = await handle.app.request("/api/commands/org.create_project", {
          method: "POST",
          headers: webHeaders,
          body: JSON.stringify({ request_key: `rk_${slug}`, slug, name }),
        });
        expect(res.status).toBe(200);
        const data = (await res.json()) as { result: { project_id: string } };
        return data.result.project_id;
      };
      const projA = await createProj("visual-lab-a", "Visual Lab Alpha");
      const projB = await createProj("visual-lab-b", "Restricted Lab Beta");

      // 3. Publish protocol & commit a record in projA
      const pubRes = await handle.app.request("/api/commands/protocols.publish", {
        method: "POST",
        headers: webHeaders,
        body: JSON.stringify({
          request_key: "rk_pub_vis_1",
          project_id: projA,
          files: { "protocol.aimd": SAMPLE_AIMD, "protocol.toml": SAMPLE_TOML },
        }),
      });
      expect(pubRes.status).toBe(200);
      const pubJson = (await pubRes.json()) as { result: { ir_digest: string } };

      const recRes = await handle.app.request("/api/commands/records.import_batch", {
        method: "POST",
        headers: webHeaders,
        body: JSON.stringify({
          request_key: "rk_rec_vis_1",
          project_id: projA,
          protocol_id: "demo.visual-pcr",
          format: "csv",
          payload: "sample_id,conc_ng_ul\nVIS-001,42.5\n",
        }),
      });
      expect(recRes.status).toBe(200);
      const recJson = (await recRes.json()) as {
        result: { records: Array<{ record_id: string }> };
      };
      const recordId = recJson.result.records[0]!.record_id;

      // 4. Issue full-read token for projA + restricted protocols-only token for projA
      const issueToken = async (payload: Record<string, unknown>): Promise<string> => {
        const tRes = await handle.app.request("/api/tokens", {
          method: "POST",
          headers: webHeaders,
          body: JSON.stringify(payload),
        });
        expect(tRes.status).toBe(201);
        return ((await tRes.json()) as { bearer_token: string }).bearer_token;
      };

      const fullReadToken = await issueToken({
        name: "Visual Full Reader",
        organization_access: "read",
        project_scope: { mode: "selected", project_ids: [projA] },
        domain_grants: { org: "read", protocols: "read", records: "read" },
        direct_risk_ceiling: "none",
      });

      const protoOnlyToken = await issueToken({
        name: "Protocols Only Reader",
        organization_access: "read",
        project_scope: { mode: "selected", project_ids: [projA] },
        domain_grants: { org: "read", protocols: "read" },
        direct_risk_ceiling: "none",
      });

      const mcpCall = async (token: string, name: string, args: Record<string, unknown> = {}) => {
        const res = await handle.app.request("/api/mcp?mode=on-demand", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        });
        expect(res.status).toBe(200);
        return (await res.json()) as {
          result: {
            isError: boolean;
            structuredContent: Record<string, any>;
            content: Array<Record<string, any>>;
          };
        };
      };

      // 5. Verify ui__get_active_page and ui__render_page are alwaysLoad in ?mode=on-demand and discoverable in CJK find_tools
      const listRes = await handle.app.request("/api/mcp?mode=on-demand", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${fullReadToken}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      const listedNames = ((await listRes.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map(
        (t) => t.name,
      );
      expect(listedNames).toContain("ui__get_active_page");
      expect(listedNames).toContain("ui__render_page");

      const findCjk = await mcpCall(fullReadToken, "find_tools", { query: "页面视觉快照" });
      const foundNames = findCjk.result.structuredContent.matches.map((m: { name: string }) => m.name);
      expect(foundNames).toContain("ui__get_active_page");

      // 6. Headlessly render the committed Record page WITH multimodal MCP PNG image block!
      const renderRec = await mcpCall(fullReadToken, "ui__render_page", {
        view: "record",
        project_id: projA,
        record_id: recordId,
        include_image: true,
      });
      expect(renderRec.result.isError).toBe(false);
      const snap = renderRec.result.structuredContent.result;
      expect(snap.source).toBe("headless_render");
      expect(snap.page.record_id).toBe(recordId);
      expect(snap.markdown_wireframe).toContain("VIS-001");
      expect(snap.markdown_wireframe).toContain("42.5");
      expect(snap.visual_media._mcp_images).toBeUndefined(); // stripped from JSON text to avoid token bloat

      const imgBlock = renderRec.result.content.find((b) => b.type === "image");
      expect(imgBlock).toBeDefined();
      expect(imgBlock!.mimeType).toBe("image/png");
      const pngBytes = Buffer.from(String(imgBlock!.data), "base64");
      // Verify standard 8-byte PNG file signature (\x89PNG\r\n\x1a\n)
      expect(Array.from(pngBytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

      // 7. Simulate Web Shell pushing a live browser snapshot (including a secret that MUST be redacted!)
      const syncRes = await handle.app.request("/api/visual/sessions/sync", {
        method: "POST",
        headers: webHeaders,
        body: JSON.stringify({
          session_id: "vses_browser_tab_01",
          pinned: true,
          page: {
            view_id: "project_protocols",
            sub_mode: "reader",
            title: "PCR Visual Inspection Test",
            project_id: projA,
            project_name: "Visual Lab Alpha",
            protocol_id: "demo.visual-pcr",
            protocol_version: "1.0.0",
            viewport: { width: 1512, height: 940, scroll_x: 0, scroll_y: 120, device_pixel_ratio: 2 },
          },
          diagnostics: {
            toast: { level: "info", message: "Bearer aira2_superSecretShouldNotLeak9999" },
            modals: [],
            alerts: [],
            widget_summary: {
              total_slots: 2,
              shadow_dom_widgets: 1,
              fallback_widgets: 0,
              crashed_widgets: 0,
              csp_iframes: 0,
              charts_and_svgs: 1,
            },
          },
          elements: [
            {
              ref: "@slot1",
              kind: "widget-slot",
              label: "Plasmid Preview",
              value: "circular · 24 bp · GC 54.2%",
              svg_excerpt: "labels: ORF1",
              bbox: { x: 280, y: 200, width: 640, height: 160, in_viewport: true },
              state: { shadow_dom: true, widget_type: "airalogy.bio/dna-sequence", widget_mode: "readonly" },
            },
          ],
        }),
      });
      expect(syncRes.status).toBe(200);

      // Agent immediately fetches active browser tab via MCP `ui__get_active_page`
      const activeMcp = await mcpCall(fullReadToken, "ui__get_active_page", { include_image: true });
      expect(activeMcp.result.isError).toBe(false);
      const activeSnap = activeMcp.result.structuredContent.result;
      expect(activeSnap.source).toBe("live_browser");
      expect(activeSnap.page.protocol_id).toBe("demo.visual-pcr");
      expect(activeSnap.markdown_wireframe).toContain("airalogy.bio/dna-sequence");
      expect(activeSnap.markdown_wireframe).toContain("ORF1");
      expect(activeSnap.markdown_wireframe).not.toContain("aira2_superSecretShouldNotLeak9999");
      expect(activeSnap.diagnostics.toast.message).toContain("aira2_[REDACTED]");

      // Direct REST markdown & SVG formats work for lightweight CLI/curl consumers
      const mdHttp = await handle.app.request("/api/visual/active?format=markdown", {
        headers: { Authorization: `Bearer ${fullReadToken}` },
      });
      expect(mdHttp.status).toBe(200);
      expect(await mdHttp.text()).toContain("Plasmid Preview");

      const svgHttp = await handle.app.request("/api/visual/active?format=svg", {
        headers: { Authorization: `Bearer ${fullReadToken}` },
      });
      expect(svgHttp.status).toBe(200);
      expect(svgHttp.headers.get("content-security-policy")).toBe("sandbox");
      expect(await svgHttp.text()).toContain("<svg");

      // 8. Fail-closed security checks:
      // (a) protocols-only token CANNOT render a record visual page
      const deniedRecord = await mcpCall(protoOnlyToken, "ui__render_page", {
        view: "record",
        project_id: projA,
        record_id: recordId,
      });
      expect(deniedRecord.result.isError).toBe(true);
      expect(deniedRecord.result.structuredContent.error.code).toBe("insufficient_scope");

      // (b) projA-scoped token CANNOT render projB
      const deniedProjB = await mcpCall(fullReadToken, "ui__render_page", {
        view: "overview",
        project_id: projB,
      });
      expect(deniedProjB.result.isError).toBe(true);
      expect(deniedProjB.result.structuredContent.error.code).toBe("insufficient_scope");

      // (c) When the human switches their live browser tab to projB, projA-scoped token calling ui__get_active_page MUST fail closed!
      await handle.app.request("/api/visual/sessions/sync", {
        method: "POST",
        headers: webHeaders,
        body: JSON.stringify({
          session_id: "vses_browser_tab_01",
          page: {
            view_id: "project_overview",
            title: "Secret Beta Project",
            project_id: projB,
            project_name: "Restricted Lab Beta",
          },
          elements: [],
        }),
      });
      const deniedActiveTab = await mcpCall(fullReadToken, "ui__get_active_page", {});
      expect(deniedActiveTab.result.isError).toBe(true);
      expect(deniedActiveTab.result.structuredContent.error.code).toBe("insufficient_scope");
    } finally {
      await handle.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("runs `airalogy visual inspect` offline on golden protocol & record fixtures producing Markdown, SVG, and PNG", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-cli-visual-"));
    try {
      const irFixture = join(REPO_ROOT, "..", "kernel", "contract-tests", "fixtures", "pcr-sample-qc", "protocol.ir.json");
      const recFixture = join(REPO_ROOT, "..", "kernel", "contract-tests", "fixtures", "pcr-sample-qc", "record.committed.json");
      const outMd = join(tmpDir, "inspect.md");
      const outSvg = join(tmpDir, "inspect.svg");
      const outPng = join(tmpDir, "inspect.png");

      expect(await runCli(["visual", "inspect", irFixture, recFixture, "-o", outMd, "--save-image", outPng])).toBe(0);
      expect(await runCli(["visual", "inspect", irFixture, recFixture, "-o", outSvg])).toBe(0);

      const mdText = readFileSync(outMd, "utf8");
      expect(mdText).toContain("PCR Sample QC");
      expect(mdText).toContain("QC-2026-001");
      expect(mdText).toContain("48.5");

      const svgText = readFileSync(outSvg, "utf8");
      expect(svgText).toContain("<svg");
      expect(svgText).toContain("PCR Sample QC");

      const pngBuf = readFileSync(outPng);
      expect(Array.from(pngBuf.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("renders CJK & scientific Unicode snapshots safely via SVG clip paths, local SVG rasterizer, and pure-TS fallback", async () => {
    const makeSnap = (value: string) => ({
      snapshot_id: "vis_01jfk700000000000000000001",
      source: "headless_render" as const,
      captured_at: "2026-12-15T00:00:00Z",
      created_by: "mendel@st-thomas.brno",
      pinned: false,
      page: {
        view_id: "project_records",
        sub_mode: "notebook",
        title: "1856 首季杂交豆荚开荚与粒形子叶分类台账 · rec_01m9",
        org_id: "org_demo_lab",
        project_id: "proj_01",
        project_name: "Pisum 1854-1856",
        deep_link: "http://127.0.0.1:8000/#records?project=proj_01&record=rec_01",
        viewport: { width: 1280, height: 800, scroll_x: 0, scroll_y: 0, device_pixel_ratio: 1 },
      },
      diagnostics: {
        toast: null,
        modals: [],
        alerts: [],
        widget_summary: {
          total_slots: 1,
          shadow_dom_widgets: 0,
          fallback_widgets: 0,
          crashed_widgets: 0,
          csp_iframes: 0,
          charts_and_svgs: 0,
        },
      },
      elements: [
        {
          ref: "@header",
          kind: "heading" as const,
          label: "1856 首季杂交豆荚开荚与粒形子叶分类台账 — Record rec_01m9ygggspc9e0szr7kyed9nx8",
          text: "Lifecycle: committed · Revision 2 · Protocol pisum.pod-harvest-1856",
        },
        {
          ref: "@var-cross",
          kind: "input" as const,
          label: "cross_direction",
          value,
        },
        {
          ref: "@var-note",
          kind: "input" as const,
          label: "ledger_note",
          value: "晨课钟响前先点清正交48荚：268粒浑圆饱满，无一粒呈父母本之棱角深皱；另4粒表皮带浅旱凹，单封待1857春播检验。url(https://example.com) href=ok",
        },
      ],
      markdown_wireframe: "",
    });

    const snap = makeSnap("V01 Smooth♀ × V02 Wrinkled♂ · 14.5 °R · 285 µm · 6.2 Wiener Fuß");
    const svg = renderVisualSnapshotSvg(snap);
    expect(svg).toContain("PingFang SC");
    expect(svg).toContain("Noto Sans CJK SC");
    expect(svg).toContain('clipPath id="clip-detail"');
    expect(svg).toContain('clip-path="url(#clip-detail)"');
    // Wide CJK header label and ledger_note are truncated cleanly by display width rather than raw char count
    expect(svg).not.toContain("rec_01m9ygggspc9e0szr7kyed9nx8</text>");
    expect(svg).not.toContain("单封待1857春播检验。url");

    // Fail-closed SVG rasterizer guard blocks active/external tags & entities
    expect(await rasterizeSvgToPng('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')).toBeNull();
    expect(await rasterizeSvgToPng('<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>')).toBeNull();
    expect(await rasterizeSvgToPng('<!DOCTYPE svg [<!ENTITY xxe "x">]><svg/>')).toBeNull();
    expect(await rasterizeSvgToPng('<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(http://evil/x)"/></svg>')).toBeNull();

    // Pure-TS fallback wireframe distinguishes scientific symbols (`°`, `♀`, `♂`, `µ`) from `?`
    const wfA = encodeVisualWireframePng(makeSnap("14.5 °R ♀×♂ 285 µm"));
    const wfB = encodeVisualWireframePng(makeSnap("14.5 ?R ?x? 285 ?m"));
    expect(Array.from(wfA.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(Buffer.compare(Buffer.from(wfA), Buffer.from(wfB))).not.toBe(0);

    // Explicit rasterizer-disabled mode falls back cleanly to pure-TS 960px wireframe PNG
    const prevEnv = process.env.AIRALOGY_SVG_RASTERIZER_BIN;
    try {
      process.env.AIRALOGY_SVG_RASTERIZER_BIN = "none";
      expect(detectLocalSvgRasterizer()).toBeNull();
      const fallbackPng = await renderVisualSnapshotPng(snap);
      expect(new DataView(fallbackPng.buffer, fallbackPng.byteOffset).getUint32(16, false)).toBe(960);

      // Default mode: if a local SVG rasterizer (`rsvg-convert` / `resvg`) is installed, produces crisp 1280px PNG
      if (prevEnv === undefined) delete process.env.AIRALOGY_SVG_RASTERIZER_BIN;
      else process.env.AIRALOGY_SVG_RASTERIZER_BIN = prevEnv;
      const detected = detectLocalSvgRasterizer();
      if (detected) {
        const crispPng = await renderVisualSnapshotPng(snap);
        expect(Array.from(crispPng.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
        expect(new DataView(crispPng.buffer, crispPng.byteOffset).getUint32(16, false)).toBe(1280);
        // Harmless text containing `url(...)` or `href=` inside `<text>` nodes is not falsely blocked
        const prosePng = await rasterizeSvgToPng(
          '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><text x="4" y="20">url(https://example.com) href=ok</text></svg>',
        );
        expect(prosePng).not.toBeNull();
      }
    } finally {
      if (prevEnv === undefined) delete process.env.AIRALOGY_SVG_RASTERIZER_BIN;
      else process.env.AIRALOGY_SVG_RASTERIZER_BIN = prevEnv;
      detectLocalSvgRasterizer();
    }
  });
});
