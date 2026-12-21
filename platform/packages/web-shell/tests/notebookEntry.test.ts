import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { createCoreWidgetRegistry } from "@airalogy/plugin-sdk-web";
import AimdNotebookRenderer from "../src/components/AimdNotebookRenderer.vue";
import ProtocolAuthorPanel from "../src/components/protocols/ProtocolAuthorPanel.vue";
import { buildDraftPreviewIr } from "../src/utils/aimdNotebook.js";
import { guideFiles, newEntry, newGuide } from "../src/utils/protocolBuilder.js";
import { previewNumbers, recentEntryValues, type EntryRow } from "../src/utils/notebookEntry.js";

const fields = [
  ["batch", "Batch", "string"],
  ["location", "Location", "string"],
  ["first", "First", "integer"],
  ["second", "Second", "integer"],
  ["total", "Total", "integer"],
  ["notes", "Notes", "string"],
] as const;
const ir = {
  protocol: { id: "demo.entry", version: "1.0.0", title: "Sample entry" },
  ir_digest: "digest",
  fields: {
    vars: fields.map(([id, label, type]) => ({
      id, label, kind: "scalar", type_uri: "airalogy.core/" + type,
      params: type === "integer" ? { min: 0, max: 500 } : {},
    })),
    checks: [], steps: [],
  },
  document: {
    blocks: fields.flatMap(([id, label]) => [
      { kind: "markdown", markdown: "- " + label + ": " },
      { kind: "var_slot", ref_id: id },
    ]),
  },
  assigners: {
    nodes: [{
      id: "sum", scope: "record", trigger_mode: "auto_readonly",
      inputs: ["first", "second"], outputs: ["total"],
      runtime: { kind: "expr-v1", outputs_ast: { total: {
        op: "binary", operator: "add",
        left: { op: "ref", path: "first" }, right: { op: "ref", path: "second" },
      } } },
    }],
    topological_order: ["sum"],
  },
};
const record = {
  record_id: "one", lifecycle_state: "committed",
  protocol_ref: { id: ir.protocol.id, version: ir.protocol.version, ir_digest: ir.ir_digest },
  data: { batch: "A", location: "North", first: 20, second: 11, notes: "Do not copy" },
};
const checked = {
  one: { integrity_verified: true, content_digest_verified: true, revision_digest_verified: true, chain_verified: true },
};
function notebook(mode: "preview" | "entry" | "archive") {
  return mount(AimdNotebookRenderer, {
    attachTo: document.body,
    props: {
      mode, protocolIr: ir, registry: createCoreWidgetRegistry(), typeFallbacks: {},
      recentValues: recentEntryValues(ir, [record], checked),
    },
  });
}

