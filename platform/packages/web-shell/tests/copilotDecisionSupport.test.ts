import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { extractSanitizedSvgFigures, sanitizeSvg } from "../src/utils/sanitizeSvg.js";
import CopilotApprovalCard from "../src/components/copilot/CopilotApprovalCard.vue";
import CopilotComposer from "../src/components/copilot/CopilotComposer.vue";
import CopilotMarkdown from "../src/components/copilot/CopilotMarkdown.vue";
import CopilotProtocolDraftCard, {
  extractProtocolDraftFromMessage,
} from "../src/components/copilot/CopilotProtocolDraftCard.vue";
import AgentCopilotStage from "../src/components/AgentCopilotStage.vue";
import type { ProtocolSummary } from "../src/api.js";
import type { CopilotActivityEvent } from "../src/components/copilot/types.js";

const SAMPLE_PROTOCOLS: ProtocolSummary[] = [
  {
    protocol_id: "demo.pcr",
    version: "1.0.0",
    ir_digest: "sha256:abc",
    title: "PCR Amplification QC",
    csv_compatible: true,
    published_by: "user_1",
    created_at: "2026-12-12T10:00:00Z",
  },
];

const CLEAN_SVG = `<svg viewBox="0 0 420 180" xmlns="http://www.w3.org/2000/svg">
  <title>Yield Trend (2025-2026)</title>
  <line x1="30" y1="150" x2="390" y2="150" stroke="#18181b" stroke-width="1" />
  <path d="M40 120 L180 90 L360 55" fill="none" stroke="#0f766e" stroke-width="2" />
  <circle cx="360" cy="55" r="4" fill="#047857" />
  <text x="40" y="24" font-size="12" fill="#18181b">Yield %</text>
</svg>`;

const EVIL_MIXED_SVG = `<svg viewBox="0 0 200 100" onload="alert(1)">
  <script>alert('xss')</script>
  <foreignObject><div>evil</div></foreignObject>
  <image href="https://evil.example/pixel.png" />
  <a href="javascript:alert(2)"><rect x="10" y="10" width="80" height="40" onclick="alert(3)" fill="#0f766e" /></a>
  <circle cx="50" cy="50" r="20" fill="#047857" onmouseover="alert(4)" />
</svg>`;

