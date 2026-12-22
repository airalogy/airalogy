import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { controls, mountChoiceControl } from "@airalogy/plugin-sdk-web";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

const KERNEL_ROOT = path.resolve(REPO_ROOT, "../kernel");

function collectFiles(dir: string, exts: string[], out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === "__pycache__") continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) collectFiles(full, exts, out);
    else if (exts.some((ext) => full.endsWith(ext))) out.push(full);
  }
  return out;
}

describe("Airalogy 2.1 UI Design Constitution (design.md mechanical guardrails)", () => {
  it("keeps design.md at repository root and binds it inside AGENTS.md", () => {
    const designDocPath = path.join(REPO_ROOT, "design.md");
    expect(existsSync(designDocPath)).toBe(true);
    const md = readFileSync(designDocPath, "utf8");
    expect(md).toContain("Dieter Rams");
    expect(md).toContain("Massimo Vignelli");
    expect(md).toContain("Edward Tufte");
    expect(md).toContain("--border-default");
    expect(md).toContain("--measure-reading");
    expect(md).toContain("--measure-workbench");
    expect(md).toContain("--measure-matrix");
    expect(md).toContain("CONTROL_PLANE_CSS");
    expect(md).toContain(".primary-stage-col");
    expect(md).toContain('popover="manual"');
    // Section 8 (v2.2): Cognitive Ergonomics, Canonical Glossary & Progressive Disclosure
    expect(md).toContain("## 8. Cognitive Ergonomics");
    expect(md).toContain("Canonical Glossary");
    expect(md).toContain("Progressive Disclosure");
    expect(md).toContain("Intermediate-Automation");

    const agentsMd = readFileSync(path.join(REPO_ROOT, "AGENTS.md"), "utf8");
    expect(agentsMd).toContain("design.md");
  });

  it("forbids undefined CSS custom properties without fallback across web-shell, SDK, and plugins", () => {
    const roots = [
      path.join(REPO_ROOT, "packages/web-shell/src"),
      path.join(KERNEL_ROOT, "packages/plugin-sdk-web/src"),
      path.join(KERNEL_ROOT, "plugins"),
    ];
    const files = roots.flatMap((r) => collectFiles(r, [".css", ".vue", ".ts"]));
    const defined = new Set<string>();
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
        defined.add(m[1]!);
      }
    }

    const undefinedRefs: string[] = [];
    for (const f of files) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, idx) => {
        for (const m of line.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*([,)])/g)) {
          const name = m[1]!;
          const hasFallback = m[2] === ",";
          if (!defined.has(name) && !hasFallback) {
            undefinedRefs.push(`${path.relative(REPO_ROOT, f)}:${idx + 1} -> ${name}`);
          }
        }
      });
    }
    expect(undefinedRefs).toEqual([]);
  });

  it("enforces co-axial optical centering inside primary-stage-col and 3-tier chassis measures", () => {
    const appCss = readFileSync(path.join(REPO_ROOT, "packages/web-shell/src/styles/app.css"), "utf8");
    expect(appCss).toMatch(/\.topbar-inner\s*\{[^}]*margin-inline:\s*auto/s);
    expect(appCss).toMatch(/\.page-container\s*\{[^}]*margin-inline:\s*auto/s);
    expect(appCss).toMatch(/\.eln-shell\s*\{[^}]*margin-inline:\s*auto/s);
    expect(appCss).toContain(".page-container.is-tier-reading");
    expect(appCss).toContain(".page-container.is-tier-workbench");
    expect(appCss).toContain(".page-container.is-tier-matrix");
    expect(appCss).toContain(".primary-stage-col");

    // Topbar MUST live inside .primary-stage-col alongside <main> so docked Co-Pilot never drifts axis
    const appVue = readFileSync(path.join(REPO_ROOT, "packages/web-shell/src/App.vue"), "utf8");
    const splitIdx = appVue.indexOf('class="workspace-split"');
    const colIdx = appVue.indexOf('class="primary-stage-col"');
    const topbarIdx = appVue.indexOf('<header class="topbar">');
    const mainIdx = appVue.indexOf('class="page-container"');
    expect(splitIdx).toBeGreaterThan(-1);
    expect(colIdx).toBeGreaterThan(splitIdx);
    expect(topbarIdx).toBeGreaterThan(colIdx);
    expect(mainIdx).toBeGreaterThan(topbarIdx);

    const builderVue = readFileSync(
      path.join(REPO_ROOT, "packages/web-shell/src/components/ProtocolBuilder.vue"),
      "utf8",
    );
    expect(builderVue).toMatch(/\.canvas-studio\s*\{[^}]*margin-inline:\s*auto/s);
  });

  it("prevents dashboard KPI card walls across OverviewView and ProjectsView", () => {
    const overviewVue = readFileSync(
      path.join(REPO_ROOT, "packages/web-shell/src/views/OverviewView.vue"),
      "utf8",
    );
    expect(overviewVue).not.toContain("module-matrix-card");
    expect(overviewVue).not.toContain("command-kpi-card");
    expect(overviewVue).toContain("telemetry-strip");

    const projectsVue = readFileSync(
      path.join(REPO_ROOT, "packages/web-shell/src/views/ProjectsView.vue"),
      "utf8",
    );
    expect(projectsVue).not.toContain("proj-kpi-grid");
    expect(projectsVue).not.toContain("proj-kpi-card");
    expect(projectsVue).toContain("telemetry-strip");
  });

  it("forbids visible native <select>, <datalist>, foreign SaaS accents, and untokenized Shadow DOM page plugins", () => {
    const coreWidgetsTs = readFileSync(
      path.join(KERNEL_ROOT, "packages/plugin-sdk-web/src/coreWidgets.ts"),
      "utf8",
    );
    expect(coreWidgetsTs).not.toContain('domEl(doc, "select"');

    const projectPageTs = readFileSync(
      path.join(KERNEL_ROOT, "packages/plugin-sdk-web/src/projectPage.ts"),
      "utf8",
    );
    expect(projectPageTs).toContain(":where(button):not([class^='asdk-'])");

    const pluginWebFiles = collectFiles(path.join(KERNEL_ROOT, "plugins"), [".ts"]).filter((f) =>
      f.includes(`${path.sep}src${path.sep}web${path.sep}`),
    );
    const nativeViolations: string[] = [];
    const untokenizedPages: string[] = [];
    for (const f of pluginWebFiles) {
      const text = readFileSync(f, "utf8");
      const codeOnly = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      const rel = path.relative(REPO_ROOT, f);
      if (/\b(?:createElement|el|domEl)\([^)]*["']datalist["']/.test(codeOnly) || codeOnly.includes("<datalist")) {
        nativeViolations.push(`${rel}: forbidden native <datalist>`);
      }
      if (/\b(?:createElement|el|domEl)\([^)]*["']select["']/.test(codeOnly)) {
        nativeViolations.push(`${rel}: forbidden visible native <select>`);
      }
      if (
        text.includes("DomPageDefinition") &&
        text.includes("mountInShadowDom") &&
        !/AIRALOGY_DESIGN_TOKENS_CSS|SDK_CONTROLS_CSS|CONTROL_PLANE_CSS|PROJECT_PAGE_CSS|projectPage/.test(text)
      ) {
        untokenizedPages.push(rel);
      }
    }
    expect(nativeViolations).toEqual([]);
    expect(untokenizedPages).toEqual([]);

    // Core domain pages (knowledge, meetings & analysis) must mount inside Shadow DOM with shared design tokens
    for (const relPath of [
      "plugins/knowledge/src/web/index.ts",
      "plugins/meetings/src/web/index.ts",
      "plugins/analysis/src/web/index.ts",
    ]) {
      const src = readFileSync(path.join(KERNEL_ROOT, relPath), "utf8");
      expect(src).toContain("mountInShadowDom");
      expect(src).toMatch(/PROJECT_PAGE_CSS|AIRALOGY_DESIGN_TOKENS_CSS/);
      expect(src).not.toContain('"pcr, sop"');
    }

    // Forbid foreign SaaS blue/indigo palettes in shell styles and control plane plugins
    const paletteTargets = [
      path.join(REPO_ROOT, "packages/web-shell/src/styles/app.css"),
      path.join(REPO_ROOT, "packages/web-shell/src/styles/copilot.css"),
      path.join(KERNEL_ROOT, "plugins/ai-gateway/src/web/index.ts"),
      path.join(KERNEL_ROOT, "plugins/deepseek-api/src/web/index.ts"),
      path.join(KERNEL_ROOT, "plugins/magpie/src/web/index.ts"),
      path.join(KERNEL_ROOT, "plugins/new-api/src/web/index.ts"),
    ];
    const foreignPaletteHits: string[] = [];
    for (const f of paletteTargets) {
      const text = readFileSync(f, "utf8");
      const m = text.match(/#(?:2563eb|4f46e5|3b6fd8|edf3fe)\b/i);
      if (m) foreignPaletteHits.push(`${path.relative(REPO_ROOT, f)} -> ${m[0]}`);
    }
    expect(foreignPaletteHits).toEqual([]);

    // Enforce unified English default chrome across Co-Pilot and Control Plane plugins (design.md Rule #9)
    const chromeFiles = [
      path.join(REPO_ROOT, "packages/web-shell/src/components/AgentCopilotStage.vue"),
      ...collectFiles(path.join(REPO_ROOT, "packages/web-shell/src/components/copilot"), [".vue", ".ts"]),
      path.join(KERNEL_ROOT, "plugins/ai-gateway/src/web/index.ts"),
      path.join(KERNEL_ROOT, "plugins/deepseek-api/src/web/index.ts"),
      path.join(KERNEL_ROOT, "plugins/magpie/src/web/index.ts"),
      path.join(KERNEL_ROOT, "plugins/new-api/src/web/index.ts"),
    ];
    const mixedLocaleHits: string[] = [];
    for (const f of chromeFiles) {
      const text = readFileSync(f, "utf8");
      if (/[\u4e00-\u9fff]/.test(text)) {
        mixedLocaleHits.push(path.relative(REPO_ROOT, f));
      }
    }
    expect(mixedLocaleHits).toEqual([]);
  });

  it("mounts SDK choice popovers with Top-Layer popover='manual', unified English chrome, opt-in quick chips, and allowCustom combobox", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const onChange = vi.fn();
    const options = Array.from({ length: 24 }, (_, i) => `Option ${i + 1}`);
    const handle = mountChoiceControl(host, {
      options,
      value: null,
      mode: "editor",
      readonly: false,
      disabled: false,
      label: "Profile",
      onChange,
    });

    const trigger = host.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    expect(trigger.textContent).toContain("Select…");
    trigger.click();

    const pop = host.querySelector<HTMLElement>(".asdk-popover")!;
    expect(pop).not.toBeNull();
    expect(pop.getAttribute("popover")).toBe("manual");
    expect(pop.querySelector(".asdk-quick-strip")).toBeNull();

    const search = pop.querySelector<HTMLInputElement>(".asdk-search-input")!;
    expect(search.placeholder).toBe("Filter…");
    search.value = "__no_such_option__";
    search.dispatchEvent(new Event("input"));
    expect(pop.querySelector(".asdk-empty")?.textContent).toBe("No matching options");

    // allowCustom enables free-text model ID entry without native <datalist>
    handle.update({
      options: ["deepseek-chat", "gpt-4o-mini"],
      value: null,
      mode: "editor",
      readonly: false,
      disabled: false,
      label: "Model",
      presentation: "combobox",
      allowCustom: true,
      onChange,
    });
    const trigger2 = host.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    trigger2.click();
    const pop2 = host.querySelector<HTMLElement>(".asdk-popover")!;
    const search2 = pop2.querySelector<HTMLInputElement>(".asdk-search-input")!;
    search2.value = "custom/lab-model-v2";
    search2.dispatchEvent(new Event("input"));
    const customOpt = pop2.querySelector<HTMLButtonElement>('[data-option-value="custom/lab-model-v2"]')!;
    expect(customOpt).not.toBeNull();
    customOpt.click();
    expect(onChange).toHaveBeenCalledWith("custom/lab-model-v2");

    // Explicit empty-string option (e.g. ["", "General"]) must display its label rather than "Select…"
    handle.update({
      options: [
        { value: "", label: "General" },
        { value: "fund_1", label: "Abbey Trial Fund" },
      ],
      value: "",
      mode: "editor",
      readonly: false,
      disabled: false,
      label: "Fund",
      presentation: "select",
      clearable: false,
      onChange,
    });
    const fundTrigger = host.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    expect(fundTrigger.textContent).toContain("General");
    expect(fundTrigger.querySelector(".is-placeholder")).toBeNull();

    handle.unmount();
    host.remove();
  });

  it("renders structured form grids and right-aligned numeric columns in projectPage controls()", () => {
    const ui = controls(document, () => {});
    const f = ui.form(
      "Record Calibration",
      () => {},
      ui.input("serial", "Serial"),
      ui.input("slope", "Slope %", "number"),
      ui.input("note", "Note", "text", false),
    );
    expect(f.classList.contains("pp-form")).toBe(true);
    expect(f.querySelector(".pp-form-fields")).not.toBeNull();
    expect(f.querySelector(".pp-form-actions button[type='submit']")).not.toBeNull();

    const tbl = ui.table(
      ["Fund", "Budget", "Available", ""],
      [["Grant A", "¥1000.00", "¥850.00", "Edit"]],
    );
    const ths = Array.from(tbl.querySelectorAll("th"));
    expect(ths[0]!.classList.contains("is-num")).toBe(false);
    expect(ths[1]!.classList.contains("is-num")).toBe(true);
    expect(ths[2]!.classList.contains("is-num")).toBe(true);
    expect(ths[3]!.classList.contains("is-action")).toBe(true);
  });

  it("enforces Fail-Closed SVG sanitization for Co-Pilot figures and documents engineering lessons", () => {
    const webShellSrc = path.join(REPO_ROOT, "packages/web-shell/src");
    const sanitizerPath = path.join(webShellSrc, "utils", "sanitizeSvg.ts");
    const markdownPath = path.join(webShellSrc, "components", "copilot", "CopilotMarkdown.vue");
    const lessonsPath = path.join(REPO_ROOT, "LESSONS.md");

    const sanitizerSrc = readFileSync(sanitizerPath, "utf8");
    expect(sanitizerSrc).toContain("DOMParser");
    expect(sanitizerSrc).toContain("ALLOWED_ELEMENTS");
    expect(sanitizerSrc).toContain("ALLOWED_ATTRS");

    const markdownSrc = readFileSync(markdownPath, "utf8");
    expect(markdownSrc).toContain("sanitizeSvg(");
    expect(markdownSrc).not.toMatch(/v-html=["']blk\.code["']/);

    const lessonsSrc = readFileSync(lessonsPath, "utf8");
    expect(lessonsSrc).toContain("Variadic Flags");
    expect(lessonsSrc).toContain("Fail-Closed SVG Sanitization");
  });

  it("forbids native browser confirm/alert/prompt dialogs across web-shell, SDK, and plugin UIs", () => {
    const roots = [
      path.join(REPO_ROOT, "packages/web-shell/src"),
      path.join(KERNEL_ROOT, "packages/plugin-sdk-web/src"),
      path.join(KERNEL_ROOT, "plugins"),
    ];
    const files = roots
      .flatMap((r) => collectFiles(r, [".vue", ".ts"]))
      .filter((f) => !f.includes(`${path.sep}server.ts`) && !f.includes(`${path.sep}runner.ts`));

    const violations: string[] = [];
    const nativeDialogRe = /(?:^|[^.\w$])(?:(?:window|globalThis|defaultView)\s*\??\.\s*)?(?:confirm|alert|prompt)\s*\(/;
    for (const f of files) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
        if (nativeDialogRe.test(line)) {
          violations.push(`${path.relative(REPO_ROOT, f)}:${idx + 1} -> ${trimmed}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it("enforces design.md §8 cognitive ergonomics: canonical glossary, deduplicated counts, race-safe approvals, and data-first defaults", () => {
    const appVue = readFileSync(path.join(REPO_ROOT, "packages/web-shell/src/App.vue"), "utf8");
    const appTemplate = appVue.slice(appVue.indexOf("<template>"));
    const overviewVue = readFileSync(path.join(REPO_ROOT, "packages/web-shell/src/views/OverviewView.vue"), "utf8");
    const recordsVue = readFileSync(path.join(REPO_ROOT, "packages/web-shell/src/views/RecordsView.vue"), "utf8");
    const protoLibVue = readFileSync(
      path.join(REPO_ROOT, "packages/web-shell/src/components/protocols/ProtocolLibraryPanel.vue"),
      "utf8",
    );
    const approvalVue = readFileSync(
      path.join(REPO_ROOT, "packages/web-shell/src/components/ApprovalInbox.vue"),
      "utf8",
    );
    const magpieWeb = readFileSync(path.join(KERNEL_ROOT, "plugins/magpie/src/web/index.ts"), "utf8");

    // 1. Canonical AI assistant naming ("Co-Pilot" — zero synonym drift to Ask AIRA / Agent Chat / Agent Live)
    expect(appTemplate).not.toContain(">Agent Chat<");
    expect(appTemplate).not.toContain('title="Agent Chat"');
    expect(appTemplate).not.toContain('"Agent Live"');
    expect(appTemplate).toContain("Co-Pilot");
    // Co-Pilot is available from the shell. Overview must not embed another composer.
    expect(overviewVue).not.toMatch(/Ask AIRA|Ask Co-Pilot|overview-intent|submitIntent/);
    expect(magpieWeb).not.toContain("Agent Chat");

    // 2. Reversible Follow View control on automatic navigation
    expect(appVue).toContain("autoNavReturn");
    expect(appTemplate).toContain('data-testid="copilot-auto-nav-return"');

    // 3. Deduplicated protocol count & race-safe Approval Inbox filtering
    expect(appVue).toContain(":protocol-count=\"uniqueProtocolCount\"");
    expect(appVue).toContain("approvalsSeq");
    expect(approvalVue).toContain("visibleTickets");
    expect(approvalVue).toContain(':key="activeFilter"');
    expect(approvalVue).toContain('<details :open="showTechDetails">');

    // 4. Returned reviews surfaced in Your Work & empty plugin modules collapsed by default
    expect(overviewVue).toContain("returned_reviews");
    expect(overviewVue).toContain("your-work-returned-row");
    expect(overviewVue).toContain("showEmptyModules");

    // 5. Data-first defaults: Quick Log collapsed in RecordsView; single primary CTA in ProtocolLibraryPanel
    expect(recordsVue).toContain(':default-expanded="false"');
    expect(protoLibVue).not.toMatch(/class="btn btn-primary btn-sm"[\s\S]{0,160}>Open</);

    // 6. No collapsed/expanded sidebar form dumping on default empty projectPage plugins
    for (const rel of [
      "plugins/inventory/src/web/index.ts",
      "plugins/finance/src/web/index.ts",
      "plugins/workflows/src/web/index.ts",
    ]) {
      const src = readFileSync(path.join(KERNEL_ROOT, rel), "utf8");
      expect(src).not.toMatch(/\.(open)\s*=\s*![a-z]+\.length/);
    }
  });
});
