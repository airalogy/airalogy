import { expect, it, vi } from "vitest";
import { dnaSequenceWidget, type DnaSequenceValue } from "../../../../kernel/plugins/bio/src/web/index.js";
import { genBank, readSequence } from "../../../../kernel/plugins/bio/src/web/formats.js";
import { guideFiles, newGuide, newPlugin, restoreGuide } from "../src/utils/protocolBuilder.js";
import { buildDraftPreviewIr } from "../src/utils/aimdNotebook.js";

const value: DnaSequenceValue = {
  type_uri: "airalogy.bio/dna-sequence", topology: "circular", sequence: "ACGTNNNN",
  annotations: [{ name: "示例", start: 1, end: 4, strand: -1 }],
};

it("keeps the editor mounted across host echoes and obeys protocol settings", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const ctx = { value: null, mode: "editor" as const, disabled: false, readonly: false,
    params: { allow_circular: false, max_length_bp: 4 }, onChange: vi.fn(),
    protocolDefault: { value: undefined, set: vi.fn() } };
  const handle = dnaSequenceWidget.mount(el, ctx);
  const root = el.shadowRoot!;
  const raw = root.querySelector("textarea")!;
  raw.focus();
  raw.value = "ac gt";
  raw.dispatchEvent(new Event("input"));
  const next = ctx.onChange.mock.calls[0]![0];
  expect(next.sequence).toBe("ACGT");
  handle.update({ ...ctx, value: { ...next } });
  expect(root.querySelector("textarea")).toBe(raw);
  expect(root.activeElement).toBe(raw);
  expect(root.querySelector("select")!.disabled).toBe(true);
  root.querySelector<HTMLButtonElement>("#pin")!.click();
  expect(ctx.protocolDefault.set).toHaveBeenCalledWith(next);
  raw.value += "N";
  raw.dispatchEvent(new Event("input"));
  expect(root.querySelector("#error")!.textContent).toContain("limit");
  expect(root.querySelector<HTMLButtonElement>("#pin")!.disabled).toBe(true);
  handle.update({ ...ctx, mode: "readonly", value, params: {} });
  expect(raw.hidden).toBe(true);
  expect(root.querySelector("#map")!.classList.contains("ring")).toBe(true);
  expect(root.querySelector("#features")!.textContent).toContain("示例");
  handle.unmount();
  expect(root.childNodes.length).toBe(0);
  el.remove();
});

it("reads single records, exports annotations and rejects multi-record input", () => {
  expect(readSequence(">example\nac gt\nnnnn").sequence).toBe(value.sequence);
  expect(readSequence(genBank(value))).toEqual({ sequence: value.sequence, topology: "circular" });
  expect(genBank(value)).toContain("complement(1..4)");
  expect(() => readSequence(">a\nN\n>b\nN")).toThrow();
});

it("round trips a deliberately pinned plugin value through the authoring form", () => {
  const guide = newGuide();
  guide.title = "Demo";
  const entry = newPlugin({ uri: value.type_uri, kind: "type", title: "DNA", version: 1,
    namespace: "airalogy.bio", defaultSlug: "dna", schema: {} });
  entry.plugin!.defaultValue = value;
  guide.steps[0]!.entries.push(entry);
  const files = guideFiles(guide);
  const ir = buildDraftPreviewIr(files["protocol.aimd"]!, files["protocol.toml"]!);
  expect(ir.fields.vars[0].default).toEqual(value);
  expect(guideFiles(restoreGuide(ir))).toEqual(files);
});

it("uses the ring as the only base picker and keeps the raw selection in sync", () => {
  const el = document.createElement("div");
  const ctx = { mode: "editor" as const, disabled: false, readonly: false, params: {},
    value: { ...value, sequence: "N".repeat(17) } };
  const handle = dnaSequenceWidget.mount(el, ctx);
  const root = el.shadowRoot!;
  const button = (id: string) => root.querySelector<HTMLButtonElement>("#" + id)!;
  const sector = (pos: number) => root.querySelector<SVGPathElement>(`#map [data-pos="${pos}"]`)!;
  expect(root.querySelectorAll("#map [data-pos]")).toHaveLength(17);
  expect(root.querySelectorAll("#bases button")).toHaveLength(0);
  expect(button("visual").hidden).toBe(true);
  sector(2).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  sector(5).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
  const raw = root.querySelector("textarea")!;
  expect([raw.selectionStart, raw.selectionEnd]).toEqual([1, 5]);
  expect(root.querySelectorAll('#map [aria-pressed="true"]')).toHaveLength(4);
  handle.update({ ...ctx, value: { ...ctx.value, topology: "linear" } });
  expect(root.querySelectorAll("#bases button")).toHaveLength(17);
  expect(root.querySelectorAll("#map [data-pos]")).toHaveLength(0);
  handle.unmount();
});

it("zooms long circles into bounded pages with original positions", () => {
  const el = document.createElement("div");
  const handle = dnaSequenceWidget.mount(el, { mode: "readonly", disabled: false, readonly: true,
    params: {}, value: { ...value, sequence: "N".repeat(65) } });
  const root = el.shadowRoot!;
  const button = (id: string) => root.querySelector<HTMLButtonElement>("#" + id)!;
  expect(root.querySelectorAll("#map [data-pos]")).toHaveLength(0);
  button("zoom").click();
  expect(root.querySelectorAll("#map [data-pos]")).toHaveLength(32);
  button("next").click();
  expect(root.querySelector('#map [data-pos="33"]')).toBeTruthy();
  button("next").click();
  expect(root.querySelectorAll("#map [data-pos]")).toHaveLength(1);
  expect(button("next").disabled).toBe(true);
  button("zoom").click();
  expect(button("visual").hidden).toBe(true);
  handle.unmount();
});
