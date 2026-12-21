import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkGuardSatisfied, type ProtocolIrDocument } from "@airalogy/spec";
import { RecordEngine, compileProtocolSources, checkIrCompatibility } from "../src/index.js";

const root = fileURLToPath(new URL("../../../examples/pea-genomics/", import.meta.url));
const source = (key: string, ext: string) => readFileSync(join(root, key, "protocol." + ext), "utf8");
const compile = (key: string, toml = source(key, "toml")) => compileProtocolSources(source(key, "aimd"), toml);
const tray = "04-seed";
const ir = compile(tray);
const engine = new RecordEngine(ir);
const at = "2025-04-23T10:15:00Z";
const data = {
  kind: "教学模拟",
  at,
  tray: "A",
  extent: "1–3",
  total: 3,
  round_n: 1,
  wrinkled: 1,
  shape_unknown: 1,
  yellow: 3,
  green: 0,
  colour_unknown: 0,
  memo: "第 3 格有阴影。",
};
const sign = (list: { id: string }[]) => Object.fromEntries(list.map((f) => [f.id, { checked: true }]));
const fields = ir.fields as ProtocolIrDocument["fields"];
const record = {
  record_id: "rec_" + "0".repeat(26),
  envelope_version: 2,
  revision: 1,
  protocol_ref: { id: "pea.study-04-seed", version: "1.0.0", ir_digest: ir.ir_digest },
  lifecycle_state: "committed",
  capture_mode: "guided",
  data,
  derived: {},
  provenance: {},
  extension_data: {},
  artifacts: [],
  checks: sign(fields.checks),
  steps: sign(fields.steps),
  audit: { parent_revision_digest: null, created_at: at, created_by: "test", source_channel: "web" },
};
function prepare(overrides: Record<string, unknown>) {
  return engine.sealRecord(engine.evaluateExprAssignersSync({ ...record, ...overrides }));
}
describe("Pea study notebooks", () => {
  it("compiles nine distinct guided protocols with sign-offs and calculated outputs", () => {
    const entries = readdirSync(root).filter((k) => /^0\d-/.test(k));
    expect(entries).toHaveLength(9);
    for (const k of entries) {
      const result = compile(k);
      const f = result.fields as ProtocolIrDocument["fields"];
      expect(f.steps.length).toBeGreaterThanOrEqual(3);
      expect(f.steps.every((x) => x.required_check)).toBe(true);
      expect(f.checks.length).toBeGreaterThanOrEqual(2);
      expect(f.checks.every((x) => x.required)).toBe(true);
      expect((result.assigners as ProtocolIrDocument["assigners"]).nodes.length).toBeGreaterThan(0);
    }
  });
  it("keeps separate denominators, permits unresolved observations and requires sign-off", () => {
    const sealed = prepare({});
    expect(engine.validateRecord(sealed)).toEqual([]);
    expect(sealed.derived).toMatchObject({
      shape_n: 2,
      colour_n: 3,
      shape_delta: 0,
      colour_delta: 0,
      status: "账数一致，保留待判格",
    });
    expect(engine.validateRecord(prepare({ checks: {} })).length).toBeGreaterThan(0);
    expect(engine.validateRecord(prepare({ steps: {} })).length).toBeGreaterThan(0);
  });
  it.each(["guided", "batch_import", "retrospective"])(
    "rejects signed but inconsistent counts in %s, while allowing draft recovery",
    (capture_mode) => {
      const wrong = { data: { ...data, round_n: 0 }, capture_mode };
      const sealed = prepare(wrong);
      expect(sealed.derived).toMatchObject({ shape_delta: -1, colour_delta: 0 });
      expect(engine.validateRecord(sealed)).toContainEqual(
        expect.objectContaining({ path: "checks.totals", code: "check_guard_failed" }),
      );
      expect(engine.validateRecord(prepare({ ...wrong, lifecycle_state: "draft" }))).toEqual([]);
    },
  );
  it("checks conditional measurements, including absence and the threshold boundary", () => {
    const checks = (compile("02-plant").fields as ProtocolIrDocument["fields"]).checks;
    const ok = (input: Record<string, unknown>) =>
      checks.every((c) => !c.guard || checkGuardSatisfied(c.guard.condition, input));
    const reading = { condition: "直立可测", agreement: "保留两读", height_a: 80, height_b: 81 };
    expect(ok(reading)).toBe(true);
    expect(ok({ ...reading, height_b: 81.5 })).toBe(false);
    expect(ok({ ...reading, height_b: 81.5, agreement: "安排复测" })).toBe(true);
    const broken = { condition: "顶端折断", agreement: "本次缺测" };
    expect(ok(broken)).toBe(true);
    expect(ok({ ...broken, height_b: 0 })).toBe(false);
  });
  it("rejects invalid guards and treats changed constraints as a breaking revision", () => {
    const file = source(tray, "toml");
    for (const bad of ["missing_id", "shape_delta", "0"]) {
      expect(() => compile(tray, file.replace(/^condition = .+$/m, 'condition = "' + bad + ' == 0"'))).toThrow();
    }
    expect(() => compile(tray, file.replace("[checks.totals]", "[checks.unknown]"))).toThrow();
    const tightened = compile(tray, file.replace('condition = "', 'condition = "total > 1 and '));
    expect(checkIrCompatibility(ir, tightened).suggested_bump).toBe("major");
  });
});
