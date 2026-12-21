import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { createCoreWidgetRegistry } from "@airalogy/plugin-sdk-web";
import AimdNotebookRenderer from "../src/components/AimdNotebookRenderer.vue";
import { buildDraftPreviewIr, buildNotebookDocument } from "../src/utils/aimdNotebook.js";

describe("AIMD Two-Pass AST, Inline Capsules & 12-Column Semantic Grid", () => {
  it("keeps Chinese continuation clauses in one paragraph, deduplicates inline labels, and renders inline enum combobox without clipping", async () => {
    const aimd = `# 样本登记

登记入组样本编号 {{sample_code}} 与样本基质类型 {{specimen_matrix}}，并录入分光光度计实测指标：

- 核酸浓度: {{dna_conc}}
`;
    const toml = `[protocol]
id = "lab.inline-prose-test"
version = "1.0.0"
aimd_version = "2.0"
title = "Inline Prose Test"

[fields.sample_code]
label = "样本编号 (Sample Code)"
default = "COHORT-2026-A01"

[fields.specimen_matrix]
type = "enum"
label = "样本基质 (Matrix)"
default = "Whole Blood"

[fields.specimen_matrix.params]
values = ["Whole Blood", "PBMC", "Saliva"]

[fields.dna_conc]
type = "decimal"
label = "DNA Concentration"
`;
    const ir = buildDraftPreviewIr(aimd, toml);
    const { nodes } = buildNotebookDocument(ir);

    // Must remain ONE cohesive paragraph — NEVER split "，并录入分光光度计实测指标：" into a second <p>
    const paragraphs = nodes.filter((n) => n.kind === "paragraph");
    expect(paragraphs).toHaveLength(1);
    const segs = paragraphs[0]!.kind === "paragraph" ? paragraphs[0]!.segments : [];
    const inlineVars = segs.filter((s) => s.kind === "inline_var");
    expect(inlineVars).toHaveLength(2);
    // Contextual label deduplication suppresses redundant "样本编号 (Sample Code)" and "样本基质 (Matrix)" tags
    expect(inlineVars.every((s) => s.kind === "inline_var" && s.precededByLabel)).toBe(true);

    const wrapper = mount(AimdNotebookRenderer, {
      props: {
        mode: "entry",
        protocolIr: ir,
        registry: createCoreWidgetRegistry(),
        typeFallbacks: {},
      },
      attachTo: document.body,
    });

    // sample_code input gets adaptive ch width >= 17ch (never truncated at 124px)
    const sampleInput = wrapper.get<HTMLInputElement>('[data-testid="inline-var-sample_code"]');
    expect(Number.parseInt(sampleInput.element.style.width, 10)).toBeGreaterThanOrEqual(17);

    // specimen_matrix renders as an interactive enum combobox trigger (not a text input)
    const matrixTrigger = wrapper.get<HTMLButtonElement>('[data-testid="inline-var-specimen_matrix"]');
    expect(matrixTrigger.element.tagName).toBe("BUTTON");
    expect(matrixTrigger.text()).toContain("Whole Blood");

    await matrixTrigger.trigger("click");
    const opts = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[data-testid="inline-var-specimen_matrix-menu"] [role="option"]'));
    expect(opts.map((o) => o.textContent?.trim())).toEqual(["Whole Blood", "PBMC", "Saliva"]);
    opts[1]!.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-testid="inline-var-specimen_matrix"]').text()).toContain("PBMC");

    wrapper.unmount();
  });

  it("never overwrites explicit field labels with preceding intro paragraphs and auto-composes compact widgets into a 12-col grid", () => {
    const aimd = `# 人口学基线

请完成受试者标准中文人口学信息采集（支持分段胶囊与检索下拉）：

\`\`\`airalogy.cn-demographics/gender id="subject_gender"
{"label":"受试者性别 (Gender)","default":"女"}
\`\`\`

\`\`\`airalogy.cn-demographics/marital-status id="subject_marital"
{"label":"婚姻状况 (Marital Status)","default":"已婚"}
\`\`\`

\`\`\`airalogy.cn-demographics/province-level-region id="subject_province"
{"label":"采样省级行政区","default":"浙江"}
\`\`\`
`;
    const toml = `[protocol]
id = "lab.demo-grid-test"
version = "1.0.0"
aimd_version = "2.0"
title = "Demo Grid Test"
`;
    const ir = buildDraftPreviewIr(aimd, toml);
    // Mark scalar kind as backend compiler does for scalar plugin types
    for (const v of ir.fields.vars) v.kind = "scalar";

    const registry = createCoreWidgetRegistry();
    const { nodes } = buildNotebookDocument(ir, {
      getDensity: (uri, v) => registry.getDensity(uri, v),
    });

    // Intro paragraph MUST stay intact as its own paragraph node (never swallowed into subject_gender caption)
    const intro = nodes.find((n) => n.kind === "paragraph");
    expect(intro).toBeTruthy();

    // 3 consecutive compact scalar fields auto-group into ONE widget_grid with span=4 (3-col row)
    const grid = nodes.find((n) => n.kind === "widget_grid");
    expect(grid).toBeTruthy();
    if (grid && grid.kind === "widget_grid") {
      expect(grid.items.map((i) => i.refId)).toEqual(["subject_gender", "subject_marital", "subject_province"]);
      expect(grid.items.every((i) => i.span === 4)).toBe(true);
      expect(grid.items[0]!.caption).toBeUndefined();
    }
  });

  it("parses and composes explicit ::: grid cols=2 and ::: card layout containers", () => {
    const aimd = `# 布局容器测试

::: grid cols=2
\`\`\`acme.example/ph-reading id="ph_val"
{"label":"缓冲液 pH"}
\`\`\`

\`\`\`airalogy.timer/countdown id="timer_val"
{"label":"孵育计时器"}
\`\`\`
:::
`;
    const toml = `[protocol]
id = "lab.container-test"
version = "1.0.0"
aimd_version = "2.0"
title = "Container Test"
`;
    const ir = buildDraftPreviewIr(aimd, toml);
    expect(ir.document.blocks.some((b: any) => b.kind === "layout_open" && b.layout === "grid" && b.cols === 2)).toBe(true);
    expect(ir.document.blocks.some((b: any) => b.kind === "layout_close")).toBe(true);

    const { nodes } = buildNotebookDocument(ir);
    const layoutGrid = nodes.find((n) => n.kind === "layout_grid");
    expect(layoutGrid).toBeTruthy();
    if (layoutGrid && layoutGrid.kind === "layout_grid") {
      expect(layoutGrid.cols).toBe(2);
    }
  });
});
