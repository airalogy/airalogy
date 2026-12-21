import { describe, expect, it, vi } from "vitest";
import {
  computeAdaptiveInputCh,
  createCoreWidgetRegistry,
  mountChoiceControl,
  parseDelimitedTable,
  renderSafeMarkdown,
} from "@airalogy/plugin-sdk-web";

describe("@airalogy/plugin-sdk-web Scientific Control Kit", () => {
  it("renders 2-4 options as tactile Segmented Pills with 1-click toggle", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const onChange = vi.fn();
    const handle = mountChoiceControl(host, {
      options: ["男", "女"],
      value: "男",
      mode: "editor",
      readonly: false,
      disabled: false,
      label: "性别",
      onChange,
    });

    const group = host.querySelector('[role="radiogroup"]');
    expect(group).not.toBeNull();
    const radios = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(radios.map((r) => r.textContent)).toEqual(["男", "女"]);
    expect(radios[0]!.getAttribute("aria-checked")).toBe("true");
    // No combobox trigger needed for 2-option binary choice
    expect(host.querySelector('[role="combobox"]')).toBeNull();

    radios[1]!.click();
    expect(onChange).toHaveBeenCalledWith("女");

    handle.unmount();
    host.remove();
  });

  it("renders 11+ options as a single unified Searchable Combobox (never dual select+search boxes)", async () => {
    const registry = createCoreWidgetRegistry();
    const uri = "airalogy.cn-demographics/province-level-region";
    const provinces = [
      "北京", "天津", "河北", "山西", "内蒙古", "辽宁", "吉林", "黑龙江",
      "上海", "江苏", "浙江", "安徽", "福建", "江西", "山东", "河南",
    ];
    registry.registerDerived(uri, "airalogy.core/enum", {
      title: "省级行政区",
      root_type_uri: "airalogy.core/enum",
      preset_params: { values: provinces },
      wire_value_schema: { type: "string", enum: provinces },
      density: "compact",
    });
    expect(registry.getDensity(uri)).toBe("compact");
    expect(registry.getEnumValues(uri)).toEqual(provinces);
    await registry.ensureLoaded(uri);

    const host = document.createElement("div");
    document.body.appendChild(host);
    const onChange = vi.fn();
    const handle = registry.resolve(uri).definition.mount(host, {
      mode: "editor",
      value: "天津",
      params: {},
      readonly: false,
      disabled: false,
      label: "采样省级行政区",
      onChange,
    });

    const sr = host.shadowRoot!;
    // Closed state: strictly ONE combobox trigger, ZERO exposed search inputs or orphan quick-chips
    const trigger = sr.querySelector<HTMLButtonElement>('[role="combobox"]');
    expect(trigger).not.toBeNull();
    expect(trigger!.textContent).toContain("天津");
    expect(sr.querySelector('input[type="search"]')).toBeNull();
    expect(sr.querySelector(".asdk-popover")).toBeNull();

    // Click trigger -> floating popover opens with embedded search bar
    trigger!.click();
    const search = sr.querySelector<HTMLInputElement>(".asdk-search-input");
    expect(search).not.toBeNull();
    search!.value = "浙江";
    search!.dispatchEvent(new Event("input"));

    const visibleOptions = Array.from(sr.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    expect(visibleOptions.map((o) => o.dataset.optionValue)).toEqual(["浙江"]);

    // Press Enter -> selects Zhejiang and closes popover cleanly
    search!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onChange).toHaveBeenCalledWith("浙江");
    expect(sr.querySelector(".asdk-popover")).toBeNull();
    expect(sr.querySelector('[role="combobox"]')?.textContent).toContain("浙江");

    handle.unmount();
    host.remove();
  });

  it("filters linked records within the chosen protocol and commits the clicked revision", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const onChange = vi.fn();
    const invokeCommand = vi.fn()
      .mockResolvedValueOnce({ result: { items: [{ protocol_id: "p1", title: "Seed screening", version: "1.0.0" }] } })
      .mockResolvedValue({ result: { items: [
        { record_id: "rec_1", revision: 2, data: { sample: "White flower" } },
        { record_id: "rec_2", revision: 3, data: { sample: "Violet flower" } },
        { record_id: "rec_3", revision: 1, data: { sample: "Violet flower" }, lifecycle_state: "voided" },
      ] } });
    const handle = createCoreWidgetRegistry().resolve("airalogy.core/record-ref").definition.mount(host, {
      mode: "editor", readonly: false, disabled: false, value: null, params: {},
      host: { projectId: "proj_1", invokeCommand }, onChange,
    });
    const root = host.shadowRoot!;
    const trigger = root.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    trigger.click();
    const search = root.querySelector<HTMLInputElement>(".asdk-search-input")!;
    const first = () => root.querySelector<HTMLButtonElement>('[role="option"]')!;
    await vi.waitFor(() => expect(first()).toBeTruthy());
    first().click();
    await vi.waitFor(() => expect(root.querySelectorAll('[role="option"]')).toHaveLength(2));
    expect(invokeCommand).toHaveBeenLastCalledWith("records.list", {
      project_id: "proj_1", protocol_id: "p1", protocol_version: "1.0.0",
    });
    search.value = "Violet";
    search.dispatchEvent(new Event("input"));
    expect(root.querySelectorAll('[role="option"]')).toHaveLength(1);
    first().click();
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      type_uri: "airalogy.core/record-ref", record_id: "rec_2", revision: 3,
    });
    handle.unmount();
    host.remove();
  });

  it("sizes adaptive inputs from max(value, placeholder) including CJK full-width placeholders", () => {
    const phCh = computeAdaptiveInputCh("", "实体类型 (如 sample)");
    // 5 CJK (~10.25) + 11 ASCII (~11) + 2.5 breathing room => >= 23ch
    expect(phCh).toBeGreaterThanOrEqual(23);
    // Typing a short value must NOT shrink below the placeholder width
    expect(computeAdaptiveInputCh("ab", "实体类型 (如 sample)")).toBe(phCh);
    // Typing a longer value expands beyond the placeholder width
    expect(computeAdaptiveInputCh("inventory.reagent_lot_archive", "实体类型 (如 sample)")).toBeGreaterThan(
      phCh,
    );

    const registry = createCoreWidgetRegistry();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const handle = registry.resolve("airalogy.core/entity-ref").definition.mount(host, {
      mode: "editor",
      value: null,
      params: {},
      readonly: false,
      disabled: false,
      label: "关联方案或样本库实体",
      onChange: vi.fn(),
    });

    const sr = host.shadowRoot!;
    const inputs = Array.from(sr.querySelectorAll<HTMLInputElement>("input.ref-input"));
    expect(inputs).toHaveLength(2);
    expect(inputs[0]!.placeholder).toBe("Entity type (e.g. sample)");
    const typeCh = computeAdaptiveInputCh("", "Entity type (e.g. sample)", { minCh: 12, maxCh: 34 });
    expect(inputs[0]!.style.minWidth).toContain(`${typeCh}ch`);
    expect(inputs[1]!.placeholder).toBe("Entity ID");
    const idCh = computeAdaptiveInputCh("", "Entity ID", { minCh: 10, maxCh: 32 });
    expect(inputs[1]!.style.minWidth).toContain(`${idCh}ch`);

    // Typing a longer value dynamically widens the input
    inputs[1]!.value = "lot_01jfk7000000000000000001";
    inputs[1]!.dispatchEvent(new Event("input"));
    expect(inputs[1]!.style.minWidth).toContain("31ch");

    handle.unmount();
    host.remove();
  });

  it("parses RFC-4180 CSV and TSV tables cleanly via parseDelimitedTable", () => {
    const csv = [
      'name,lot,supplier,quantity,unit,location',
      '"Pisum V01, Dwarf",V01-1854,"Ernst Benary, Erfurt",50,seeds,Bed A-01',
      '',
      '"Pisum V02 ""Early""",V02-1854,Brünn Seed House,40,seeds,Bed A-02',
    ].join("\n");
    const parsedCsv = parseDelimitedTable(csv);
    expect(parsedCsv.headers).toEqual(["name", "lot", "supplier", "quantity", "unit", "location"]);
    expect(parsedCsv.rows).toHaveLength(2);
    expect(parsedCsv.rows[0]!.name).toBe("Pisum V01, Dwarf");
    expect(parsedCsv.rows[0]!.supplier).toBe("Ernst Benary, Erfurt");
    expect(parsedCsv.rows[1]!.name).toBe('Pisum V02 "Early"');

    const tsv = "name\tlot\tquantity\nSample A\tL-1\t10\n";
    const parsedTsv = parseDelimitedTable(tsv);
    expect(parsedTsv.headers).toEqual(["name", "lot", "quantity"]);
    expect(parsedTsv.rows).toEqual([{ name: "Sample A", lot: "L-1", quantity: "10" }]);
  });

  it("renders GFM Markdown tables and nested bold+italic emphasis safely via renderSafeMarkdown", () => {
    const md = [
      "## Two-Season Ledger",
      "- **22 commercial *Pisum* varieties** passed screening.",
      "",
      "| Date | Lot | Verdict |",
      "| --- | --- | --- |",
      "| 1854-07-14 | V14-1854 | Quarantined |",
      "| 1855-07-12 | V14-ISO1 | Uniform (Constant) |",
    ].join("\n");
    const el = renderSafeMarkdown(document, md);
    expect(el.querySelector("strong em")?.textContent).toBe("Pisum");
    const tbl = el.querySelector("table.pp-md-table");
    expect(tbl).not.toBeNull();
    expect(Array.from(tbl!.querySelectorAll("th")).map((th) => th.textContent)).toEqual([
      "Date",
      "Lot",
      "Verdict",
    ]);
    expect(tbl!.querySelectorAll("tbody tr")).toHaveLength(2);
  });
});
