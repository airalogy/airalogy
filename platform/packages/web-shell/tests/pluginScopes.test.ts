import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { createCoreWidgetRegistry } from "@airalogy/plugin-sdk-web";
import type { PluginSummary } from "../src/api.js";
import PluginsView from "../src/views/PluginsView.vue";
import ProtocolBuilder from "../src/components/ProtocolBuilder.vue";
import { collectPluginInsertOptions } from "../src/utils/aimdAuthoring.js";
import { newGuide, pluginOptions } from "../src/utils/protocolBuilder.js";
import { usedProtocolComponents } from "../src/utils/protocolComponents.js";

const field = { kind: "type", uri: "example.lab/scale", title: "Scale" } as const;
const block = { kind: "block", uri: "example.deck/info-panel", title: null } as const;
function installed(id: string, info: Partial<NonNullable<PluginSummary["contributions"]>>, enabled = true): PluginSummary {
  return {
    id, name: id, enabled, kind: "hybrid", storage_schema: null, description: "", version: "1", trust_tier: "community",
    contributions: { pages: [], has_routes: false, operation_count: 0, job_count: 0, components: [], ...info },
  };
}
const plugins = [
  installed("platform", { pages: ["Notebook"] }),
  installed("service", { job_count: 1 }),
  installed("both", { components: [field], pages: ["Calibration"] }),
  installed("component", { components: [block] }, false),
];
const types = { [field.uri]: { title: field.title }, "airalogy.core/string": { title: "Text" } };

describe("Platform plugins and protocol components", () => {
  it("keeps one global switch per provider, including mixed and disabled packages", async () => {
    const view = mount(PluginsView, { props: { plugins, canManage: true } });
    const rows = () => view.findAll("article").map(row => row.attributes("data-plugin-id"));
    const filters = view.findAll(".filters button");
    expect(rows()).toHaveLength(4);
    await filters[1]!.trigger("click");
    expect(rows()).toEqual(["platform", "service", "both"]);
    await filters[2]!.trigger("click");
    expect(rows()).toEqual(["both", "component"]);
    expect(view.text()).toContain("Info Panel");
    expect(view.text()).toContain("Calibration");
    expect(view.findAll('[data-testid="toggle-plugin-both"]')).toHaveLength(1);
    await view.get('[data-testid="toggle-plugin-component"]').trigger("click");
    expect(view.emitted("toggle")).toEqual([["component", true]]);
    await view.setProps({ canManage: false });
    expect(view.find('[data-testid^="toggle-plugin-"]').exists()).toBe(false);
    view.unmount();
  });

  it("adds a field to one step without exposing switches, core types or platform pages", async () => {
    const guide = newGuide();
    const view = mount(ProtocolBuilder, { props: {
      modelValue: guide, plugins: pluginOptions(collectPluginInsertOptions(types), types, {}),
    } });
    await view.get("[aria-expanded]").trigger("click");
    expect(view.get(".choices").text()).toContain("Protocol components");
    expect(view.findAll(".choices button")).toHaveLength(1);
    await view.get(".choices button").trigger("click");
    expect(guide.steps[0]!.entries[0]?.plugin?.uri).toBe(field.uri);
    await view.get("[aria-expanded]").trigger("click");
    expect(view.get(".choices").text()).toContain("1 in this step");
    expect(view.emitted("toggle")).toBeUndefined();
    view.unmount();
  });

  it("counts only this version's fields, columns and blocks, retaining unavailable entries", () => {
    const used = usedProtocolComponents({
      vars: [{ type_uri: field.uri }, { type_uri: "airalogy.core/table", columns: [{ type_uri: field.uri }] }],
      extension_blocks: [{ block_uri: block.uri }],
    }, collectPluginInsertOptions(types), plugins);
    expect(used).toEqual([
      { ...field, count: 2, available: true },
      { ...block, title: "Info Panel", count: 1, available: false },
    ]);
    expect(usedProtocolComponents({ vars: [] }, collectPluginInsertOptions(types), plugins)).toEqual([]);
  });

  it("supports instant plugin search, status filtering, master-detail inspection, and canvas batch insert", async () => {
    const view = mount(PluginsView, { props: { plugins, canManage: true } });
    await view.get('[data-testid="plugin-search-input"]').setValue("calibration");
    expect(view.findAll("article").map((r) => r.attributes("data-plugin-id"))).toEqual(["both"]);
    expect(view.get('[data-testid="plugin-detail-panel"]').text()).toContain("Calibration");
    await view.get('[data-testid="plugin-search-input"]').setValue("");
    view.unmount();

    const multiTypes = {
      "example.demo/gender": { title: "Gender" },
      "example.demo/region": { title: "Region" },
      "example.demo/education": { title: "Education" },
    };
    const opts = pluginOptions(collectPluginInsertOptions(multiTypes, {}), multiTypes, {}).map((o) => ({
      ...o,
      provider: "Demographics",
    }));
    const otherTypes = { "example.other/timer": { title: "Timer" } };
    const allOpts = [
      ...opts,
      ...pluginOptions(collectPluginInsertOptions(otherTypes, {}), otherTypes, {}).map((o) => ({
        ...o,
        provider: "Instruments",
      })),
    ];
    const guide = newGuide();
    const builder = mount(ProtocolBuilder, { props: { modelValue: guide, plugins: allOpts } });
    await builder.get('[data-testid="open-component-library-btn"]').trigger("click");
    const demoCat = builder.findAll(".palette-cat-btn").find((b) => b.text().includes("Demographics"));
    expect(demoCat).toBeTruthy();
    await demoCat!.trigger("click");
    await builder.get('[data-testid="palette-batch-insert-btn"]').trigger("click");
    expect(guide.steps[0]!.entries).toHaveLength(3);
    expect(guide.steps[0]!.entries.every((e) => e.span === 4)).toBe(true);
    await builder.get('[data-testid="inspector-span-1/2"]').trigger("click");
    expect(guide.steps[0]!.entries[2]!.span).toBe(6);
    builder.unmount();

    // Live interactive previews render in both ComponentLibraryModal and PluginDetailPanel when registry is supplied
    const registry = createCoreWidgetRegistry();
    const previewBuilder = mount(ProtocolBuilder, {
      props: { modelValue: newGuide(), plugins: allOpts, registry },
    });
    await previewBuilder.get('[data-testid="open-component-library-btn"]').trigger("click");
    expect(previewBuilder.get('[data-testid="palette-live-preview"]').text()).toContain("LIVE INTERACTIVE PREVIEW");
    expect(previewBuilder.get('[data-testid="component-preview-stage"]').text()).toContain("Editor");
    previewBuilder.unmount();

    const previewPlugins = mount(PluginsView, {
      props: { plugins, canManage: true, registry },
    });
    await previewPlugins.get('article[data-plugin-id="both"]').trigger("click");
    expect(previewPlugins.get('[data-testid="plugin-detail-live-preview"]').text()).toContain("Scale");
    previewPlugins.unmount();
  });
});
