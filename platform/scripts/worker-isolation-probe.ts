/** Run inside the production server image on its normal Compose network. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunPluginWorkerHost } from "../packages/sandbox/dist/index.js";

const root = mkdtempSync(join(tmpdir(), "airalogy-isolation-probe-"));
const host = new BunPluginWorkerHost();
const marker = join(root, "host.txt");
const entry = join(root, "worker.js");
try {
  assert((await fetch("http://127.0.0.1:8000/api/health")).ok);
  writeFileSync(marker, "host-only");
  writeFileSync(entry, `
    import { readFileSync, writeFileSync } from "node:fs";
    async function probe() {
      const denied = async action => { try { await action(); return false; } catch { return true; } };
      return {
        read: await denied(() => readFileSync(${JSON.stringify(marker)})),
        write: await denied(() => writeFileSync(${JSON.stringify(marker)}, "changed")),
        create: await denied(() => writeFileSync("other", "changed")),
        network: await denied(() => fetch("http://127.0.0.1:8000/api/health", { signal: AbortSignal.timeout(2000) })),
        credentials: !process.env.AIRALOGY_SECRET_KEY && !process.env.AIRALOGY_DATABASE_URL,
      };
    }
    const imported = await probe();
    export async function createPlugin() {
      const factory = await probe();
      return { pluginId: "probe", handlers: { check: async () => ({ imported, factory, invoked: await probe() }) } };
    }
  `);
  await host.loadPlugin("probe", entry, ["check"]);
  const ctx = { readableDomains: new Set<string>(), callChain: [] } as unknown as Parameters<typeof host.invokeHandler>[3];
  const result = await host.invokeHandler("probe", "check", "handler", ctx, {});
  const denied = { read: true, write: true, create: true, network: true, credentials: true };
  assert.deepEqual(result, { imported: denied, factory: denied, invoked: denied });
  assert.equal(readFileSync(marker, "utf8"), "host-only");
  console.log("PASS Linux worker denied host file reads, writes, creation and live loopback HTTP at import, factory and RPC");
} finally {
  host.close();
  rmSync(root, { recursive: true, force: true });
}
