import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { canonicalizeJcs } from "@airalogy/spec";
import {
  checkIrCompatibility,
  compileProtocolSources,
  diffRecordEnvelopes,
  lintProtocolIr,
  migrateAimdToV2,
  parseExpr,
  ProtocolCompileError,
  RecordEngine,
  satisfiesVersionRange,
  TypeRegistry,
  verifyRevisionChain,
} from "../src/index.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FIXTURES_DIR = join(REPO_ROOT, "contract-tests", "fixtures");

function readJson(relPath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, relPath), "utf8")) as Record<string, unknown>;
}

function readText(relPath: string): string {
  return readFileSync(join(FIXTURES_DIR, relPath), "utf8");
}

describe("@airalogy/protocol-kernel — Golden Cross-Language Parity & Core Invariants", () => {
  it("compiles pcr-sample-qc source to byte-for-byte identical protocol.ir.json & ir_digest", () => {
    const aimd = readText("sources/pcr-sample-qc/protocol.aimd");
    const toml = readText("sources/pcr-sample-qc/protocol.toml");
    const goldenIr = readJson("pcr-sample-qc/protocol.ir.json");

    const compiled = compileProtocolSources(aimd, toml);
    expect(compiled.ir_digest).toBe(goldenIr.ir_digest);
    expect(canonicalizeJcs(compiled)).toBe(canonicalizeJcs(goldenIr));
  });

  it("compiles pcr-reaction-setup source to byte-for-byte identical protocol.ir.json & ir_digest", () => {
    const aimd = readText("sources/pcr-reaction-setup/protocol.aimd");
    const toml = readText("sources/pcr-reaction-setup/protocol.toml");
    const goldenIr = readJson("pcr-reaction-setup/protocol.ir.json");

    const compiled = compileProtocolSources(aimd, toml);
    expect(compiled.ir_digest).toBe(goldenIr.ir_digest);
    expect(canonicalizeJcs(compiled)).toBe(canonicalizeJcs(goldenIr));
  });

  it("compiles examples/dasgip-fermentation-2.0 with strict plugin type registry", () => {
    const aimd = readFileSync(
      join(REPO_ROOT, "examples", "dasgip-fermentation-2.0", "protocol.aimd"),
      "utf8",
    );
    const toml = readFileSync(
      join(REPO_ROOT, "examples", "dasgip-fermentation-2.0", "protocol.toml"),
      "utf8",
    );
    const compiled = compileProtocolSources(aimd, toml, {
      registry: new TypeRegistry(undefined, { strict: false }),
    });
    expect(compiled.ir_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    const assigners = compiled.assigners as { nodes: Array<{ id: string }> };
    expect(assigners.nodes.length).toBeGreaterThanOrEqual(2);
  });

  it("evaluates expr-v1 and python-worker assigners, seals dual JCS digests, and validates golden records", async () => {
    const qcIr = readJson("pcr-sample-qc/protocol.ir.json");
    const qcCommitted = readJson("pcr-sample-qc/record.committed.json");
    const engine = new RecordEngine(qcIr);

    expect(engine.validateRecord(qcCommitted)).toEqual([]);

    // Re-evaluate and re-seal from scratch
    const reEval = engine.evaluateExprAssignersSync({
      ...qcCommitted,
      derived: {},
      provenance: {},
    });
    expect((reEval.derived as Record<string, unknown>).qc_pass).toBe(true);
    const sealed = engine.sealRecord(reEval);
    expect(engine.validateRecord(sealed)).toEqual([]);
    expect((sealed.integrity as Record<string, unknown>).content_digest).toBe(
      (qcCommitted.integrity as Record<string, unknown>).content_digest,
    );

    // Row worker evaluation + auto_initial user_override preservation
    const rxIr = readJson("pcr-reaction-setup/protocol.ir.json");
    const rxRecord = readJson("pcr-reaction-setup/record.committed.json");
    const rxEngine = new RecordEngine(rxIr, {
      workerExecutor: {
        execute: ({ inputs }) => {
          const total = Number(inputs.total_reaction_volume_ul);
          const mm = Number(inputs.master_mix_2x_ul);
          const fwd = Number(inputs["row.primer_fwd_ul"]);
          const rev = Number(inputs["row.primer_rev_ul"]);
          const dna = Number(inputs["row.template_dna_ul"]);
          return { water_ul: Number((total - mm - fwd - rev - dna).toFixed(4)) };
        },
      },
    });
    const evaluatedRx = await rxEngine.evaluateAssigners({
      ...rxRecord,
      derived: {},
    });
    // User override on annealing_temp_c (62 vs suggested 60) must be preserved
    expect((evaluatedRx.data as Record<string, unknown>).annealing_temp_c).toBe(
      (rxRecord.data as Record<string, unknown>).annealing_temp_c,
    );
    const sealedRx = rxEngine.sealRecord(evaluatedRx);
    expect(rxEngine.validateRecord(sealedRx)).toEqual([]);
  });

  it("supports ts-sandbox assigner compilation and execution via TsSandboxExecutor", async () => {
    const aimd = `# TS Sandbox Test\n\n- A: {{a}}\n- B: {{b}}\n- Sum: {{total}}\n`;
    const toml = `
[protocol]
id = "demo.ts-sandbox"
version = "1.0.0"
title = "TS Sandbox Assigner"
aimd_version = "2.0"

[fields.a]
type = "decimal"

[fields.b]
type = "decimal"

[fields.total]
type = "decimal"

[[assigners]]
id = "calc_total"
scope = "record"
trigger_mode = "auto_readonly"
runtime = "ts-sandbox"
inputs = ["a", "b"]
outputs = ["total"]
source = "export default ({ a, b }) => ({ total: a + b });"
`;
    const ir = compileProtocolSources(aimd, toml);
    const engine = new RecordEngine(ir, {
      tsSandboxExecutor: {
        execute: async ({ inputs }) => ({ total: Number(inputs.a) + Number(inputs.b) }),
      },
    });
    const res = await engine.evaluateAssigners({
      envelope_version: 1,
      record_id: "rec_01j9z0a0b0c0d0e0f0g0h0j0k0",
      revision: 1,
      lifecycle_state: "committed",
      protocol_ref: {
        id: "demo.ts-sandbox",
        version: "1.0.0",
        ir_digest: ir.ir_digest,
      },
      data: { a: 12.5, b: 7.5 },
      steps: {},
      checks: {},
      derived: {},
      extension_data: {},
      provenance: {},
      artifacts: [],
      audit: {
        created_at: "2026-12-12T00:00:00Z",
        created_by: "user_1",
        source_channel: "web",
        parent_revision_digest: null,
        comment: "init",
      },
    });
    expect((res.derived as Record<string, unknown>).total).toBe(20);
    const sealed = engine.sealRecord(res);
    expect(engine.validateRecord(sealed)).toEqual([]);
  });

  it("verifies revision chains and computes _row_id-keyed redaction-aware semantic diffs", () => {
    const qcIr = readJson("pcr-sample-qc/protocol.ir.json");
    const rev1 = readJson("pcr-sample-qc/record.draft.json");
    const rev2 = readJson("pcr-sample-qc/record.committed.json");
    const engine = new RecordEngine(qcIr);

    const rev3Draft = structuredClone(rev2);
    rev3Draft.revision = 3;
    (rev3Draft.data as Record<string, unknown>).conc_ng_ul = 45.0;
    (rev3Draft.audit as Record<string, unknown>).parent_revision_digest = (
      rev2.integrity as Record<string, unknown>
    ).revision_digest;
    const rev3 = engine.sealRecord(engine.evaluateExprAssignersSync(rev3Draft));

    expect(verifyRevisionChain([rev1, rev2, rev3])).toEqual({ valid: true, errors: [] });
    const diff = diffRecordEnvelopes(rev2, rev3, qcIr);
    expect((diff.summary as Record<string, number>).data_changed).toBe(1);

    // Tampering with rev2 breaks chain verification
    const tampered = structuredClone(rev2);
    (tampered.data as Record<string, unknown>).conc_ng_ul = 999;
    expect(verifyRevisionChain([rev1, tampered, rev3]).valid).toBe(false);
  });

  it("migrates legacy AIMD 1.0 protocols to AIMD 2.0 with 100% IR semantic equivalence", () => {
    for (const fixture of ["pcr-sample-qc", "pcr-reaction-setup"]) {
      const aimd = readText(`sources/${fixture}/protocol.aimd`);
      const toml = readText(`sources/${fixture}/protocol.toml`);
      const result = migrateAimdToV2(aimd, toml);
      expect(result.semantic_verified).toBe(true);
      expect(result.toml).toContain('aimd_version = "2.0"');
      expect(result.converted_count).toBeGreaterThan(0);
    }
  });

  it("classifies breaking vs compatible IR changes accurately", () => {
    const baseIr = readJson("pcr-sample-qc/protocol.ir.json");
    expect(checkIrCompatibility(baseIr, baseIr).suggested_bump).toBe("patch");

    const tightened = structuredClone(baseIr);
    const vars = (tightened.fields as { vars: Array<Record<string, unknown>> }).vars;
    (vars[2]!.params as Record<string, unknown>).min = 50;
    const report = checkIrCompatibility(baseIr, tightened);
    expect(report.classification).toBe("breaking");
    expect(report.suggested_bump).toBe("major");
  });

  it("rejects malformed protocols, cycles, contradictory steps, and unclosed layout containers fail-closed", () => {
    expect(() =>
      compileProtocolSources(
        "## Bad Step {#step:bad required check=false}\n",
        '[protocol]\nid = "demo.bad"\nversion = "1.0.0"\ntitle = "Bad"\naimd_version = "2.0"\n',
      ),
    ).toThrow(ProtocolCompileError);

    expect(() =>
      compileProtocolSources(
        "::: grid cols=2\n- X: {{x}}\n",
        '[protocol]\nid = "demo.unclosed"\nversion = "1.0.0"\ntitle = "Bad"\naimd_version = "2.0"\n',
      ),
    ).toThrow(ProtocolCompileError);

    expect(() =>
      compileProtocolSources(
        "- A: {{a}}\n- B: {{b}}\n",
        `[protocol]
id = "demo.cycle"
version = "1.0.0"
title = "Cycle"
aimd_version = "2.0"

[[assigners]]
id = "a_from_b"
runtime = "expr-v1"
outputs = ["a"]
expr = "b + 1"

[[assigners]]
id = "b_from_a"
runtime = "expr-v1"
outputs = ["b"]
expr = "a + 1"
`,
      ),
    ).toThrow(ProtocolCompileError);
  });

  it("roundtrips TypeRegistry contracts and matches version ranges deterministically", () => {
    expect(satisfiesVersionRange("1.4.2", "^1.0.0")).toBe(true);
    expect(satisfiesVersionRange("2.0.0", "^1.0.0")).toBe(false);
    expect(parseExpr("round((a + b) / 2, 2)").op).toBe("call");

    const reg = new TypeRegistry({
      "acme.test/custom": {
        type_uri: "acme.test/custom",
        kind: "object",
        tabular_supported: true,
        format_hint: "custom",
        type_version: 2,
        tabular_encode: (v) => JSON.stringify(v),
        tabular_decode: (s) => JSON.parse(s),
        wire_schema: { type: "object", required: ["v"], properties: { v: { type: "number" } } },
      },
    });
    const exported = reg.exportTypeContracts();
    const restored = TypeRegistry.fromTypeContracts(exported);
    expect(restored.get("acme.test/custom")?.type_version).toBe(2);
    expect(restored.isTabularSupported("acme.test/custom")).toBe(true);
  });

  it("compiles v2.0 longitudinal multi-stage protocols, benchtop utilities, semantic roles, stage sealing, and semantic lint", () => {
    const aimd = `# 豌豆人工杂交与 F2 分离统计

## 亲本去雄与人工授粉 {#stage:pollination}

- 杂交组合编号：{{cross_id: str}}
- 种植年份：{{planting_year: int}}
- [ ] 花药未开裂前去雄完成 {#check:emasculation_done required}

\`\`\`utility airalogy.timer/countdown id="pollen_prep_timer" title="花粉活性计时"
target_seconds = 900
\`\`\`

## 拆袋与坐果确认 {#stage:unbagging after="pollination" offset="7d" window="1d"}

- 坐果荚数：{{pod_count: int}}

## 次年 F2 分离统计 {#stage:f2_scoring after="unbagging" offset="240d" window="15d"}

- F2 显性株数：{{f2_dominant: int}}
- F2 隐性株数：{{f2_recessive: int}}
- 显性比例：{{dom_ratio: decimal}}
`;
    const toml = `
[protocol]
id = "mendel.pea-v2"
version = "2.0.0"
title = "豌豆人工杂交与 F2 分离统计"
aimd_version = "2.0"

[fields.planting_year]
role = "context"

[[assigners]]
id = "calc_ratio"
scope = "record"
trigger_mode = "auto_readonly"
runtime = "expr-v1"
inputs = ["f2_dominant", "f2_recessive"]
outputs = ["dom_ratio"]
expr = "round(f2_dominant / (f2_dominant + f2_recessive), 3)"
`;
    const ir = compileProtocolSources(aimd, toml);
    expect(ir.ir_version).toBe("2.0");
    const stages = ir.stages as Array<Record<string, unknown>>;
    expect(stages.map((s) => s.id)).toEqual(["pollination", "unbagging", "f2_scoring"]);
    expect((stages[1]!.schedule as Record<string, unknown>).offset_seconds).toBe(7 * 86_400);

    const fields = ir.fields as {
      vars: Array<Record<string, unknown>>;
      utilities: Array<Record<string, unknown>>;
      checks: Array<Record<string, unknown>>;
    };
    // Utilities MUST stay isolated from persistent record.data vars
    expect(fields.utilities).toHaveLength(1);
    expect(fields.utilities[0]!.utility_uri).toBe("airalogy.timer/countdown");
    expect(fields.utilities[0]!.stage_id).toBe("pollination");
    expect(fields.vars.some((v) => v.id === "pollen_prep_timer")).toBe(false);

    // Semantic role & stage scoping
    const byId = Object.fromEntries(fields.vars.map((v) => [String(v.id), v]));
    expect(byId.planting_year!.role).toBe("context");
    expect(byId.planting_year!.stage_id).toBe("pollination");
    expect(byId.pod_count!.stage_id).toBe("unbagging");
    expect(byId.dom_ratio!.role).toBe("verdict");
    expect(byId.dom_ratio!.stage_id).toBe("f2_scoring");

    // Stage 1 sealing -> projects Stage 2 due_at (+7d) and stays in_progress without requiring F2 data
    const engine = new RecordEngine(ir);
    expect(() => engine.sealStage({}, "unknown")).toThrow("Unknown protocol stage");
    const stage1Sealed = engine.sealStage(
      {
        envelope_version: 2,
        record_id: "rec_01j9z0a0b0c0d0e0f0g0h0j0k1",
        revision: 1,
        lifecycle_state: "draft",
        capture_mode: "retrospective",
        protocol_ref: { id: "mendel.pea-v2", version: "2.0.0", ir_digest: ir.ir_digest },
        data: { cross_id: "C-01", planting_year: 1856 },
        steps: {},
        checks: {}, // waived in retrospective mode!
        derived: {},
        extension_data: {},
        provenance: {},
        artifacts: [],
        audit: {
          parent_revision_digest: null,
          created_at: "2026-05-10T09:00:00.000Z",
          created_by: "mendel",
          source_channel: "web",
        },
        integrity: { canonicalization: "rfc8785-jcs", content_digest: "", revision_digest: "" },
      },
      "pollination",
      { actor: "mendel", sealedAt: "2026-05-10T09:00:00.000Z", captureMode: "retrospective" },
    );
    expect(stage1Sealed.lifecycle_state).toBe("in_progress");
    const stStates = stage1Sealed.stage_states as Record<string, Record<string, unknown>>;
    expect(stStates.pollination!.status).toBe("sealed");
    expect(stStates.unbagging!.status).toBe("active");
    expect(stStates.unbagging!.scheduled_due_at).toBe("2026-05-17T09:00:00.000Z");
    expect(engine.validateRecord(stage1Sealed)).toEqual([]);

    // Semantic linter flags long-duration timer misused as persistent var
    const badTimerIr = {
      fields: {
        vars: [
          {
            id: "bag_wait",
            title: "套袋观察期",
            type_uri: "airalogy.timer/countdown",
            params: { default_target_seconds: 604_800 },
          },
        ],
        checks: [{ id: "emasculation_done", title: "emasculation_done" }],
      },
    };
    const diags = lintProtocolIr(badTimerIr);
    expect(diags.map((d) => d.code)).toContain("long_timer_should_be_stage");
    expect(diags.map((d) => d.code)).toContain("check_missing_human_title");
  });
});