describe("Notebook manual entry", () => {
  it("tries values, previews paste and evaluates on the canvas without editing or publishing the guide", async () => {
    const guide = newGuide();
    guide.title = "Test form";
    const step = guide.steps[0]!;
    step.title = "Count items";
    step.instructions = "Keep these instructions.";
    step.entries = [
      { ...newEntry("string"), id: "batch_id", label: "batch_id" },
      { ...newEntry("integer"), id: "first", label: "First", defaultValue: 2 },
      { ...newEntry("integer"), id: "second", label: "Second" },
      { ...newEntry("integer"), id: "total", label: "Total" },
      { ...newEntry("string"), id: "note", label: "Comments" },
      { ...newEntry("integer"), id: "last", label: "Last" },
    ];
    guide.assignerBlocks = [{
      outputs: ["total"],
      toml: [
        "[[assigners]]", 'id = "sum"', 'scope = "record"', 'trigger_mode = "auto_readonly"',
        'outputs = ["total"]', 'runtime = "expr-v1"', 'expr = "first + second"',
      ].join("\n"),
    }];
    const files = guideFiles(guide);
    const draftLiveIr = buildDraftPreviewIr(files["protocol.aimd"]!, files["protocol.toml"]!);
    expect(draftLiveIr._compile_error).toBeUndefined();
    const wrapper = mount(ProtocolAuthorPanel, {
      attachTo: document.body,
      props: {
        orgId: "org", projectId: "project", guided: true, guide, revision: { base: "0.9.0", draft: guide },
        selectedTemplateKey: "", draftFiles: files, builderOptions: [], pluginInsertOptions: [],
        guidance: "", draftPending: false, draftFailed: false, showLivePreview: true, draftLiveIr,
        protocolDefaults: {}, authorCompileError: null, previewResult: null, modernizingAimd: false,
        submittingDry: false, submittingPub: false, registry: createCoreWidgetRegistry(), typeFallbacks: {},
      },
    });
    const canvas = wrapper.get('[data-testid="visual-protocol-canvas"]');
    const input = (id: string) => canvas.get<HTMLInputElement>('[data-entry="' + id + '"]');
    const result = () => canvas.get('output[data-field-id="total"]').text();
    expect(input("first").element.value).toBe("2");
    expect(canvas.find('[data-entry="total"]').exists()).toBe(false);
    await input("batch_id").trigger("click");
    expect(canvas.text()).not.toContain("Block Properties");
    await input("batch_id").setValue("Example");
    await input("batch_id").trigger("keydown", { key: "Enter" });
    expect(document.activeElement).toBe(input("first").element);
    await canvas.get('[aria-label="Set Second to zero"]').trigger("click");
    expect(result()).toBe("2");
    await canvas.get('[aria-label="Increase Second"]').trigger("click");
    expect(result()).toBe("3");
    await canvas.get(".entry-tools button").trigger("click");
    await canvas.get("textarea[aria-label='Paste values']").setValue("5\n6\n9");
    expect(canvas.get('[role="alert"]').text()).toContain("Too many");
    await canvas.get("textarea[aria-label='Paste values']").setValue("5\n6");
    expect(canvas.findAll(".paste-review")).toHaveLength(2);
    expect(input("first").element.value).toBe("2");
    await wrapper.setProps({ draftLiveIr: { ...draftLiveIr } });
    await canvas.get(".paste-actions .btn-primary").trigger("click");
    expect(result()).toBe("11");
    expect(input("second").element.value).toBe("6");
    await input("second").trigger("keydown", { key: "Enter" });
    expect(document.activeElement).toBe(input("note").element);
    await input("note").trigger("keydown", { key: "Enter", shiftKey: true });
    expect(document.activeElement).toBe(input("second").element);
    expect(canvas.text()).not.toContain("Block Properties");
    expect(wrapper.find('[data-testid="author-live-notebook-preview"]').exists()).toBe(false);
    expect(guideFiles(guide)).toEqual(files);
    await canvas.get('[aria-label="Reset test values"]').trigger("click");
    expect(input("first").element.value).toBe("2");
    expect(input("second").element.value).toBe("");
    expect(input("batch_id").element.value).toBe("");
    expect(result()).toBe("—");
    await input("first").trigger("paste", { clipboardData: { getData: () => "17\t11" } });
    expect(canvas.findAll(".paste-review")).toHaveLength(2);
    await canvas.get('[aria-label="Cancel paste"]').trigger("click");
    expect(input("first").element.value).toBe("2");
    await canvas.get('[aria-label="Step 1 item 2"]').trigger("click");
    expect(canvas.text()).toContain("Block Properties");
    await wrapper.get('[data-testid="author-tab-sandbox"]').trigger("click");
    const preview = wrapper.get('[data-testid="author-live-notebook-preview"]');
    expect(preview.text()).toContain(step.instructions);
    expect(preview.text()).toContain("Batch ID");
    await preview.get('[aria-label="Increase First"]').trigger("click");
    expect(preview.get<HTMLInputElement>('[data-entry="first"]').element.value).toBe("3");
    await preview.get('[data-entry="first"]').trigger("paste", { clipboardData: { getData: () => "5\t6" } });
    expect(preview.findAll(".paste-review")).toHaveLength(2);
    await preview.get(".paste-actions .btn-primary").trigger("click");
    expect(preview.get<HTMLInputElement>('[data-entry="second"]').element.value).toBe("6");
    await wrapper.get('[data-testid="author-tab-canvas"]').trigger("click");
    expect(guideFiles(guide)).toEqual(files);
    expect(wrapper.emitted("publish")).toBeUndefined();
    wrapper.unmount();
  });

  it("keeps sentences and archived or compact previews in the original flow", () => {
    const slots = [{ kind: "var_slot", ref_id: "first" }, { kind: "var_slot", ref_id: "second" }];
    for (const { mode, compact, blocks } of [
      { mode: "entry", compact: false, blocks: [slots[0], { kind: "markdown", markdown: "plus" }, slots[1]] },
      { mode: "archive", compact: false, blocks: slots },
      { mode: "preview", compact: true, blocks: slots },
    ] as const) {
      const wrapper = mount(AimdNotebookRenderer, { props: {
        mode, compact, protocolIr: { ...ir, document: { blocks } }, registry: createCoreWidgetRegistry(), typeFallbacks: {},
      } });
      expect(wrapper.find(".entry-list").exists()).toBe(false);
      expect(wrapper.findAll(".eln-inline-var")).toHaveLength(2);
      wrapper.unmount();
    }
  });

  it("offers only reviewed, non-sensitive short text from matching committed results", () => {
    const values = recentEntryValues(ir, [
      { ...record, lifecycle_state: "draft", data: { batch: "draft" } },
      { ...record, record_id: "unverified", data: { batch: "unknown" } },
      { ...record, protocol_ref: { ...record.protocol_ref, ir_digest: "old" }, data: { batch: "old" } },
      record, record,
    ], checked);
    expect([...values]).toEqual([["batch", ["A"]], ["location", ["North"]]]);
    const secured = { ...ir, fields: { vars: ir.fields.vars.map(f => ({ ...f, security: { classification: "sensitive" } })) } };
    expect(recentEntryValues(secured, [record], checked).size).toBe(0);
  });

  it("keeps per-field settings in published versions and supports a single numeric field", async () => {
    const published = {
      ...ir, document: { blocks: [{ kind: "var_slot", ref_id: "first" }] },
      fields: { ...ir.fields, vars: ir.fields.vars.map(field => ({
        ...field, params: { ...field.params, recent_values: field.id !== "batch" },
      })) },
    };
    const recentValues = recentEntryValues(published, [record], checked);
    expect(recentValues.has("batch")).toBe(false);
    expect(recentValues.has("notes")).toBe(false);
    expect(recentValues.get("first")).toEqual(["20"]);
    const view = mount(AimdNotebookRenderer, { props: {
      mode: "entry", protocolIr: published, recentValues, registry: createCoreWidgetRegistry(), typeFallbacks: {},
    } });
    await view.get('[aria-label="Recent values for First"]').trigger("click");
    await view.get('[role="option"]').trigger("click");
    expect(view.get<HTMLInputElement>('[data-entry="first"]').element.value).toBe("20");
    view.unmount();
  });

  it("checks the original version plus the current field type, units and constraints before offering history", () => {
    const guide = newGuide();
    guide.protocolId = ir.protocol.id;
    guide.version = "1.1.0";
    guide.steps[0]!.entries = [
      { ...newEntry("string"), id: "batch", extraParams: { min_length: 4 } },
      { ...newEntry("integer"), id: "first", unit: "kg", extraParams: { recent_values: true } },
      { ...newEntry("string"), id: "second" },
      { ...newEntry("string"), id: "location" },
    ];
    expect([...recentEntryValues(ir, [record], checked, guide)]).toEqual([["location", ["North"]]]);
    const other = { ...record, protocol_ref: { ...record.protocol_ref, version: "0.9.0" } };
    expect(recentEntryValues(ir, [other], checked, guide).size).toBe(0);
    guide.protocolId = "unrelated.form";
    expect(recentEntryValues(ir, [record], checked, guide).size).toBe(0);
  });

  it.each(["entry", "preview"] as const)("supports explicit picks, steppers and a reviewed paste in %s", async (mode) => {
    const wrapper = notebook(mode);
    const input = (id: string) => wrapper.get<HTMLInputElement>('[data-entry="' + id + '"]');
    expect(input("batch").element.value).toBe("");
    await wrapper.get('[aria-label="Recent values for Batch"]').trigger("click");
    expect(wrapper.get('[role="listbox"]').attributes("popover")).toBe("manual");
    await wrapper.get('[role="option"]').trigger("click");
    expect(input("batch").element.value).toBe("A");
    expect(input("location").element.value).toBe("");
    await input("batch").trigger("keydown", { key: "Enter" });
    expect(document.activeElement).toBe(input("location").element);
    await input("location").trigger("keydown", { key: "ArrowDown" });
    await input("location").trigger("keydown", { key: "Enter" });
    expect(input("location").element.value).toBe("North");
    expect(input("first").element.value).toBe("");
    expect(wrapper.find('[data-entry="total"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Set First to zero"]').trigger("click");
    expect(input("first").element.value).toBe("0");
    await wrapper.get('[aria-label="Increase First"]').trigger("click");
    expect(input("first").element.value).toBe("1");
    await wrapper.get('[aria-label="Decrease First"]').trigger("click");
    expect(input("first").element.value).toBe("0");
    expect(wrapper.get('[aria-label="Decrease First"]').attributes("disabled")).toBeDefined();
    await input("first").trigger("paste", { clipboardData: { getData: () => "18\t3\r\n" } });
    expect(wrapper.findAll(".paste-review")).toHaveLength(2);
    expect(input("first").element.value).toBe("0");
    expect(input("second").element.value).toBe("");
    await wrapper.get(".paste-actions .btn-primary").trigger("click");
    expect(input("first").element.value).toBe("18");
    expect(input("second").element.value).toBe("3");
    expect(wrapper.get('[data-field-id="total"]').text()).toContain("21");
    expect(wrapper.emitted("submit")).toBeUndefined();
    await input("first").trigger("paste", { clipboardData: { getData: () => "8\n2\n3" } });
    expect(wrapper.get('[role="alert"]').text()).toContain("Too many");
    expect(wrapper.get(".paste-actions .btn-primary").attributes("disabled")).toBeDefined();
    await wrapper.get('[aria-label="Cancel paste"]').trigger("click");
    expect(input("first").element.value).toBe("18");
    await input("first").setValue("1.5");
    expect(input("first").element.value).toBe("1.5");
    wrapper.unmount();
  });

  it("rejects invalid, out-of-range or ambiguous spreadsheet input without shifting cells", () => {
    const integer: EntryRow = {
      id: "first", label: "First", hint: "", kind: "integer", field: ir.fields.vars[2]!,
      segment: { kind: "inline_var", refId: "first" },
    };
    const rows = [integer, integer, integer];
    for (const raw of ["2\t\t1", "0\n4.5", "2\n-1", "501\n0", "2\t3\n5\t6", "0x10", "1,500", "=7+8"]) {
      expect(previewNumbers(rows, raw).error).toBeTruthy();
    }
    expect(previewNumbers(rows, "7\r\n0\r\n5\r\n").changes?.map(v => v.value)).toEqual([7, 0, 5]);
  });

  it("preserves read-only archived lists", () => {
    const wrapper = notebook("archive");
    expect(wrapper.find(".entry-list").exists()).toBe(false);
    expect(wrapper.find(".eln-list").exists()).toBe(true);
    wrapper.unmount();
  });
});
