import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import vue from "@vitejs/plugin-vue";

const WEB_SHELL_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(WEB_SHELL_DIR, "..", "..");
const KERNEL_ROOT = resolve(REPO_ROOT, "..", "kernel");
const PLUGINS_ROOT = resolve(KERNEL_ROOT, "plugins");
const PLUGIN_SDK_WEB_SRC = resolve(KERNEL_ROOT, "packages", "plugin-sdk-web", "src", "index.ts");
const WIDGETS_VIRTUAL_ID = "virtual:airalogy-plugin-widgets";
const RESOLVED_WIDGETS_VIRTUAL_ID = "\0" + WIDGETS_VIRTUAL_ID;
const PAGES_VIRTUAL_ID = "virtual:airalogy-plugin-pages";
const RESOLVED_PAGES_VIRTUAL_ID = "\0" + PAGES_VIRTUAL_ID;

/**
 * Dynamically discovers workspace plugin web widget & domain page entrypoints
 * (`kernel/plugins/<any>/package.json`) with ZERO hardcoded plugin names in
 * `web-shell/package.json` or `web-shell/src`. Every discovered plugin bundle
 * stays code-split into its own lazy ESM chunk.
 *
 * In `serve` (dev / vitest) mode, prefers TypeScript source entries under
 * `src/web/{index,page}.ts` so plugin UI edits reflect immediately via Vite
 * without running `pnpm build:plugins`. Production `build` uses compiled `dist/`.
 */
function discoverPluginModulesVirtualPlugin(useSource: boolean): Plugin {
  type Release = { id: string; version: string; worker?: boolean };
  const bundled = JSON.parse(readFileSync(join(PLUGINS_ROOT, "bundled.json"), "utf8")) as Record<string, Release>;
  const pages: Record<string, Release> = {};
  const widgets: Record<string, Release> = {};
  return {
    name: "airalogy-discover-plugin-modules",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "plugin-inventory.json", source: JSON.stringify({ pages, widgets }) });
    },
    resolveId(id: string) {
      if (id === WIDGETS_VIRTUAL_ID) return RESOLVED_WIDGETS_VIRTUAL_ID;
      if (id === PAGES_VIRTUAL_ID) return RESOLVED_PAGES_VIRTUAL_ID;
      return undefined;
    },
    load(id: string) {
      if (id !== RESOLVED_WIDGETS_VIRTUAL_ID && id !== RESOLVED_PAGES_VIRTUAL_ID) return undefined;
      const widgetEntries: string[] = [];
      const pageEntries: string[] = [];
      if (existsSync(PLUGINS_ROOT)) {
        for (const dir of readdirSync(PLUGINS_ROOT).sort()) {
          const release = bundled[dir];
          // Worker UI runs in the server's opaque iframe, never in the shell.
          if (!release || release.worker) continue;
          // Unified single-package TS plugins (ADR-008): plugins/<slug>/package.json -> {src,dist}/web/{index,page}.{ts,js}
          const unifiedPkgPath = join(PLUGINS_ROOT, dir, "package.json");
          const legacyPkgPath = join(PLUGINS_ROOT, dir, "web", "package.json");
          const isUnified = existsSync(unifiedPkgPath);
          const pkgPath = isUnified ? unifiedPkgPath : legacyPkgPath;
          if (!existsSync(pkgPath)) continue;
          const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
            name?: string;
            airalogy?: { contributes?: string[] };
          };
          if (!pkg.name) continue;
          const contributes = pkg.airalogy?.contributes;
          const srcIndex = isUnified
            ? join(PLUGINS_ROOT, dir, "src", "web", "index.ts")
            : join(PLUGINS_ROOT, dir, "web", "src", "index.ts");
          const srcPage = isUnified
            ? join(PLUGINS_ROOT, dir, "src", "web", "page.ts")
            : join(PLUGINS_ROOT, dir, "web", "src", "page.ts");
          const distIndex = isUnified
            ? join(PLUGINS_ROOT, dir, "dist", "web", "index.js")
            : join(PLUGINS_ROOT, dir, "web", "dist", "index.js");
          const distPage = isUnified
            ? join(PLUGINS_ROOT, dir, "dist", "web", "page.js")
            : join(PLUGINS_ROOT, dir, "web", "dist", "page.js");
          const entryIndex = useSource && existsSync(srcIndex) ? srcIndex : distIndex;
          const entryPage = useSource && existsSync(srcPage) ? srcPage : distPage;
          if (existsSync(entryIndex)) {
            if (!contributes || contributes.includes("widget") || contributes.includes("utility")) {
              widgets[pkg.name] = release;
              widgetEntries.push(`  ${JSON.stringify(pkg.name)}: () => import(${JSON.stringify(entryIndex)}),`);
            }
            if (contributes?.includes("page") && !existsSync(entryPage)) {
              pages[pkg.name] = release;
              pageEntries.push(`  ${JSON.stringify(pkg.name)}: () => import(${JSON.stringify(entryIndex)}),`);
            }
          }
          if (existsSync(entryPage)) {
            pages[pkg.name + "/page"] = release;
            pageEntries.push(`  ${JSON.stringify(`${pkg.name}/page`)}: () => import(${JSON.stringify(entryPage)}),`);
          }
        }
      }
      if (id === RESOLVED_WIDGETS_VIRTUAL_ID) {
        return `export const widgetInventory = ${JSON.stringify(widgets)};\nexport const pluginWidgetLoaders = {\n${widgetEntries.join("\n")}\n};\n`;
      }
      return `export const pageInventory = ${JSON.stringify(pages)};\nexport const pluginPageLoaders = {\n${pageEntries.join("\n")}\n};\n`;
    },
  };
}

