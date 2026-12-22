/** The release inventory is the trust boundary for in-process code. An
 * additional plugin directory can contain data packs and worker registrations
 * only. Never import a package to discover which trust tier it claims. */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { definePlugin, OperationError, type PluginDefinition } from "@airalogy/plugin-sdk";
import { validateCommandManifest, validatePluginManifest } from "@airalogy/spec";

export interface DiscoveredPlugins {
  readonly plugins: PluginDefinition[];
  readonly declarativePacks: Array<Record<string, unknown>>;
}

type Bundled = { id: string; version: string; worker?: boolean };
type Registration = Pick<PluginDefinition, "manifest" | "commandManifest" | "sqlMigrations" |
  "workerFiles" | "sandboxValidatorSources" | "sandboxCodecSources" | "typeDescriptors"> & {
    sandboxPages?: Record<string, { title: string; script: string }>;
  };
const releaseRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../kernel/plugins");

function reject(reason: string): never {
  throw new OperationError("invalid_plugin_registration", reason, { statusCode: 422 });
}

function localFile(dir: string, name: string) {
  const file = resolve(dir, name);
  if (!existsSync(file)) reject("Missing plugin file " + name);
  const actual = realpathSync(file);
  const rel = relative(realpathSync(dir), actual);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel) || !statSync(actual).isFile())
    reject("Plugin files must reside inside their package.");
  return actual;
}

function data<T>(dir: string, name: string): T {
  return JSON.parse(readFileSync(localFile(dir,name), "utf8")) as T;
}

function workerDefinition(dir: string, registration: Registration, bundled: boolean): PluginDefinition {
  const { manifest, commandManifest, sandboxValidatorSources } = registration;
  if (validatePluginManifest(manifest).length || manifest.trust_tier !== "third_party_worker")
    reject("Invalid worker manifest.");
  const runtime = (manifest.dependencies as { ts_runtime?: { execution_mode?: string; entry_server?: string } })?.ts_runtime;
  if (runtime?.execution_mode !== "bun_worker" || !runtime.entry_server) reject("Worker entry required.");
  const entry = localFile(dir, runtime.entry_server);
  if (!commandManifest || validateCommandManifest(commandManifest).length || commandManifest.plugin_id !== manifest.id)
    reject("A worker requires a matching command manifest.");
  // DDL and type metadata from the release are reviewed with the platform.
  // External code cannot supply host callbacks or migrations.
  if (!bundled && (registration.sqlMigrations || registration.typeDescriptors || manifest.storage))
    reject("External workers cannot register host storage or native types.");
  const sandboxPages: NonNullable<PluginDefinition["sandboxPages"]> = {};
  for (const [key,page] of Object.entries(registration.sandboxPages ?? {})) {
    sandboxPages[key] = { title: page.title, inlineScript: readFileSync(localFile(dir,page.script),"utf8") };
  }
  return definePlugin({
    manifest, commandManifest, workerEntryPath: entry, workerFiles: registration.workerFiles, sandboxValidatorSources, sandboxPages,
    sandboxCodecSources: registration.sandboxCodecSources,
    sqlMigrations: registration.sqlMigrations, typeDescriptors: registration.typeDescriptors,
  });
}

export async function discoverWorkspacePlugins(customDirs?: string[]): Promise<DiscoveredPlugins> {
  const configured = process.env.AIRALOGY_PLUGIN_DIRS?.split(",").map(p => p.trim()).filter(Boolean);
  const roots = customDirs?.length ? customDirs : configured?.length ? configured : [releaseRoot];
  const plugins: PluginDefinition[] = [];
  const declarativePacks: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const trusted = resolve(root) === releaseRoot;
    const inventory = trusted ? data<Record<string, Bundled>>(root,"bundled.json") : {};
    const dirs = readdirSync(root,{ withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
    for (const slug of dirs) {
      const dir = join(root,slug);
      const release = Object.hasOwn(inventory,slug) ? inventory[slug] : undefined;
      const file = ["src/worker.registration.json","dist/worker.registration.json","worker.registration.json"]
        .find(path => existsSync(join(dir,path)));
      let plugin: PluginDefinition;
      if (file) {
        plugin = workerDefinition(dir,data<Registration>(dir,file),Boolean(release?.worker));
      } else if (existsSync(join(dir,"plugin.manifest.json"))) {
        const manifest = data<Record<string,unknown>>(dir,"plugin.manifest.json");
        if (manifest.trust_tier === "third_party_worker") {
          plugin = workerDefinition(dir,{ manifest, commandManifest: data(dir,"commands.json") },false);
        } else {
          if (validatePluginManifest(manifest).length || manifest.storage ||
              manifest.layer !== "pack" || (manifest.dependencies as { ts_runtime?: { entry_server?: string } })?.ts_runtime?.entry_server) reject("Invalid data pack.");
          const id = String(manifest.id);
          if (seen.has(id)) reject("Duplicate plugin " + id);
          seen.add(id);
          declarativePacks.push(manifest);
          continue;
        }
      } else {
        if (!existsSync(join(dir,"package.json")) &&
            !existsSync(join(dir,"src/server.ts")) && (trusted || !existsSync(join(dir,"dist/server.js")))) continue;
        if (!release || release.worker) reject("Missing data-only registration for " + slug);
        const pkg = data<{airalogy?: {pluginId?: string}}>(dir,"package.json");
        if (pkg.airalogy?.pluginId !== release.id) reject("Unexpected plugin package " + slug);
        const path = localFile(dir, existsSync(join(dir,"dist/server.js")) ? "dist/server.js" : "src/server.ts");
        const mod = await import(/* @vite-ignore */ pathToFileURL(path).href) as { createPlugin(): PluginDefinition };
        plugin = mod.createPlugin();
        if (plugin.manifest.trust_tier === "third_party_worker") reject("Expected a data-only worker registration.");
      }
      if (release && (plugin.pluginId !== release.id || plugin.manifest.version !== release.version))
        reject("Plugin differs from the release inventory for " + slug);
      if (seen.has(plugin.pluginId)) reject("Duplicate plugin " + plugin.pluginId);
      seen.add(plugin.pluginId);
      plugins.push(plugin);
    }
  }
  return { plugins, declarativePacks };
}
