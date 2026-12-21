import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createCoreWidgetRegistry } from "@airalogy/plugin-sdk-web";
import { validateTokenGrant } from "@airalogy/spec";
import AimdNotebookRenderer from "../src/components/AimdNotebookRenderer.vue";
import RecordsAgGrid from "../src/components/grid/RecordsAgGrid.vue";
import RiveVisual from "../src/components/RiveVisual.vue";
import DomainPluginView from "../src/views/DomainPluginView.vue";
import ProtocolRecordRenderer from "../src/components/ProtocolRecordRenderer.vue";
import RecordDiffPanel from "../src/components/RecordDiffPanel.vue";
import TokenGrantBuilder from "../src/components/TokenGrantBuilder.vue";
import HoldConfirmButton from "../src/components/motion/HoldConfirmButton.vue";
import RollingNumber from "../src/components/motion/RollingNumber.vue";
import {
  humanizeDomain,
  humanizeEventType,
  humanizeFieldValue,
  humanizeTitle,
  toggleTechDetails,
} from "../src/utils/humanize.js";
import { buildDraftPreviewIr } from "../src/utils/aimdNotebook.js";
import {
  buildInputFieldSnippet,
  buildPluginFenceSnippet,
  collectPluginInsertOptions,
  modernizeLegacyAimd,
} from "../src/utils/aimdAuthoring.js";
import { PROTOCOL_TEMPLATES } from "../src/templates.js";

