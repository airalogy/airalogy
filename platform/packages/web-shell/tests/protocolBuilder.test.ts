import { describe, expect, it } from "vitest";
import { fileRefWidget } from "@airalogy/plugin-sdk-web";
import { buildDraftPreviewIr, parseInlineMarkdown } from "../src/utils/aimdNotebook.js";
import { collectPluginInsertOptions } from "../src/utils/aimdAuthoring.js";
import {
  assignedFieldIds,
  canonicalProtocolId,
  guideFiles,
  importProtocolToGuide,
  missingContent,
  newEntry,
  newGuide,
  newPlugin,
  newStep,
  pluginIssue,
  pluginOptions,
  restoreGuide,
} from "../src/utils/protocolBuilder.js";

describe("Protocol builder", () => {
  it("requires a name, useful step and labeled entries", () => {
    const guide = newGuide();
    expect(missingContent(guide)).toContain("name");
    guide.title = "巡检";
    expect(missingContent(guide)).toContain("step 1");
    guide.steps[0]!.instructions = "记录读数";
    expect(missingContent(guide)).toBe("");
    guide.steps[0]!.entries.push(newEntry("string"));
    expect(missingContent(guide)).toContain("field");
  });

  it("keeps unique ids and field metadata across edits and reordering", () => {
    const guide = newGuide();
    guide.title = '设备 "A"';
    const step = guide.steps[0]!;
    const field = { ...newEntry("decimal"), label: "温度", unit: "°C", required: false };
    const check = { ...newEntry("check"), label: "已复核" };
    step.entries.push(field, check);
    const before = guideFiles(guide)["protocol.toml"]!;
    expect(before).toMatch(/id = "lab\.guide-[a-z0-9]+"/);
    expect(before).toContain(JSON.stringify(guide.title));
    expect(before).toContain('type = "decimal?"');
    expect(before).toContain('unit = "°C"');
    guide.steps.unshift({ ...newStep(), title: "开始" });
    const files = guideFiles(guide);
    expect(files["protocol.toml"]).toEqual(before);
    expect(files["protocol.aimd"]).toContain(`{{${field.id}}}`);
    expect(files["protocol.aimd"]).toContain(`已复核 {#check:${check.id} required}`);
    expect(newGuide().id).not.toEqual(guide.id);
    step.entries.shift();
    expect(JSON.stringify(guideFiles(guide))).not.toContain(field.id);
  });
});

it("restores an existing guide without changing IDs, order, units or optional checks", () => {
  const guide = restoreGuide({
    protocol: { id: "lab.guide-abc", version: "1.1.0", title: "记录" },
    fields: {
      steps: [{ id: "step_a", title: "检查" }],
      vars: [{ id: "item_b", label: "长度", type_uri: "airalogy.core/decimal", params: { unit: "cm" }, required: true }],
      checks: [{ id: "item_c", title: "完成", required: false }],
    },
    document: { blocks: [
      { kind: "markdown", markdown: "# 记录" },
      { kind: "step_slot", ref_id: "step_a" },
      { kind: "markdown", markdown: "读数" },
      { kind: "check_slot", ref_id: "item_c" },
      { kind: "var_slot", ref_id: "item_b" },
    ] },
  });
  const files = guideFiles(guide);
  expect(files["protocol.aimd"]).toContain("读数\n\n- [ ] 完成 {#check:item_c}\n\n{{item_b}}");
  expect(files["protocol.toml"]).toContain('id = "lab.guide-abc"');
  expect(files["protocol.toml"]).toContain('version = "1.1.0"');
  expect(files["protocol.toml"]).toContain('unit = "cm"');
});

it("keeps repeated plugin instances, settings and block payloads across preview and editing", () => {
  const types = {
    "example.tools/meter": {
      title: "Meter", type_version: 2,
      param_schema: { properties: { delay: { type: "integer", minimum: 0 } } },
    },
  };
  const blocks = { "example.tools/panel": { title: "Panel", block_version: 1 } };
  const options = pluginOptions(collectPluginInsertOptions(types, blocks), types, blocks);
  const guide = newGuide();
  guide.title = "Meter test";
  const meter = newPlugin(options[0]!);
  const panel = newPlugin(options[1]!);
  guide.steps[0]!.entries.push(meter, panel, newPlugin(options[0]!));
  meter.label = '校验 "A"';
  meter.required = true;
  meter.plugin!.params = { delay: -1, enabled: false };
  panel.plugin!.params = { caption: "Test" };
  expect(pluginIssue(guide, options)).toContain("at least");
  meter.plugin!.params.delay = 0;
  expect(pluginIssue(guide, options)).toBe("");
  expect(pluginIssue(guide, [])).toContain("Enable");
  const files = guideFiles(guide);
  const ir = buildDraftPreviewIr(files["protocol.aimd"]!, files["protocol.toml"]!);
  expect(ir.fields.vars[0]).toMatchObject({ label: meter.label, required: true, params: meter.plugin!.params, type_version: 2 });
  expect(ir.fields.vars[0].id).not.toEqual(ir.fields.vars[1].id);
  expect(ir.fields.extension_blocks[0].payload).toEqual(panel.plugin!.params);
  expect(guideFiles(restoreGuide(ir))).toEqual(files);
});

