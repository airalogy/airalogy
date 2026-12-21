/**
 * Independent Official Agent Plugin: Claude Code (`claude -p`).
 *
 * Contributes `claude-code` to `airalogy.agents/providers` using Anthropic Messages
 * protocol via Magpie/New API project secrets, structured JSON output, and optional MCP.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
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

const PLUGIN_ID = "airalogy.agent.claude-code";
const DESCRIPTION =
  "Anthropic Claude Code CLI agent provider (`claude -p --output-format json`) routed through project Anthropic-compatible gateways with session telemetry and MCP support.";

// Official Claude Code brand SVG (from @lobehub/icons / magpie)
export const CLAUDE_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><title>Claude Code</title><path clip-rule="evenodd" d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z" fill="#D97757" fill-rule="evenodd"/></svg>`,
);

function normalizeAnthropicBaseUrl(raw: string): string {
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
    // scan JSON lines from end
  }
  const lines = trimmed.split(/\r?\n/).reverse();
  for (const line of lines) {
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
    const args: string[] = [
      "-p",
      "--output-format",
      "json",
      "--no-session-persistence",
      "--permission-mode",
      input.permissionMode === "full-access"
        ? "bypassPermissions"
        : input.permissionMode === "workspace-write"
          ? "acceptEdits"
          : "plan",
      "--strict-mcp-config",
    ];
    if (input.model.trim()) {
      args.push("--model", input.model.trim());
    }
    if (input.systemPrompt?.trim()) {
      args.push("--append-system-prompt", input.systemPrompt.trim());
    }
    if (input.mcpUrl && input.mcpToken) {
      const mcpConfigPath = join(input.scratchDir, "claude-mcp.json");
      writeFileSync(
        mcpConfigPath,
        JSON.stringify(
          {
            mcpServers: {
              airalogy: {
                type: "http",
                url: input.mcpUrl,
                headers: { Authorization: `Bearer ${input.mcpToken}` },
              },
            },
          },
          null,
          2,
        ),
        "utf8",
      );
      args.push("--mcp-config", mcpConfigPath);
    }
    // `--mcp-config <configs...>` is variadic in Claude Code CLI; terminate options with `--`
    // so the positional prompt is never parsed as an extra MCP config file path.
    args.push("--", input.prompt);

    const env: Record<string, string> = {
      ...input.baseEnv,
      ANTHROPIC_BASE_URL: normalizeAnthropicBaseUrl(input.baseUrl),
      ANTHROPIC_API_KEY: input.apiKey,
      ANTHROPIC_AUTH_TOKEN: input.apiKey,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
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
    if (json) {
      const isError = Boolean(json.is_error);
      const resultText = typeof json.result === "string" ? json.result.trim() : "";
      const ok = !isError && raw.exitCode === 0 && !raw.timedOut;
      return {
        ok,
        outputMarkdown: resultText || raw.stdout.trim(),
        sessionId: typeof json.session_id === "string" ? json.session_id : null,
        numTurns: typeof json.num_turns === "number" ? json.num_turns : null,
        costUsd: typeof json.total_cost_usd === "number" ? json.total_cost_usd : null,
        usage:
          json.usage && typeof json.usage === "object"
            ? (json.usage as Record<string, unknown>)
            : null,
        errorSummary: ok ? null : resultText || raw.stderr.trim().slice(-600) || "Claude Code failed.",
      };
    }
    const text = raw.stdout.trim();
    const ok = raw.exitCode === 0 && !raw.timedOut && text.length > 0;
    return {
      ok,
      outputMarkdown: text,
      sessionId: null,
      numTurns: null,
      costUsd: null,
      usage: null,
      errorSummary: ok
        ? null
        : raw.stderr.trim().slice(-600) || `claude exited with code ${raw.exitCode}`,
    };
  },
};

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "claude-code",
  pluginId: PLUGIN_ID,
  name: "Claude Code",
  description: DESCRIPTION,
  icon: CLAUDE_ICON,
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
    extension("airalogy.agents/providers", "claude-code", {
      driver_id: "claude-code",
      job_type: `${PLUGIN_ID}/run`,
      name: "Claude Code",
      short_name: "Claude",
      binary: "claude",
      env_binary_var: "AIRALOGY_CLAUDE_BIN",
      protocol: "anthropic-messages",
      adapter_entrypoint: "@airalogy/plugin-agent-claude-code:agentAdapter",
      supports_mcp: true,
      priority: 90,
      description: DESCRIPTION,
    }),
  ],
});

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
  });
}

export { createPlugin as createClaudeCodePlugin };
export default createPlugin;
