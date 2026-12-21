import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createCoreWidgetRegistry } from "@airalogy/plugin-sdk-web";
import RecordsView from "../src/views/RecordsView.vue";
import { invokeCommand, type ProtocolSummary } from "../src/api.js";

vi.mock("../src/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api.js")>()),
  invokeCommand: vi.fn(),
}));

const MULTI_PROTOCOLS: ProtocolSummary[] = [
  {
    protocol_id: "mendel.pea-cross",
    version: "1.0.0",
    ir_digest: "sha256:aaa",
    title: "豌豆人工杂交与 F2 分离统计",
    csv_compatible: true,
    published_by: "user_1",
    created_at: "2026-12-14T15:08:00Z",
  },
  {
    protocol_id: "mendel.pea-pure",
    version: "1.0.0",
    ir_digest: "sha256:bbb",
    title: "豌豆纯系亲本验证",
    csv_compatible: true,
    published_by: "user_1",
    created_at: "2026-12-14T14:49:00Z",
  },
  {
    protocol_id: "demo.pcr",
    version: "1.1.0",
    ir_digest: "sha256:ccc2",
    title: "PCR Sample QC",
    csv_compatible: true,
    published_by: "user_1",
    created_at: "2026-12-14T14:40:00Z",
  },
  {
    protocol_id: "demo.pcr",
    version: "1.0.0",
    ir_digest: "sha256:ccc1",
    title: "PCR Sample QC",
    csv_compatible: true,
    published_by: "user_1",
    created_at: "2026-12-14T14:30:00Z",
  },
  {
    protocol_id: "demo.showcase",
    version: "1.0.0",
    ir_digest: "sha256:ddd",
    title: "全插件综合科研测试方案",
    csv_compatible: false,
    published_by: "user_1",
    created_at: "2026-12-14T14:20:00Z",
  },
];

describe("RecordsView multi-protocol master-detail switcher", () => {
  it("groups multi-version protocols in the left rail, filters by With data & search, separates version switching, and collapses cleanly", async () => {
    const requestedProtocols: Array<{ protocol_id: string; version?: string }> = [];
    vi.mocked(invokeCommand).mockImplementation(async (name: string, args: any) => {
      if (name === "protocols.get") {
        requestedProtocols.push({ protocol_id: args.protocol_id, version: args.version });
        const matched =
          MULTI_PROTOCOLS.find(
            (p) => p.protocol_id === args.protocol_id && (!args.version || p.version === args.version),
          ) ?? MULTI_PROTOCOLS[0]!;
        return {
          status: "executed",
          result: {
            ir: {
              ir_version: "1.0",
              protocol: { id: matched.protocol_id, version: matched.version, title: matched.title },
              document: { blocks: [] },
              fields: { vars: [], steps: [], checks: [] },
              assigners: { nodes: [], topological_order: [] },
              ir_digest: matched.ir_digest,
            },
          },
        } as any;
      }
      return { status: "executed", result: { items: [], verification: {} } } as any;
    });

    const wrap = mount(RecordsView, {
      props: {
        orgId: "org_demo",
        projectId: "proj_demo",
        protocols: MULTI_PROTOCOLS,
        protocolRecordCounts: {
          "mendel.pea-pure": 5,
          "demo.pcr": 2,
          "mendel.pea-cross": 0,
          "demo.showcase": 0,
        },
        registry: createCoreWidgetRegistry(),
        typeFallbacks: {},
      },
      global: {
        stubs: {
          RecordsAgGrid: true,
          AimdNotebookRenderer: true,
          RiveVisual: true,
          Motion: { template: "<div><slot /></div>" },
          AnimatePresence: { template: "<div><slot /></div>" },
        },
      },
    });
    await flushPromises();

    // Left rail visible on wide container; 5 rows deduplicated into 4 unique protocols
    const rail = wrap.get('[data-testid="records-protocol-rail"]');
    const items = rail.findAll('[role="option"]');
    expect(items).toHaveLength(4);
    // Protocols with runs sorted first: mendel.pea-pure (5), demo.pcr (2), then 0-run protocols
    expect(items[0]!.attributes("data-testid")).toBe("records-rail-item-mendel.pea-pure");
    expect(items[1]!.attributes("data-testid")).toBe("records-rail-item-demo.pcr");
    expect(items[1]!.text()).toContain("2 versions");

    // Filter to "With data" -> shows only the 2 active datasets
    await wrap.get('[data-testid="records-rail-filter-with-data"]').trigger("click");
    expect(rail.findAll('[role="option"]')).toHaveLength(2);

    // Search filters immediately
    await wrap.get('[data-testid="records-rail-filter-all"]').trigger("click");
    await wrap.get('[data-testid="records-rail-search"]').setValue("PCR");
    expect(rail.findAll('[role="option"]')).toHaveLength(1);
    expect(rail.find('[data-testid="records-rail-item-demo.pcr"]').exists()).toBe(true);

    // Selecting multi-version protocol demo.pcr loads v1.1.0 and exposes dedicated version selector!
    await wrap.get('[data-testid="records-rail-item-demo.pcr"]').trigger("click");
    await flushPromises();
    expect(requestedProtocols.at(-1)).toEqual({ protocol_id: "demo.pcr", version: "1.1.0" });
    expect(wrap.find('[data-testid="records-version-select"]').exists()).toBe(true);

    // Collapsing rail reveals compact searchable protocol selector + expand button
    await wrap.get('[data-testid="records-rail-collapse-btn"]').trigger("click");
    expect(wrap.find('[data-testid="records-protocol-rail"]').exists()).toBe(false);
    expect(wrap.find('[data-testid="records-protocol-select"]').exists()).toBe(true);
    expect(wrap.find('[data-testid="records-rail-expand-btn"]').exists()).toBe(true);

    // Re-expanding restores the rail
    await wrap.get('[data-testid="records-rail-expand-btn"]').trigger("click");
    expect(wrap.find('[data-testid="records-protocol-rail"]').exists()).toBe(true);
  });
});