export default defineConfig(({ command }) => {
  const isServe = command === "serve";
  const apiTarget = process.env.AIRALOGY_API_URL || "http://127.0.0.1:8000";

  return {
    plugins: [vue(), discoverPluginModulesVirtualPlugin(isServe)],
    resolve: isServe
      ? {
          alias: [
            {
              find: /^@airalogy\/plugin-sdk-web$/,
              replacement: PLUGIN_SDK_WEB_SRC,
            },
          ],
        }
      : undefined,
    optimizeDeps: isServe
      ? {
          exclude: ["@airalogy/plugin-sdk-web"],
        }
      : undefined,
    define: {
      __VUE_OPTIONS_API__: false,
      __VUE_PROD_DEVTOOLS__: false,
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
    },
    esbuild: {
      legalComments: "none",
    },
    build: {
      target: "es2022",
      modulePreload: {
        polyfill: false,
      },
      rollupOptions: {
        onwarn(warning, warn) {
          if (warning.code === "CIRCULAR_CHUNK") throw new Error(warning.message);
          warn(warning);
        },
        treeshake: {
          preset: "smallest",
          moduleSideEffects: (id) => id.endsWith(".css") || !id.includes("node_modules"),
        },
        output: {
          // Name these async entries without pulling shared shell or language code into them.
          chunkFileNames(chunk) {
            const id = chunk.facadeModuleId;
            if (id?.endsWith("/src/views/OverviewView.vue")) return "assets/page-overview-[hash].js";
            if (id?.endsWith("/src/views/LabDirectoryView.vue")) return "assets/page-labs-[hash].js";
            if (id?.endsWith("/src/views/WorldDirectory.vue")) return "assets/page-archive-[hash].js";
            if (id?.endsWith("/src/components/WorldBar.vue")) return "assets/page-time-machine-[hash].js";
            return "assets/[name]-[hash].js";
          },
          manualChunks(id) {
            // Shared boot dependencies must not be assigned to the first
            // workspace chunk that imports them (including Vite's helpers).
            if (id.endsWith("/web-shell/src/api.ts") || id.endsWith("/web-shell/src/world.ts") ||
                id.endsWith("/utils/inviteLink.ts") ||
                id.includes("vite/preload-helper") || id.includes("plugin-vue:export-helper")) {
              return "session";
            }
            if (id.includes("node_modules/ag-grid")) {
              return "vendor-ag-grid";
            }
            if (id.includes("node_modules/@rive-app")) {
              return "vendor-rive";
            }
            if (id.includes("node_modules/motion-v") || id.includes("node_modules/framer-motion")) {
              return "vendor-motion";
            }
            if (id.includes("@lucide") || id.includes("@formkit")) {
              return "vendor-ui";
            }
            if (
              id.includes("protocol-kernel") ||
              id.includes("node_modules/smol-toml") ||
              id.includes("node_modules/ajv")
            ) {
              return "vendor-kernel";
            }
            if (
              id.includes("plugin-sdk-web/dist/projectPage") ||
              id.includes("plugin-sdk-web/dist/controls") ||
              id.includes("plugin-sdk-web/dist/coreWidgets")
            ) {
              return "page-sdk";
            }
            // These panels mount on demand, even when the record table is open.
            if (id.includes("/src/views/TimeMachineView")) return "page-history";
            if (id.includes("/src/components/RecordDiffPanel")) return "page-revisions";
            if (id.includes("/src/components/records/BatchSpreadsheetImport")) return "page-import";
            if (id.includes("/src/components/EvidenceDrawer")) return "page-evidence";
            if (id.includes("/src/templates.")) {
              return "page-templates";
            }
            if (id.includes("/src/views/PluginsView") || id.includes("/src/components/PluginDetailPanel")) {
              return "page-plugins";
            }
            if (id.includes("/src/views/OrgAdminView") || id.includes("/src/views/PersonalSettingsView")) {
              return "page-admin";
            }
            // The shared lens utility is also imported by the authoring chunk.
            // Forcing it into the popover chunk creates a cycle at startup.
            if (id.includes("/src/components/AgentLensPopover")) {
              return "page-visual";
            }
            if (
              id.includes("/src/components/AgentCopilotStage") ||
              id.includes("/src/components/copilot/") ||
              id.includes("/src/styles/copilot.css")
            ) {
              return "page-agent-copilot";
            }
            if (
              id.includes("/src/components/ProjectGovernanceModal") ||
              id.includes("/src/views/TokensView") ||
              id.includes("/src/components/TokenGrantBuilder")
            ) {
              return "page-governance";
            }
            if (
              id.includes("/src/components/ProtocolBuilder") ||
              id.includes("/src/components/protocols/ProtocolAuthorPanel") ||
              id.includes("/src/components/ComponentPreviewStage") ||
              id.includes("/src/components/protocols/ComponentLibraryModal") ||
              id.includes("/src/components/protocols/BlockInspectorPanel") ||
              id.includes("/src/utils/protocolBuilder") ||
              id.includes("/src/utils/aimdAuthoring")
            ) {
              return "page-author";
            }
            return undefined;
          },
        },
      },
    },
    server: {
      port: Number(process.env.AIRALOGY_WEB_PORT || 5173),
      fs: {
        allow: [
          REPO_ROOT,
          PLUGINS_ROOT,
          resolve(KERNEL_ROOT, "packages"),
          resolve(KERNEL_ROOT, "node_modules"),
          resolve(KERNEL_ROOT, "contract-tests/fixtures"),
          resolve(KERNEL_ROOT, "examples"),
        ],
      },
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
        },
        "/_sandbox": {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
    test: {
      environment: "happy-dom",
    },
  };
});
