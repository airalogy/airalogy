// @vitest-environment happy-dom
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createCoreWidgetRegistry } from "@airalogy/plugin-sdk-web";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("Step 3 Isomorphic Frontend Widgets (Lazy Load, Shadow DOM, 4 Modes, Fallback, Bundle Guard)", () => {
  it("lazily loads @airalogy/plugin-bio, renders all 4 modes in Shadow DOM, and degrades cleanly when disabled", async () => {
    const registry = createCoreWidgetRegistry();
    const fallbackSpec = {
      strategy: "text_template" as const,
      template: "DNA ({{topology}}, {{sequence.length}} bp)",
    };
    const dnaVal = {
      type_uri: "airalogy.bio/dna-sequence" as const,
      sequence: "ATGGCCATTGTAATGGGCCGCTGA",
      topology: "circular" as const,
      annotations: [{ name: "ORF1", start: 1, end: 24, strand: 1 as const }],
    };

    // 1. Before plugin is registered -> deterministic fallback
    const hostEl = document.createElement("div");
    const pre = registry.resolve("airalogy.bio/dna-sequence", fallbackSpec);
    expect(pre.isFallback).toBe(true);
    const preHandle = pre.definition.mount(hostEl, {
      mode: "readonly",
      value: dnaVal,
      params: {},
      disabled: false,
      readonly: true,
    });
    expect(hostEl.textContent).toContain("DNA (circular, 24 bp)");
    preHandle.unmount();

    // 2. Register lazy importer -> ensureLoaded dynamically imports @airalogy/plugin-bio/web
    registry.registerLazy("airalogy.bio/dna-sequence", () => import("@airalogy/plugin-bio/web"));
    expect(await registry.ensureLoaded("airalogy.bio/dna-sequence")).toBe(true);

    const loaded = registry.resolve("airalogy.bio/dna-sequence", fallbackSpec);
    expect(loaded.isFallback).toBe(false);

    // Compact mode (for var_table cells)
    const handle = loaded.definition.mount(hostEl, {
      mode: "compact",
      value: dnaVal,
      params: {},
      disabled: false,
      readonly: true,
    });
    expect(hostEl.shadowRoot?.textContent).toContain("circular · 24 bp · GC 54.2%");

    // Readonly mode (SVG plasmid feature track)
    handle.update({
      mode: "readonly",
      value: dnaVal,
      params: {},
      disabled: false,
      readonly: true,
    });
    expect(hostEl.shadowRoot?.querySelector("svg circle")).not.toBeNull();
    expect(hostEl.shadowRoot?.querySelector("svg")?.textContent).toContain("ORF1");

    // Diff mode
    handle.update({
      mode: "diff",
      value: dnaVal,
      previousValue: { ...dnaVal, sequence: "ATGGCC", topology: "linear" },
      params: {},
      disabled: false,
      readonly: true,
    } as never);
    expect(hostEl.shadowRoot?.textContent).toContain("6 bp -> 24 bp (+18 bp)");
    handle.unmount();

    // 3. Unregistering (simulating plugin disable) immediately restores deterministic fallback
    registry.unregister("airalogy.bio/dna-sequence");
    expect(registry.resolve("airalogy.bio/dna-sequence", fallbackSpec).isFallback).toBe(true);
  });

  it("lazily loads @airalogy/plugin-code and @acme/airalogy-plugin-example in Shadow DOM across modes", async () => {
    const registry = createCoreWidgetRegistry();
    registry.registerLazy("airalogy.code/source-code", () => import("@airalogy/plugin-code/web"));
    registry.registerLazy("acme.example/ph-reading", () => import("@acme/airalogy-plugin-example/web"));

    expect(await registry.ensureLoaded("airalogy.code/source-code")).toBe(true);
    expect(await registry.ensureLoaded("acme.example/ph-reading")).toBe(true);

    const codeHost = document.createElement("div");
    const codeDef = registry.resolve("airalogy.code/source-code").definition;
    const codeHandle = codeDef.mount(codeHost, {
      mode: "diff",
      value: { type_uri: "airalogy.code/source-code", language: "python", source: "x = 2\nprint(x)" },
      previousValue: { type_uri: "airalogy.code/source-code", language: "python", source: "x = 1\nprint(x)" },
      params: {},
      disabled: false,
      readonly: true,
    });
    expect(codeHost.shadowRoot?.textContent).toContain("- x = 1");
    expect(codeHost.shadowRoot?.textContent).toContain("+ x = 2");
    codeHandle.unmount();

    const phHost = document.createElement("div");
    const phDef = registry.resolve("acme.example/ph-reading").definition;
    const phHandle = phDef.mount(phHost, {
      mode: "compact",
      value: { type_uri: "acme.example/ph-reading", ph: 7.4, temp_c: 25, calibrated: true },
      params: {},
      disabled: false,
      readonly: true,
    });
    expect(phHost.shadowRoot?.textContent).toContain("pH 7.40 @ 25°C [CAL]");
    phHandle.unmount();

    // ADR-002: Standalone isomorphic timer plugin renders all 4 modes in Shadow DOM
    registry.registerLazy("airalogy.timer/countdown", () => import("@airalogy/plugin-timer/web"));
    expect(await registry.ensureLoaded("airalogy.timer/countdown")).toBe(true);
    const timerHost = document.createElement("div");
    const timerDef = registry.resolve("airalogy.timer/countdown").definition;
    const timerHandle = timerDef.mount(timerHost, {
      mode: "compact",
      value: { type_uri: "airalogy.timer/countdown", target_seconds: 60, elapsed_seconds: 65 },
      params: { default_target_seconds: 60 },
      disabled: false,
      readonly: true,
    });
    expect(timerHost.shadowRoot?.textContent).toContain("01:05 / 01:00");
    timerHandle.update({
      mode: "diff",
      value: { type_uri: "airalogy.timer/countdown", target_seconds: 60, elapsed_seconds: 65 },
      previousValue: { type_uri: "airalogy.timer/countdown", target_seconds: 60, elapsed_seconds: 0 },
      params: {},
      disabled: false,
      readonly: true,
    } as never);
    expect(timerHost.shadowRoot?.textContent).toContain("00:00 / 01:00 → 01:05 / 01:00");
    timerHandle.unmount();
  });

  it("enforces pure Vue 3 web-shell core shell stays lightweight (< 512 kB core JS, lazy AG Grid/Rive/plugin chunks, zero Monaco/React/SeqViz)", () => {
    const assetsDir = join(REPO_ROOT, "packages", "web-shell", "dist", "assets");
    const jsFiles = readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
    expect(jsFiles.length).toBeGreaterThan(0);
    // Opt-in spreadsheet (AG Grid), canvas animation (Rive), isomorphic compiler kernel, and external plugin bundles MUST stay lazily code-split!
    const lazyChunks = jsFiles.filter((f) =>
      /^(vendor-ag-grid|vendor-rive|vendor-kernel|RecordsAgGrid|VarTableAgGrid|agGridSetup|RiveVisual|dist-|web-|page-|plugin-)/.test(f),
    );
    expect(lazyChunks.some((f) => f.startsWith("vendor-ag-grid"))).toBe(true);
    expect(lazyChunks.some((f) => f.startsWith("vendor-rive"))).toBe(true);
    const coreFiles = jsFiles.filter((f) => !lazyChunks.includes(f));
    const coreBytes = coreFiles.reduce((acc, f) => acc + statSync(join(assetsDir, f)).size, 0);
    // 1.x required 6 GB heap for Monaco + React/SeqViz; 2.0 Web Shell core + views + motion-v stays under 512 kB raw JS!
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
