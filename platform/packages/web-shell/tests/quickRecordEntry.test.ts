import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createCoreWidgetRegistry } from "@airalogy/plugin-sdk-web";
import QuickRecordEntryBar from "../src/components/records/QuickRecordEntryBar.vue";

const PEA_PROTOCOL_IR = {
  ir_version: "1.0",
  protocol: {
    id: "mendel.pea-quick",
    version: "1.0.0",
    title: "Pea Pure Line Check",
  },
  document: { blocks: [] },
  fields: {
    vars: [
      { id: "line_id", kind: "scalar", label: "Line ID", type_uri: "airalogy.core/string", required: true, params: {} },
      { id: "planting_year", kind: "scalar", label: "Year", type_uri: "airalogy.core/integer", required: true, params: { min: 1850, max: 1900 } },
      { id: "flower_color", kind: "scalar", label: "Flower Color", type_uri: "airalogy.core/enum", required: true, params: { values: ["Purple", "White"] } },
      { id: "notes", kind: "scalar", label: "Field Note", type_uri: "airalogy.core/string", required: false, params: {} },
      { id: "is_pure", kind: "scalar", label: "Pure Line", type_uri: "airalogy.core/boolean", required: false, params: { role: "verdict" } },
    ],
    steps: [],
    checks: [
      { id: "self_pollinated", label: "Self-pollination confirmed", required: true },
    ],
  },
  assigners: {
    nodes: [
      {
        id: "check_pure",
        scope: "record",
        trigger_mode: "auto_readonly",
        inputs: ["planting_year"],
        outputs: ["is_pure"],
        runtime: {
          kind: "expr-v1",
          outputs_ast: {
            is_pure: {
              op: "binary",
              operator: "gte",
              left: { op: "ref", path: "planting_year" },
              right: { op: "literal", value: 1856 },
            },
          },
        },
      },
    ],
    topological_order: ["check_pure"],
  },
  ir_digest: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
};

