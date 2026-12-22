import { describe, expect, it } from "vitest";
import {
  commandsManifest,
  definePlugin,
  extension,
  extensionPoint,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  strSchema,
  type HostAdapter,
} from "@airalogy/plugin-sdk";
import { TypeRegistry } from "@airalogy/protocol-kernel";
import { sha256Jcs } from "@airalogy/spec";
import {
  attenuateCapability,
  CommandRouter,
  explainAccess,
  ExtensionHost,
} from "../src/index.js";

import { InMemoryOperationStore } from "./inMemoryOperationStore.js";

function makeStubAdapter(host: ExtensionHost, emittedEvents: Array<Record<string, unknown>>): HostAdapter {
  return {
    artifacts: {
      putBytes: async () => ({}),
      getMeta: async () => null,
      readBytes: async () => new Uint8Array(),
      list: async () => [],
    },
    events: {
      emit: async (p) => {
        emittedEvents.push(p as unknown as Record<string, unknown>);
        return { event_id: "evt_test" };
      },
    },
    storage: {
      putDocument: async () => ({}),
      compareAndSet: async () => {},
      getDocument: async () => null,
      listDocuments: async () => [],
      queryRows: async () => [],
      executeSql: async () => 0,
      transaction: async (fn) => fn({ queryRows: async () => [], executeSql: async () => 0 }),
    },
    coreRead: {
      getRole: async () => "admin",
      getProject: async () => null,
      getProtocol: async () => null,
      getRecord: async () => null,
      getSnapshot: async () => null,
    },
    worker: { execute: async () => ({}) },
    typeRegistry: new TypeRegistry(),
    extensions: host.extensionRegistryView(),
    plugins: {
      query: async () => ({}),
      execute: async () => ({}),
    },
  };
}

function makeCapability(overrides?: Partial<Record<string, unknown>>): Record<string, unknown> {
  return {
    grant_version: 2,
    token_id: "cap_01j9z0a0b0c0d0e0f0g0h0j0k0",
    organization_id: "org_1",
    organization_access: "write_direct",
    project_scope: { mode: "selected", project_ids: ["proj_a", "proj_b"] },
    domain_grants: {
      org: "write_direct",
      protocols: "write_direct",
      records: "write_verified",
    },
    direct_risk_ceiling: "medium",
    expires_at: "2030-01-01T00:00:00Z",
    principal_id: "agt_exec_1",
    lineage_root: "lin_exec_a",
    actor_kind: "in_container_agent",
    can_attest_facts: ["records"],
    ...overrides,
  };
}

