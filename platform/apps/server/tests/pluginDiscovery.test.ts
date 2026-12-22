import { createServer } from "node:net";
import type { OperationContext } from "@airalogy/plugin-sdk";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BunPluginWorkerHost } from "@airalogy/sandbox";
import { discoverWorkspacePlugins } from "../src/pluginDiscovery.js";

const bundled = new URL("../../../../kernel/plugins/", import.meta.url);
const registration = () => {
  const data = JSON.parse(readFileSync(new URL("example/src/worker.registration.json", bundled), "utf8"));
  for (const key of ["sqlMigrations", "typeDescriptors", "sandboxPages", "sandboxCodecSources"]) delete data[key];
  delete data.manifest.storage;
  return data;
};

describe("data-first plugin discovery", () => {
  let root: string, dir: string, marker: string, worker: string, metadata: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "airalogy-plugin-"));
    dir = join(root, "example");
    mkdirSync(join(dir, "dist"), { recursive: true });
    marker = join(root, "loaded");
    worker = join(dir, "dist", "worker.js");
    metadata = join(dir, "worker.registration.json");
    writeFileSync(join(dir, "package.json"), '{"type":"module","airalogy":{"pluginId":"acme.example"}}');
    writeFileSync(join(dir, "dist", "server.js"),
      `import {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "host");`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it("rejects unregistered packages, missing entries, local path escapes and external DDL before import", async () => {
    const reject = async () => {
      await expect(discoverWorkspacePlugins([root])).rejects.toMatchObject({ code: "invalid_plugin_registration" });
      expect(existsSync(marker)).toBe(false);
    };
    await reject();
    writeFileSync(metadata, JSON.stringify(registration()));
    await reject();
    writeFileSync(join(root, "outside.js"), "");
    symlinkSync(join(root, "outside.js"), worker);
    await reject();
    rmSync(worker);
    writeFileSync(worker, "");
    writeFileSync(metadata, JSON.stringify({ ...registration(), sqlMigrations: [{}] }));
    await reject();
  });

  it("isolates first import, factory and handlers while allowing declared modules", async () => {
    vi.stubEnv("AIRALOGY_WORKER_TEST_SECRET", "test");
    const data = registration();
    const operations: string[] = data.commandManifest.operations.map((o: { id: string }) => o.id);
    data.workerFiles = ["util.js"];
    writeFileSync(metadata, JSON.stringify(data));
    writeFileSync(join(dir, "dist", "util.js"), "export const result = 17;");
    writeFileSync(marker, "private");
    const server = createServer(socket => socket.end());
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing probe port.");
    const host = new BunPluginWorkerHost();
    try {
      writeFileSync(worker, `
        import {result} from "./util.js";
        import {readFileSync, writeFileSync} from "node:fs";
        import {createConnection} from "node:net";
        const test = async () => {
          const denied = fn => { try { fn(); return false; } catch { return true; } };
          const offline = await new Promise(resolve => {
            const socket = createConnection({host:"127.0.0.1", port:${address.port}});
            socket.on("error", () => resolve(true));
            socket.on("connect", () => { socket.destroy(); resolve(false); });
          });
          return [process.pid, !!process.env.AIRALOGY_WORKER_TEST_SECRET, result, offline,
            denied(() => readFileSync(${JSON.stringify(marker)})),
            denied(() => writeFileSync(${JSON.stringify(marker)}, "modified")),
            denied(() => writeFileSync("scratch", "modified"))];
        };
        const loaded = await test();
        let times = 0;
        export async function createPlugin() {
          times++;
          const created = await test();
          const handle = async () => ({ loaded, created, handler: await test(), times });
          return { pluginId: "acme.example", handlers: Object.fromEntries(${JSON.stringify(operations)}.map(id => [id, handle])) };
        }
      `);
      const { plugins: [plugin] } = await discoverWorkspacePlugins([root]);
      expect(readFileSync(marker, "utf8")).toBe("private");
      await host.loadPlugin(plugin!.pluginId, plugin!.workerEntryPath!, operations, plugin!.workerFiles);
      expect(host.lastWorkerPid).not.toBe(process.pid);
      const ctx = { readableDomains: new Set(), callChain: [] } as unknown as OperationContext;
      const expected = [host.lastWorkerPid, false, 17, true, true, true, true];
      expect(await host.invokeHandler(plugin!.pluginId, operations[0]!, "handler", ctx, {}))
        .toEqual({ loaded: expected, created: expected, handler: expected, times: 1 });
      expect(readFileSync(marker, "utf8")).toBe("private");
      await expect(host.loadPlugin("acme.example", worker, ["absent"])).rejects.toThrow("Missing worker operation");
    } finally {
      server.close();
      host.close();
    }
  });

  it("does not fall back to an unrestricted runtime or copy files outside the bundle", async () => {
    writeFileSync(worker, "export const pluginId = 'acme.example'");
    const host = new BunPluginWorkerHost({ bunBinary: join(root, "missing-runtime") });
    try {
      await expect(host.loadPlugin("acme.example", worker, [], ["../outside.js"])).rejects.toMatchObject({
        code: "worker_isolation_unavailable",
      });
      writeFileSync(marker, "host-only");
      symlinkSync(marker, join(dir, "dist", "symlink.js"));
      linkSync(marker, join(dir, "dist", "hardlink.js"));
      for (const name of ["symlink.js", "hardlink.js"]) {
        await expect(host.loadPlugin("acme.example", worker, [], [name])).rejects.toThrow(/worker file/i);
      }
      await expect(host.loadPlugin("acme.example", worker)).rejects.toMatchObject({ code: "worker_isolation_unavailable" });
    } finally {
      host.close();
    }
  });

  it("rejects a worker exceeding its memory budget at initialization", async () => {
    const host = new BunPluginWorkerHost({ maxRssBytes: 1 });
    try {
      await expect(host.ensureStarted()).rejects.toMatchObject({ code: "worker_memory_limit" });
    } finally {
      host.close();
    }
  });
});

it("matches the production inventory to all bundled page and widget declarations including disabled plugins", async () => {
  const inventory = JSON.parse(readFileSync(new URL("../../../packages/web-shell/dist/plugin-inventory.json", import.meta.url), "utf8"));
  const { plugins } = await discoverWorkspacePlugins([bundled.pathname]);
  const owners = new Map(plugins.map(p => [p.pluginId, p.manifest.version]));
  for (const asset of [...Object.values(inventory.pages), ...Object.values(inventory.widgets)] as {id:string; version:string}[]) {
    expect(owners.get(asset.id)).toBe(asset.version);
  }
  for (const { pluginId, manifest } of plugins) {
    type Entry = { entry_esm?: string; sandbox_mode?: string };
    const contributions = manifest.contributes as {
      routes?: { web_routes?: Entry[] }; types?: { widgets?: Entry }[]; utilities?: Entry[];
    };
    const expected = { id: pluginId, version: manifest.version };
    for (const page of contributions?.routes?.web_routes ?? []) {
      if (!page.entry_esm) continue;
      if (page.sandbox_mode === "csp-iframe") expect(inventory.pages[page.entry_esm]).toBeUndefined();
      else expect(inventory.pages[page.entry_esm], page.entry_esm).toEqual(expected);
    }
    for (const widget of [...(contributions?.types ?? []).map(t => t.widgets), ...(contributions?.utilities ?? [])]) {
      if (!widget?.entry_esm) continue;
      if (manifest.trust_tier === "third_party_worker") expect(inventory.widgets[widget.entry_esm]).toBeUndefined();
      else expect(inventory.widgets[widget.entry_esm], widget.entry_esm).toEqual(expected);
    }
  }
});
