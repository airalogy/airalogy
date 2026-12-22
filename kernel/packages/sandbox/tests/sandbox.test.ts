import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BunPluginWorkerHost,
  PythonWorkerBridge,
  QuickJsSandbox,
  SandboxViolationError,
} from "../src/index.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

describe("@airalogy/sandbox — Multi-Tier Physical Isolation", () => {
  const qjs = new QuickJsSandbox();

  it("Tier 2 QuickJS-WASM: executes pure validators & ts-sandbox assigners deterministically", async () => {
    const errs = await qjs.runValidator(
      `export default (val, params, path) => {
        if (typeof val !== "number") return [path + ": expected number"];
        if (params.min !== undefined && val < params.min) return [path + ": below min"];
        return [];
      }`,
      3.5,
      { min: 5 },
      "data.ph",
    );
    expect(errs).toEqual(["data.ph: below min"]);

    const assignerOut = await qjs.execute({
      assignerId: "calc_ratio",
      source: `export default ({ a, b }) => ({ ratio: Math.round((a / b) * 100) / 100 })`,
      inputs: { a: 3, b: 4 },
      timeoutMs: 500,
      memoryMb: 32,
    });
    expect(assignerOut).toEqual({ ratio: 0.75 });
  });

  it("Tier 2 QuickJS-WASM: physically blocks infinite loops, OOM bombs, and host/env escapes", async () => {
    // 1. Infinite loop killed within timeoutMs
    const start = Date.now();
    await expect(
      qjs.runValidator(`() => { while (true) {} }`, 1, {}, "$", { timeoutMs: 80 }),
    ).rejects.toMatchObject({ name: "SandboxViolationError", code: "timeout" });
    expect(Date.now() - start).toBeLessThan(1500);

    // 2. Memory bomb killed cleanly by WASM heap cap (64 MiB string doubling vs 4 MiB limit)
    await expect(
      qjs.evalFunction(
        `() => { let s = "a"; for (let i = 0; i < 26; i++) s = s + s; return s.length; }`,
        [],
        { timeoutMs: 1000, memoryMb: 4 },
      ),
    ).rejects.toMatchObject({ name: "SandboxViolationError", code: "memory_limit" });

    // 3. Ambient host globals (process, Bun, fetch, require) are completely absent
    const envProbe = await qjs.evalFunction(
      `() => ({
        hasProcess: typeof process !== "undefined",
        hasBun: typeof Bun !== "undefined",
        hasFetch: typeof fetch !== "undefined",
        hasRequire: typeof require !== "undefined",
      })`,
      [],
    );
    expect(envProbe).toEqual({
      hasProcess: false,
      hasBun: false,
      hasFetch: false,
      hasRequire: false,
    });
  });

  it("Tier 2 QuickJS-WASM MCP run_code: orchestrates batched async tool calls with call & concurrency caps", async () => {
    let maxInFlight = 0;
    let inFlight = 0;
    const res = await qjs.runMcpCode(
      `
      console.log("starting batch", args.prefix);
      const batch = Array.from({ length: 10 }, (_, i) =>
        tools.echo_item({ id: args.prefix + "-" + i })
      );
      const results = await Promise.all(batch);
      return { count: results.length, first: results[0], last: results[9] };
      `,
      ["echo.item"],
      async (_name, params) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 10));
        inFlight -= 1;
        return { echoed: params.id };
      },
      { args: { prefix: "PCR" }, maxConcurrency: 4, maxCalls: 20, timeoutMs: 5000 },
    );

    expect(res.callCount).toBe(10);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(res.logs).toEqual(["starting batch PCR"]);
    expect(res.result).toEqual({
      count: 10,
      first: { echoed: "PCR-0" },
      last: { echoed: "PCR-9" },
    });

    // Enforce maxCalls cap
    await expect(
      qjs.runMcpCode(
        `for (let i = 0; i < 5; i++) { await tools.ping({}); } return true;`,
        ["ping"],
        async () => ({ ok: true }),
        { maxCalls: 3, timeoutMs: 3000 },
      ),
    ).rejects.toThrow(/call limit \(3\) exceeded/i);
  });

  it("Tier 3 BunPluginWorkerHost: isolates third-party plugin in scrubbed child process and proxies host RPC", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-bun-wk-"));
    const pluginFile = join(tmpDir, "untrusted.ts");
    const hostOnly = join(tmpDir, "host-only.txt");
    writeFileSync(hostOnly, "not in the worker snapshot");
    writeFileSync(
      pluginFile,
      `import { readFileSync } from "node:fs";
      let deniedAtImport = false;
      try {
        readFileSync(${JSON.stringify(hostOnly)});
      } catch (err) {
        deniedAtImport = err.code === "EACCES" || err.code === "EPERM";
      }
      export function createPlugin() {
        return {
          handlers: {
            "acme.probe": async (ctx, args) => {
              const saved = await ctx.host.storage.putDocument("items", String(args.id), { value: args.value });
              return {
                workerPid: process.pid,
                deniedAtImport,
                sawSecretEnv: Boolean(process.env.AIRALOGY_TEST_SECRET_DO_NOT_LEAK),
                saved,
              };
            },
            "acme.hang": async () => {
              await new Promise((r) => setTimeout(r, 5000));
              return { ok: true };
            },
          },
        };
      }\n`,
      "utf8",
    );

    process.env.AIRALOGY_TEST_SECRET_DO_NOT_LEAK = "super_secret_db_pw";
    const host = new BunPluginWorkerHost({ defaultTimeoutMs: 5000 });
    const storedDocs: Array<Record<string, unknown>> = [];

    try {
      await host.loadPlugin("acme.untrusted", pluginFile);
      const fakeCtx = {
        actorId: "u_1",
        orgId: "org_1",
        projectId: "proj_1",
        sourceChannel: "web",
        operationId: "op_1",
        requestKey: "rk_1",
        dryRun: false,
        readableDomains: new Set(["records"]),
        callChain: ["acme.untrusted"],
        host: {
          storage: {
            putDocument: async (col: string, docId: string, doc: Record<string, unknown>) => {
              const rec = { col, docId, doc };
              storedDocs.push(rec);
              return rec;
            },
          },
        },
      } as never;

      const reply = await host.invokeHandler("acme.untrusted", "acme.probe", "handler", fakeCtx, {
        id: "lot-1",
        value: 42,
      });
      expect(reply.workerPid).not.toBe(process.pid);
      expect(reply.deniedAtImport).toBe(true);
      expect(reply.sawSecretEnv).toBe(false);
      expect(storedDocs).toHaveLength(1);

      // Timeout terminates hung worker cleanly
      await expect(
        host.invokeHandler("acme.untrusted", "acme.hang", "handler", fakeCtx, {}, undefined, 150),
      ).rejects.toThrow(/timed out/i);
    } finally {
      host.close();
      delete process.env.AIRALOGY_TEST_SECRET_DO_NOT_LEAK;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Standalone PythonWorkerBridge: executes real PCR scientific assigner with zero Airalogy Python SDK", async () => {
    const protocolDir = join(REPO_ROOT, "contract-tests", "fixtures", "sources", "pcr-reaction-setup");
    const bridge = new PythonWorkerBridge({ protocolDir });
    const out = await bridge.execute({
      entrypoint: "assigners/pcr.py:calc_water",
      profile: { kind: "uv", dependencies: [] },
      inputs: {
        total_reaction_volume_ul: 25,
        master_mix_2x_ul: 12.5,
        "row.primer_fwd_ul": 1.25,
        "row.primer_rev_ul": 1.25,
        "row.template_dna_ul": 2.0,
      },
      timeoutMs: 15_000,
      memoryMb: 256,
    });
    expect(out["row.water_ul"]).toBe(8);
  });
});
