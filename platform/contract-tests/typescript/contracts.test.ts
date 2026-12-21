import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  canonicalizeJcs,
  computeProtocolIrDigest,
  computeRecordContentDigest,
  computeRecordRevisionDigest,
  evaluateExpr,
  ExprEvaluationError,
  getValidator,
  sha256Jcs,
  validateCommandManifest,
  validatePluginManifest,
  validateProtocolIr,
  validateRecordEnvelope,
  validateTokenGrant,
  type ContractName,
  type ExprNode,
} from "@airalogy/spec";

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

function loadFixture<T = Record<string, unknown>>(relPath: string): T {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, relPath), "utf8")) as T;
}

describe("Airalogy 2.0 Core Contract Schemas (TypeScript / Ajv Draft 2020-12)", () => {
  it.each<ContractName>([
    "protocol_ir",
    "record_envelope",
    "plugin_manifest",
    "command_manifest",
  ])("compiles %s cleanly under Ajv Draft 2020-12 strict mode", (contractName) => {
    const fn = getValidator(contractName);
    expect(typeof fn).toBe("function");
  });

  it("matches every RFC 8785 JCS edge-case vector byte-for-byte", () => {
    const doc = loadFixture<{
      vectors: Array<{ name: string; input: unknown; expected_jcs: string }>;
    }>("jcs-vectors.json");

    for (const vec of doc.vectors) {
      expect(canonicalizeJcs(vec.input), `vector=${vec.name}`).toBe(vec.expected_jcs);
      const digest = sha256Jcs(vec.input);
      expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
  });

  it("verifies Python-sealed PCR Sample QC golden fixtures with identical JCS SHA-256 digests", () => {
    const ir = loadFixture("pcr-sample-qc/protocol.ir.json");
    const draft = loadFixture("pcr-sample-qc/record.draft.json");
    const committed = loadFixture("pcr-sample-qc/record.committed.json");

    expect(validateProtocolIr(ir)).toEqual([]);
    expect(validateRecordEnvelope(draft, ir)).toEqual([]);
    expect(validateRecordEnvelope(committed, ir)).toEqual([]);

    // Explicit cross-language hash parity verification
    expect(computeProtocolIrDigest(ir)).toBe(ir.ir_digest);
    expect(computeRecordContentDigest(committed)).toBe(
      (committed.integrity as Record<string, unknown>).content_digest,
    );
    expect(computeRecordRevisionDigest(committed)).toBe(
      (committed.integrity as Record<string, unknown>).revision_digest,
    );
  });

  it("verifies Python-sealed PCR Reaction Setup (5-dep row worker + FileRef + override)", () => {
    const ir = loadFixture("pcr-reaction-setup/protocol.ir.json");
    const record = loadFixture("pcr-reaction-setup/record.committed.json");

    expect(validateProtocolIr(ir)).toEqual([]);
    expect(validateRecordEnvelope(record, ir)).toEqual([]);
    expect(computeProtocolIrDigest(ir)).toBe(ir.ir_digest);
  });

  it("validates official Type Plugin, Domain Plugin, Command Manifest, and Hierarchical Token Grant", () => {
    expect(validatePluginManifest(loadFixture("plugins/airalogy.bio.manifest.json"))).toEqual([]);
    expect(validatePluginManifest(loadFixture("plugins/airalogy.meetings.manifest.json"))).toEqual([]);
    expect(validateCommandManifest(loadFixture("commands/airalogy.core.commands.json"))).toEqual([]);
    expect(validateTokenGrant(loadFixture("commands/token.grant.pcr.json"))).toEqual([]);
  });

  it("strictly rejects all 7 negative regression fixtures", () => {
    const qcIr = loadFixture("pcr-sample-qc/protocol.ir.json");

    expect(validateProtocolIr(loadFixture("invalid/ir.unsorted-edges.json")).map((i) => i.code)).toContain(
      "unsorted_assigner_edges",
    );
    expect(
      validateRecordEnvelope(loadFixture("invalid/record.bad-sha1-legacy.json"), qcIr).map((i) => i.code),
    ).toContain("schema_violation");
    expect(
      validateRecordEnvelope(loadFixture("invalid/record.unknown-step.json"), qcIr).map((i) => i.code),
    ).toContain("unknown_step_id");
    expect(
      validateRecordEnvelope(loadFixture("invalid/record.committed-stale-derived.json"), qcIr).map(
        (i) => i.code,
      ),
    ).toContain("stale_provenance_in_committed");
    expect(
      validatePluginManifest(loadFixture("invalid/plugin.public-schema-forbidden.json")).map(
        (i) => i.code,
      ),
    ).toContain("schema_violation");
    expect(
      validatePluginManifest(loadFixture("invalid/plugin.third-party-in-process-forbidden.json")).map(
        (i) => i.code,
      ),
    ).toContain("schema_violation");
    expect(
      validateCommandManifest(loadFixture("invalid/command.query-with-mutation-policy.json")).map(
        (i) => i.code,
      ),
    ).toContain("schema_violation");
  });

  it("evaluates every cross-language expr-v1 AST vector identically to Python Protocol Kernel", () => {
    const doc = loadFixture<{
      vectors: Array<{
        name: string;
        ast: ExprNode;
        context: Record<string, unknown>;
        row?: Record<string, unknown>;
        expected: unknown;
      }>;
    }>("expr-vectors.json");

    for (const vec of doc.vectors) {
      expect(evaluateExpr(vec.ast, vec.context, vec.row), `vector=${vec.name}`).toEqual(
        vec.expected,
      );
    }

    expect(() =>
      evaluateExpr(
        {
          op: "binary",
          operator: "div",
          left: { op: "literal", value: 10 },
          right: { op: "literal", value: 0 },
        },
        {},
      ),
    ).toThrow(ExprEvaluationError);
  });

  it("enforces ADR-007 composable plugin manifest invariants (extends, extension_points, dependencies)", () => {
    const validDerivedPack = {
      manifest_version: 1,
      id: "acme.presets",
      version: "1.0.0",
      name: "Acme Presets",
      kind: "type",
      layer: "pack",
      trust_tier: "third_party_worker",
      engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
      dependencies: {
        plugins: [
          { id: "airalogy.core", version_range: "^1.0.0" },
          { id: "airalogy.measure", version_range: "^1.0.0" },
          { id: "airalogy.workflows", version_range: "^1.0.0", optional: true },
        ],
      },
      permissions: { host_adapter: [] },
      contributes: {
        types: [
          {
            type_uri: "acme.presets/temp",
            type_version: 1,
            title: "Temp",
            extends: "airalogy.measure/reading",
            preset_params: { unit: "C" },
          },
        ],
        extensions: [
          {
            point: "airalogy.workflows/node-kinds",
            id: "acme_step",
            data: { kind: "acme_step", title: "Acme Step", verify_operation: "acme.verify" },
          },
        ],
      },
    };
    expect(validatePluginManifest(validDerivedPack)).toEqual([]);

    // Reject cross-plugin extends when dependency is optional
    const optionalExtends = structuredClone(validDerivedPack);
    optionalExtends.dependencies.plugins[1]!.optional = true;
    expect(validatePluginManifest(optionalExtends).map((i) => i.code)).toContain(
      "missing_hard_type_dependency",
    );

    // Reject undeclared extension_point target dependency
    const undeclaredExtDep = structuredClone(validDerivedPack);
    undeclaredExtDep.dependencies.plugins = undeclaredExtDep.dependencies.plugins.slice(0, 2);
    expect(validatePluginManifest(undeclaredExtDep).map((i) => i.code)).toContain(
      "undeclared_extension_point_dependency",
    );

    // Reject hijacked extension_point namespace
    const hijackedPoint = {
      ...validDerivedPack,
      extension_points: [{ id: "airalogy.core/hijack", title: "Bad", schema: { type: "object" } }],
    };
    expect(validatePluginManifest(hijackedPoint).map((i) => i.code)).toContain(
      "extension_point_namespace_mismatch",
    );
  });
});
