import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateCommandManifest, validatePluginManifest } from "@airalogy/spec";
import {
  discoverWorkspacePlugins,
  SANDBOX_IFRAME_CSP,
  validateAndTranslatePluginRuntimeSql,
} from "@airalogy/server";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const KERNEL_ROOT = join(REPO_ROOT, "..", "kernel");

function walkFiles(dir: string, predicate: (rel: string) => boolean): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  const visit = (cur: string): void => {
    for (const entry of readdirSync(cur)) {
      if (
        entry === "node_modules" ||
        entry === "dist" ||
        entry === ".git" ||
        entry === ".airalogy-data"
      ) {
        continue;
      }
      const full = join(cur, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        visit(full);
      } else {
        const rel = relative(dir, full).split("\\").join("/");
        if (predicate(rel)) out.push(full);
      }
    }
  };
  visit(dir);
  return out;
}

describe("Airalogy ADR-008 Mechanical Architecture & Security Guards", () => {
  it("links application dependencies to the same packages the kernel plugins use", () => {
    const shared = ["extension-host", "plugin-sdk", "plugin-sdk-web", "protocol-kernel", "sandbox", "spec"];
    const linked = new Set<string>();
    for (const consumer of [".", "apps/cli", "apps/server", "packages/web-shell", "packages/guard-tests"]) {
      const dir = join(REPO_ROOT, consumer);
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      for (const name of shared) {
        const id = "@airalogy/" + name;
        if (!pkg.dependencies?.[id] && !pkg.devDependencies?.[id]) continue;
        expect(realpathSync(join(dir, "node_modules", id)), consumer + " / " + id).toBe(
          realpathSync(join(KERNEL_ROOT, "packages", name)),
        );
        linked.add(name);
      }
    }
    expect([...linked].sort()).toEqual(shared);
    for (const dir of ["plugins", "spec", "tools/python-worker", "contract-tests/fixtures", ...shared.map(name => "packages/" + name)]) {
      expect(existsSync(join(REPO_ROOT, dir)), dir).toBe(false);
    }
  });

  it("keeps Python compute outside the platform host", () => {
    expect(walkFiles(REPO_ROOT, (rel) => rel.endsWith(".py"))).toEqual([]);
    expect(existsSync(join(REPO_ROOT, "pyproject.toml"))).toBe(false);
    expect(existsSync(join(REPO_ROOT, "uv.lock"))).toBe(false);
  });

  it("enforces zero domain plugin coupling inside the server, CLI and web shell", () => {
    const coreDirs = [
      join(REPO_ROOT, "apps", "server", "src"),
      join(REPO_ROOT, "apps", "cli", "src"),
      join(REPO_ROOT, "packages", "web-shell", "src"),
    ];
    // Core modules must NEVER import any plugin package
    for (const dir of coreDirs) {
      for (const file of walkFiles(dir, (r) => r.endsWith(".ts") || r.endsWith(".vue"))) {
        const src = readFileSync(file, "utf8");
        expect(src, `${file} must not import any @airalogy/plugin-* or @acme/* package`).not.toMatch(
          /from\s+["'](?:@airalogy\/plugin-(?!sdk)|@acme\/)/,
        );
      }
    }
  });

  it("isolates iframe origins and restricts plugin SQL", () => {
    // 1. Opaque-origin CSP iframe must NEVER grant allow-same-origin
    expect(SANDBOX_IFRAME_CSP).toContain("sandbox allow-scripts");
    expect(SANDBOX_IFRAME_CSP).not.toContain("allow-same-origin");
    expect(SANDBOX_IFRAME_CSP).toContain("connect-src 'none'");

    // 2. Runtime SQL jail blocks core_*, foreign plugins, and multi-statement SQL
    expect(() =>
      validateAndTranslatePluginRuntimeSql("plugin_bio", "SELECT * FROM core_scoped_tokens", "sqlite"),
    ).toThrow(/forbidden/i);
    expect(() =>
      validateAndTranslatePluginRuntimeSql("plugin_bio", "SELECT * FROM plugin_finance.funds", "postgresql"),
    ).toThrow(/foreign plugin/i);
    expect(() =>
      validateAndTranslatePluginRuntimeSql("plugin_bio", "SELECT 1; DELETE FROM core_users", "postgresql"),
    ).toThrow(/Multi-statement/i);
  });

  it("verifies manifest & command surface parity across all workspace plugins", async () => {
    const discovered = await discoverWorkspacePlugins();
    const catalog = join(KERNEL_ROOT, "plugins");
    const bundled: Record<string, { id: string }> = JSON.parse(readFileSync(join(catalog, "bundled.json"), "utf8"));
    const packs = readdirSync(catalog).map(slug => join(catalog, slug, "plugin.manifest.json")).filter(file => existsSync(file));
    expect(discovered.plugins.map(plugin => plugin.pluginId).sort()).toEqual(
      Object.values(bundled).map(entry => entry.id).sort(),
    );
    expect(discovered.declarativePacks.map(pack => pack.id).sort()).toEqual(
      packs.map(file => JSON.parse(readFileSync(file, "utf8")).id).sort(),
    );

    for (const pack of discovered.declarativePacks) {
      expect(validatePluginManifest(pack)).toEqual([]);
    }
    for (const def of discovered.plugins) {
      expect(validatePluginManifest(def.manifest), `Manifest invalid for ${def.pluginId}`).toEqual(
        [],
      );
      if (def.commandManifest) {
        expect(
          validateCommandManifest(def.commandManifest),
          `Command manifest invalid for ${def.pluginId}`,
        ).toEqual([]);
      }
    }
  });

  it("keeps web shell core JS under 512 kB and optional UI dependencies lazy", () => {
    const assetsDir = join(REPO_ROOT, "packages", "web-shell", "dist", "assets");
    const jsFiles = readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
    expect(jsFiles.length).toBeGreaterThan(0);
    const lazyChunks = jsFiles.filter((f) =>
      /^(vendor-ag-grid|vendor-rive|vendor-kernel|RecordsAgGrid|VarTableAgGrid|agGridSetup|RiveVisual|dist-|web-|page-|plugin-)/.test(f),
    );
    expect(lazyChunks.some((f) => f.startsWith("vendor-ag-grid"))).toBe(true);
    expect(lazyChunks.some((f) => f.startsWith("vendor-rive"))).toBe(true);
    const coreFiles = jsFiles.filter((f) => !lazyChunks.includes(f));
    const coreBytes = coreFiles.reduce((acc, f) => acc + statSync(join(assetsDir, f)).size, 0);
    expect(coreBytes).toBeLessThan(512 * 1024);
    // Verify initial entry bundle stays crisp and never pulls AG Grid or Rive synchronously
    const entryFile = jsFiles.find((f) => f.startsWith("index-"));
    expect(entryFile).toBeTruthy();
    const entryContent = readFileSync(join(assetsDir, entryFile!), "utf-8");
    expect(entryContent).not.toContain("ag-grid-community");
    expect(entryContent).not.toContain("@rive-app/canvas");
    const bundleContent = jsFiles.map((f) => readFileSync(join(assetsDir, f), "utf-8")).join("\n");
    expect(bundleContent).not.toContain("monaco-editor");
    expect(bundleContent).not.toContain("seqviz");
    expect(bundleContent).not.toContain("react-dom");
  });
});
