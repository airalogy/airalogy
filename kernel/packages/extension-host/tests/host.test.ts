import { describe, expect, it } from "vitest";
import {
  commandsManifest,
  definePlugin,
  derivedType,
  extension,
  extensionPoint,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  strSchema,
  widgetDef,
  type HostAdapter,
} from "@airalogy/plugin-sdk";
import { TypeRegistry } from "@airalogy/protocol-kernel";
import { sha256Jcs } from "@airalogy/spec";
import { CommandRouter, ExtensionHost } from "../src/index.js";

import { InMemoryOperationStore } from "./inMemoryOperationStore.js";

function makeGrant(overrides?: Partial<Record<string, unknown>>): Record<string, unknown> {
  return {
    grant_version: 1,
    token_id: "tok_01j9z0a0b0c0d0e0f0g0h0j0k0",
    organization_id: "org_1",
    organization_access: "read",
    project_scope: { mode: "all_in_org" },
    domain_grants: {
      org: "read",
      protocols: "write_direct",
      records: "write_direct",
      "plugin:airalogy.measure": "write_direct",
      "plugin:airalogy.bioprocess": "write_direct",
    },
    direct_risk_ceiling: "medium",
    expires_at: "2030-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("@airalogy/extension-host — Composable DAG, Derived Types, Prepare/Commit & Inter-Plugin Bridge", () => {
  it("resolves Tier 1 declarative packs, derived type chains, and cascade disables in reverse topological order", () => {
    const host = new ExtensionHost();

    // L1 foundation plugin
    const measurePlugin = definePlugin({
      manifest: officialManifest({
        slug: "measure",
        name: "Measure",
        description: "Base measurement types",
        layer: "foundation",
        extensionPoints: [
          extensionPoint("airalogy.measure/profiles", "Profiles", objSchema({ unit: strSchema(16) }, ["unit"])),
        ],
        types: [
          {
            type_uri: "airalogy.measure/reading",
            type_version: 1,
            title: "Reading",
            param_schema: objSchema({ unit: strSchema(16), min: { type: "number" } }),
            wire_value_schema: objSchema(
              { type_uri: { const: "airalogy.measure/reading" }, value: { type: "number" }, unit: strSchema(16) },
              ["type_uri", "value", "unit"],
            ),
            validator: { entrypoint: "measure:validate", execution_mode: "in_process_pure" },
            serializers: {
              mcp_policy: { readable: true, writable: true, max_inline_bytes: 4096 },
              tabular_codec: { supported: true, cell_format: "<val> <unit>" },
            },
            widgets: widgetDef("@airalogy/plugin-measure"),
            fallback: { strategy: "text_template", template: "{{value}} {{unit}}" },
          },
        ],
      }),
      typeDescriptors: {
        "airalogy.measure/reading": {
          type_uri: "airalogy.measure/reading",
          kind: "object",
          tabular_supported: true,
          format_hint: "<val> <unit>",
          validator: (val, params, path) => {
            const obj = val as Record<string, unknown>;
            const errs: string[] = [];
            if (params.unit && obj.unit !== params.unit) errs.push(`${path}: wrong unit`);
            if (typeof params.min === "number" && Number(obj.value) < params.min) errs.push(`${path}: below min`);
            return errs;
          },
          tabular_encode: (v) => `${String((v as Record<string, unknown>).value)} ${String((v as Record<string, unknown>).unit)}`,
          tabular_decode: (raw) => {
            const [valStr, unit] = raw.split(/\s+/);
            return { type_uri: "airalogy.measure/reading", value: Number(valStr), unit };
          },
        },
      },
    });

    // L2 domain plugin deriving from L1 + contributing to L1 extension point
    const bioprocessPlugin = definePlugin({
      manifest: officialManifest({
        slug: "bioprocess",
        name: "Bioprocess",
        description: "Bioreactor types",
        layer: "domain",
        deps: [pluginDep("airalogy.core"), pluginDep("airalogy.measure")],
        types: [
          derivedType({
            pluginSlug: "bioprocess",
            name: "od600",
            title: "OD600",
            extendsUri: "airalogy.measure/reading",
            presetParams: { unit: "AU", min: 0 },
          }),
        ],
        extensions: [extension("airalogy.measure/profiles", "od600_spec", { unit: "AU" })],
      }),
    });

    // Tier 1 zero-code L3 pack (pure manifest, zero code!)
    const cnDemoPack = officialManifest({
      slug: "cn-demographics",
      name: "CN Demographics",
      description: "Zero-code enum pack",
      layer: "pack",
      types: [
        derivedType({
          pluginSlug: "cn-demographics",
          name: "gender",
          title: "Gender",
          extendsUri: "airalogy.core/enum",
          presetParams: { values: ["男", "女"] },
        }),
      ],
    });

    host.registerManyTopologically([bioprocessPlugin, measurePlugin]);
    host.registerDeclarativePack(cnDemoPack);

    expect(host.isEnabled("airalogy.measure")).toBe(true);
    expect(host.isEnabled("airalogy.bioprocess")).toBe(true);
    expect(host.activeExtensions("airalogy.measure/profiles")).toHaveLength(1);

    const reg = host.activeTypeRegistry();
    // Derived plugin type validates inherited preset_params AND re-stamps type_uri on tabular decode
    const odDesc = reg.get("airalogy.bioprocess/od600")!;
    expect(odDesc.validator!({ type_uri: "airalogy.bioprocess/od600", value: 12.5, unit: "AU" }, {}, "$")).toEqual([]);
    expect(odDesc.validator!({ type_uri: "airalogy.bioprocess/od600", value: -1, unit: "AU" }, {}, "$")).toHaveLength(1);
    expect(reg.decodeTabular("4.2 AU", "airalogy.bioprocess/od600")).toEqual({
      type_uri: "airalogy.bioprocess/od600",
      value: 4.2,
      unit: "AU",
    });

    // Zero-code core-rooted enum pack validates cleanly
    const genderDesc = reg.get("airalogy.cn-demographics/gender")!;
    expect(genderDesc.validator!("男", {}, "$")).toEqual([]);
    expect(genderDesc.validator!("invalid", {}, "$")).toHaveLength(1);

    // Non-cascade disable blocked by active dependent
    expect(() => host.disablePlugin("airalogy.measure")).toThrow(OperationError);
    // Cascade disable turns off dependent first, then foundation
    expect(host.disablePlugin("airalogy.measure", { cascade: true })).toEqual([
      "airalogy.bioprocess",
      "airalogy.measure",
    ]);
  });

  it("executes ADR-005 Two-Phase Prepare/Commit exactly once and enforces inter-plugin dry_run + cycle guards", async () => {
    const host = new ExtensionHost();
    let prepareCalls = 0;
    let commitCalls = 0;
    const events: Array<Record<string, unknown>> = [];

    const measurePlugin = definePlugin({
      manifest: officialManifest({
        slug: "measure",
        name: "Measure",
        description: "Measure commands",
        layer: "foundation",
        hostCaps: ["events:publish", "plugins:invoke"],
        domains: [{ domain_id: "plugin:airalogy.measure", title: "Measure", description: "Measure" }],
        hasCommands: true,
      }),
      commandManifest: commandsManifest("airalogy.measure", [
        operationSpec({
          id: "measure.log_cal",
          kind: "command",
          title: "Log Calibration",
          description: "Logs calibration",
          domain: "plugin:airalogy.measure",
          riskLevel: "high",
          inputSchema: objSchema(
            {
              project_id: strSchema(64),
              request_key: strSchema(64),
              slope: { type: "number" },
              dry_run: { type: "boolean" },
            },
            ["project_id", "request_key", "slope"],
          ),
        }),
      ]),
      prepareHandlers: {
        "measure.log_cal": async (_ctx, args) => {
          prepareCalls += 1;
          const payload = { cal_id: `cal_${prepareCalls}`, slope: args.slope };
          return {
            summary: `Log calibration slope=${String(args.slope)}`,
            bound_digest: sha256Jcs(payload),
            prepared_payload: payload,
          };
        },
      },
      commitHandlers: {
        "measure.log_cal": async (_ctx, _args, prepared) => {
          commitCalls += 1;
          return { committed: true, cal_id: prepared.cal_id, slope: prepared.slope };
        },
      },
    });

    host.registerPlugin(measurePlugin);
    const store = new InMemoryOperationStore();
    const rawAdapter: HostAdapter = {
      artifacts: {} as never,
      events: {
        emit: async (p) => {
          events.push(p as unknown as Record<string, unknown>);
          return p as unknown as Record<string, unknown>;
        },
      },
      storage: {} as never,
      coreRead: { getProject: async () => ({ org_id: "org_1" }) } as never,
      worker: {} as never,
      typeRegistry: new TypeRegistry(),
      extensions: host.extensionRegistryView(),
      plugins: { query: async () => ({}), execute: async () => ({}) },
    };
    const router = new CommandRouter(host, store, () => rawAdapter);

    // High-risk command exceeds medium direct_risk_ceiling -> pending_approval (Prepare runs ONCE)
    const pending = await router.invoke(
      "measure.log_cal",
      { project_id: "proj_1", request_key: "rk_1", slope: 0.99 },
      { grant: makeGrant(), actorId: "agent_1", orgId: "org_1", projectId: "proj_1" },
    );
    expect(pending.status).toBe("pending_approval");
    expect(prepareCalls).toBe(1);
    expect(commitCalls).toBe(0);

    // Approve and execute -> Prepare does NOT re-run; Commit receives exact prepared bundle!
    await router.approveOperation(String(pending.operation_id), { approverId: "pi_1" });
    const executed = await router.invoke(
      "measure.log_cal",
      {},
      {
        grant: makeGrant(),
        actorId: "pi_1",
        orgId: "org_1",
        projectId: "proj_1",
        approvedOperationId: String(pending.operation_id),
      },
    );
    expect(executed.status).toBe("executed");
    expect(executed.result).toEqual({ committed: true, cal_id: "cal_1", slope: 0.99 });
    expect(prepareCalls).toBe(1);
    expect(commitCalls).toBe(1);
    expect(events).toHaveLength(1);
  });

  it("enforces inter-plugin dry_run_mutation_forbidden, plugin_call_cycle, and token scope ceiling", async () => {
    const host = new ExtensionHost();
    const pluginA = definePlugin({
      manifest: officialManifest({
        slug: "alpha",
        name: "Alpha",
        description: "Alpha plugin",
        layer: "domain",
        deps: [pluginDep("airalogy.core"), pluginDep("airalogy.beta")],
        hostCaps: ["plugins:invoke"],
        domains: [{ domain_id: "plugin:airalogy.alpha", title: "Alpha", description: "Alpha" }],
        extensions: [extension("airalogy.beta/hooks", "alpha_hook", { enabled: true })],
        hasCommands: true,
      }),
      commandManifest: commandsManifest("airalogy.alpha", [
        operationSpec({
          id: "alpha.call_beta",
          kind: "command",
          title: "Call Beta",
          description: "Calls beta.mutate",
          domain: "plugin:airalogy.alpha",
          riskLevel: "low",
          inputSchema: objSchema(
            { project_id: strSchema(64), request_key: strSchema(64), dry_run: { type: "boolean" } },
            ["project_id", "request_key"],
          ),
        }),
        operationSpec({
          id: "alpha.ping",
          kind: "query",
          title: "Ping",
          description: "Loops into beta.pong",
          domain: "plugin:airalogy.alpha",
          inputSchema: objSchema({ project_id: strSchema(64) }, ["project_id"]),
        }),
      ]),
      previewHandlers: {
        "alpha.call_beta": async (ctx, args) => {
          // Attempting a nested mutation during dry_run / preview must fail closed!
          await ctx.host.plugins.execute("beta.mutate", {
            project_id: args.project_id,
            request_key: `${String(args.request_key)}_nested_preview`,
          });
          return { summary: "should never reach", bound_digest: "sha256:0" };
        },
      },
      handlers: {
        "alpha.call_beta": async (ctx, args) =>
          ctx.host.plugins.execute("beta.mutate", {
            project_id: args.project_id,
            request_key: `${String(args.request_key)}_nested`,
          }),
        "alpha.ping": async (ctx, args) =>
          ctx.host.plugins.query("beta.pong", { project_id: args.project_id }),
      },
    });

    const pluginB = definePlugin({
      manifest: officialManifest({
        slug: "beta",
        name: "Beta",
        description: "Beta plugin",
        layer: "foundation",
        hostCaps: ["plugins:invoke"],
        domains: [{ domain_id: "plugin:airalogy.beta", title: "Beta", description: "Beta" }],
        extensionPoints: [
          extensionPoint("airalogy.beta/hooks", "Hooks", objSchema({ enabled: { type: "boolean" } })),
        ],
        hasCommands: true,
      }),
      commandManifest: commandsManifest("airalogy.beta", [
        operationSpec({
          id: "beta.mutate",
          kind: "command",
          title: "Mutate",
          description: "Mutates state",
          domain: "plugin:airalogy.beta",
          riskLevel: "low",
          inputSchema: objSchema(
            { project_id: strSchema(64), request_key: strSchema(64) },
            ["project_id", "request_key"],
          ),
        }),
        operationSpec({
          id: "beta.pong",
          kind: "query",
          title: "Pong",
          description: "Loops back to alpha.ping",
          domain: "plugin:airalogy.beta",
          inputSchema: objSchema({ project_id: strSchema(64) }, ["project_id"]),
        }),
      ]),
      handlers: {
        "beta.mutate": async () => ({ mutated: true }),
        "beta.pong": async (ctx, args) =>
          ctx.host.plugins.query("alpha.ping", { project_id: args.project_id }),
      },
    });

    host.registerManyTopologically([pluginA, pluginB]);
    const store = new InMemoryOperationStore();
    const rawAdapter: HostAdapter = {
      artifacts: {} as never,
      events: { emit: async (p) => p as unknown as Record<string, unknown> },
      storage: {} as never,
      coreRead: { getProject: async () => ({ org_id: "org_1" }) } as never,
      worker: {} as never,
      typeRegistry: new TypeRegistry(),
      extensions: host.extensionRegistryView(),
      plugins: { query: async () => ({}), execute: async () => ({}) },
    };
    const router = new CommandRouter(host, store, () => rawAdapter);

    // 1. dry_run blocks nested mutating plugin bridge call
    const fullGrant = makeGrant({
      domain_grants: {
        "plugin:airalogy.alpha": "write_direct",
        "plugin:airalogy.beta": "write_direct",
      },
    });
    await expect(
      router.invoke(
        "alpha.call_beta",
        { project_id: "proj_1", request_key: "rk_dry", dry_run: true },
        { grant: fullGrant, actorId: "u_1", orgId: "org_1", projectId: "proj_1" },
      ),
    ).rejects.toMatchObject({ code: "dry_run_mutation_forbidden" });

    // 2. Inter-plugin cycle alpha.ping -> beta.pong -> alpha.ping rejected cleanly
    await expect(
      router.invoke(
        "alpha.ping",
        { project_id: "proj_1" },
        { grant: fullGrant, actorId: "u_1", orgId: "org_1", projectId: "proj_1" },
      ),
    ).rejects.toMatchObject({ code: "plugin_call_cycle" });

    // 3. Token without write_direct on beta cannot escalate via alpha.call_beta
    const limitedGrant = makeGrant({
      domain_grants: {
        "plugin:airalogy.alpha": "write_direct",
        "plugin:airalogy.beta": "read",
      },
    });
    await expect(
      router.invoke(
        "alpha.call_beta",
        { project_id: "proj_1", request_key: "rk_esc" },
        { grant: limitedGrant, actorId: "u_1", orgId: "org_1", projectId: "proj_1" },
      ),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
  });
});
