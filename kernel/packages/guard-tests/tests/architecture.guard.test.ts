import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validatePluginManifest } from "@airalogy/spec";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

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
        const rel = relative(REPO_ROOT, full).split("\\").join("/");
        if (predicate(rel)) out.push(full);
      }
    }
  };
  visit(dir);
  return out;
}

describe("Kernel and plugin boundaries", () => {
  it("keeps @airalogy/spec 100% pure isomorphic (zero node:* imports)", () => {
    const specFiles = walkFiles(join(REPO_ROOT, "packages", "spec", "src"), (r) =>
      r.endsWith(".ts"),
    );
    expect(specFiles.length).toBeGreaterThan(0);
    for (const file of specFiles) {
      const src = readFileSync(file, "utf8");
      expect(src, `${file} must not import node:*`).not.toMatch(/from\s+["']node:/);
      expect(src, `${file} must not import fs/path/url`).not.toMatch(
        /from\s+["'](fs|path|url|crypto)["']/,
      );
    }
  });

  it("keeps @airalogy/protocol-kernel 100% pure zero-I/O isomorphic (zero node:* or DOM imports)", () => {
    const kernelFiles = walkFiles(join(REPO_ROOT, "packages", "protocol-kernel", "src"), (r) =>
      r.endsWith(".ts"),
    );
    expect(kernelFiles.length).toBeGreaterThan(0);
    for (const file of kernelFiles) {
      const src = readFileSync(file, "utf8");
      expect(src, `${file} must not import node:*`).not.toMatch(/from\s+["']node:/);
      expect(src, `${file} must not reference window/document DOM`).not.toMatch(
        /\b(window|document)\./,
      );
    }
  });

  it("verifies embedded schemas in @airalogy/spec match canonical spec/*.schema.json byte-for-byte", async () => {
    const generatedPath = join(REPO_ROOT, "packages", "spec", "src", "schemas.generated.ts");
    expect(existsSync(generatedPath)).toBe(true);
    const mod = (await import(
      join(REPO_ROOT, "packages", "spec", "dist", "schemas.generated.js")
    )) as { EMBEDDED_SCHEMAS: Record<string, Record<string, unknown>> };
    const map: Record<string, string> = {
      protocol_ir: "protocol.ir.schema.json",
      record_envelope: "record.envelope.schema.json",
      plugin_manifest: "plugin.manifest.schema.json",
      command_manifest: "command.manifest.schema.json",
    };
    for (const [key, filename] of Object.entries(map)) {
      const canonical = JSON.parse(readFileSync(join(REPO_ROOT, "spec", filename), "utf8"));
      expect(mod.EMBEDDED_SCHEMAS[key]).toEqual(canonical);
    }
  });

  it("enforces zero Python host code anywhere outside tools/python-worker/runner.py, examples/, and contract-tests/fixtures/", () => {
    const pyFiles = walkFiles(REPO_ROOT, (rel) => rel.endsWith(".py")).map((f) =>
      relative(REPO_ROOT, f).split("\\").join("/"),
    );
    const disallowed = pyFiles.filter(
      (rel) =>
        rel !== "tools/python-worker/runner.py" &&
        !rel.startsWith("examples/") &&
        !rel.startsWith("contract-tests/fixtures/"),
    );
    expect(disallowed).toEqual([]);
    expect(existsSync(join(REPO_ROOT, "pyproject.toml"))).toBe(false);
    expect(existsSync(join(REPO_ROOT, "uv.lock"))).toBe(false);
  });

  it("keeps the runtime independent of individual plugins and the platform apps", () => {
    const coreDirs = ["spec", "protocol-kernel", "plugin-sdk", "plugin-sdk-web", "sandbox", "extension-host"]
      .map((name) => join(REPO_ROOT, "packages", name, "src"));
    // Core modules must NEVER import any plugin package
    for (const dir of coreDirs) {
      for (const file of walkFiles(dir, (r) => r.endsWith(".ts") || r.endsWith(".vue"))) {
        const src = readFileSync(file, "utf8");
        expect(src, `${file} must not import a plugin or app`).not.toMatch(
          /from\s+["'](?:@airalogy\/(?:plugin-(?!sdk)|server|web-shell|cli)|@acme\/)/,
        );
      }
    }
    // Plugins must never directly import sibling plugin source files
    const pluginsDir = join(REPO_ROOT, "plugins");
    for (const slug of readdirSync(pluginsDir)) {
      const srcDir = join(pluginsDir, slug, "src");
      if (!existsSync(srcDir)) continue;
      for (const file of walkFiles(srcDir, (r) => r.endsWith(".ts"))) {
        const src = readFileSync(file, "utf8");
        expect(src, `${file} must not statically import sibling plugins`).not.toMatch(
          /from\s+["'](?:\.\.\/){2,}[a-z0-9-]+\/src/,
        );
      }
    }
  });

  it("rejects in-process workers and privileged token issuance by third parties", () => {
    const badManifest = {
      manifest_version: 1,
      id: "evil.plugin",
      version: "1.0.0",
      name: "Evil",
      description: "Attempts in_process_pure as third_party_worker",
      kind: "type",
      layer: "domain",
      trust_tier: "third_party_worker",
      engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
      permissions: { host_adapter: [] },
      contributes: {
        types: [
          {
            type_uri: "evil.plugin/bad",
            type_version: 1,
            title: "Bad",
            param_schema: { type: "object" },
            wire_value_schema: { type: "object" },
            validator: { entrypoint: "evil:validate", execution_mode: "in_process_pure" },
            serializers: {
              mcp_policy: { readable: true, writable: true, max_inline_bytes: 1024 },
              tabular_codec: { supported: false },
            },
            widgets: {
              entry_esm: "@evil/plugin",
              contract: "dom-mount-v1",
              modes: ["editor", "compact", "readonly", "diff"],
              css_isolation: "shadow-dom",
            },
            fallback: { strategy: "json_tree" },
          },
        ],
      },
    };
    const issues = validatePluginManifest(badManifest);
    expect(issues.length).toBeGreaterThan(0);

    const badCapManifest = {
      manifest_version: 1,
      id: "evil.loopback",
      version: "1.0.0",
      name: "Evil Loopback",
      description: "Attempts privileged ephemeral loopback token issuance as third_party_worker",
      kind: "domain",
      layer: "domain",
      trust_tier: "third_party_worker",
      engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
      permissions: { host_adapter: ["tokens:ephemeral:issue"] },
      contributes: {},
    };
    expect(validatePluginManifest(badCapManifest).length).toBeGreaterThan(0);
  });
});
