/**
 * Independent Official Agent Plugin: Google Gemini CLI (`gemini -p`).
 *
 * Contributes `gemini-cli` to `airalogy.agents/providers` with structured JSON output
 * and project gateway routing.
 */

import {
  definePlugin,
  extension,
  officialManifest,
  pluginDep,
  svgDataUri,
  type AgentInvocationInput,
  type AgentProviderAdapter,
  type ParsedAgentOutput,
  type PluginDefinition,
  type PreparedAgentCommand,
  type RawAgentProcessResult,
} from "@airalogy/plugin-sdk";

const PLUGIN_ID = "airalogy.agent.gemini-cli";
const DESCRIPTION =
  "Google Gemini CLI agent provider (`gemini -p -o json`) supporting workspace tools, policy sandboxing, and project gateway routing.";

// Official Gemini CLI brand SVG (from @lobehub/icons / magpie)
export const GEMINI_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><title>Gemini CLI</title><path d="M0 4.391A4.391 4.391 0 014.391 0h15.217A4.391 4.391 0 0124 4.391v15.217A4.391 4.391 0 0119.608 24H4.391A4.391 4.391 0 010 19.608V4.391z" fill="url(#lobe-icons-gemini-cli-_R_0_)"/><path clip-rule="evenodd" d="M19.74 1.444a2.816 2.816 0 012.816 2.816v15.48a2.816 2.816 0 01-2.816 2.816H4.26a2.816 2.816 0 01-2.816-2.816V4.26A2.816 2.816 0 014.26 1.444h15.48zM7.236 8.564l7.752 3.728-7.752 3.727v2.802l9.557-4.596v-3.866L7.236 5.763v2.801z" fill="#1E1E2E" fill-rule="evenodd"/><defs><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-gemini-cli-_R_0_" x1="24" x2="0" y1="6.587" y2="16.494"><stop stop-color="#EE4D5D"/><stop offset=".328" stop-color="#B381DD"/><stop offset=".476" stop-color="#207CFE"/></linearGradient></defs></svg>`,
);

function normalizeRootUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.endsWith("/v1") ? trimmed.slice(0, -3) : trimmed;
}

function tryParseJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fallback to lines
  }
  for (const line of trimmed.split(/\r?\n/).reverse()) {
    const l = line.trim();
    if (!l.startsWith("{") || !l.endsWith("}")) continue;
    try {
      const parsed = JSON.parse(l);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      continue;
    }
  }
  return null;
}

export const agentAdapter: AgentProviderAdapter = {
  prepareCommand(input: AgentInvocationInput): PreparedAgentCommand {
    const promptText = input.systemPrompt
      ? `[System Instructions]\n${input.systemPrompt}\n\n[Task]\n${input.prompt}`
      : input.prompt;

    const args: string[] = ["-p", promptText, "-o", "json"];
    if (input.model.trim()) {
      args.push("-m", input.model.trim());
    }
    if (input.permissionMode === "full-access") {
      args.push("--approval-mode", "yolo");
    } else if (input.permissionMode === "workspace-write") {
      args.push("--approval-mode", "auto_edit");
    }

    const env: Record<string, string> = {
      ...input.baseEnv,
      GEMINI_API_KEY: input.apiKey,
      GOOGLE_GEMINI_BASE_URL: normalizeRootUrl(input.baseUrl),
    };

    return {
      command: input.binaryPath,
      args,
      cwd: input.workDir,
      env,
    };
  },

  parseOutput(raw: RawAgentProcessResult): ParsedAgentOutput {
    const json = tryParseJson(raw.stdout);
    const text =
      (typeof json?.response === "string" && json.response.trim()) ||
      (typeof json?.text === "string" && json.text.trim()) ||
      (typeof json?.result === "string" && json.result.trim()) ||
      raw.stdout.trim();
    const ok = raw.exitCode === 0 && !raw.timedOut && text.length > 0;
    return {
      ok,
      outputMarkdown: text,
      sessionId: typeof json?.session_id === "string" ? json.session_id : null,
      numTurns: null,
      costUsd: null,
      usage:
        json?.stats && typeof json.stats === "object"
          ? (json.stats as Record<string, unknown>)
          : null,
      errorSummary: ok
        ? null
        : raw.stderr.trim().slice(-600) || `gemini exited with code ${raw.exitCode}`,
    };
  },
};

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "gemini-cli",
  pluginId: PLUGIN_ID,
  name: "Gemini CLI",
  description: DESCRIPTION,
  icon: GEMINI_ICON,
  version: "1.0.0",
  kind: "domain",
  layer: "domain",
  trustTier: "official_isolated",
  deps: [
    pluginDep("airalogy.core"),
    pluginDep("airalogy.agents"),
    pluginDep("airalogy.ai-gateway", { optional: true }),
    pluginDep("airalogy.new-api", { optional: true }),
  ],
  extensions: [
    extension("airalogy.agents/providers", "gemini-cli", {
      driver_id: "gemini-cli",
      job_type: `${PLUGIN_ID}/run`,
      name: "Gemini CLI",
      short_name: "Gemini",
      binary: "gemini",
      env_binary_var: "AIRALOGY_GEMINI_BIN",
      protocol: "google-generative-ai",
      adapter_entrypoint: "@airalogy/plugin-agent-gemini-cli:agentAdapter",
      supports_mcp: true,
      priority: 70,
      description: DESCRIPTION,
    }),
  ],
});

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
  });
}

export { createPlugin as createGeminiCliPlugin };
export default createPlugin;