describe("QuickRecordEntryBar (Protocol-IR Derived Rapid Data Entry)", () => {
  it("enforces field conditions during retrospective entry without blocking drafts", async () => {
    const protocolIr = {
      ...PEA_PROTOCOL_IR,
      fields: {
        ...PEA_PROTOCOL_IR.fields,
        checks: [{
          id: "season", required: true, title: "Check year",
          guard: {
            condition: PEA_PROTOCOL_IR.assigners.nodes[0]!.runtime.outputs_ast.is_pure,
            message: "Check the year against the register.",
          },
        }],
      },
    };
    const wrap = mount(QuickRecordEntryBar, {
      props: { protocolIr, orgId: "org_demo", projectId: "proj_demo", registry: createCoreWidgetRegistry(), typeFallbacks: {} },
    });
    await wrap.get('[data-testid="quick-input-line_id"]').setValue("A1");
    await wrap.get('[data-testid="quick-input-planting_year"]').setValue("1855");
    await wrap.get('[data-testid="quick-input-flower_color-opt-Purple"]').trigger("click");
    expect(wrap.get('[role="alert"]').text()).toContain("Check the year");
    expect(wrap.get('[data-testid="quick-log-commit-btn"]').attributes("disabled")).toBeDefined();
    expect(wrap.get('[data-testid="quick-log-draft-btn"]').attributes("disabled")).toBeUndefined();
    await wrap.get('[data-testid="quick-input-planting_year"]').setValue("1856");
    expect(wrap.get('[data-testid="quick-log-commit-btn"]').attributes("disabled")).toBeUndefined();
    expect(wrap.find('[role="alert"]').exists()).toBe(false);
    wrap.unmount();
  });

  it("renders segmented pills for short enums, computes live derived verdicts, pins context fields across Commit & Next, and hands off to Notebook", async () => {
    const submitted: Array<Record<string, any>> = [];
    const wrap = mount(QuickRecordEntryBar, {
      props: {
        protocolIr: PEA_PROTOCOL_IR,
        orgId: "org_demo",
        projectId: "proj_demo",
        registry: createCoreWidgetRegistry(),
        typeFallbacks: {},
        onSubmit: (payload: any, onDone: (ok: boolean) => void) => {
          submitted.push(payload);
          onDone(true);
        },
      },
    });

    // Optional field hidden by default; required fields + segmented enum pills rendered immediately
    expect(wrap.find('[data-testid="quick-input-notes"]').exists()).toBe(false);
    expect(wrap.find('[data-testid="quick-input-flower_color-opt-Purple"]').exists()).toBe(true);
    expect(wrap.get('[data-testid="quick-log-commit-btn"]').attributes("disabled")).toBeDefined();

    // Quick Log 2.0 defaults to retrospective Fast Data Log (SOP checks hidden until Guided SOP mode is toggled)
    expect(wrap.find('[data-testid="quick-check-self_pollinated"]').exists()).toBe(false);

    // Fill required fields and pin Year + Flower Color for batch entry
    await wrap.get('[data-testid="quick-input-line_id"]').setValue("LINE-5-27");
    await wrap.get('[data-testid="quick-input-planting_year"]').setValue("1856");
    await wrap.get('[data-testid="quick-input-flower_color-opt-Purple"]').trigger("click");
    await wrap.get('[data-testid="quick-pin-planting_year"]').trigger("click");
    await wrap.get('[data-testid="quick-pin-flower_color"]').trigger("click");
    await flushPromises();

    // Live expr-v1 verdict computed in-browser before commit!
    expect(wrap.text()).toContain("PASS");
    expect(wrap.get('[data-testid="quick-log-commit-btn"]').attributes("disabled")).toBeUndefined();

    // Switch to Guided SOP mode to verify human-titled required checks + signoff pinning
    await wrap.get('[data-testid="quick-log-capture-mode-toggle"]').trigger("click");
    await flushPromises();
    expect(wrap.text()).toContain("Self-pollination confirmed");
    expect(wrap.get('[data-testid="quick-log-commit-btn"]').attributes("disabled")).toBeDefined();
    await wrap.get('[data-testid="quick-check-self_pollinated"]').setValue(true);
    await wrap.get('[data-testid="quick-pin-signoffs"]').trigger("click");
    await flushPromises();
    expect(wrap.get('[data-testid="quick-log-commit-btn"]').attributes("disabled")).toBeUndefined();

    // Commit & Next logs the record, increments session badge, resets unpinned line_id, keeps pinned year & flower_color!
    await wrap.get('[data-testid="quick-log-commit-btn"]').trigger("click");
    await flushPromises();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.lifecycleState).toBe("committed");
    expect(submitted[0]!.captureMode).toBe("guided");
    expect(submitted[0]!.data).toEqual({
      line_id: "LINE-5-27",
      planting_year: 1856,
      flower_color: "Purple",
    });
    expect(submitted[0]!.checks.self_pollinated.checked).toBe(true);
    expect(wrap.get('[data-testid="quick-log-session-count"]').text()).toContain("+1 logged");

    // Unpinned line_id cleared; pinned year & flower_color preserved for instant second sample!
    expect((wrap.get('[data-testid="quick-input-line_id"]').element as HTMLInputElement).value).toBe("");
    expect((wrap.get('[data-testid="quick-input-planting_year"]').element as HTMLInputElement).value).toBe("1856");
    expect(wrap.get('[data-testid="quick-input-flower_color-opt-Purple"]').classes()).toContain("active");

    // Toggle optional field and hand off to Full Notebook with current values intact
    await wrap.get('[data-testid="quick-log-toggle-optional"]').trigger("click");
    await wrap.get('[data-testid="quick-input-notes"]').setValue("Healthy pod");
    await wrap.get('[data-testid="quick-log-open-notebook"]').trigger("click");
    const handoff = wrap.emitted("openNotebook")?.[0]?.[0] as any;
    expect(handoff.data).toEqual({
      planting_year: 1856,
      flower_color: "Purple",
      notes: "Healthy pod",
    });
  });

  it("focuses on Stage 1 for multi-stage v2.0 protocols, excludes utility widgets, and seals Stage 1 as in_progress", async () => {
    const submitted: Array<Record<string, any>> = [];
    const multiStageIr = {
      ir_version: "2.0",
      protocol: { id: "mendel.pea-cross-v2", version: "2.0.0", title: "Pea Monohybrid Cross v2" },
      document: { blocks: [] },
      stages: [
        { id: "pollination", title: "Emasculation & Pollination", ordinal: 1 },
        {
          id: "unbagging",
          title: "Unbagging Check (+7d)",
          ordinal: 2,
          schedule: { anchor: "stage_sealed", anchor_stage_id: "pollination", offset_seconds: 604800, window_after_seconds: 86400 },
        },
      ],
      fields: {
        vars: [
          {
            id: "cross_code",
            kind: "scalar",
            title: "Cross Code",
            role: "context",
            stage_id: "pollination",
            type_uri: "airalogy.core/string",
            required: true,
            params: {},
          },
          {
            id: "legacy_timer",
            kind: "scalar",
            title: "168h Timer",
            stage_id: "pollination",
            type_uri: "airalogy.timer/countdown",
            required: true,
            params: { default_target_seconds: 604800 },
          },
          {
            id: "pod_set_count",
            kind: "scalar",
            title: "Pod Set Count",
            role: "observation",
            stage_id: "unbagging",
            type_uri: "airalogy.core/integer",
            required: true,
            params: {},
          },
        ],
        steps: [],
        checks: [],
        utilities: [
          { id: "bench_timer", utility_uri: "airalogy.timer/countdown", title: "Pollen Timer", stage_id: "pollination" },
        ],
      },
      assigners: { nodes: [], topological_order: [] },
      ir_digest: "sha256:2222222222222222222222222222222222222222222222222222222222222222",
    };

    const wrap = mount(QuickRecordEntryBar, {
      props: {
        protocolIr: multiStageIr,
        orgId: "org_demo",
        projectId: "proj_demo",
        registry: createCoreWidgetRegistry(),
        typeFallbacks: {},
        onSubmit: (payload: any, onDone: (ok: boolean) => void) => {
          submitted.push(payload);
          onDone(true);
        },
      },
    });

    // Stage track defaults to Stage 1: Stage 2 field hidden, utility timer excluded from data form!
    expect(wrap.find('[data-testid="quick-log-stage-track"]').exists()).toBe(true);
    expect(wrap.find('[data-testid="quick-input-cross_code"]').exists()).toBe(true);
    expect(wrap.find('[data-testid="quick-input-pod_set_count"]').exists()).toBe(false);
    expect(wrap.find('[data-quick-field="legacy_timer"]').exists()).toBe(false);
    expect(wrap.text()).toContain("Pollen Timer");

    await wrap.get('[data-testid="quick-input-cross_code"]').setValue("MX-2026-01");
    await flushPromises();
    expect(wrap.get('[data-testid="quick-log-commit-btn"]').text()).toContain("Seal Stage 1");
    await wrap.get('[data-testid="quick-log-commit-btn"]').trigger("click");
    await flushPromises();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.lifecycleState).toBe("in_progress");
    expect(submitted[0]!.sealStageId).toBe("pollination");
    expect(submitted[0]!.captureMode).toBe("retrospective");
    expect(submitted[0]!.data).toEqual({ cross_code: "MX-2026-01" });
  });

  it("guides protocols with required var_table toward draft or Full Notebook handoff without blocking scalar entry", () => {
    const tableIr = {
      ...PEA_PROTOCOL_IR,
      fields: {
        vars: [
          { id: "batch_id", kind: "scalar", label: "Batch", type_uri: "airalogy.core/string", required: true, params: {} },
          {
            id: "measurements",
            kind: "table",
            label: "Measurements",
            required: true,
            min_rows: 1,
            columns: [{ id: "sample", type_uri: "airalogy.core/string", required: true }],
          },
        ],
        steps: [],
        checks: [],
      },
      assigners: { nodes: [], topological_order: [] },
    };

    const wrap = mount(QuickRecordEntryBar, {
      props: {
        protocolIr: tableIr,
        orgId: "org_demo",
        projectId: "proj_demo",
        registry: createCoreWidgetRegistry(),
        typeFallbacks: {},
      },
    });

    expect(wrap.find('[data-testid="quick-log-complex-hint"]').exists()).toBe(true);
    expect(wrap.get('[data-testid="quick-log-commit-btn"]').attributes("disabled")).toBeDefined();
    expect(wrap.get('[data-testid="quick-log-draft-btn"]').attributes("disabled")).toBeUndefined();
  });
});
