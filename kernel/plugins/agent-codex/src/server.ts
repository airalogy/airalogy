/**
 * Independent Official Agent Plugin: OpenAI Codex CLI (`codex exec`).
 *
 * Contributes `codex` to `airalogy.agents/providers` using ephemeral workspace-sandboxed
 * execution routed through the project's OpenAI Responses/Chat gateway.
 */

import { existsSync, readFileSync } from "node:fs";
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

const PLUGIN_ID = "airalogy.agent.codex";
const DESCRIPTION =
  "OpenAI Codex headless agent provider (`codex exec --ephemeral`) with isolated workspace sandboxing routed through project OpenAI Responses/Chat gateways.";

// Official OpenAI Codex brand SVG (from @lobehub/icons / magpie)
export const CODEX_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><title>Codex</title><path d="M19.503 0H4.496A4.496 4.496 0 000 4.496v15.007A4.496 4.496 0 004.496 24h15.007A4.496 4.496 0 0024 19.503V4.496A4.496 4.496 0 0019.503 0z" fill="#fff"/><path d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z" fill="url(#lobe-icons-codex-_R_0_)"/><defs><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-codex-_R_0_" x1="12" x2="12" y1="3" y2="21"><stop stop-color="#B1A7FF"/><stop offset=".5" stop-color="#7A9DFF"/><stop offset="1" stop-color="#3941FF"/></linearGradient></defs></svg>`,
);

function normalizeOpenAIBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

export const agentAdapter: AgentProviderAdapter = {
  prepareCommand(input: AgentInvocationInput): PreparedAgentCommand {
    const outFile = join(input.scratchDir, "codex-last-message.txt");
    const baseUrl = normalizeOpenAIBaseUrl(input.baseUrl);
    const wireApi = input.wireApi ?? "responses";
    const promptText = input.systemPrompt
      ? `[System Instructions]\n${input.systemPrompt}\n\n[Task]\n${input.prompt}`
      : input.prompt;

    const args: string[] = [
      "exec",
      "--skip-git-repo-check",
      "--ephemeral",
      "--ignore-user-config",
      "-C",
      input.workDir,
      "-s",
      input.permissionMode === "full-access"
        ? "danger-full-access"
        : input.permissionMode === "workspace-write"
          ? "workspace-write"
          : "read-only",
      "-o",
      outFile,
      "-c",
      `model=${JSON.stringify(input.model.trim() || "gpt-4o-mini")}`,
      "-c",
      `model_provider="airalogy"`,
      "-c",
      `model_providers.airalogy.name="Airalogy Gateway"`,
      "-c",
      `model_providers.airalogy.base_url=${JSON.stringify(baseUrl)}`,
      "-c",
      `model_providers.airalogy.env_key="OPENAI_API_KEY"`,
      "-c",
      `model_providers.airalogy.wire_api=${JSON.stringify(wireApi)}`,
      promptText,
    ];

    const env: Record<string, string> = {
      ...input.baseEnv,
      OPENAI_API_KEY: input.apiKey,
      OPENAI_BASE_URL: baseUrl,
    };

    return {
      command: input.binaryPath,
      args,
      cwd: input.workDir,
      env,
      outputFilePath: outFile,
    };
  },

  parseOutput(raw: RawAgentProcessResult, prepared: PreparedAgentCommand): ParsedAgentOutput {
    let text = "";
    if (prepared.outputFilePath && existsSync(prepared.outputFilePath)) {
      try {
        text = readFileSync(prepared.outputFilePath, "utf8").trim();
      } catch {
        // fallback to stdout
      }
    }
    if (!text) text = raw.stdout.trim();
    const sessionMatch = /session id:\s*([a-zA-Z0-9_-]+)/i.exec(raw.stderr);
    const tokensMatch = /tokens used\s*\r?\n\s*([0-9,]+)/i.exec(raw.stderr);
    const totalTokens = tokensMatch ? Number(tokensMatch[1]!.replace(/,/g, "")) : null;
    const ok = raw.exitCode === 0 && !raw.timedOut && text.length > 0;
    return {
      ok,
      outputMarkdown: text,
      sessionId: sessionMatch?.[1] ?? null,
      numTurns: null,
      costUsd: null,
      usage: totalTokens && Number.isFinite(totalTokens) ? { total_tokens: totalTokens } : null,
      errorSummary: ok
        ? null
        : raw.stderr.trim().slice(-600) || `codex exited with code ${raw.exitCode}`,
    };
  },
};

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "codex",
  pluginId: PLUGIN_ID,
  name: "OpenAI Codex",
  description: DESCRIPTION,
  icon: CODEX_ICON,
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
    extension("airalogy.agents/providers", "codex", {
      driver_id: "codex",
      job_type: `${PLUGIN_ID}/run`,
      name: "OpenAI Codex",
      short_name: "Codex",
      binary: "codex",
      env_binary_var: "AIRALOGY_CODEX_BIN",
      protocol: "openai-responses",
      adapter_entrypoint: "@airalogy/plugin-agent-codex:agentAdapter",
      supports_mcp: true,
      priority: 80,
      description: DESCRIPTION,
    }),
  ],
});

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
  });
}

export { createPlugin as createCodexPlugin };
export default createPlugin;