it("round-trips optional visual layout spans without altering guides that omit span", () => {
  const types = {
    "example.tools/meter": { title: "Meter", type_version: 1, param_schema: {} },
  };
  const options = pluginOptions(collectPluginInsertOptions(types, {}), types, {});
  const guide = newGuide();
  guide.title = "Visual Grid Test";
  const a = { ...newEntry("decimal"), label: "Temp", unit: "°C", span: 6 as const };
  const b = { ...newPlugin(options[0]!), label: "Meter", span: 4 as const };
  guide.steps[0]!.entries.push(a, b);

  const files = guideFiles(guide);
  expect(files["protocol.toml"]).toContain(`[fields.${a.id}.ui]\nspan = 6`);
  expect(files["protocol.aimd"]).toContain('"ui":{"span":4}');

  const ir = buildDraftPreviewIr(files["protocol.aimd"]!, files["protocol.toml"]!);
  const restored = restoreGuide(ir);
  expect(restored.steps[0]!.entries[0]?.span).toBe(6);
  expect(restored.steps[0]!.entries[1]?.span).toBe(4);
  expect(guideFiles(restored)).toEqual(files);
});

it("imports arbitrary AIMD 2.0 protocols (enum, integer, boolean verdict, timer plugin, repeatable table, assigners) onto the Visual Canvas", () => {
  const aimd = [
    "# Pea Monohybrid Cross",
    "",
    "## 1. Parental Setup {#step:parental_setup}",
    "- Trait Pair: {{trait_under_study}}",
    "- Maternal Lot: {{maternal_lot}}",
    "",
    '```airalogy.timer/countdown id="pollination_timer"',
    'label = "Post-Pollination Bagging Window"',
    "default_target_seconds = 86400",
    "required = false",
    "```",
    "",
    "- [ ] Bagged immediately {#check:bag_verified required}",
    "",
    "## 2. F2 Census {#step:f2_census}",
    "- Dominant Count: {{f2_dominant}}",
    "- Recessive Count: {{f2_recessive}}",
    "- Dominant Ratio: {{dominant_ratio}}",
    "- 3:1 Fit Verdict: {{fits_3to1}}",
    "",
    "| Plot {#plot_id} | Count {#plant_count: integer} |",
    "| --- | --- |",
    '{#table:plot_counts label="Per-Plot Counts" min_rows=1}',
  ].join("\n");

  const toml = [
    "[protocol]",
    'id = "mendel.pea-monohybrid-cross"',
    'version = "1.0.0"',
    'aimd_version = "2.0"',
    'kind = "airalogy.core/experiment"',
    'title = "Pea Monohybrid Cross"',
    'description = "Tracks pure-line crosses and verifies F2 3:1 segregation."',
    "",
    "[fields.trait_under_study]",
    'type = "enum"',
    'label = "Studied Trait Pair"',
    "[fields.trait_under_study.params]",
    'values = ["Round/Wrinkled", "Yellow/Green"]',
    "",
    "[fields.maternal_lot]",
    'type = "airalogy.inventory/lot-ref"',
    'label = "Maternal Seed Lot"',
    "",
    "[fields.f2_dominant]",
    'type = "integer"',
    'label = "F2 Dominant Count"',
    "",
    "[fields.f2_recessive]",
    'type = "integer"',
    'label = "F2 Recessive Count"',
    "",
    "[fields.dominant_ratio]",
    'type = "decimal"',
    'label = "Dominant Fraction"',
    "",
    "[fields.fits_3to1]",
    'type = "bool"',
    'label = "Consistent with 3:1 Ratio"',
    "[fields.fits_3to1.params]",
    'role = "verdict"',
    "",
    "[[assigners]]",
    'id = "calc_ratio"',
    'scope = "record"',
    'trigger_mode = "auto_readonly"',
    'outputs = ["dominant_ratio"]',
    'runtime = "expr-v1"',
    'expr = "f2_dominant / (f2_dominant + f2_recessive)"',
    "",
    "[[assigners]]",
    'id = "eval_fit"',
    'scope = "record"',
    'trigger_mode = "auto_readonly"',
    'outputs = ["fits_3to1"]',
    'runtime = "expr-v1"',
    'expr = "dominant_ratio >= 0.72 and dominant_ratio <= 0.78"',
  ].join("\n");

  const ir = buildDraftPreviewIr(aimd, toml);
  expect(ir._compile_error).toBeUndefined();

  const guide = importProtocolToGuide(ir, { "protocol.aimd": aimd, "protocol.toml": toml });
  expect(canonicalProtocolId(guide)).toBe("mendel.pea-monohybrid-cross");
  expect(guide.steps).toHaveLength(2);
  expect(assignedFieldIds(guide)).toEqual(new Set(["dominant_ratio", "fits_3to1"]));

  const reEmitted = guideFiles(guide);
  const reCompiled = buildDraftPreviewIr(reEmitted["protocol.aimd"]!, reEmitted["protocol.toml"]!);
  expect(reCompiled._compile_error).toBeUndefined();
  expect(reCompiled.protocol.id).toBe("mendel.pea-monohybrid-cross");
  expect(reCompiled.fields.steps).toHaveLength(2);
  expect(reCompiled.fields.checks).toHaveLength(1);
  expect(reCompiled.assigners.nodes).toHaveLength(2);
});