describe("ADR-009 ACVG — Monotonic Attenuation, Fact-Gated Autonomy, Actor Symmetry & Commit Gates", () => {
  it("enforces monotonic capability attenuation lattice, lineage inheritance, and hop depth ceiling", () => {
    const parent = makeCapability({
      organization_access: "read",
      domain_grants: { org: "read", protocols: "read", records: "write_verified" },
      direct_risk_ceiling: "medium",
      can_attest_facts: ["records"],
      resource_constraints: {
        protocol_ids: ["pcr_qc", "lc_ms"],
        isolation_mode: "self_submitted_only",
      },
      lifecycle: { max_commits: 10, auto_revoke_on_exhaustion: true },
    });

    // Attempt to escalate domains, risk ceiling, isolation_mode, and max_commits -> strictly clamped!
    const child = attenuateCapability(parent, {
      token_id: "cap_01j9z0a0b0c0d0e0f0g0h0j0k1",
      organization_access: "write_direct",
      project_scope: { mode: "selected", project_ids: ["proj_a", "proj_secret"] },
      domain_grants: {
        org: "write_direct",
        protocols: "write_direct",
        records: "write_direct",
        "plugin:airalogy.finance": "write_direct",
      },
      direct_risk_ceiling: "high",
      expires_at: "2099-01-01T00:00:00Z",
      can_attest_facts: ["records", "ethics_committee"],
      resource_constraints: {
        protocol_ids: ["lc_ms", "forbidden_proto"],
        isolation_mode: "none",
      },
      lifecycle: { max_commits: 500 },
    });

    expect(child.project_scope).toEqual({ mode: "selected", project_ids: ["proj_a"] });
    expect(child.organization_access).toBe("read");
    expect(child.domain_grants).toEqual({
      org: "read",
      protocols: "read",
      records: "write_verified",
      "plugin:airalogy.finance": "none",
    });
    expect(child.direct_risk_ceiling).toBe("medium");
    expect(child.expires_at).toBe("2030-01-01T00:00:00Z");
    expect(child.can_attest_facts).toEqual(["records"]);
    expect(child.resource_constraints).toEqual({
      protocol_ids: ["lc_ms"],
      isolation_mode: "self_submitted_only",
    });
    expect(child.lifecycle).toEqual({ max_commits: 10, auto_revoke_on_exhaustion: true });
    // Causal lineage strictly inherited so child agents can never self-approve parent proposals!
    expect(child.lineage_root).toBe("lin_exec_a");
    expect(child.hop_depth).toBe(1);

    // Hop 2 succeeds; Hop 3 fails closed
    const hop2 = attenuateCapability(child, {
      token_id: "cap_01j9z0a0b0c0d0e0f0g0h0j0k2",
      expires_at: "2029-01-01T00:00:00Z",
    });
    expect(hop2.hop_depth).toBe(2);
    expect(hop2.lineage_root).toBe("lin_exec_a");

    expect(() =>
      attenuateCapability(hop2, {
        token_id: "cap_01j9z0a0b0c0d0e0f0g0h0j0k3",
        expires_at: "2029-01-01T00:00:00Z",
      }),
    ).toThrow(OperationError);

    // Disjoint project_ids fails closed
    expect(() =>
      attenuateCapability(parent, {
        token_id: "cap_01j9z0a0b0c0d0e0f0g0h0j0k4",
        project_scope: { mode: "selected", project_ids: ["proj_unrelated"] },
        expires_at: "2029-01-01T00:00:00Z",
      }),
    ).toThrow(/no overlap/i);
  });

  it("auto-commits clean write_verified ops, escalates QC anomalies, blocks same-lineage agents, and lets orthogonal Auditor Agents verify & commit", async () => {
    const host = new ExtensionHost();
    const events: Array<Record<string, unknown>> = [];
    let commitExecutions = 0;

    const coreStub = definePlugin({
      manifest: {
        manifest_version: 1,
        id: "airalogy.core",
        version: "1.0.0",
        name: "Core",
        description: "Core stub",
        kind: "hybrid",
        layer: "core",
        trust_tier: "official_core",
        engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
        permissions: { host_adapter: ["events:publish"] },
        extension_points: [
          extensionPoint("airalogy.core/commit-gates", "Commit Gates", { type: "object" }),
        ],
        contributes: {},
      },
      commandManifest: commandsManifest("airalogy.core", [
        operationSpec({
          id: "records.submit_sample",
          kind: "command",
          title: "Submit Sample",
          description: "Submit verified experimental sample",
          domain: "records",
          riskLevel: "low",
          inputSchema: objSchema(
            {
              request_key: strSchema(64, 3),
              project_id: strSchema(64),
              protocol_id: strSchema(64),
              qc_ok: { type: "boolean" },
            },
            ["request_key", "project_id", "protocol_id", "qc_ok"],
          ),
        }),
      ]),
      prepareHandlers: {
        "records.submit_sample": async (_ctx, args) => {
          const qcOk = Boolean(args.qc_ok);
          const payload = { project_id: args.project_id, protocol_id: args.protocol_id, qc_ok: qcOk };
          return {
            summary: qcOk ? "Clean QC record" : "Anomalous QC record",
            bound_digest: sha256Jcs(payload),
            prepared_payload: payload,
            verification: {
              schema_valid: true,
              ...(qcOk
                ? {}
                : {
                    qc_warnings: [
                      {
                        code: "qc_verdict_failed",
                        severity: "escalation",
                        field: "qc_ok",
                        message: "QC check failed",
                      },
                    ],
                  }),
            },
          };
        },
      },
      commitHandlers: {
        "records.submit_sample": async (_ctx, _args, prepared) => {
          commitExecutions += 1;
          return { committed: true, qc_ok: prepared.qc_ok };
        },
      },
    });
    host.registerPlugin(coreStub);

    const store = new InMemoryOperationStore();
    const router = new CommandRouter(host, store, () => makeStubAdapter(host, events));

    const benchAgentGrant = makeCapability({
      token_id: "cap_01j9z0a0b0c0d0e0f0g0h0j0a1",
      principal_id: "agt_bench",
      lineage_root: "lin_bench_a",
      actor_kind: "in_container_agent",
      domain_grants: { records: "write_verified" },
      can_attest_facts: ["records"],
    });

    // 1. Clean facts -> Auto-Commit!
    let voucherCommits = 0;
    const cleanRes = await router.invoke(
      "records.submit_sample",
      { request_key: "rk_clean_1", project_id: "proj_a", protocol_id: "pcr_qc", qc_ok: true },
      {
        grant: benchAgentGrant,
        actorId: "agt_bench",
        orgId: "org_1",
        projectId: "proj_a",
        commitCount: voucherCommits,
        onVoucherCommit: () => {
          voucherCommits += 1;
        },
      },
    );
    expect(cleanRes.status).toBe("executed");
    expect(cleanRes.commit_mode).toBe("verified_auto");
    expect(commitExecutions).toBe(1);
    expect(voucherCommits).toBe(1);

    // 2. QC anomaly -> automatically downgraded to pending_approval!
    const anomRes = await router.invoke(
      "records.submit_sample",
      { request_key: "rk_anom_1", project_id: "proj_a", protocol_id: "pcr_qc", qc_ok: false },
      {
        grant: benchAgentGrant,
        actorId: "agt_bench",
        orgId: "org_1",
        projectId: "proj_a",
      },
    );
    expect(anomRes.status).toBe("pending_approval");
    expect(commitExecutions).toBe(1);
    const opId = String(anomRes.operation_id);

    // 3. Same-lineage child agent CANNOT self-approve (causal_independence_violation)!
    const childSameLineage = attenuateCapability(benchAgentGrant, {
      token_id: "cap_01j9z0a0b0c0d0e0f0g0h0j0a2",
      expires_at: "2029-01-01T00:00:00Z",
      can_attest_facts: ["records"],
    });
    await expect(
      router.approveOperation(opId, {
        approverId: "agt_bench_child",
        grant: childSameLineage,
        actorKind: "in_container_agent",
        attestation: { verdict: "verified", summary: "Trying to rubber-stamp self" },
      }),
    ).rejects.toMatchObject({ code: "causal_independence_violation", statusCode: 403 });

    // 4. Independent Auditor Agent (orthogonal lineage_root) CAN verify facts & unlock Commit!
    const independentAuditorGrant = makeCapability({
      token_id: "cap_01j9z0a0b0c0d0e0f0g0h0j0b1",
      principal_id: "agt_qc_auditor",
      lineage_root: "lin_auditor_b",
      actor_kind: "external_agent",
      domain_grants: { records: "write_direct" },
      can_attest_facts: ["records"],
    });
    const approved = await router.approveOperation(opId, {
      approverId: "agt_qc_auditor",
      grant: independentAuditorGrant,
      actorKind: "external_agent",
      attestation: {
        verdict: "verified",
        summary: "Confirmed low-concentration negative control matches blank baseline",
        evidence_refs: [{ kind: "artifact", id: "art_blank_ctrl_01" }],
      },
    });
    expect(approved.status).toBe("approved");
    const attestations = ((approved.preview_details as Record<string, unknown>)._attestations ??
      []) as Array<Record<string, unknown>>;
    expect(attestations).toHaveLength(1);
    expect(attestations[0]!.actor_kind).toBe("external_agent");
    expect(attestations[0]!.lineage_root).toBe("lin_auditor_b");
    expect(String(attestations[0]!.attestation_digest)).toMatch(/^sha256:[0-9a-f]{64}$/);

    // Execute approved ticket
    const committed = await router.invoke(
      "records.submit_sample",
      {},
      {
        grant: independentAuditorGrant,
        actorId: "agt_qc_auditor",
        orgId: "org_1",
        projectId: "proj_a",
        approvedOperationId: opId,
      },
    );
    expect(committed.status).toBe("executed");
    expect(commitExecutions).toBe(2);
  });

  it("evaluates composable plugin commit-gates (evidence refs + optional legal-statute gate) and deterministic access.explain", async () => {
    const host = new ExtensionHost();
    const events: Array<Record<string, unknown>> = [];

    const coreStub = definePlugin({
      manifest: {
        manifest_version: 1,
        id: "airalogy.core",
        version: "1.0.0",
        name: "Core",
        description: "Core stub",
        kind: "hybrid",
        layer: "core",
        trust_tier: "official_core",
        engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
        permissions: { host_adapter: ["events:publish"] },
        extension_points: [
          extensionPoint("airalogy.core/commit-gates", "Commit Gates", { type: "object" }),
        ],
        contributes: {},
      },
      commandManifest: commandsManifest("airalogy.core", [
        operationSpec({
          id: "protocols.publish_demo",
          kind: "command",
          title: "Publish Demo",
          description: "Publish protocol",
          domain: "protocols",
          riskLevel: "medium",
          inputSchema: objSchema(
            {
              request_key: strSchema(64, 3),
              project_id: strSchema(64),
              tag: strSchema(64),
            },
            ["request_key", "project_id", "tag"],
          ),
        }),
      ]),
      prepareHandlers: {
        "protocols.publish_demo": async (_ctx, args) => ({
          summary: `Publish with tag ${String(args.tag)}`,
          bound_digest: sha256Jcs(args),
          prepared_payload: args,
          verification: { schema_valid: true, protocol_tags: [String(args.tag)] },
        }),
      },
      commitHandlers: {
        "protocols.publish_demo": async (_ctx, args) => ({ published: true, tag: args.tag }),
      },
    });

    // Optional L2 Compliance Plugin contributing two declarative CommitGates
    const compliancePlugin = definePlugin({
      manifest: officialManifest({
        slug: "compliance",
        name: "Compliance Gates",
        description: "Composable commit gates",
        layer: "domain",
        deps: [pluginDep("airalogy.core")],
        extensions: [
          extension("airalogy.core/commit-gates", "qc-board-gate", {
            title: "QC Board Fact Gate",
            operations: ["protocols.publish_demo"],
            protocol_tags: ["bsl2"],
            require_independent_attestation: true,
            required_attestation_scope: "qc_board",
            require_evidence_refs: true,
          }),
          extension("airalogy.core/commit-gates", "fda-part11-legal-sig", {
            title: "FDA Part 11 Legal Natural-Person Gate",
            operations: ["protocols.publish_demo"],
            protocol_tags: ["fda_part11"],
            require_independent_attestation: true,
            require_natural_person_legal_sig: true,
          }),
        ],
      }),
    });

    host.registerManyTopologically([coreStub, compliancePlugin]);
    const store = new InMemoryOperationStore();
    const router = new CommandRouter(host, store, () => makeStubAdapter(host, events));

    const stewardGrant = makeCapability({
      lineage_root: "lin_proposer",
      actor_kind: "human",
      domain_grants: { protocols: "write_direct" },
      can_attest_facts: ["*"],
    });

    // 1. explainAccess predicts commit gate match cleanly
    const opSpec = host.resolveOperationEntry("protocols.publish_demo").spec;
    const explained = explainAccess(stewardGrant, opSpec, {
      orgId: "org_1",
      projectId: "proj_a",
      commitGates: host.extensionRegistryView().list("airalogy.core/commit-gates"),
      protocolTags: ["bsl2"],
    });
    expect(explained.allowed).toBe(true);
    expect(explained.mode).toBe("review");
    expect(explained.matched_commit_gates.map((g) => g.id)).toContain("qc-board-gate");

    // 2. bsl2 gate intercepts even write_direct, requires qc_board scope + evidence_refs, and accepts independent Agent!
    const bslRes = await router.invoke(
      "protocols.publish_demo",
      { request_key: "rk_bsl_1", project_id: "proj_a", tag: "bsl2" },
      { grant: stewardGrant, actorId: "pi@lab.org", orgId: "org_1", projectId: "proj_a" },
    );
    expect(bslRes.status).toBe("pending_approval");
    const bslOpId = String(bslRes.operation_id);

    const agentWithScope = makeCapability({
      lineage_root: "lin_qc_agent",
      actor_kind: "external_agent",
      can_attest_facts: ["qc_board"],
    });
    // Missing evidence_refs -> 422
    await expect(
      router.approveOperation(bslOpId, {
        approverId: "agt_biosafety",
        grant: agentWithScope,
        actorKind: "external_agent",
        attestation: { verdict: "verified", summary: "Looks fine" },
      }),
    ).rejects.toMatchObject({ code: "evidence_refs_required", statusCode: 422 });

    // With evidence_refs -> Agent unlocks gate cleanly!
    const okBsl = await router.approveOperation(bslOpId, {
      approverId: "agt_biosafety",
      grant: agentWithScope,
      actorKind: "external_agent",
      attestation: {
        verdict: "verified",
        summary: "Verified BSL-2 containment checklist",
        evidence_refs: [{ kind: "check", id: "bsl2_checklist_2026" }],
      },
    });
    expect(okBsl.status).toBe("approved");

    // 3. Optional FDA legal gate blocks non-human ONLY because the plugin opted in
    const fdaRes = await router.invoke(
      "protocols.publish_demo",
      { request_key: "rk_fda_1", project_id: "proj_a", tag: "fda_part11" },
      { grant: stewardGrant, actorId: "pi@lab.org", orgId: "org_1", projectId: "proj_a" },
    );
    const fdaOpId = String(fdaRes.operation_id);
    await expect(
      router.approveOperation(fdaOpId, {
        approverId: "agt_qc",
        grant: makeCapability({ lineage_root: "lin_other_agt", actor_kind: "external_agent", can_attest_facts: ["*"] }),
        actorKind: "external_agent",
      }),
    ).rejects.toMatchObject({ code: "legal_natural_person_signature_required", statusCode: 403 });

    const humanOk = await router.approveOperation(fdaOpId, {
      approverId: "qa_officer@lab.org",
      grant: makeCapability({ lineage_root: "lin_qa_human", actor_kind: "human", can_attest_facts: ["*"] }),
      actorKind: "human",
    });
    expect(humanOk.status).toBe("approved");
  });
});