describe("Scientific Decision Support Loop — Sanitizer, Approval Table, Ref Pills & Asset Write-Back", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("sanitizes valid scientific SVGs and strips XSS vectors fail-closed", () => {
    const clean = sanitizeSvg(CLEAN_SVG);
    expect(clean).not.toBeNull();
    expect(clean).toContain("<title>Yield Trend (2025-2026)</title>");
    expect(clean).toContain('stroke="#0f766e"');

    // Mixed malicious SVG: scripts, foreignObject, image, <a>, and on* handlers stripped
    const stripped = sanitizeSvg(EVIL_MIXED_SVG);
    expect(stripped).not.toBeNull();
    expect(stripped).not.toMatch(/<script/i);
    expect(stripped).not.toMatch(/foreignObject/i);
    expect(stripped).not.toMatch(/<image/i);
    expect(stripped).not.toMatch(/onload|onclick|onmouseover/i);
    expect(stripped).not.toMatch(/javascript:/i);
    expect(stripped).not.toMatch(/evil\.example/i);
    // Safe graphic element preserved
    expect(stripped).toContain("<circle");

    // Script-only / empty graphic SVG returns null fail-closed
    expect(sanitizeSvg("<svg><script>alert(1)</script></svg>")).toBeNull();
    expect(sanitizeSvg("<svg><foreignObject><b>hi</b></foreignObject></svg>")).toBeNull();
    expect(sanitizeSvg("not svg at all")).toBeNull();

    const extracted = extractSanitizedSvgFigures(`# Summary\n\n\`\`\`svg\n${CLEAN_SVG}\n\`\`\``);
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.title).toBe("Yield Trend (2025-2026)");
  });

  it("renders structured Tufte impact preview table and irreversible digest note in CopilotApprovalCard", () => {
    const activity: CopilotActivityEvent = {
      seq: 3,
      timestamp: "2026-12-13T06:00:00Z",
      tool_name: "records__import_batch",
      operation_id: "records.import_batch",
      status: "pending_approval",
      summary: "Proposed records.import_batch (awaiting approval)",
      approval_operation_id: "op_preview_01",
      approval_preview: {
        headline: "Import 12 committed records into demo.pcr",
        irreversible_note:
          "Committed records seal RFC 8785 JCS SHA-256 digests and cannot be overwritten in place.",
        rows: [
          {
            resource: "Records (committed)",
            action: "import",
            count: 12,
            examples: "demo.pcr · CSV batch",
          },
          {
            resource: "Generated Artifacts",
            action: "create",
            count: 2,
            examples: "SHA-256 content-addressed blobs",
          },
        ],
      },
    };

    const wrapper = mount(CopilotApprovalCard, {
      props: { activity, decision: null, busy: false },
    });

    const table = wrapper.find('[data-testid="copilot-approval-preview-table"]');
    expect(table.exists()).toBe(true);
    const rows = wrapper.findAll('[data-testid="copilot-approval-preview-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text()).toContain("Records (committed)");
    expect(rows[0]!.text()).toContain("12");
    expect(wrapper.find('[data-testid="copilot-approval-irreversible-note"]').text()).toContain(
      "RFC 8785 JCS SHA-256",
    );
  });

  it("renders interactive inline Airalogy reference pills, safe SVG figures, and blocks unsafe SVG blocks in CopilotMarkdown", async () => {
    const recId = "rec_01j9abc234def567ghj89kmnpq";
    const snapId = "snap_01j9abc234def567ghj89kmnpq";
    const markdown = [
      `## Gate Decision`,
      `Reviewed \`demo.pcr@1.0.0\`, record ${recId}, and snapshot ${snapId}.`,
      "",
      "```svg",
      CLEAN_SVG,
      "```",
      "",
      "```svg",
      "<svg><script>alert(1)</script></svg>",
      "```",
    ].join("\n");

    const wrapper = mount(CopilotMarkdown, {
      props: {
        source: markdown,
        protocols: SAMPLE_PROTOCOLS,
        projectId: "proj_alpha",
        canSaveAssets: true,
      },
    });

    const pills = wrapper.findAll('[data-testid="copilot-ref-pill"]');
    expect(pills.length).toBe(3);
    expect(pills[0]!.text()).toContain("PCR Amplification QC");
    expect(pills[1]!.text()).toContain("Record");
    expect(pills[2]!.text()).toContain("Snapshot");

    // Hover preview uses Top-Layer popover="manual"
    const previews = wrapper.findAll('[data-testid="copilot-ref-preview"]');
    expect(previews[0]!.attributes("popover")).toBe("manual");

    // Clicking pill emits stageTarget for split-view jump
    await pills[0]!.trigger("click");
    const stageEvents = wrapper.emitted("stageTarget");
    expect(stageEvents).toBeTruthy();
    expect(stageEvents![0]![0]).toMatchObject({
      view_id: "project_protocols",
      protocol_id: "demo.pcr",
      protocol_version: "1.0.0",
    });

    // Valid SVG renders in figure frame and supports Save to Analysis
    const fig = wrapper.find('[data-testid="copilot-svg-figure"]');
    expect(fig.exists()).toBe(true);
    expect(fig.text()).toContain("Yield Trend (2025-2026)");
    await wrapper.find('[data-testid="copilot-svg-save-btn"]').trigger("click");
    const saveFigEvents = wrapper.emitted("saveFigure");
    expect(saveFigEvents).toBeTruthy();
    expect((saveFigEvents![0]![0] as { title: string }).title).toBe("Yield Trend (2025-2026)");

    // Malicious script-only SVG is blocked fail-closed
    expect(wrapper.find('[data-testid="copilot-svg-blocked"]').exists()).toBe(true);
    expect(wrapper.html()).not.toContain("<script>");
  });

  it("supports file attachment upload, container skill dispatch, Sources strip, and Save as Analysis/Knowledge in AgentCopilotStage", async () => {
    const commandCalls: Array<{ op: string; body: Record<string, unknown> }> = [];
    const uploadedFiles: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const jsonResp = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), {
          status,
          headers: { "Content-Type": "application/json" },
        });

      if (url.endsWith("/api/container/context")) {
        return jsonResp({
          skills: [
            {
              id: "decision-support",
              plugin_id: "airalogy.analysis",
              plugin_name: "External Analysis Reports",
              plugin_version: "1.0.0",
              layer: "domain",
              trust_tier: "official_isolated",
              title: "Cross-Study Scientific Decision Support",
              summary: "Aggregate cross-project trends and generate SVG figures.",
              guidance_markdown: "Use org.query_records_warehouse.",
            },
          ],
        });
      }

      if (url.endsWith("/api/artifacts")) {
        const fd = init?.body as FormData | undefined;
        const f = fd?.get("file") as File | null;
        const fname = f?.name ?? "upload.csv";
        uploadedFiles.push(fname);
        const idx = uploadedFiles.length;
        return jsonResp(
          {
            artifact_id: `art_01j9abc234def567ghj89kmn0${idx}`,
            sha256: "sha256:deadbeef",
            media_type: f?.type || "text/csv",
            size_bytes: f?.size || 24,
            filename: fname,
          },
          201,
        );
      }

      const cmdMatch = /\/api\/commands\/([^?]+)/.exec(url);
      if (cmdMatch) {
        const op = cmdMatch[1]!;
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        commandCalls.push({ op, body });

        if (op === "agents.list") {
          return jsonResp({
            status: "executed",
            result: {
              project_id: "proj_alpha",
              drivers: [
                {
                  plugin_id: "airalogy.agent.deepseek-harness",
                  driver_id: "deepseek-harness",
                  job_type: "airalogy.agent.deepseek-harness/run",
                  name: "DeepSeek Harness",
                  short_name: "DSH",
                  binary: "dsh",
                  env_binary_var: "AIRALOGY_DSH_BIN",
                  protocol: "openai-completions",
                  supports_mcp: true,
                  priority: 100,
                  description: "DSH",
                  installed: true,
                  resolved_path: "/usr/local/bin/dsh",
                  version: "1.0.0",
                  web_console_url: null,
                },
              ],
              installed_count: 1,
              project_config: {
                default_driver: "deepseek-harness",
                permission_mode: "workspace-write",
                timeout_ms: 180000,
                default_model: "deepseek-chat",
              },
              gateway_binding: {
                configured: true,
                source: "env",
                base_url: "http://127.0.0.1:3425/v1",
                default_model: "deepseek-chat",
              },
              dsh_web_console: { available: false, console_url: "" },
            },
          });
        }

        if (op === "agents.list_threads") {
          return jsonResp({ status: "executed", result: { project_id: "proj_alpha", items: [] } });
        }

        if (op === "agents.send_message") {
          return jsonResp({
            status: "executed",
            result: {
              thread_id: "agthr_ds_1",
              title: "Trend Analysis",
              run_id: "agrun_ds_1",
              driver_id: "deepseek-harness",
              status: "succeeded",
            },
          });
        }

        if (op === "agents.get_thread") {
          return jsonResp({
            status: "executed",
            result: {
              thread: {
                thread_id: "agthr_ds_1",
                project_id: "proj_alpha",
                title: "Trend Analysis",
                driver_id: "deepseek-harness",
                permission_mode: "workspace-write",
                created_by: "user_1",
                created_at: "2026-12-13T06:00:00Z",
                updated_at: "2026-12-13T06:00:02Z",
              },
              active_run_id: null,
              latest_stage_target: null,
              messages: [
                {
                  message_id: "agmsg_u1",
                  thread_id: "agthr_ds_1",
                  project_id: "proj_alpha",
                  role: "user",
                  driver_id: "deepseek-harness",
                  model: "deepseek-chat",
                  run_id: null,
                  status: "succeeded",
                  content_markdown: "Analyze plate_qc.csv trends",
                  activities: [],
                  context: {
                    skill_id: "airalogy.analysis/decision-support",
                    skill_title: "Cross-Study Scientific Decision Support",
                    attachments: [
                      {
                        artifact_id: "art_01j9abc234def567ghj89kmn01",
                        filename: "plate_qc.csv",
                        size_bytes: 24,
                        media_type: "text/csv",
                      },
                    ],
                  },
                  duration_ms: 0,
                  created_by: "user_1",
                  created_at: "2026-12-13T06:00:00Z",
                },
                {
                  message_id: "agmsg_a1",
                  thread_id: "agthr_ds_1",
                  project_id: "proj_alpha",
                  role: "assistant",
                  driver_id: "deepseek-harness",
                  model: "deepseek-chat",
                  run_id: "agrun_ds_1",
                  status: "succeeded",
                  content_markdown: `# Release Gate Decision\n\nAll runs under demo.pcr passed.\n\n\`\`\`svg\n${CLEAN_SVG}\n\`\`\``,
                  activities: [
                    {
                      seq: 1,
                      timestamp: "2026-12-13T06:00:01Z",
                      tool_name: "org__query_records_warehouse",
                      operation_id: "org.query_records_warehouse",
                      status: "executed",
                      summary: "Queried cross-study records warehouse",
                      stage_target: {
                        view_id: "project_records",
                        project_id: "proj_alpha",
                        deep_link: "#records?project=proj_alpha",
                        label: "Cross-Study Records Warehouse",
                      },
                    },
                  ],
                  duration_ms: 950,
                  created_by: "agent",
                  created_at: "2026-12-13T06:00:02Z",
                },
              ],
            },
          });
        }

        if (op === "records.list_snapshots") {
          return jsonResp({
            status: "executed",
            result: { items: [{ snapshot_id: "snap_01j9abc234def567ghj89kmnpq", protocol_id: "demo.pcr" }] },
          });
        }

        if (op === "analysis.save_report") {
          return jsonResp({
            status: "executed",
            result: { analysis_run_id: "arun_01", content_digest: "sha256:1", attachments: [] },
          });
        }

        if (op === "knowledge.add_note") {
          return jsonResp({
            status: "executed",
            result: { note_id: "kn_01", title: "Release Gate Decision" },
          });
        }
      }

      return jsonResp({});
    }) as typeof fetch;

    const wrapper = mount(AgentCopilotStage, {
      props: {
        layoutMode: "center",
        orgId: "org_demo_lab",
        projectId: "proj_alpha",
        projectName: "Alpha Study",
        activeStageView: "agent_chat",
        protocols: SAMPLE_PROTOCOLS,
        plugins: [],
        followStageEnabled: true,
      },
    });
    await flushPromises();

    // 1. Open unified (+) menu -> Agent Skills and pick `decision-support`
    await wrapper.find('[data-testid="copilot-plus-menu-btn"]').trigger("click");
    await wrapper.find('[data-testid="copilot-skill-picker-btn"]').trigger("click");
    expect(wrapper.find('[data-testid="copilot-skill-menu"]').exists()).toBe(true);
    await wrapper.find('[data-testid="copilot-skill-option-decision-support"]').trigger("click");
    expect(wrapper.find('[data-testid="copilot-active-skill-chip"]').text()).toContain(
      "Cross-Study Scientific Decision Support",
    );

    // 2. Upload a CSV file into Composer -> renders attachment chip
    const fileInput = wrapper.find<HTMLInputElement>('[data-testid="copilot-file-input"]');
    const csvFile = new File(["well,yield\nA1,94.2\n"], "plate_qc.csv", { type: "text/csv" });
    Object.defineProperty(fileInput.element, "files", { value: [csvFile], configurable: true });
    await fileInput.trigger("change");
    await flushPromises();
    expect(wrapper.find('[data-testid="copilot-attachment-chip"]').text()).toContain("plate_qc.csv");

    // 3. Send message -> verifies artifact_ids + skill_id passed to agents.send_message
    await wrapper.find('[data-testid="copilot-prompt-input"]').setValue("Analyze plate_qc.csv trends");
    await wrapper.find('[data-testid="copilot-send-btn"]').trigger("click");
    await flushPromises();

    const sendCall = commandCalls.find((c) => c.op === "agents.send_message");
    expect(sendCall).toBeTruthy();
    expect(sendCall!.body.artifact_ids).toEqual(["art_01j9abc234def567ghj89kmn01"]);
    expect(sendCall!.body.skill_id).toBe("airalogy.analysis/decision-support");

    // 4. Sources strip & user attachment chip appear in transcript
    expect(wrapper.find('[data-testid="copilot-msg-attachment"]').text()).toContain("plate_qc.csv");
    expect(wrapper.find('[data-testid="copilot-sources-bar"]').text()).toContain("Cross-study warehouse");

    // 5. Save as -> Save to Analysis Report uploads inline SVG + calls analysis.save_report
    await wrapper.find('[data-testid="copilot-save-as-btn"]').trigger("click");
    await wrapper.find('[data-testid="copilot-save-analysis-btn"]').trigger("click");
    await flushPromises();

    const analysisCall = commandCalls.find((c) => c.op === "analysis.save_report");
    expect(analysisCall).toBeTruthy();
    expect(analysisCall!.body.snapshot_id).toBe("snap_01j9abc234def567ghj89kmnpq");
    expect(analysisCall!.body.title).toBe("Release Gate Decision");
    expect(analysisCall!.body.artifact_ids).toHaveLength(1);
    expect(uploadedFiles.some((f) => f.endsWith(".svg"))).toBe(true);

    // 6. Save as -> Save to Knowledge Note calls knowledge.add_note with linked_refs
    await wrapper.find('[data-testid="copilot-save-as-btn"]').trigger("click");
    await wrapper.find('[data-testid="copilot-save-knowledge-btn"]').trigger("click");
    await flushPromises();

    const noteCall = commandCalls.find((c) => c.op === "knowledge.add_note");
    expect(noteCall).toBeTruthy();
    expect(noteCall!.body.title).toBe("Release Gate Decision");
    expect(noteCall!.body.linked_refs).toContain("demo.pcr@1.0.0");
  });

  it("rejects wildcard rec_*/snap_* placeholders while rendering full-platform UI module pills and 1-click Protocol Draft cards", async () => {
    const md = [
      "Link pure-line seed lots in [Inventory](#inventory), orchestrate stages in [Workflows](#workflows), or review tickets in [Approval Inbox](#approvals).",
      "No real `rec_*` or `snap_*` exists yet, unlike real `rec_01j9abc234def567ghj89kmn01`.",
    ].join("\n\n");

    const mdWrap = mount(CopilotMarkdown, {
      props: {
        source: md,
        protocols: SAMPLE_PROTOCOLS,
        projectId: "proj_alpha",
      },
    });

    const pills = mdWrap.findAll('[data-testid="copilot-ref-pill"]');
    const pillIds = pills.map((p) => p.attributes("data-ref-id"));
    expect(pillIds).toContain("#inventory");
    expect(pillIds).toContain("#workflows");
    expect(pillIds).toContain("#approvals");
    expect(pillIds).toContain("rec_01j9abc234def567ghj89kmn01");
    expect(pillIds).not.toContain("rec_*");
    expect(pillIds).not.toContain("snap_*");

    const invPill = pills.find((p) => p.attributes("data-ref-id") === "#inventory")!;
    expect(invPill.attributes("data-ref-kind")).toBe("module");
    await invPill.trigger("click");
    expect(mdWrap.emitted("stageTarget")?.[0]?.[0]).toMatchObject({
      view_id: "project_inventory",
      deep_link: "#inventory",
      label: "Inventory",
    });

    // Verify extraction from protocols.compile_preview MCP activity and live kernel compilation
    const sampleAimd = [
      "# Pea Monohybrid Cross",
      "## 1. Parental Lines {#step:parental_setup}",
      "- Studied Trait: {{trait_under_study}}",
      "- Dominant Count: {{f2_dominant}}",
      "- Recessive Count: {{f2_recessive}}",
      "- Ratio: {{dominant_ratio}}",
      "- [ ] Bagged immediately {#check:bag_verified required}",
    ].join("\n");
    const sampleToml = [
      "[protocol]",
      'id = "mendel.pea-cross"',
      'version = "1.0.0"',
      'aimd_version = "2.0"',
      'title = "Pea Monohybrid Cross"',
      "[fields.trait_under_study]",
      'label = "Studied Trait Pair"',
      "[fields.f2_dominant]",
      'type = "integer"',
      'label = "F2 Dominant Count"',
      "[fields.f2_recessive]",
      'type = "integer"',
      'label = "F2 Recessive Count"',
      "[fields.dominant_ratio]",
      'type = "decimal"',
      'label = "Dominant Fraction"',
      "[[assigners]]",
      'id = "calc_ratio"',
      'scope = "record"',
      'trigger_mode = "auto_readonly"',
      'outputs = ["dominant_ratio"]',
      'runtime = "expr-v1"',
      'expr = "f2_dominant / (f2_dominant + f2_recessive)"',
    ].join("\n");

    const extracted = extractProtocolDraftFromMessage({
      content_markdown: "Designed your pea cross protocol.",
      activities: [
        {
          seq: 1,
          timestamp: "2026-12-13T10:00:00Z",
          tool_name: "protocols__compile_preview",
          operation_id: "protocols.compile_preview",
          status: "executed",
          summary: "Compiled protocol preview",
          draft_files: {
            "protocol.aimd": sampleAimd,
            "protocol.toml": sampleToml,
          },
        },
      ],
    });
    expect(extracted).not.toBeNull();
    expect(extracted!.fromCompilerActivity).toBe(true);

    const cardWrap = mount(CopilotProtocolDraftCard, {
      props: {
        files: extracted!.files,
        fromCompilerActivity: true,
        canPublish: true,
      },
    });
    expect(cardWrap.text()).toContain("Pea Monohybrid Cross");
    expect(cardWrap.text()).toContain("Compiler Verified");
    expect(cardWrap.text()).toContain("1 step");
    expect(cardWrap.text()).toContain("4 fields");
    expect(cardWrap.text()).toContain("1 auto-formula");
    expect(cardWrap.text()).toContain("Studied Trait Pair");

    await cardWrap.get('[data-testid="copilot-open-draft-editor-btn"]').trigger("click");
    expect(cardWrap.emitted("openEditor")?.[0]?.[0]).toEqual(extracted!.files);
  });

  it("collapses fenced code blocks by default and keeps nested AIMD plugin fences unified without leaking into prose", async () => {
    const nestedAimd = [
      "# Pea Monohybrid Cross & F2 3:1 Segregation Census",
      "",
      "## 1. Emasculation & Cross-Pollination {#step:cross_pollination}",
      "- Emasculation Date: {{emasculation_date}}",
      "- Cross-Pollination Window: {{pollination_window}}",
      "",
      '```airalogy.timer/countdown id="pollination_window"',
      'title = "Post-Pollination Bagging Window"',
      "hours = 24",
      "start_on_start = false",
      "```",
      "",
      "- [ ] Maternal flower emasculated before anther dehiscence {#check:emasculated required}",
    ].join("\n");

    const messageMd = [
      "Key design summary before code details:",
      "",
      "```aimd",
      nestedAimd,
      "```",
      "",
      "```toml",
      "[protocol]",
      'id = "mendel.pea-cross"',
      'version = "1.0.0"',
      'aimd_version = "2.0"',
      'title = "Pea Monohybrid Cross"',
      "```",
    ].join("\n");

    const mdWrap = mount(CopilotMarkdown, {
      props: {
        source: messageMd,
        protocols: SAMPLE_PROTOCOLS,
        projectId: "proj_alpha",
      },
    });

    // Nested AIMD block must stay 1 unified block (so total code blocks = 2: aimd + toml, NOT 3)
    const codeBlocks = mdWrap.findAll('[data-testid="copilot-code-block"]');
    expect(codeBlocks).toHaveLength(2);
    expect(codeBlocks[0]!.find(".dsh-code-lang").text()).toBe("aimd");
    expect(codeBlocks[1]!.find(".dsh-code-lang").text()).toBe("toml");

    // Stray inner timer widget lines must NOT spill out as a markdown paragraph
    const paragraphs = mdWrap.findAll(".dsh-md-p").map((p) => p.text());
    expect(paragraphs).toEqual(["Key design summary before code details:"]);

    // Both code blocks are collapsed by default (.dsh-code-pre not rendered)
    expect(mdWrap.findAll(".dsh-code-pre")).toHaveLength(0);
    expect(codeBlocks[0]!.classes()).toContain("is-collapsed");
    expect(codeBlocks[0]!.text()).toContain("Show");

    // Clicking the disclosure header expands the AIMD code block and reveals the inner timer fence intact
    await codeBlocks[0]!.get('[data-testid="copilot-toggle-code-btn"]').trigger("click");
    expect(codeBlocks[0]!.classes()).toContain("is-expanded");
    expect(codeBlocks[0]!.find(".dsh-code-pre").text()).toContain("Post-Pollination Bagging Window");
    expect(codeBlocks[0]!.find(".dsh-code-pre").text()).toContain("{#check:emasculated required}");

    // Clicking again collapses it cleanly
    await codeBlocks[0]!.get('[data-testid="copilot-toggle-code-btn"]').trigger("click");
    expect(mdWrap.findAll(".dsh-code-pre")).toHaveLength(0);

    // Fallback draft extractor also extracts the full unified AIMD + TOML without truncation
    const fallbackDraft = extractProtocolDraftFromMessage({ content_markdown: messageMd });
    expect(fallbackDraft).not.toBeNull();
    expect(fallbackDraft!.files["protocol.aimd"]).toContain("{#check:emasculated required}");
    expect(fallbackDraft!.files["protocol.toml"]).toContain('id = "mendel.pea-cross"');

    // Unverified draft surfaces exact compiler error and 1-click Fix with Co-Pilot button
    const brokenWrap = mount(CopilotProtocolDraftCard, {
      props: {
        files: {
          "protocol.aimd": "# Broken Draft\n## 1. Step {#step:s1}\n- Count: {{f2_dominant}}",
          "protocol.toml": [
            "[protocol]",
            'id = "mendel.broken"',
            'version = "1.0.0"',
            'aimd_version = "2.0"',
            'title = "Broken Draft"',
            "[fields.undeclared_field]",
            'type = "integer"',
          ].join("\n"),
        },
        fromCompilerActivity: false,
      },
    });
    expect(brokenWrap.text()).toContain("Needs Compiler Fix");
    expect(brokenWrap.get('[data-testid="copilot-draft-compile-issue"]').text()).toContain(
      "undeclared_field",
    );
    await brokenWrap.get('[data-testid="copilot-fix-draft-btn"]').trigger("click");
    expect(brokenWrap.emitted("fixDraft")?.[0]?.[0]).toMatchObject({
      compileError: expect.stringContaining("undeclared_field"),
    });
  });

  it("does not re-run compile_preview or flicker Fix button when parent passes equivalent files refs or another turn runs", async () => {
    let compileCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/commands/protocols.compile_preview")) {
        compileCalls += 1;
        return new Response(
          JSON.stringify({
            error: {
              code: "protocol_compile_failed",
              message: "protocol.toml [protocol] missing required key 'id'",
            },
          }),
          { status: 422, headers: { "content-type": "application/json" } },
        );
      }
      return origFetch(input);
    }) as typeof fetch;

    try {
      const baseFiles = {
        "protocol.aimd": "# Pea Line Check\n- Line ID: {{line_id}}",
        "protocol.toml": '[protocol]\naimd_version = "2.0"\n[fields.line_id]\ntype = "string"',
      };
      const wrap = mount(CopilotProtocolDraftCard, {
        props: {
          projectId: "proj_demo",
          files: { ...baseFiles },
          fromCompilerActivity: false,
          repairBusy: false,
          repairDisabled: false,
        },
      });
      await flushPromises();

      expect(compileCalls).toBe(1);
      expect(wrap.get('[data-testid="copilot-draft-compile-issue"]').text()).toContain(
        "missing required key 'id'",
      );

      // Simulate 420ms polling replacing props.files with a brand-new object reference containing identical text
      await wrap.setProps({ files: { ...baseFiles }, repairDisabled: true });
      await flushPromises();
      expect(compileCalls).toBe(1);
      expect(wrap.get('[data-testid="copilot-draft-compile-issue"]').text()).toContain(
        "missing required key 'id'",
      );
      const fixBtn = wrap.get('[data-testid="copilot-fix-draft-btn"]');
      expect(fixBtn.attributes("disabled")).toBeDefined();
      expect(fixBtn.text()).toContain("Fix with Co-Pilot");
      expect(fixBtn.text()).not.toContain("Fixing…");

      // Only when repairBusy is true on this specific card should the button label switch to Fixing…
      await wrap.setProps({ repairBusy: true });
      expect(wrap.get('[data-testid="copilot-fix-draft-btn"]').text()).toContain("Fixing…");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("opens a 3-mode permission picker in CopilotComposer and emits full-access", async () => {
    const wrap = mount(CopilotComposer, {
      props: {
        modelValue: "",
        phase: "active",
        layoutMode: "docked",
        permissionMode: "workspace-write",
        attachLiveScreen: false,
        pinnedProtocolId: "",
        protocols: [],
        selectedDriver: null,
        driverAvatarUrl: null,
        gatewayModel: "test-model",
        isRunning: false,
        hasActiveRun: false,
        cancelling: false,
        sending: false,
        turnCount: 1,
        followStageEnabled: true,
      },
    });
    const toggle = wrap.get('[data-testid="copilot-permission-toggle"]');
    expect(toggle.text()).toContain("Guarded Write");

    await toggle.trigger("click");
    const menu = wrap.get('[data-testid="copilot-permission-menu"]');
    expect(menu.text()).toContain("Read-only");
    expect(menu.text()).toContain("Guarded Write");
    expect(menu.text()).toContain("Full Access");

    await wrap.get('[data-testid="copilot-permission-opt-full-access"]').trigger("click");
    expect(wrap.emitted("update:permissionMode")?.[0]).toEqual(["full-access"]);
    expect(wrap.find('[data-testid="copilot-permission-menu"]').exists()).toBe(false);

    await wrap.setProps({ permissionMode: "full-access" });
    expect(wrap.get('[data-testid="copilot-permission-toggle"]').text()).toContain("Full Access");
  });

  it("hydrates historical approval card decisions from /api/approvals?status=all and self-heals stale approve races", async () => {
    let opPendingStatus: "pending_approval" | "executed" = "pending_approval";
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/commands/agents.list_threads")) {
        return new Response(
          JSON.stringify({
            result: {
              items: [
                {
                  thread_id: "thr_hist_1",
                  project_id: "proj_demo",
                  title: "Mendel Protocol",
                  driver_id: "deepseek-harness",
                  permission_mode: "workspace-write",
                  created_by: "you",
                  created_at: "2026-12-14T00:00:00Z",
                  updated_at: "2026-12-14T00:01:00Z",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/commands/agents.list")) {
        return new Response(
          JSON.stringify({
            result: {
              drivers: [
                {
                  driver_id: "deepseek-harness",
                  plugin_id: "airalogy.agent.deepseek-harness",
                  name: "DeepSeek Harness",
                  short_name: "DSH",
                  installed: true,
                  enabled: true,
                },
              ],
              gateway: { configured: true, source: "magpie", default_model: "glm-5" },
              project_config: {
                default_driver: "deepseek-harness",
                permission_mode: "workspace-write",
                timeout_ms: 180000,
                default_model: "glm-5",
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/commands/agents.get_thread")) {
        return new Response(
          JSON.stringify({
            result: {
              thread: {
                thread_id: "thr_hist_1",
                project_id: "proj_demo",
                title: "Mendel Protocol",
                driver_id: "deepseek-harness",
                permission_mode: "workspace-write",
                created_by: "you",
                created_at: "2026-12-14T00:00:00Z",
                updated_at: "2026-12-14T00:01:00Z",
              },
              active_run_id: null,
              latest_stage_target: null,
              messages: [
                {
                  message_id: "msg_asst_hist",
                  thread_id: "thr_hist_1",
                  project_id: "proj_demo",
                  role: "assistant",
                  driver_id: "deepseek-harness",
                  model: "glm-5",
                  run_id: "run_1",
                  status: "succeeded",
                  content_markdown: "Submitted protocol and records for approval.",
                  activities: [
                    {
                      seq: 1,
                      timestamp: "2026-12-14T00:00:10Z",
                      tool_name: "protocols__publish",
                      operation_id: "protocols.publish",
                      status: "pending_approval",
                      summary: "Publish protocol",
                      approval_operation_id: "op_already_exec",
                    },
                    {
                      seq: 2,
                      timestamp: "2026-12-14T00:00:15Z",
                      tool_name: "records__import_batch",
                      operation_id: "records.import_batch",
                      status: "pending_approval",
                      summary: "Import 4 records",
                      approval_operation_id: "op_stale_race",
                    },
                  ],
                  duration_ms: 1200,
                  created_by: "agent",
                  created_at: "2026-12-14T00:00:20Z",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/approvals/op_stale_race/approve-and-execute")) {
        // Simulate another tab executing the operation first
        opPendingStatus = "executed";
        return new Response(
          JSON.stringify({
            error: { code: "invalid_state", message: "Cannot approve operation in state 'executed'." },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/approvals")) {
        return new Response(
          JSON.stringify({
            items: [
              { operation_id: "op_already_exec", status: "executed" },
              { operation_id: "op_stale_race", status: opPendingStatus },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/container/context")) {
        return new Response(JSON.stringify({ skills: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ result: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const wrap = mount(AgentCopilotStage, {
        props: {
          layoutMode: "docked",
          orgId: "org_demo_lab",
          projectId: "proj_demo",
          projectName: "PCR QC",
          activeStageView: "project_protocols",
          protocols: SAMPLE_PROTOCOLS,
          plugins: [],
          followStageEnabled: true,
          approvalsSyncVersion: 0,
        },
      });
      await flushPromises();
      await vi.waitFor(() => {
        expect(wrap.findAll('[data-testid="copilot-inline-approval"]').length).toBe(2);
      });

      const cards = wrap.findAll('[data-testid="copilot-inline-approval"]');
      // First card was already executed on the server -> hydrated as Approved & executed with NO action buttons!
      expect(cards[0]!.text()).toContain("Approved & executed");
      expect(cards[0]!.find('[data-testid="copilot-inline-approve-btn"]').exists()).toBe(false);

      // Second card is still pending -> shows Approve & Execute button
      expect(cards[1]!.find('[data-testid="copilot-inline-approve-btn"]').exists()).toBe(true);

      // Clicking Approve & Execute when another tab already executed it self-heals via /api/approvals sync!
      await cards[1]!.get('[data-testid="copilot-inline-approve-btn"]').trigger("click");
      await flushPromises();

      const updatedCards = wrap.findAll('[data-testid="copilot-inline-approval"]');
      expect(updatedCards[1]!.text()).toContain("Approved & executed");
      expect(updatedCards[1]!.find('[data-testid="copilot-inline-approve-btn"]').exists()).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("hides Queue for Approval when protocol@version is already published or pending approval, and opens published protocol directly", async () => {
    const draftFiles = {
      "protocol.aimd": "# Pea Cross\n## 1. Cross {#step:s1}\n- Line: {{line_id}}",
      "protocol.toml": [
        "[protocol]",
        'id = "mendel.pea-monohybrid-cross"',
        'version = "1.0.0"',
        'aimd_version = "2.0"',
        'title = "Pea Cross"',
        "[fields.line_id]",
        'type = "string"',
      ].join("\n"),
    };

    // Case 1: Already published -> Published badge, NO Queue for Approval, primary CTA is Open Protocol
    const publishedWrap = mount(CopilotProtocolDraftCard, {
      props: {
        files: draftFiles,
        projectId: "proj_demo",
        fromCompilerActivity: true,
        canPublish: true,
        publishedProtocols: [{ protocol_id: "mendel.pea-monohybrid-cross", version: "1.0.0" }],
      },
    });
    expect(publishedWrap.text()).toContain("Published");
    expect(publishedWrap.find('[data-testid="copilot-publish-draft-btn"]').exists()).toBe(false);
    expect(publishedWrap.find('[data-testid="copilot-open-draft-editor-btn"]').exists()).toBe(false);
    const openPubBtn = publishedWrap.get('[data-testid="copilot-open-published-protocol-btn"]');
    expect(openPubBtn.text()).toContain("Open Protocol");
    await openPubBtn.trigger("click");
    expect(publishedWrap.emitted("openPublished")?.[0]?.[0]).toEqual({
      protocolId: "mendel.pea-monohybrid-cross",
      version: "1.0.0",
    });

    // Case 2: Pending approval -> Pending Approval badge, NO duplicate Queue for Approval button
    const pendingWrap = mount(CopilotProtocolDraftCard, {
      props: {
        files: draftFiles,
        projectId: "proj_demo",
        fromCompilerActivity: true,
        canPublish: true,
        publishedProtocols: [],
        pendingPublishApproval: true,
      },
    });
    expect(pendingWrap.text()).toContain("Pending Approval");
    expect(pendingWrap.find('[data-testid="copilot-publish-draft-btn"]').exists()).toBe(false);
    expect(pendingWrap.find('[data-testid="copilot-open-draft-editor-btn"]').exists()).toBe(true);
  });
});