it("round-trips multi-line Long Text (textarea via ui.density=panel), image accept presets, Markdown images, and rich fileRefWidget CSV/image previews", () => {
  const guide = newGuide();
  guide.title = "Long Text & Media Stress Guide";
  const notes = newEntry("textarea");
  notes.label = "Experimental Observations";
  const gelImg = newEntry("file");
  gelImg.label = "Agarose Gel Figure";
  gelImg.extraParams = { accept: ["image/png", "image/jpeg"] };
  guide.steps[0]!.title = "Capture Notes & Gel";
  guide.steps[0]!.entries.push(notes, gelImg);

  const files = guideFiles(guide);
  expect(files["protocol.toml"]).toContain('density = "panel"');
  expect(files["protocol.toml"]).toContain('accept = ["image/png", "image/jpeg"]');

  const ir = buildDraftPreviewIr(files["protocol.aimd"]!, files["protocol.toml"]!);
  expect(ir._compile_error).toBeUndefined();
  expect(restoreGuide(ir).steps[0]!.entries[0]?.type).toBe("textarea");
  expect(importProtocolToGuide(ir, files).steps[0]!.entries[0]?.type).toBe("textarea");

  const mdSpans = parseInlineMarkdown(
    "See ![Gel Ladder Reference](/api/artifacts/art_123/content) and ignore ![bad](javascript:alert(1)).",
  );
  expect(mdSpans.some((s) => s.kind === "image" && s.text === "Gel Ladder Reference" && s.src === "/api/artifacts/art_123/content")).toBe(true);
  expect(mdSpans.some((s) => s.kind === "image" && s.src?.startsWith("javascript:"))).toBe(false);

  const hostEl = document.createElement("div");
  const handle = fileRefWidget.mount(hostEl, {
    mode: "editor",
    readonly: false,
    disabled: false,
    params: {},
    value: {
      type_uri: "airalogy.core/file-ref",
      artifact_id: "art_01j00000000000000000000001",
      media_type: "text/csv",
      sha256: `sha256:${"a".repeat(64)}`,
      filename: "qpcr_96well_batch_run.csv",
      size_bytes: 3612,
      text_snippet: "well,sample_id,ct_value\nA01,SMP-001,18.42\nA02,SMP-002,19.15\n",
    },
    host: {
      uploadArtifact: async (f) => ({
        artifact_id: "art_01j00000000000000000000002",
        filename: f.name,
        media_type: f.type || "text/csv",
        size_bytes: f.size,
        sha256: `sha256:${"b".repeat(64)}`,
      }),
      getArtifactUrl: (id) => `/api/artifacts/${id}/content`,
    },
    onChange: () => {},
  });
  expect(hostEl.textContent).toContain("qpcr_96well_batch_run.csv");
  expect(hostEl.textContent).toContain("3.5 KB");
  expect(hostEl.querySelector(".airalogy-fileref-preview-table")).toBeTruthy();
  expect(hostEl.textContent).toContain("SMP-001");
  handle.unmount();
});
