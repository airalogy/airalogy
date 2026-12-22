import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { ExtensionHost } from "@airalogy/extension-host";
import type { PluginDefinition } from "@airalogy/plugin-sdk";
import { validateCommandManifest, validatePluginManifest } from "@airalogy/spec";

const root = fileURLToPath(new URL("../../../plugins/", import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const bundled: Record<string, { id: string; version: string; worker?: boolean }> =
  json(join(root, "bundled.json"));
const dirs = readdirSync(root, { withFileTypes: true })
  .filter((dir) => dir.isDirectory())
  .map((dir) => dir.name);
const packs = dirs.filter((name) => existsSync(join(root, name, "plugin.manifest.json")));

describe("Bundled plugin catalog", () => {
  it("accounts for every directory exactly once and uses unique plugin IDs", () => {
    expect([...Object.keys(bundled), ...packs].sort()).toEqual([...dirs].sort());
    const ids = [
      ...Object.values(bundled).map(({ id }) => id),
      ...packs.map((slug) => json(join(root, slug, "plugin.manifest.json")).id),
    ];
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(packs)("validates the declarative pack %s without loading code", (slug) => {
    const manifest = json(join(root, slug, "plugin.manifest.json"));
    expect(manifest.layer).toBe("pack");
    expect(manifest.dependencies?.ts_runtime?.entry_server).toBeUndefined();
    expect(manifest.storage).toBeUndefined();
    new ExtensionHost().registerDeclarativePack(manifest, { enabled: false });
  });

  it.each(Object.entries(bundled))("checks the compiled entry and contracts for %s", async (slug, item) => {
    const dir = join(root, slug);
    expect(json(join(dir, "package.json")).airalogy.pluginId).toBe(item.id);
    if (item.worker) {
      // A worker's code must stay out of this process, even during discovery.
      const registration = json(join(dir, "dist/worker.registration.json"));
      const { manifest, commandManifest, workerFiles } = registration;
      expect(validatePluginManifest(manifest)).toEqual([]);
      expect(manifest).toMatchObject({ id: item.id, version: item.version, trust_tier: "third_party_worker" });
      expect(validateCommandManifest(commandManifest)).toEqual([]);
      expect(commandManifest.plugin_id).toBe(item.id);
      const runtime = manifest.dependencies.ts_runtime;
      expect(runtime.execution_mode).toBe("bun_worker");
      const entry = join(dir, runtime.entry_server);
      expect(existsSync(entry)).toBe(true);
      for (const file of workerFiles ?? []) {
        expect(existsSync(join(dirname(entry), file)), file).toBe(true);
      }
      return;
    }

    const module = await import(/* @vite-ignore */ pathToFileURL(join(dir, "dist/server.js")).href);
    const plugin: PluginDefinition = module.createPlugin();
    expect(plugin.pluginId).toBe(item.id);
    expect(plugin.manifest).toMatchObject({ id: item.id, version: item.version });
    expect(plugin.manifest.trust_tier).not.toBe("third_party_worker");
    // Registration checks manifests, operation handlers and prepare/commit pairs.
    new ExtensionHost().registerPlugin(plugin, { enabled: false });
  });

  it("accepts a sample resource register outside the bundled catalog", () => {
    const manifest = json(join(root, "../examples/resource-registers/gallery/plugin.manifest.json"));
    new ExtensionHost().registerDeclarativePack(manifest, { enabled: false });
    expect(manifest.id).toBe("example.collection");
  });
});
