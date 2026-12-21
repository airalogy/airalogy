/**
 * Independent Official Agent Plugin: OpenCode (`opencode run`).
 *
 * Contributes `opencode` to `airalogy.agents/providers` with OpenAI-compatible
 * project gateway routing and JSON output parsing.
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

const PLUGIN_ID = "airalogy.agent.opencode";
const DESCRIPTION =
  "Open-source multi-provider terminal agent (`opencode run --format json`) routed through project OpenAI-compatible gateways.";

// Official OpenCode brand SVG (from @lobehub/icons / magpie)
export const OPENCODE_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="#18181B" fill-rule="evenodd"><title>opencode</title><path d="M16 6H8v12h8V6zm4 16H4V2h16v20z"/></svg>`,
);

function normalizeOpenAIBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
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
    // scan JSON lines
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

    const args: string[] = ["run", "--format", "json"];
    if (input.model.trim()) {
      args.push("-m", input.model.trim());
    }
    args.push(promptText);

    const env: Record<string, string> = {
      ...input.baseEnv,
      OPENAI_API_KEY: input.apiKey,
      OPENAI_BASE_URL: normalizeOpenAIBaseUrl(input.baseUrl),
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
      (typeof json?.text === "string" && json.text.trim()) ||
      (typeof json?.result === "string" && json.result.trim()) ||
      (typeof json?.response === "string" && json.response.trim()) ||
      raw.stdout.trim();
    const ok = raw.exitCode === 0 && !raw.timedOut && text.length > 0;
    return {
      ok,
      outputMarkdown: text,
      sessionId: typeof json?.session_id === "string" ? json.session_id : null,
      numTurns: null,
      costUsd: null,
      usage: null,
      errorSummary: ok
        ? null
        : raw.stderr.trim().slice(-600) || `opencode exited with code ${raw.exitCode}`,
    };
  },
};

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "opencode",
  pluginId: PLUGIN_ID,
  name: "OpenCode",
  description: DESCRIPTION,
  icon: OPENCODE_ICON,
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
    extension("airalogy.agents/providers", "opencode", {
      driver_id: "opencode",
      job_type: `${PLUGIN_ID}/run`,
      name: "OpenCode",
      short_name: "OpenCode",
      binary: "opencode",
      env_binary_var: "AIRALOGY_OPENCODE_BIN",
      protocol: "openai-completions",
      adapter_entrypoint: "@airalogy/plugin-agent-opencode:agentAdapter",
      supports_mcp: true,
      priority: 60,
      description: DESCRIPTION,
    }),
  ],
});

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
  });
}

export { createPlugin as createOpenCodePlugin };
export default createPlugin;
