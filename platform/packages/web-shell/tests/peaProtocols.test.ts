import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProtocolSources } from "@airalogy/protocol-kernel";
import { createCoreWidgetRegistry } from "@airalogy/plugin-sdk-web";
import AimdNotebookRenderer from "../src/components/AimdNotebookRenderer.vue";
import { localTimeInput, notebookTime } from "../src/utils/notebookTime.js";
import { lineageLabels } from "../src/utils/humanize.js";
import { importProtocolToGuide, guideFiles } from "../src/utils/protocolBuilder.js";
import ProtocolLibraryPanel from "../src/components/protocols/ProtocolLibraryPanel.vue";

describe("Guided protocols and reference data", () => {
  it("distinguishes repeated specimen labels by source line without exposing restricted fields", () => {
    const lineage = { role: "lineage", type_uri: "airalogy.core/string" };
    const fields = [
      { ...lineage, id: "private", security: { classification: "restricted" } },
      { ...lineage, id: "family" }, { ...lineage, id: "plant" },
      { id: "line", label: "原行号", role: "input", type_uri: "airalogy.core/integer" },
    ];
    const rows = [3, 74, 75].map((line) => ({
      data: { line, private: String(line), family: "F", plant: line === 3 ? "F1-10 A1" : "F1-3 D1" },
    }));
    const labels = lineageLabels(fields, rows);
    expect(labels.fieldId).toBe("plant");
    expect(labels.title(rows[1]!.data)).toBe("F1-3 D1 · 原行号 74");
    expect(labels.title(rows[2]!.data)).toBe("F1-3 D1 · 原行号 75");
  });
  it("offers real choices and preserves local timestamp precision in the guided grid", async () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../../kernel/examples/pea-genomics/04-seed");
    const ir = compileProtocolSources(
      readFileSync(join(dir, "protocol.aimd"), "utf8"),
      readFileSync(join(dir, "protocol.toml"), "utf8"),
    );
    const at = "2025-04-24T08:16:09.000Z";
    const wrapper = mount(AimdNotebookRenderer, {
      props: {
        protocolIr: ir,
        mode: "entry",
        registry: createCoreWidgetRegistry(),
        typeFallbacks: {},
        initialData: {
          at,
          kind: "教学模拟",
          total: 3,
          round_n: 2,
          wrinkled: 0,
          shape_unknown: 0,
          yellow: 3,
          green: 0,
          colour_unknown: 0,
        },
      },
    });
    const type = wrapper.get('[data-testid="inline-var-kind"]');
    expect(type.attributes("role")).toBe("combobox");
    expect(type.text()).toContain("教学模拟");
    const time = wrapper.get('[data-testid="inline-var-at"]');
    expect(time.attributes("type")).toBe("datetime-local");
    expect(notebookTime(localTimeInput(at))).toBe(at);
    const changed = "2025-07-15T13:24";
    await time.setValue(changed);
    await wrapper.get('[data-testid="commit-record-btn"]').trigger("click");
    expect(wrapper.emitted("submit")).toBeUndefined();
    expect(wrapper.get('[role="alert"]').text()).toContain("实点粒数");
    await wrapper.get('[data-testid="save-draft-btn"]').trigger("click");
    expect(wrapper.emitted("submit")?.[0]?.[0]).toMatchObject({
      lifecycleState: "draft",
      data: { at: new Date(changed).toISOString(), kind: "教学模拟" },
    });
    await wrapper.get('[data-testid="inline-var-shape_unknown"]').setValue("1");
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    wrapper.unmount();
  });
  it("keeps source rows out of the run list and offers only record browsing", async () => {
    const groups = ["Count seeds", "Old data"].map((title, i) => {
      const p = {
        protocol_id: "lab.example-" + i,
        version: "1.0.0",
        title,
        ir_digest: "sha256:abcd",
        csv_compatible: false,
        published_by: "user_1",
        created_at: "2025-01-02T12:30:00Z",
        reference_only: i === 1,
        description: "Tally by tray",
      };
      return { protocol_id: p.protocol_id, latest: p, versions: [p] };
    });
    const wrapper = mount(ProtocolLibraryPanel, { props: { projectId: "project", groupedProtocols: groups } });
    expect(wrapper.text()).toContain("Count seeds");
    expect(wrapper.text()).toContain("Tally by tray");
    expect(wrapper.text()).not.toContain("Old data");
    await wrapper.findAll('[role="tab"]')[1]!.trigger("click");
    expect(wrapper.text()).toContain("Old data");
    expect(wrapper.text()).not.toContain("Count seeds");
    expect(wrapper.findAll(".proto-row-actions button")).toHaveLength(1);
    await wrapper.get(".proto-row-actions button").trigger("click");
    expect(wrapper.emitted("openProtocol")).toEqual([["lab.example-1", "1.0.0", "results"]]);
    wrapper.unmount();
  });
  it.each(["02-plant", "04-seed", "07-denominator", "09-locus"])(
    "keeps steps and conditional sign-offs after editing %s",
    (folder) => {
      const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../../kernel/examples/pea-genomics", folder);
      const files = Object.fromEntries(
        ["protocol.aimd", "protocol.toml"].map((k) => [k, readFileSync(join(dir, k), "utf8")]),
      );
      const compile = (src: Record<string, string>) =>
        compileProtocolSources(src["protocol.aimd"]!, src["protocol.toml"]!);
      const ir = compile(files);
      expect(() => importProtocolToGuide(ir)).toThrow(/TOML/);
      const restored = compile(guideFiles(importProtocolToGuide(ir, files)));
      expect(restored.fields).toMatchObject({
        checks: (ir.fields as any).checks,
        steps: (ir.fields as any).steps,
      });
      expect(restored.assigners).toEqual(ir.assigners);
    },
  );
});