describe("Airalogy 2.0 Web Shell & Plugin SDK (Pure Vue 3)", () => {
  it("renders live expr-v1 derived outputs and degrades missing Type Plugins deterministically", async () => {
    const registry = createCoreWidgetRegistry();
    // Notice `airalogy.bio/dna-sequence` is intentionally NOT registered!
    const protocolIr = {
      protocol: { id: "demo.pcr-with-dna", version: "1.0.0", title: "PCR + Uninstalled Bio Plugin" },
      fields: {
        vars: [
          { id: "conc_ng_ul", kind: "scalar" as const, label: "Conc", type_uri: "airalogy.core/decimal", params: {} },
          { id: "qc_pass", kind: "scalar" as const, label: "QC Pass", type_uri: "airalogy.core/boolean", params: {} },
          { id: "plasmid", kind: "object" as const, label: "Plasmid", type_uri: "airalogy.bio/dna-sequence", params: {} },
        ],
      },
      assigners: {
        nodes: [
          {
            id: "calc_qc",
            scope: "record" as const,
            trigger_mode: "auto_readonly" as const,
            outputs: ["qc_pass"],
            runtime: {
              kind: "expr-v1",
              outputs_ast: {
                qc_pass: {
                  op: "binary" as const,
                  operator: "gte" as const,
                  left: { op: "ref" as const, path: "conc_ng_ul" },
                  right: { op: "literal" as const, value: 20 },
                },
              },
            },
          },
        ],
        topological_order: ["calc_qc"],
      },
    };

    const wrapper = mount(ProtocolRecordRenderer, {
      props: {
        protocolIr,
        registry,
        initialData: {
          conc_ng_ul: 45,
          plasmid: { sequence: "ATGCGTACGTAA", topology: "circular" },
        },
        typeFallbacks: {
          "airalogy.bio/dna-sequence": {
            strategy: "text_template",
            template: "DNA ({{topology}}, {{sequence.length}} bp)",
          },
        },
      },
    });

    // 1. Live expr-v1 derived value rendered read-only
    const qcField = wrapper.get('[data-field-id="qc_pass"]');
    expect(qcField.text()).toContain("true");

    // 2. Missing bio plugin degraded deterministically (zero crash, clear fallback badge + summary)
    const dnaField = wrapper.get('[data-field-id="plasmid"]');
    expect(dnaField.get(".widget-slot").attributes("data-fallback")).toBe("true");
    expect(dnaField.text()).toContain("Fallback (airalogy.bio/dna-sequence)");
    expect(dnaField.text()).toContain("DNA (circular, 12 bp)");
  });

  it("enforces required token name (UX-001) and emits valid hierarchical token grant (UX-002/004)", async () => {
    const wrapper = mount(TokenGrantBuilder, {
      props: {
        organizationId: "org_demo_lab",
        domains: [
          { domain_id: "org", title: "Organization", description: "Org ops", plugin_id: "airalogy.core" },
          { domain_id: "protocols", title: "Protocols", description: "Proto ops", plugin_id: "airalogy.core" },
          { domain_id: "records", title: "Records", description: "Record ops", plugin_id: "airalogy.core" },
          { domain_id: "plugin:airalogy.analysis", title: "Analysis", description: "Reports", plugin_id: "airalogy.analysis" },
        ],
        projects: [],
      },
      attachTo: document.body,
    });

    const pickUiSelect = async (testId: string, value: string) => {
      await wrapper.get(`[data-testid="${testId}"]`).trigger("click");
      const menu = document.body.querySelector(`[data-testid="${testId}-menu"]`);
      const opt = menu?.querySelector<HTMLButtonElement>(`[data-option-value="${value}"]`);
      expect(opt, `option ${value} in ${testId}`).toBeTruthy();
      opt!.click();
      await wrapper.vm.$nextTick();
    };

    try {
      // Empty name disables submit and reveals inline error on blur
      const nameInput = wrapper.get('[data-testid="token-name-input"]');
      expect((wrapper.get('[data-testid="create-token-btn"]').element as HTMLButtonElement).disabled).toBe(true);
      await nameInput.trigger("blur");
      expect(wrapper.get('[data-testid="token-name-error"]').text()).toContain("required");

      // Fill valid hierarchical permissions and submit
      await nameInput.setValue("PCR E2E Agent");
      expect(wrapper.find(".token-project-picker").exists()).toBe(true);
      await pickUiSelect("project-scope-select", "all_in_org");
      await pickUiSelect("org-access-select", "write_direct");
      await pickUiSelect("domain-select-protocols", "write_direct");
      await pickUiSelect("domain-select-records", "write_direct");
      await pickUiSelect("domain-select-plugin:airalogy.analysis", "write_review");
      await wrapper.get("form").trigger("submit");

      const emitted = wrapper.emitted("submit");
      expect(emitted).toBeTruthy();
      const req = emitted![0]![0] as Record<string, unknown>;
      const grantEnvelope = {
        grant_version: 1,
        token_id: "tok_01jfk7a8b9c0d1e2f3g4h5j6k7",
        organization_id: req.organization_id,
        organization_access: req.organization_access,
        project_scope: req.project_scope,
        domain_grants: req.domain_grants,
        direct_risk_ceiling: req.direct_risk_ceiling,
        expires_at: "2027-01-11T00:00:00Z",
      };
      expect(validateTokenGrant(grantEnvelope)).toEqual([]);
    } finally {
      wrapper.unmount();
    }
  });

  it("rolls only changing digit slots in RollingNumber and cancels early releases in HoldConfirmButton", async () => {
    // RollingNumber: 12 -> 15 locks tens column ('1') and translates units column ('2' -> '5')
    const rn = mount(RollingNumber, { props: { value: 12 } });
    const tracksBefore = rn.findAll(".rolling-digit-track").map((t) => t.attributes("style"));
    expect(tracksBefore).toEqual([
      "transform: translate3d(0, -10%, 0);",
      "transform: translate3d(0, -20%, 0);",
    ]);
    await rn.setProps({ value: 15 });
    const tracksAfter = rn.findAll(".rolling-digit-track").map((t) => t.attributes("style"));
    expect(tracksAfter).toEqual([
      "transform: translate3d(0, -10%, 0);",
      "transform: translate3d(0, -50%, 0);",
    ]);

    // HoldConfirmButton: early pointerup cancels without emitting confirm; full hold emits confirm
    let now = 1000;
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const cafSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    try {
      const btn = mount(HoldConfirmButton, {
        props: { label: "Hold Revoke", durationMs: 500 },
      });
      await btn.trigger("pointerdown");
      now = 1200;
      rafQueue.shift()?.(now);
      await btn.trigger("pointerup");
      expect(btn.emitted("confirm")).toBeUndefined();
      expect(btn.text()).toContain("Hold longer");

      // Hold for full duration -> emits confirm
      rafQueue.length = 0;
      now = 2000;
      await btn.trigger("pointerdown");
      now = 2550;
      rafQueue.shift()?.(now);
      expect(btn.emitted("confirm")?.length).toBe(1);
    } finally {
      perfSpy.mockRestore();
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    }
  });

  it("renders heading-attached steps with Outline TOC check sync, auditable timer plugin fallback, and live expr-v1", async () => {
    const registry = createCoreWidgetRegistry();
    const notebookIr = {
      ir_version: "1.0",
      protocol: { id: "demo.eln", version: "1.0.0", title: "NanoDrop QC SOP" },
      document: {
        blocks: [
          { kind: "markdown", markdown: "# NanoDrop QC\n\n> **QC Gate**: Keep concentration >= 20." },
          { kind: "step_slot", ref_id: "measure_pedestal" },
          { kind: "markdown", markdown: "Record DNA concentration" },
          { kind: "var_slot", ref_id: "conc_ng_ul" },
          { kind: "markdown", markdown: "which yields verdict" },
          { kind: "var_slot", ref_id: "qc_pass" },
          { kind: "var_slot", ref_id: "equilibration_timer" },
          { kind: "check_slot", ref_id: "blank_ok" },
        ],
      },
      fields: {
        vars: [
          { id: "conc_ng_ul", kind: "scalar", label: "Conc", type_uri: "airalogy.core/decimal", required: true, params: { unit: "ng/uL" } },
          { id: "qc_pass", kind: "scalar", label: "QC Pass", type_uri: "airalogy.core/boolean", required: false, params: { role: "verdict" } },
          { id: "equilibration_timer", kind: "object", label: "Equilibration Timer", type_uri: "airalogy.timer/countdown", required: false, params: { default_target_seconds: 60 } },
        ],
        steps: [
          {
            id: "measure_pedestal",
            parent_id: null,
            ordinal: 1,
            title: "1. Measure 1 uL on NanoDrop",
            checkable: true,
            required_check: true,
            allow_annotation: true,
            heading_level: 2,
            source_syntax: "heading",
          },
        ],
        checks: [{ id: "blank_ok", title: "Blank calibrated", required: true }],
      },
      assigners: {
        nodes: [
          {
            id: "eval_qc",
            scope: "record",
            trigger_mode: "auto_readonly",
            outputs: ["qc_pass"],
            runtime: {
              kind: "expr-v1",
              outputs_ast: {
                qc_pass: {
                  op: "binary",
                  operator: "gte",
                  left: { op: "ref", path: "conc_ng_ul" },
                  right: { op: "literal", value: 20 },
                },
              },
            },
          },
        ],
        topological_order: ["eval_qc"],
      },
      ir_digest: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
    };

    const wrapper = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: notebookIr,
        mode: "preview",
        registry,
        typeFallbacks: {
          "airalogy.timer/countdown": {
            strategy: "text_template",
            template: "Timer {{elapsed_seconds}}s / {{target_seconds}}s",
          },
        },
        initialData: {
          conc_ng_ul: 45,
          equilibration_timer: {
            type_uri: "airalogy.timer/countdown",
            target_seconds: 60,
            elapsed_seconds: 62,
          },
        },
      },
    });

    expect(wrapper.find(".eln-callout").text()).toContain("QC Gate");
    // Heading-attached step renders directly as a heading step bar (no duplicate floating card!) and syncs to TOC
    expect(wrapper.find(".eln-heading-step").text()).toContain("1. Measure 1 uL on NanoDrop");
    expect(wrapper.find('[data-toc-step-id="measure_pedestal"]').exists()).toBe(true);
    expect(wrapper.find('[data-toc-step-id="measure_pedestal"].is-step-done').exists()).toBe(false);
    await wrapper.get('.eln-heading-step .eln-step-checkbox').trigger("click");
    expect(wrapper.find('[data-toc-step-id="measure_pedestal"].is-step-done').exists()).toBe(true);

    // Auditable timer plugin falls back deterministically when widget is unloaded
    expect(wrapper.get('[data-field-id="equilibration_timer"]').text()).toContain("Timer 62s / 60s");
    expect(wrapper.get('[data-field-id="qc_pass"]').text()).toContain("PASS");

    // Drop concentration below 20 inline -> derived verdict flips live to FAIL
    await wrapper.get('[data-testid="inline-var-conc_ng_ul"]').setValue("12");
    expect(wrapper.get('[data-field-id="qc_pass"]').text()).toContain("FAIL");
  });

  it("groups Label:var rows into 2-column field_grid, curves into media_grid, and exposes python-worker bar", () => {
    const registry = createCoreWidgetRegistry();
    const dasgipIr = {
      ir_version: "1.0",
      protocol: { id: "examples.dasgip-fermentation", version: "2.0.0", title: "DASGIP Fermentation" },
      document: {
        blocks: [
          { kind: "markdown", markdown: "## Basic Information\n\nBatch number:" },
          { kind: "var_slot", ref_id: "batch_num" },
          { kind: "markdown", markdown: "Initial glucose:" },
          { kind: "var_slot", ref_id: "init_glu" },
          { kind: "markdown", markdown: "g/L\n\n## Curves\n\nGrowth curve:" },
          { kind: "var_slot", ref_id: "growth_png" },
          { kind: "markdown", markdown: "Temperature curve:" },
          { kind: "var_slot", ref_id: "temp_png" },
        ],
      },
      fields: {
        vars: [
          { id: "batch_num", kind: "scalar", label: "e.g. 20260401_01", type_uri: "airalogy.core/string", required: true, params: {} },
          { id: "init_glu", kind: "scalar", label: "init_glu", type_uri: "airalogy.core/decimal", required: true, default: 8.0, params: { unit: "g/L" } },
          { id: "growth_png", kind: "object", label: "growth_png", type_uri: "airalogy.core/file-ref", required: false, params: { accept: ["image/png"] } },
          { id: "temp_png", kind: "object", label: "temp_png", type_uri: "airalogy.core/file-ref", required: false, params: { accept: ["image/png"] } },
        ],
        steps: [],
        checks: [],
      },
      assigners: {
        nodes: [
          {
            id: "get_output",
            scope: "record",
            trigger_mode: "manual",
            allow_override: false,
            inputs: ["batch_num", "init_glu"],
            outputs: ["growth_png", "temp_png"],
            runtime: { kind: "python-worker", profile: "fermentation_py", entrypoint: "workers/fermentation.py:get_output" },
          },
        ],
        topological_order: ["get_output"],
      },
      ir_digest: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
    };

    const wrapper = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: dasgipIr,
        mode: "entry",
        projectId: "proj_demo",
        registry,
        typeFallbacks: {},
      },
    });

    expect(wrapper.findAll(".eln-field-grid").length).toBe(1);
    expect(wrapper.findAll(".eln-field-cell").length).toBe(2);
    expect(wrapper.get('[data-testid="inline-var-batch_num"]').attributes("placeholder")).toBe("e.g. 20260401_01");
    expect(wrapper.findAll(".eln-media-grid").length).toBe(1);
    expect(wrapper.findAll(".eln-media-card").length).toBe(2);
    expect(wrapper.get('[data-testid="run-python-worker-btn"]').text()).toContain("Run get_output");
  });

  it("renders editing-revision lineage banner, async remote-job bar, and standalone Markdown report card", () => {
    const registry = createCoreWidgetRegistry();
    const ir = {
      ir_version: "1.0",
      protocol: { id: "examples.dasgip-fermentation", version: "2.0.0", title: "DASGIP" },
      document: {
        blocks: [
          { kind: "markdown", markdown: "### Report generated by LLM" },
          { kind: "var_slot", ref_id: "report" },
        ],
      },
      fields: {
        vars: [{ id: "report", kind: "scalar", label: "report", type_uri: "airalogy.core/string", required: false, params: {} }],
        steps: [],
        checks: [],
      },
      assigners: {
        nodes: [
          {
            id: "get_report",
            scope: "record",
            trigger_mode: "manual",
            allow_override: true,
            inputs: [],
            outputs: ["report"],
            runtime: { kind: "remote-job", queue: "llm-reports", job_type: "airalogy.llm/fermentation-report" },
          },
        ],
        topological_order: ["get_report"],
      },
      ir_digest: "sha256:2222222222222222222222222222222222222222222222222222222222222222",
    };

    const wrapper = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: ir,
        mode: "entry",
        projectId: "proj_demo",
        registry,
        typeFallbacks: {},
        editingRevision: {
          record_id: "rec_01demo",
          revision: 1,
          lifecycle_state: "draft",
          revision_digest: "sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
        },
      },
    });

    expect(wrapper.get('[data-testid="editing-revision-banner"]').text()).toContain("Resuming Draft rev 1 → rev 2");
    expect(wrapper.get('[data-testid="run-remote-job-get_report"]').text()).toContain("Run get_report (Async)");
    expect(wrapper.get('[data-testid="commit-record-btn"]').text()).toContain("Commit rev 2");
    expect(wrapper.find(".eln-report-box textarea").exists()).toBe(true);
  });

  it("never pre-checks steps/checks or injects fake demo data in entry mode, and evaluates row expr-v1 live", async () => {
    const registry = createCoreWidgetRegistry();
    const ir = {
      ir_version: "1.0",
      protocol: { id: "demo.row-expr", version: "1.0.0", title: "Row Formula & Compliance Check" },
      document: {
        blocks: [
          { kind: "var_table_slot", ref_id: "tubes" },
          { kind: "step_slot", ref_id: "pipette" },
          { kind: "check_slot", ref_id: "controls_ok" },
        ],
      },
      fields: {
        vars: [
          {
            id: "tubes",
            kind: "table",
            label: "Tubes",
            type_uri: "airalogy.core/table",
            required: true,
            min_rows: 1,
            columns: [
              { id: "a", type_uri: "airalogy.core/decimal", required: true, params: {} },
              { id: "b", type_uri: "airalogy.core/decimal", required: true, params: {} },
              { id: "total", type_uri: "airalogy.core/decimal", required: false, params: {} },
            ],
            params: {},
          },
        ],
        steps: [{ id: "pipette", ordinal: 1, title: "Pipette reagents", checkable: true, required_check: true }],
        checks: [{ id: "controls_ok", title: "Controls verified", required: true }],
      },
      assigners: {
        nodes: [
          {
            id: "sum_row",
            scope: "row",
            table_id: "tubes",
            trigger_mode: "auto_readonly",
            inputs: ["row.a", "row.b"],
            outputs: ["row.total"],
            runtime: {
              kind: "expr-v1",
              outputs_ast: {
                "row.total": {
                  op: "binary",
                  operator: "add",
                  left: { op: "ref", path: "row.a" },
                  right: { op: "ref", path: "row.b" },
                },
              },
            },
          },
        ],
        topological_order: ["sum_row"],
      },
      ir_digest: "sha256:3333333333333333333333333333333333333333333333333333333333333333",
    };

    const wrapper = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: ir,
        mode: "entry",
        projectId: "proj_demo",
        registry,
        typeFallbacks: {},
        initialData: { tubes: [{ _row_id: "row_01", a: 3.5, b: 6.5 }] },
      },
    });

    // Steps and checks MUST start unchecked in entry mode (no auto-signoff!)
    expect(wrapper.find(".eln-step-checkbox.checked").exists()).toBe(false);
    expect((wrapper.get('[data-check-id="controls_ok"] input[type="checkbox"]').element as HTMLInputElement).checked).toBe(false);
    // Row-scoped expr-v1 computes 3.5 + 6.5 = 10 live inside var_table!
    expect(wrapper.get('[data-field-id="tubes"] td.col-derived').text()).toContain("10");
  });

  it("mounts domain plugin pages dynamically via contributes.routes.web_routes with zero hardcoded shell coupling", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ status: "ok", result: { items: [] } }),
    } as Response);
    try {
      const wrapper = mount(DomainPluginView, {
        props: {
          menuId: "measure",
          webRoutes: [
            {
              path: "/projects/:projectId/measure",
              entry_esm: "@airalogy/plugin-measure/page",
              contract: "dom-mount-v1",
              plugin_id: "airalogy.measure",
              menu_id: "measure",
            },
          ],
          orgId: "org_demo_lab",
          projectId: "proj_demo",
          protocols: [],
        },
      });
      const mounted = () => Boolean(wrapper.element.querySelector(".domain-plugin-host")?.shadowRoot?.querySelector('[data-testid="domain-measure-view"]'));
      await vi.waitFor(() => {
        expect(mounted()).toBe(true);
      });
      const route = wrapper.props().webRoutes[0]!;
      for (const invalid of [
        { plugin_version: "99.0.0" }, { entry_esm: "@missing/page" },
        { plugin_id: "unrelated.plugin" },
        { plugin_id: "acme.example", entry_esm: "@acme/airalogy-plugin-example/page" },
      ]) {
        await wrapper.setProps({ webRoutes: [{ ...route, ...invalid }] });
        await vi.waitFor(() => expect(wrapper.text()).toContain("updated plugin bundle"));
        expect(mounted()).toBe(false);
      }
      await wrapper.setProps({ webRoutes: [{ ...route, plugin_version: "1.1.0" }] });
      await vi.waitFor(() => expect(mounted()).toBe(true));

      // Switching to an unregistered menuId cleanly unmounts and shows generic fallback slot
      await wrapper.setProps({ menuId: "unknown_slot" });
      await new Promise((r) => setTimeout(r, 20));
      expect(mounted()).toBe(false);
      expect(wrapper.find('[data-testid="domain-plugin-fallback"]').exists()).toBe(true);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("mounts WidgetSlot mode='compact' in var_table, renders extension_block slots, and renders 4-mode diff widgets in RecordDiffPanel", async () => {
    const registry = createCoreWidgetRegistry();
    const ir = {
      ir_version: "1.0",
      protocol: { id: "demo.widgets-5in1", version: "1.0.0", title: "5-in-1 Contracts" },
      document: {
        blocks: [
          { kind: "var_table_slot", ref_id: "samples" },
          { kind: "extension_block_slot", ref_id: "quiz_1" },
        ],
      },
      fields: {
        vars: [
          {
            id: "samples",
            kind: "table",
            label: "Samples",
            type_uri: "airalogy.core/table",
            required: true,
            min_rows: 1,
            columns: [
              { id: "grade", type_uri: "airalogy.core/enum", required: true, params: { values: ["A", "B"] } },
              { id: "passed", type_uri: "airalogy.core/boolean", required: true, params: {} },
              { id: "ph", type_uri: "acme.example/ph-reading", required: false, params: {} },
            ],
            params: {},
          },
          {
            id: "timer_field",
            kind: "object",
            label: "Timer",
            type_uri: "airalogy.timer/countdown",
            required: false,
            params: {},
          },
        ],
        steps: [],
        checks: [],
        extension_blocks: [{ id: "quiz_1", block_uri: "acme.quiz/mcq", config: { prompt: "Check?" } }],
      },
      assigners: { nodes: [], topological_order: [] },
      ir_digest: "sha256:4444444444444444444444444444444444444444444444444444444444444444",
    };

    const wrapper = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: ir,
        mode: "entry",
        projectId: "proj_demo",
        registry,
        typeFallbacks: {
          "acme.example/ph-reading": { strategy: "text_template", template: "pH {{ph}} @ {{temp_c}}C" },
          "acme.quiz/mcq": { strategy: "text_template", template: "Answer: {{answer}}" },
        },
        initialData: {
          samples: [
            {
              _row_id: "row_01",
              grade: "A",
              passed: true,
              ph: { type_uri: "acme.example/ph-reading", ph: 7.2, temp_c: 25, calibrated: true },
            },
          ],
        },
        initialExtensionData: { quiz_1: { answer: "4" } },
      },
    });

    // 1. var_table enum renders real <select> via WidgetSlot mode="compact"
    const enumSelect = wrapper.get('[data-field-id="samples"] select');
    expect((enumSelect.element as HTMLSelectElement).value).toBe("A");
    expect(enumSelect.findAll("option").map((o) => o.text())).toContain("B");

    // 2. var_table plugin column renders deterministic fallback via WidgetSlot mode="compact" (no [object Object]!)
    expect(wrapper.get('[data-field-id="samples"]').text()).toContain("pH 7.2 @ 25C");

    // 3. extension_block slot mounts inside notebook and preserves extension_data on submit
    const extBlock = wrapper.get('[data-extension-block-id="quiz_1"]');
    expect(extBlock.text()).toContain("acme.quiz/mcq");
    expect(extBlock.text()).toContain("Answer: 4");

    await wrapper.get('[data-testid="commit-record-btn"]').trigger("click");
    const submitted = wrapper.emitted("submit")?.[0]?.[0] as Record<string, any>;
    expect(submitted.extensionData).toEqual({ quiz_1: { answer: "4" } });

    // 4. RecordDiffPanel mounts WidgetSlot mode="diff" for structured/plugin fields
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        status: "ok",
        result: {
          record_id: "rec_01",
          from_revision: 1,
          to_revision: 2,
          summary: { total_changes: 1, data_changed: 1, derived_changed: 0, artifacts_added: 0 },
          data_changes: [
            {
              field_id: "timer_field",
              label: "Timer",
              status: "modified",
              before: { type_uri: "airalogy.timer/countdown", target_seconds: 60, elapsed_seconds: 10 },
              after: { type_uri: "airalogy.timer/countdown", target_seconds: 60, elapsed_seconds: 62 },
            },
          ],
          derived_changes: [],
          step_changes: [],
          check_changes: [],
          artifacts_added: [],
          artifacts_removed: [],
        },
      }),
    } as Response);
    try {
      const diffWrap = mount(RecordDiffPanel, {
        props: {
          projectId: "proj_demo",
          recordId: "rec_01",
          revisions: [
            { revision: 1, lifecycle_state: "draft", integrity: { revision_digest: "sha256:aaa" }, audit: {} },
            { revision: 2, lifecycle_state: "committed", integrity: { revision_digest: "sha256:bbb" }, audit: {} },
          ],
          chainVerified: true,
          chainErrors: [],
          protocolIr: ir,
          registry,
          typeFallbacks: {
            "airalogy.timer/countdown": { strategy: "text_template", template: "{{elapsed_seconds}}s/{{target_seconds}}s" },
          },
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      const diffCard = diffWrap.get('[data-diff-field="timer_field"]');
      expect(diffCard.find(".widget-slot").exists()).toBe(true);
      expect(diffCard.text()).toContain("10s/60s");
      expect(diffCard.text()).toContain("62s/60s");
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("enforces Rams x Tufte UX: STANDBY on blank preview, bullet caption flush, deduplicated inline labels, assay readout, FIG. 01 lightbox, and Markdown report rendering", async () => {
    const registry = createCoreWidgetRegistry();
    const ir = {
      ir_version: "1.0",
      protocol: { id: "demo.pcr-sample-qc", version: "1.0.0", title: "PCR Sample QC" },
      document: {
        blocks: [
          { kind: "markdown", markdown: "# PCR Sample QC\n\nQuantify purified DNA prior to amplification." },
          { kind: "markdown", markdown: "- DNA Concentration:" },
          { kind: "var_slot", ref_id: "conc_ng_ul" },
          { kind: "markdown", markdown: "- Live QC Verdict:" },
          { kind: "var_slot", ref_id: "qc_pass" },
          { kind: "markdown", markdown: "Equilibration Timer (auditable plugin):" },
          { kind: "var_slot", ref_id: "eq_timer" },
          { kind: "markdown", markdown: "## Figures & Report\n\nProfile A:" },
          { kind: "var_slot", ref_id: "fig_a" },
          { kind: "markdown", markdown: "Profile B:" },
          { kind: "var_slot", ref_id: "fig_b" },
          { kind: "var_slot", ref_id: "report" },
        ],
      },
      fields: {
        vars: [
          { id: "conc_ng_ul", kind: "scalar", label: "DNA Concentration", type_uri: "airalogy.core/decimal", required: true, params: { min: 0, unit: "ng/uL" } },
          { id: "qc_pass", kind: "scalar", label: "QC Pass (expr-v1)", type_uri: "airalogy.core/boolean", required: false, params: { role: "verdict" } },
          { id: "eq_timer", kind: "object", label: "Pedestal Timer", type_uri: "airalogy.timer/countdown", required: false, params: {} },
          { id: "fig_a", kind: "object", label: "Profile A", type_uri: "airalogy.core/file-ref", required: false, params: { accept: ["image/png"] } },
          { id: "fig_b", kind: "object", label: "Profile B", type_uri: "airalogy.core/file-ref", required: false, params: { accept: ["image/png"] } },
          { id: "report", kind: "scalar", label: "Report", type_uri: "airalogy.core/string", required: false, params: {} },
        ],
        steps: [],
        checks: [],
      },
      assigners: {
        nodes: [
          {
            id: "eval_qc",
            scope: "record",
            trigger_mode: "auto_readonly",
            inputs: ["conc_ng_ul"],
            outputs: ["qc_pass"],
            runtime: {
              kind: "expr-v1",
              outputs_ast: {
                qc_pass: {
                  op: "binary",
                  operator: "gte",
                  left: { op: "ref", path: "conc_ng_ul" },
                  right: { op: "literal", value: 20 },
                },
              },
            },
          },
        ],
        topological_order: ["eval_qc"],
      },
      ir_digest: "sha256:5555555555555555555555555555555555555555555555555555555555555555",
    };

    // 1. Blank Preview mode: STANDBY (NOT false-negative crimson FAIL), bullet caption attached to rich_var, no triple label
    const preview = mount(AimdNotebookRenderer, {
      props: { protocolIr: ir, mode: "preview", registry, typeFallbacks: {} },
    });
    expect(preview.find(".eln-lead-paragraph").text()).toContain("Quantify purified DNA");
    const concChip = preview.get('[data-field-id="conc_ng_ul"]');
    expect(concChip.find(".eln-var-tag").exists()).toBe(false);
    expect(preview.get('[data-testid="inline-var-conc_ng_ul"]').attributes("placeholder")).toBe("≥ 0");
    // Blank Preview mode shows human-friendly field label instead of snake_case variable IDs
    expect(preview.get('[data-field-id="qc_pass"]').text()).toContain("STANDBY");
    expect(preview.get('[data-field-id="qc_pass"]').text()).toContain("DNA Concentration");
    expect(preview.get('[data-field-id="qc_pass"]').classes()).toContain("is-standby");
    expect(preview.findAll(".eln-list-item")[1]!.text()).not.toContain("Equilibration Timer");
    expect(preview.get('[data-field-id="eq_timer"]').text()).toContain("Equilibration Timer");

    // Typing a value in Preview sandbox transitions STANDBY -> PASS live
    await preview.get('[data-testid="inline-var-conc_ng_ul"]').setValue("42");
    expect(preview.get('[data-field-id="qc_pass"]').text()).toContain("PASS");
    expect(preview.get('[data-field-id="qc_pass"]').classes()).toContain("is-pass");

    // 2. Archive mode: Executive Assay Readout Strip + FIG. 01/02 plates + structured Markdown report (table + heading)
    const archive = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: ir,
        mode: "archive",
        registry,
        typeFallbacks: {},
        initialData: {
          conc_ng_ul: 48.5,
          fig_a: { type_uri: "airalogy.core/file-ref", artifact_id: "art_a", media_type: "image/png", sha256: "sha256:aaa111" },
          fig_b: { type_uri: "airalogy.core/file-ref", artifact_id: "art_b", media_type: "image/png", sha256: "sha256:bbb222" },
          report: "## Assay Summary\n\n| Metric | Value |\n| --- | --- |\n| Conc | 48.5 ng/uL |\n\n- Ready for cycling.",
        },
        initialDerived: { qc_pass: true },
        recordMeta: {
          record_id: "rec_demo01",
          revision: 2,
          lifecycle_state: "committed",
          integrity: { content_digest: "sha256:cccc", revision_digest: "sha256:dddd" },
        },
      },
    });
    expect(archive.get('[data-testid="executive-assay-readout"]').text()).toContain("PASS");
    expect(archive.get('[data-testid="executive-assay-readout"]').text()).toContain("2 Figures");
    expect(archive.get('[data-field-id="fig_a"]').text()).toContain("FIG. 01");
    expect(archive.get('[data-field-id="fig_b"]').text()).toContain("FIG. 02");
    expect(archive.find(".eln-report-rendered h3").text()).toContain("Assay Summary");
    expect(archive.find(".eln-report-rendered table").text()).toContain("48.5 ng/uL");
  });

  it("humanizes code jargon in Scientist View, mounts RiveVisual state indicator, and switches RecordsAgGrid between Cards and AG Grid", async () => {
    toggleTechDetails(false);
    expect(humanizeTitle("PCR Sample QC (Live expr-v1)", false)).toBe("PCR Sample QC");
    expect(humanizeTitle("PCR Sample QC (Live expr-v1)", true)).toBe("PCR Sample QC (Live expr-v1)");
    expect(humanizeEventType("acme.example.calibration_logged")).toBe("Calibration Logged");
    expect(humanizeDomain("plugin:acme.example", [{ id: "acme.example", name: "Acme pH Plugin", version: "1.0.0", description: "", kind: "type", trust_tier: "community", enabled: true, storage_schema: null }])).toBe("Acme pH");

    // RiveVisual renders state-machine indicator + guided empty-state workflow with zero errors
    const rv = mount(RiveVisual, { props: { variant: "status", state: "pass" } });
    expect(rv.get('[data-testid="rive-status-indicator"]').attributes("data-rive-state")).toBe("pass");
    expect(rv.text()).toContain("QC Passed");

    // RecordsAgGrid renders scannable Cards cleanly (hiding raw UUIDs/SHA-256 in Scientist View)
    const recWrap = mount(RecordsAgGrid, {
      props: {
        records: [
          {
            record_id: "rec_01xyz999",
            revision: 1,
            lifecycle_state: "committed",
            data: { sample_id: "QC-2026-001", conc_ng_ul: 48.5 },
            derived: { qc_pass: true },
            integrity: { content_digest: "sha256:abcdef1234567890" },
          },
        ],
        irVars: [
          { id: "sample_id", kind: "scalar", label: "Sample ID", type_uri: "airalogy.core/string", params: {} },
          { id: "conc_ng_ul", kind: "scalar", label: "DNA Concentration", type_uri: "airalogy.core/decimal", params: { unit: "ng/uL" } },
          { id: "qc_pass", kind: "scalar", label: "QC Pass (expr-v1)", type_uri: "airalogy.core/boolean", params: { role: "verdict" } },
        ],
        autoReadonlyTopIds: new Set(["qc_pass"]),
        typeFallbacks: {},
      },
    });

    await recWrap.get('[data-testid="records-view-cards-btn"]').trigger("click");
    const cardsText = recWrap.get('[data-testid="records-card-list"]').text();
    expect(cardsText).toContain("QC-2026-001");
    expect(cardsText).toContain("48.5 ng/uL");
    expect(cardsText).toContain("QC Pass: PASS");
    expect(cardsText).not.toContain("rec_01xyz999");
    expect(cardsText).not.toContain("sha256:");
    expect(cardsText).not.toContain("expr-v1");
  });

  it("parses ADR-004 Markdown-native AIMD 2.0 syntax, de-conflicts Step vs Check UI, and computes truthful Run Readiness", async () => {
    const registry = createCoreWidgetRegistry();
    const pcrTpl = PROTOCOL_TEMPLATES.find((t) => t.key === "pcr_qc")!;
    const pcrReactionTpl = PROTOCOL_TEMPLATES.find((t) => t.key === "pcr_reaction")!;

    // 1. Client-side live preview parser handles minimalist {{id}} + TOML types, fenced plugin blocks, GFM checks & GFM tables
    const qcIr = buildDraftPreviewIr(pcrTpl.files["protocol.aimd"]!, pcrTpl.files["protocol.toml"]!);
    const concVar = qcIr.fields.vars.find((v: any) => v.id === "conc_ng_ul");
    expect(concVar?.type_uri).toBe("airalogy.core/decimal");
    expect(concVar?.params?.unit).toBe("ng/uL");
    const timerVar = qcIr.fields.vars.find((v: any) => v.id === "equilibration_timer");
    expect(timerVar?.type_uri).toBe("airalogy.timer/countdown");
    expect(timerVar?.required).toBe(false);
    const step2 = qcIr.fields.steps.find((s: any) => s.id === "measure_nanodrop");
    expect(step2?.checkable).toBe(false);
    const blankCheck = qcIr.fields.checks.find((c: any) => c.id === "blank_calibrated");
    expect(blankCheck?.required).toBe(true);
    expect(blankCheck?.title).toContain("Elution buffer blank baseline calibrated");

    const rxnIr = buildDraftPreviewIr(pcrReactionTpl.files["protocol.aimd"]!, pcrReactionTpl.files["protocol.toml"]!);
    const rxnTable = rxnIr.fields.vars.find((v: any) => v.id === "reactions");
    expect(rxnTable?.kind).toBe("table");
    expect(rxnTable?.columns?.map((c: any) => c.id)).toEqual([
      "sample_id",
      "primer_fwd_ul",
      "primer_rev_ul",
      "template_dna_ul",
      "water_ul",
    ]);

    // 2. Guide (preview) mode hides Run Readiness progress and locks QC Gate checkbox read-only
    const previewWrap = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: qcIr,
        mode: "preview",
        registry,
        typeFallbacks: {},
      },
    });
    expect(previewWrap.find('[data-testid="run-readiness-rail"]').exists()).toBe(false);
    expect(previewWrap.find('.eln-heading-step[data-step-id="measure_nanodrop"] .eln-step-checkbox').exists()).toBe(false);
    expect((previewWrap.get('[data-check-id="blank_calibrated"] input[type="checkbox"]').element as HTMLInputElement).disabled).toBe(true);

    // 3. Run (entry) mode shows honest section readiness + Run Readiness (Inputs + Sign-offs) and interactive single-checkbox QC Gate
    const entryWrap = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: qcIr,
        mode: "entry",
        projectId: "proj_demo",
        registry,
        typeFallbacks: {},
      },
    });
    expect(entryWrap.find('[data-testid="run-readiness-rail"]').text()).toContain("Run Readiness");
    expect(entryWrap.find('[data-testid="run-readiness-rail"]').text()).toContain("Sign-offs 0/1");
    expect(entryWrap.get('[data-step-id="measure_nanodrop"] [data-testid="step-section-readiness"]').text()).toContain("0/");
    const checkInput = entryWrap.get('[data-check-id="blank_calibrated"] input[type="checkbox"]');
    expect((checkInput.element as HTMLInputElement).disabled).toBe(false);
    await checkInput.setValue(true);
    expect(entryWrap.find('[data-testid="run-readiness-rail"]').text()).toContain("Sign-offs 1/1");
    expect(entryWrap.get('[data-check-id="blank_calibrated"]').text()).toContain("Signed");
  });

  it("drives authoring plugin menu dynamically from active manifests and 1-click modernizes legacy AIMD syntax", () => {
    const opts = collectPluginInsertOptions(
      {
        "airalogy.core/string": { title: "String" },
        "acme.example/ph-reading": { title: "Acme pH Reading", plugin_id: "acme.example" },
      },
      {
        "acme.example/protocol-card": { title: "Calibration Card", plugin_id: "acme.example" },
      },
    );
    expect(opts.map((o) => o.uri)).toEqual(["acme.example/ph-reading", "acme.example/protocol-card"]);
    const fence = buildPluginFenceSnippet(opts[0]!, "");
    expect(fence.aimdSnippet).toContain('```acme.example/ph-reading id="ph_reading"');

    const fld = buildInputFieldSnippet({
      label: "Incubation Temp",
      type: "decimal",
      unit: "C",
      required: true,
      existingAimd: "",
      existingToml: "",
    });
    expect(fld.aimdSnippet).toBe("- Incubation Temp: {{incubation_temp}}");
    expect(fld.tomlAppend).toContain('[fields.incubation_temp]');
    expect(fld.tomlAppend).toContain('unit = "C"');

    const mod = modernizeLegacyAimd(
      'Conc: {{var|conc: decimal, label="DNA"}}\n{{var|t: acme.example/ph-reading?, label="pH"}}\n{{check|ok, title="Verified", required=true}}',
      '[protocol]\nid = "demo.legacy"\n',
    );
    expect(mod.convertedCount).toBe(3);
    expect(mod.aimd).toContain("Conc: {{conc}}");
    expect(mod.aimd).toContain('```acme.example/ph-reading id="t"');
    expect(mod.aimd).toContain("- [ ] Verified {#check:ok required}");
    expect(mod.toml).toContain("[fields.conc]");
  });

  it("isolates unsaved Run state on project/version switches and pins 4-tuple context + pending_approval in saveNotebookRecord", async () => {
    const { saveNotebookRecord } = await import("../src/api.js");
    const registry = createCoreWidgetRegistry();
    const makeIr = (version: string, digest: string, unit: string) => ({
      ir_version: "1.0",
      protocol: { id: "demo.length", version, title: `Length ${version}` },
      document: {
        blocks: [
          { kind: "markdown", markdown: "Length:" },
          { kind: "var_slot", ref_id: "length" },
        ],
      },
      fields: {
        vars: [
          { id: "length", kind: "scalar", label: "Length", type_uri: "airalogy.core/decimal", required: true, params: { unit } },
        ],
        steps: [],
        checks: [],
      },
      assigners: { nodes: [], topological_order: [] },
      ir_digest: digest,
    });

    const v1Digest = "sha256:1010101010101010101010101010101010101010101010101010101010101010";
    const v2Digest = "sha256:2020202020202020202020202020202020202020202020202020202020202020";

    const wrapper = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: makeIr("1.0.0", v1Digest, "m"),
        mode: "entry",
        projectId: "proj_A",
        registry,
        typeFallbacks: {},
      },
    });

    await wrapper.get('[data-testid="inline-var-length"]').setValue("2.5");
    expect((wrapper.get('[data-testid="inline-var-length"]').element as HTMLInputElement).value).toBe("2.5");

    // 1. Switching projectId to proj_B with identical protocol/version/digest MUST wipe unsaved form state!
    await wrapper.setProps({ projectId: "proj_B" });
    expect((wrapper.get('[data-testid="inline-var-length"]').element as HTMLInputElement).value).toBe("");

    // 2. Enter value in proj_B on v1.0.0, then switch to v2.0.0 -> unsaved state isolated again
    await wrapper.get('[data-testid="inline-var-length"]').setValue("7.25");
    await wrapper.setProps({ protocolIr: makeIr("2.0.0", v2Digest, "cm") });
    expect((wrapper.get('[data-testid="inline-var-length"]').element as HTMLInputElement).value).toBe("");

    // 3. Submitting emits pinned 4-tuple runContext and saveNotebookRecord distinguishes pending_approval from executed
    await wrapper.setProps({ protocolIr: makeIr("1.0.0", v1Digest, "m") });
    await wrapper.get('[data-testid="inline-var-length"]').setValue("2.5");
    await wrapper.get('[data-testid="commit-record-btn"]').trigger("click");
    const payload = wrapper.emitted("submit")?.[0]?.[0] as any;
    expect(payload.runContext).toEqual({
      projectId: "proj_B",
      protocolId: "demo.length",
      protocolVersion: "1.0.0",
      irDigest: v1Digest,
    });

    // Cross-project submission guard fails closed on the client before even touching fetch
    await expect(
      saveNotebookRecord({
        projectId: "proj_WRONG",
        protocolId: "demo.length",
        payload,
      }),
    ).rejects.toThrow(/Run context mismatch/);

    const fetchCalls: Array<{ url: string; body: any }> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      fetchCalls.push({ url: String(input), body });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: "pending_approval",
          operation_id: "op_review_01",
          bound_digest: "sha256:abcd",
        }),
      } as Response;
    });
    try {
      const outcome = await saveNotebookRecord({
        projectId: "proj_B",
        protocolId: "demo.length",
        protocolVersion: "1.0.0",
        irDigest: v1Digest,
        payload,
      });
      expect(fetchCalls[0]!.body.protocol_version).toBe("1.0.0");
      expect(fetchCalls[0]!.body.expected_ir_digest).toBe(v1Digest);
      expect(JSON.parse(fetchCalls[0]!.body.payload).protocol_ref).toEqual({
        id: "demo.length",
        version: "1.0.0",
        ir_digest: v1Digest,
      });
      // Review #8: pending_approval MUST NOT report that the record was saved!
      expect(outcome.status).toBe("pending_approval");
      expect(outcome.message).toContain("queued for approval");
      expect(outcome.message).not.toContain("Lab record saved");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("preserves list-prefixed checks, existing [fields.x] types, boolean defaults, and Weight (kg) column slug parity", () => {
    // Review #2: `- {{check|...}}` must NOT produce `- - [ ]`, and existing `[fields.x]` must keep `decimal` + constraints
    const migrated = modernizeLegacyAimd(
      [
        "# Legacy",
        "## Step 1 {#step:s1}",
        "Amount: {{var|x: decimal = 1.5, min=0, max=10}}",
        "Flag: {{var|flag: bool = true}}",
        '- {{check|confirmed, title="Reviewed", required=true}}',
      ].join("\n"),
      ['[protocol]', 'id = "demo.mig"', "", "[fields.x]", 'label = "Existing X"'].join("\n"),
    );
    expect(migrated.aimd).not.toContain("- - [ ]");
    expect(migrated.aimd).toContain("- [ ] Reviewed {#check:confirmed required}");
    expect(migrated.aimd).toContain("## Step 1 {#step:s1 check=true}");
    expect(migrated.toml).toContain('aimd_version = "2.0"');
    expect(migrated.toml).toContain('type = "decimal"');
    expect(migrated.toml).toContain('label = "Existing X"');
    expect(migrated.toml).toContain("default = true");
    expect(migrated.toml).not.toContain('default = "true"');
    expect(migrated.toml).toContain("min = 0");
    expect(migrated.toml).toContain("max = 10");

    // Review #5: `Weight (kg)` in GFM table header slugs to `weight_kg` and merges with `[fields.t.columns.weight_kg]`
    const previewIr = buildDraftPreviewIr(
      ["| Sample | Weight (kg) |", "| --- | --- |", "{#table:t min_rows=1}"].join("\n"),
      [
        "[protocol]",
        'id = "demo.tbl"',
        'aimd_version = "2.0"',
        "",
        "[fields.t.columns.weight_kg]",
        'type = "decimal"',
      ].join("\n"),
    );
    const tbl = previewIr.fields.vars.find((v: any) => v.id === "t");
    expect(tbl?.columns.map((c: any) => c.id)).toEqual(["sample", "weight_kg"]);
    expect(tbl?.columns[1]?.type_uri).toBe("airalogy.core/decimal");
  });

  it("emits canonical user_override provenance with JCS input_digest for auto_initial overrides and survives draft resume", async () => {
    const registry = createCoreWidgetRegistry();
    const ir = {
      ir_version: "1.0",
      protocol: { id: "demo.auto-init", version: "1.0.0", title: "Auto Initial" },
      document: {
        blocks: [
          { kind: "markdown", markdown: "Input X:" },
          { kind: "var_slot", ref_id: "x" },
          { kind: "markdown", markdown: "Suggested Y:" },
          { kind: "var_slot", ref_id: "y" },
        ],
      },
      fields: {
        vars: [
          { id: "x", kind: "scalar", label: "X", type_uri: "airalogy.core/decimal", required: true, params: {} },
          { id: "y", kind: "scalar", label: "Y", type_uri: "airalogy.core/decimal", required: true, params: {} },
        ],
        steps: [],
        checks: [],
      },
      assigners: {
        nodes: [
          {
            id: "suggest_y",
            scope: "record",
            trigger_mode: "auto_initial",
            inputs: ["x"],
            outputs: ["y"],
            runtime: {
              kind: "expr-v1",
              outputs_ast: {
                y: {
                  op: "binary",
                  operator: "add",
                  left: { op: "ref", path: "x" },
                  right: { op: "literal", value: 1 },
                },
              },
            },
          },
        ],
        topological_order: ["suggest_y"],
      },
      ir_digest: "sha256:6666666666666666666666666666666666666666666666666666666666666666",
    };

    const wrapper = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: ir,
        mode: "entry",
        projectId: "proj_demo",
        registry,
        typeFallbacks: {},
      },
    });

    await wrapper.get('[data-testid="inline-var-x"]').setValue("4");
    expect((wrapper.get('[data-testid="inline-var-y"]').element as HTMLInputElement).value).toBe("5");

    // User overrides y = 99 -> must emit y = 99 + user_override provenance on both draft and committed
    await wrapper.get('[data-testid="inline-var-y"]').setValue("99");
    await wrapper.get('[data-testid="save-draft-btn"]').trigger("click");
    await wrapper.get('[data-testid="commit-record-btn"]').trigger("click");

    const draftPayload = wrapper.emitted("submit")?.[0]?.[0] as any;
    const commitPayload = wrapper.emitted("submit")?.[1]?.[0] as any;
    for (const p of [draftPayload, commitPayload]) {
      expect(p.data).toEqual({ x: 4, y: 99 });
      expect(p.provenance.y).toMatchObject({
        source: "user_override",
        assigner_id: "suggest_y",
        stale: false,
      });
      expect(p.provenance.y.input_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    }

    // Resuming the saved draft MUST NOT clobber y = 99 back to 5!
    const resumed = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: ir,
        mode: "entry",
        projectId: "proj_demo",
        registry,
        typeFallbacks: {},
        initialData: { x: 4, y: 99 },
        initialProvenance: draftPayload.provenance,
      },
    });
    expect((resumed.get('[data-testid="inline-var-y"]').element as HTMLInputElement).value).toBe("99");
  });

  it("enforces 4 orthogonal status dimensions and Kernel-aligned Run Readiness (tables + optional checks)", async () => {
    const { computeRecordContentDigest, computeRecordRevisionDigest } = await import("@airalogy/spec/jcs");
    const registry = createCoreWidgetRegistry();

    // Protocol with:
    // - required table `samples` (`min_rows: 1`, required `mass_g` column)
    // - ONLY an optional check (`opt_note`, `required: false`)
    // - ordinary boolean derived output (`above_ten`, NO `role: "verdict"`)
    const ir = {
      ir_version: "1.0",
      protocol: { id: "demo.orthogonal", version: "1.0.0", title: "Orthogonal Dimensions" },
      document: {
        blocks: [
          { kind: "markdown", markdown: "- Scalar X:" },
          { kind: "var_slot", ref_id: "x" },
          { kind: "markdown", markdown: "- Above Ten Flag:" },
          { kind: "var_slot", ref_id: "above_ten" },
          { kind: "var_table_slot", ref_id: "samples" },
          { kind: "check_slot", ref_id: "opt_note" },
        ],
      },
      fields: {
        vars: [
          { id: "x", kind: "scalar", label: "X", type_uri: "airalogy.core/decimal", required: true, params: {} },
          { id: "above_ten", kind: "scalar", label: "Above Ten", type_uri: "airalogy.core/boolean", required: false, params: {} },
          {
            id: "samples",
            kind: "table",
            label: "Samples",
            type_uri: "airalogy.core/table",
            required: true,
            min_rows: 1,
            columns: [{ id: "mass_g", label: "Mass", type_uri: "airalogy.core/decimal", required: true, params: {} }],
            params: {},
          },
        ],
        steps: [],
        checks: [{ id: "opt_note", title: "Optional bench note", required: false }],
      },
      assigners: {
        nodes: [
          {
            id: "calc_flag",
            scope: "record",
            trigger_mode: "auto_readonly",
            inputs: ["x"],
            outputs: ["above_ten"],
            runtime: {
              kind: "expr-v1",
              outputs_ast: {
                above_ten: {
                  op: "binary",
                  operator: "gt",
                  left: { op: "ref", path: "x" },
                  right: { op: "literal", value: 10 },
                },
              },
            },
          },
        ],
        topological_order: ["calc_flag"],
      },
      ir_digest: "sha256:7777777777777777777777777777777777777777777777777777777777777777",
    };

    // 1. Entry mode: auto-created empty `min_rows=1` row MUST count as 0/2 inputs (not 1/2!), and optional check is NOT counted in Sign-offs
    const entry = mount(AimdNotebookRenderer, {
      props: { protocolIr: ir, mode: "entry", projectId: "proj_demo", registry, typeFallbacks: {} },
    });
    const railText = entry.get('[data-testid="run-readiness-rail"]').text();
    expect(railText).toContain("Inputs 0/2");
    expect(railText).not.toContain("Sign-offs");

    // Save Draft on empty auto-created table row omits `null` non-nullable `mass_g` so backend draft validation succeeds
    await entry.get('[data-testid="save-draft-btn"]').trigger("click");
    const draftEmit = entry.emitted("submit")?.[0]?.[0] as any;
    expect(draftEmit.data.samples).toEqual([{ _row_id: "row_01" }]);

    // Entering x = 15 evaluates ordinary boolean `above_ten` as `true` (NEVER `PASS`!), and Rive state is `computed` (NEVER `pass` / `QC Passed`!)
    await entry.get('[data-testid="inline-var-x"]').setValue("15");
    expect(entry.get('[data-field-id="above_ten"]').text()).toContain("true");
    expect(entry.get('[data-field-id="above_ten"]').text()).not.toContain("PASS");

    // Filling the required table cell brings Run Readiness to 2/2
    await entry.get('[data-testid="table-cell-samples-row_01-mass_g"]').setValue("1.25");
    expect(entry.get('[data-testid="run-readiness-rail"]').text()).toContain("Inputs 2/2");

    // 2. Archive mode with a DRAFT record: must display `DRAFT RECORD` & `Uncommitted Draft Snapshot`, NEVER `Verified Experimental Record`
    const draftArchive = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: ir,
        mode: "archive",
        registry,
        typeFallbacks: {},
        initialData: { x: 15, samples: [{ _row_id: "row_01", mass_g: 1.25 }] },
        initialDerived: { above_ten: true },
        recordMeta: {
          record_id: "rec_draft_01",
          revision: 1,
          lifecycle_state: "draft",
          integrity: { content_digest: "sha256:abcd", revision_digest: "sha256:ef01" },
        },
      },
    });
    expect(draftArchive.text()).toContain("DRAFT RECORD");
    expect(draftArchive.text()).toContain("Uncommitted Draft Snapshot");
    expect(draftArchive.text()).not.toContain("Verified Experimental Record");
    expect(draftArchive.text()).not.toContain("Tamper-proof signature verified");
    expect(draftArchive.text()).not.toContain("QC Passed");

    // 3. Archive mode with a COMMITTED record + full valid JCS envelope (no QC rules):
    //    verifies cryptographic integrity (`Verified Experimental Record`), but STILL does NOT invent `QC Passed`!
    const validEnvelope: Record<string, any> = {
      envelope_version: "1.0",
      record_id: "rec_commit_01",
      revision: 1,
      protocol_ref: { id: "demo.orthogonal", version: "1.0.0", ir_digest: ir.ir_digest },
      lifecycle_state: "committed",
      data: { x: 15, samples: [{ _row_id: "row_01", mass_g: 1.25 }] },
      steps: {},
      checks: { opt_note: { checked: false, annotation: null } },
      derived: { above_ten: true },
      extension_data: {},
      artifacts: [],
      provenance: {},
      audit: {
        created_at: "2026-12-11T00:00:00Z",
        created_by: "user_1",
        parent_revision_digest: null,
        comment: null,
      },
      integrity: {},
    };
    const cDigest = computeRecordContentDigest(validEnvelope);
    const rDigest = computeRecordRevisionDigest(validEnvelope, cDigest);
    validEnvelope.integrity = { content_digest: cDigest, revision_digest: rDigest };

    const verifiedArchive = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: ir,
        mode: "archive",
        registry,
        typeFallbacks: {},
        initialData: validEnvelope.data,
        initialDerived: validEnvelope.derived,
        recordMeta: validEnvelope,
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(verifiedArchive.text()).toContain("COMMITTED RECORD");
    expect(verifiedArchive.text()).toContain("Tamper-proof signature verified");
    expect(verifiedArchive.text()).toContain("Verified Experimental Record");
    expect(verifiedArchive.text()).not.toContain("QC Passed");

    // Tampering with envelope data without updating content_digest flips integrityStatus -> failed!
    const tamperedEnvelope: Record<string, any> = { ...validEnvelope, data: { ...validEnvelope.data, x: 999 } };
    const tamperedArchive = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: ir,
        mode: "archive",
        registry,
        typeFallbacks: {},
        initialData: tamperedEnvelope.data,
        initialDerived: tamperedEnvelope.derived,
        recordMeta: tamperedEnvelope,
      },
    });
    expect(tamperedArchive.text()).toContain("Signature verification failed");
    expect(tamperedArchive.text()).toContain("Integrity Verification Failed");
    expect(tamperedArchive.text()).not.toContain("Tamper-proof signature verified");
  });

  it("formats entity-ref, record-ref, file-ref, and tabular entity strings into human-readable Scientist View labels", () => {
    const fallbacks = {
      "airalogy.core/entity-ref": {
        strategy: "text_template" as const,
        template: "entity:{{entity_type}}:{{entity_id}}",
      },
    };
    const lotObj = {
      type_uri: "airalogy.core/entity-ref",
      entity_type: "inventory.lot",
      entity_id: "PEA-LINE-527-1856",
    };
    expect(humanizeFieldValue(lotObj, fallbacks, false)).toBe("PEA-LINE-527-1856");
    expect(humanizeFieldValue(lotObj, fallbacks, true)).toBe("entity:inventory.lot:PEA-LINE-527-1856");
    expect(humanizeFieldValue("entity:inventory.lot:PEA-LINE-527-1856", fallbacks, false)).toBe(
      "PEA-LINE-527-1856",
    );
    expect(
      humanizeFieldValue(
        { type_uri: "airalogy.core/file-ref", artifact_id: "art_123", filename: "gel_scan.png", media_type: "image/png" },
        fallbacks,
        false,
      ),
    ).toBe("gel_scan.png");
    expect(
      humanizeFieldValue({ type_uri: "airalogy.measure/reading", value: 12.5, unit: "mL" }, fallbacks, false),
    ).toBe("12.5 mL");
  });
});
