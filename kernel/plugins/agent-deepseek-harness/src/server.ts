/**
 * Independent Official Agent Plugin: DeepSeek Harness (`dsh`).
 *
 * Contributes `deepseek-harness` to `airalogy.agents/providers` with:
 * - Native `deepseek-official` provider routing when using a DeepSeek API key
 *   (unlocks 1M context, 256K output, native vision/Files API, KV-cache extensions,
 *   reasoningEffort, and built-in DeepSeek Web Search with zero gateway setup).
 * - Seamless fallback to dynamic Cordis `llm-pi-ai` overlay for custom OpenAI-compatible
 *   gateways (Magpie, New API, Ollama, vLLM).
 * - Structured `--json` NDJSON event parsing for live thinking/text/tool progress,
 *   token/cache usage telemetry, cost estimation, and durable `--session-id` reuse.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEEPSEEK_DEFAULT_MODEL,
  definePlugin,
  extension,
  isDeepSeekOfficialBaseUrl,
  officialManifest,
  pluginDep,
  svgDataUri,
  type AgentInvocationInput,
  type AgentProviderAdapter,
  type ParsedAgentOutput,
  type ParsedAgentProgress,
  type PluginDefinition,
  type PreparedAgentCommand,
  type RawAgentProcessResult,
} from "@airalogy/plugin-sdk";

const PLUGIN_ID = "airalogy.agent.deepseek-harness";
const DESCRIPTION =
  "DeepSeek Harness (dsh) autonomous agent provider with native DeepSeek API integration (1M context, vision, KV-cache, web search), structured JSON streaming, session reuse, and Loopback MCP.";

// Official DeepSeek whale emblem from deepseek-harness/website/public/favicon.svg
export const DEEPSEEK_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50" viewBox="0 0 50 50" fill="none">
    <path d="M48.8354 10.0479C48.3232 9.79199 48.1025 10.2798 47.8032 10.5278C47.7007 10.6079 47.6143 10.7119 47.5273 10.8076C46.7793 11.624 45.9048 12.1597 44.7622 12.0957C43.0923 12 41.666 12.5356 40.4058 13.8398C40.1377 12.2319 39.2476 11.272 37.8926 10.6558C37.1836 10.3359 36.4668 10.0156 35.9702 9.31982C35.6235 8.82373 35.5293 8.27197 35.356 7.72754C35.2456 7.3999 35.1353 7.06396 34.7651 7.00781C34.3633 6.94385 34.2056 7.2876 34.0479 7.57568C33.418 8.75195 33.1733 10.0479 33.1973 11.3599C33.2524 14.312 34.4736 16.6641 36.8999 18.3359C37.1758 18.5278 37.2466 18.7197 37.1597 19C36.9946 19.5757 36.7974 20.1357 36.624 20.7119C36.5137 21.0801 36.3486 21.1597 35.9624 21C34.6309 20.4321 33.481 19.5918 32.4644 18.5757C30.7393 16.8721 29.1792 14.9917 27.2334 13.52C26.7764 13.1758 26.3193 12.856 25.8467 12.5518C23.8618 10.584 26.1069 8.96777 26.627 8.77588C27.1704 8.57568 26.8159 7.8877 25.0591 7.896C23.3022 7.90381 21.6953 8.50391 19.647 9.30371C19.3477 9.42383 19.0322 9.51172 18.7095 9.58398C16.8501 9.22363 14.9199 9.14355 12.9033 9.37598C9.10596 9.80762 6.07275 11.6396 3.84326 14.7681C1.16455 18.5278 0.53418 22.7998 1.30664 27.2559C2.11768 31.9521 4.46582 35.8398 8.07373 38.8799C11.8159 42.0322 16.1255 43.5762 21.041 43.2803C24.0269 43.104 27.3516 42.6963 31.1016 39.4561C32.0469 39.936 33.0396 40.1279 34.686 40.272C35.9546 40.3921 37.1758 40.208 38.1211 40.0078C39.6021 39.688 39.4995 38.2881 38.9639 38.0322C34.623 35.9678 35.5762 36.8081 34.71 36.1279C36.9155 33.4639 40.2402 30.6958 41.54 21.728C41.6426 21.0161 41.5557 20.5679 41.54 19.9917C41.5322 19.6396 41.6108 19.5039 42.0049 19.4639C43.0923 19.3359 44.1479 19.0317 45.1167 18.4878C47.9292 16.9199 49.064 14.3438 49.3315 11.2559C49.3711 10.7837 49.3237 10.2959 48.8354 10.0479ZM24.3262 37.8398C20.1196 34.4639 18.0791 33.3521 17.2358 33.3999C16.4482 33.4482 16.5898 34.3682 16.7632 34.9678C16.9443 35.5601 17.1812 35.9683 17.5117 36.4878C17.7402 36.832 17.8979 37.3442 17.2832 37.728C15.9282 38.584 13.5728 37.4399 13.4624 37.3838C10.7207 35.7358 8.42822 33.5601 6.81348 30.584C5.25342 27.7197 4.34766 24.6479 4.19775 21.3677C4.1582 20.5757 4.38672 20.2959 5.15869 20.1519C6.17529 19.96 7.22314 19.9199 8.23926 20.0718C12.5327 20.7119 16.1885 22.6719 19.2529 25.7759C21.002 27.5439 22.3252 29.6558 23.6885 31.7202C25.1377 33.9121 26.6978 36 28.6831 37.7119C29.3843 38.312 29.9434 38.7681 30.479 39.104C28.8643 39.2881 26.1699 39.3281 24.3262 37.8398ZM26.3433 24.6001C26.3433 24.248 26.6191 23.9678 26.9658 23.9678C27.0444 23.9678 27.1152 23.9839 27.1782 24.0078C27.2651 24.04 27.3438 24.0879 27.4067 24.1602C27.5171 24.272 27.5801 24.4321 27.5801 24.6001C27.5801 24.9521 27.3042 25.2319 26.9575 25.2319C26.6108 25.2319 26.3433 24.9521 26.3433 24.6001ZM32.6064 27.8799C32.2046 28.0479 31.8027 28.1919 31.4165 28.208C30.8179 28.2397 30.1641 27.9922 29.8096 27.688C29.2583 27.2158 28.8643 26.9521 28.6987 26.1279C28.6279 25.7759 28.6675 25.2319 28.7305 24.9199C28.8721 24.248 28.7144 23.8159 28.2495 23.4238C27.8716 23.104 27.3911 23.0161 26.8633 23.0161C26.666 23.0161 26.4849 22.9277 26.3511 22.856C26.1304 22.7441 25.9492 22.4639 26.1226 22.1201C26.1777 22.0078 26.4458 21.7358 26.5088 21.688C27.2256 21.272 28.0527 21.4077 28.8169 21.7197C29.5259 22.0161 30.0615 22.5601 30.834 23.3281C31.6216 24.2559 31.7632 24.5117 32.2124 25.208C32.5669 25.752 32.8901 26.312 33.1104 26.9521C33.2446 27.3521 33.0713 27.6802 32.6064 27.8799Z" fill="#4D6BFE" fill-rule="nonzero"/>
  </svg>`,
);

function normalizeOpenAIBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

function yamlStr(val: string): string {
  return JSON.stringify(val);
}

function isOfficialDeepSeekTarget(input: AgentInvocationInput): boolean {
  return input.backendId === "deepseek" || isDeepSeekOfficialBaseUrl(input.baseUrl);
}

function resolveOfficialDeepSeekModel(rawModel: string): string {
  const trimmed = rawModel.trim();
  if (!trimmed || trimmed === "default" || trimmed === "deepseek-chat") {
    return DEEPSEEK_DEFAULT_MODEL;
  }
  return trimmed;
}

export function buildDshPatchYaml(input: AgentInvocationInput): string {
  const officialMode = isOfficialDeepSeekTarget(input);
  const lines: string[] = [];

  if (officialMode) {
    const modelId = resolveOfficialDeepSeekModel(input.model);
    lines.push(
      "- id: agent-default-model",
      "  config:",
      "    provider: deepseek-official",
      `    model: ${yamlStr(modelId)}`,
    );
    if (input.reasoningEffort) {
      lines.push(`    reasoningEffort: ${yamlStr(input.reasoningEffort)}`);
    }
  } else {
    const baseUrl = normalizeOpenAIBaseUrl(input.baseUrl);
    const modelId = input.model.trim() || "default";
    lines.push(
      "- id: llm-pi-ai",
      "  config:",
      "    providers:",
      "      airalogy-gateway:",
      "        api: openai-completions",
      `        baseURL: ${yamlStr(baseUrl)}`,
      "        apiKeyEnv: AIRALOGY_AGENT_API_KEY",
      "        compat:",
      "          maxTokensField: max_tokens",
      "        models:",
      `          - id: ${yamlStr(modelId)}`,
      `            name: ${yamlStr(modelId)}`,
      "            contextWindow: 131072",
      "            maxTokens: 8192",
      "- id: agent-default-model",
      "  config:",
      "    provider: airalogy-gateway",
      `    model: ${yamlStr(modelId)}`,
    );
  }

  if (input.mcpUrl && input.mcpToken) {
    lines.push(
      "- insert:",
      "    - id: airalogy-mcp-server",
      "      name: '@deepseek-ai/dsh-mcp-client'",
      "      config:",
      "        transport: streamable-http",
      "        serverName: airalogy",
      `        url: ${yamlStr(input.mcpUrl)}`,
      "        headers:",
      "          Authorization: !!js \"'Bearer ' + (process.env.AIRALOGY_MCP_TOKEN || '')\"",
    );
  }
  return `${lines.join("\n")}\n`;
}

interface ParsedDshJsonSummary {
  readonly isJsonStream: boolean;
  readonly sessionId: string | null;
  readonly finalText: string | null;
  readonly streamedText: string;
  readonly latestThinking: string | null;
  readonly activeTool: string | null;
  readonly numTurns: number;
  readonly errorReason: string | null;
  readonly usage: {
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
    reasoning_tokens: number;
    total_tokens: number;
  } | null;
}

export function parseDshJsonStream(rawStdout: string): ParsedDshJsonSummary {
  const lines = rawStdout.split(/\r?\n/);
  let recognizedCount = 0;
  let sessionId: string | null = null;
  let finalText: string | null = null;
  const textChunks: string[] = [];
  let latestThinking: string | null = null;
  let activeTool: string | null = null;
  let numTurns = 0;
  let errorReason: string | null = null;
  let hasUsage = false;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let reasoningTokens = 0;
  let totalTokens = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) continue;
    let obj: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      obj = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const kind = typeof obj.type === "string" ? obj.type : "";
    if (!kind) continue;

    switch (kind) {
      case "session":
        recognizedCount += 1;
        if (typeof obj.sessionId === "string" && obj.sessionId.trim()) {
          sessionId = obj.sessionId.trim();
        }
        break;
      case "thinking":
        recognizedCount += 1;
        if (typeof obj.text === "string" && obj.text.trim()) {
          latestThinking = obj.text.trim();
        }
        break;
      case "text":
        recognizedCount += 1;
        if (typeof obj.text === "string" && obj.text.length > 0) {
          textChunks.push(obj.text);
        }
        break;
      case "tool_call":
        recognizedCount += 1;
        if (typeof obj.tool === "string" && obj.tool.trim()) {
          activeTool = obj.tool.trim();
        }
        break;
      case "tool_result":
        recognizedCount += 1;
        activeTool = null;
        break;
      case "status": {
        recognizedCount += 1;
        const phase = typeof obj.phase === "string" ? obj.phase : "";
        if (phase === "step_end") {
          numTurns += 1;
          const u = obj.usage as Record<string, unknown> | undefined;
          if (u && typeof u === "object") {
            hasUsage = true;
            const inp = Number(u.inputTokens ?? 0);
            const out = Number(u.outputTokens ?? 0);
            const cr = Number(u.cacheReadTokens ?? 0);
            const cw = Number(u.cacheWriteTokens ?? 0);
            const rt = Number(u.reasoningTokens ?? 0);
            const tt = Number(u.totalTokens ?? inp + out);
            if (Number.isFinite(inp)) inputTokens += inp;
            if (Number.isFinite(out)) outputTokens += out;
            if (Number.isFinite(cr)) cacheReadTokens += cr;
            if (Number.isFinite(cw)) cacheWriteTokens += cw;
            if (Number.isFinite(rt)) reasoningTokens += rt;
            if (Number.isFinite(tt)) totalTokens += tt;
          }
        } else if (phase === "turn_end") {
          const reason = obj.reason as { kind?: string; error?: { code?: string; message?: string } } | undefined;
          if (reason?.kind === "error") {
            errorReason = reason.error?.message || reason.error?.code || "Agent turn failed.";
          }
        }
        break;
      }
      case "final": {
        recognizedCount += 1;
        if (typeof obj.sessionId === "string" && obj.sessionId.trim()) {
          sessionId = obj.sessionId.trim();
        }
        if (typeof obj.text === "string") {
          finalText = obj.text;
        }
        const reason = obj.reason as { kind?: string; error?: { code?: string; message?: string } } | undefined;
        if (reason?.kind === "error") {
          errorReason = reason.error?.message || reason.error?.code || "Agent run failed.";
        }
        activeTool = null;
        break;
      }
      case "error": {
        recognizedCount += 1;
        const errObj = obj.error as { message?: string; code?: string } | undefined;
        errorReason =
          (typeof obj.message === "string" && obj.message) ||
          errObj?.message ||
          errObj?.code ||
          "DeepSeek Harness reported an error.";
        break;
      }
      default:
        break;
    }
  }

  return {
    isJsonStream: recognizedCount > 0,
    sessionId,
    finalText,
    streamedText: textChunks.join("\n\n").trim(),
    latestThinking,
    activeTool,
    numTurns,
    errorReason,
    usage: hasUsage
      ? {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cache_read_tokens: cacheReadTokens,
          cache_write_tokens: cacheWriteTokens,
          reasoning_tokens: reasoningTokens,
          total_tokens: totalTokens || inputTokens + outputTokens,
        }
      : null,
  };
}

function estimateDeepSeekCostUsd(
  model: string,
  usage: NonNullable<ParsedDshJsonSummary["usage"]>,
): number {
  const isPro = model.toLowerCase().includes("pro");
  // Standard DeepSeek API rates (USD per 1M tokens)
  const hitRate = isPro ? 0.044 : 0.006;
  const missRate = isPro ? 1.32 : 0.3;
  const outRate = isPro ? 3.96 : 1.2;
  const cached = Math.min(usage.input_tokens, Math.max(0, usage.cache_read_tokens));
  const uncached = Math.max(0, usage.input_tokens - cached);
  const cost =
    (cached * hitRate + uncached * missRate + usage.output_tokens * outRate) / 1_000_000;
  return Number(cost.toFixed(6));
}

export const agentAdapter: AgentProviderAdapter = {
  prepareCommand(input: AgentInvocationInput): PreparedAgentCommand {
    const patchPath = join(input.scratchDir, "dsh-patch.yml");
    const dshHome = input.persistentHomeDir || join(input.scratchDir, "dsh-home");
    mkdirSync(dshHome, { recursive: true });
    writeFileSync(patchPath, buildDshPatchYaml(input), "utf8");

    const officialMode = isOfficialDeepSeekTarget(input);
    const mcpNote =
      input.mcpUrl && input.mcpToken
        ? "\nNote: `--approval-policy never` only disables local CLI stdin prompts; the `airalogy` MCP server is mounted natively in your tool list under the `mcp__airalogy__*` prefix (`mcp__airalogy__protocols__compile_preview`, `mcp__airalogy__protocols__list`, `mcp__airalogy__find_tools`, `mcp__airalogy__run_code`, `mcp__airalogy__get_container_context`). Call these native MCP tools directly instead of writing Python/curl HTTP scripts.\n"
        : "";
    const promptText = input.systemPrompt
      ? `[System Instructions]\n${input.systemPrompt}${mcpNote}\n[Task]\n${input.prompt}`
      : input.prompt;

    const args = [
      "--profile",
      "headless",
      "--patch",
      patchPath,
      "--json",
      ...(input.sessionId && input.persistentHomeDir ? ["--session-id", input.sessionId] : []),
      "--permission-mode",
      input.permissionMode === "full-access"
        ? "danger-full-access"
        : input.permissionMode === "workspace-write"
          ? "workspace-write"
          : "read-only",
      "--approval-policy",
      "never",
      "--",
      promptText,
    ];

    const env: Record<string, string> = {
      ...input.baseEnv,
      DSH_HOME: dshHome,
      ...(officialMode
        ? { DEEPSEEK_API_KEY: input.apiKey }
        : { AIRALOGY_AGENT_API_KEY: input.apiKey }),
      ...(input.mcpToken ? { AIRALOGY_MCP_TOKEN: input.mcpToken } : {}),
    };

    return {
      command: input.binaryPath,
      args,
      cwd: input.workDir,
      env,
    };
  },

  parseProgress(rawStdout: string): ParsedAgentProgress | null {
    const parsed = parseDshJsonStream(rawStdout);
    if (!parsed.isJsonStream) {
      const plain = rawStdout.trim();
      if (!plain || plain.startsWith("{") || plain.startsWith("[")) return null;
      return { markdown: plain };
    }
    return {
      markdown: (parsed.finalText ?? parsed.streamedText).trim(),
      thinking: parsed.latestThinking,
      activeTool: parsed.activeTool,
      sessionId: parsed.sessionId,
      usage: parsed.usage,
    };
  },

  parseOutput(raw: RawAgentProcessResult, prepared: PreparedAgentCommand): ParsedAgentOutput {
    const parsed = parseDshJsonStream(raw.stdout);
    if (parsed.isJsonStream) {
      const text = (parsed.finalText ?? parsed.streamedText).trim();
      const ok = raw.exitCode === 0 && !raw.timedOut && !parsed.errorReason && text.length > 0;
      const isOfficial = Boolean(prepared.env.DEEPSEEK_API_KEY);
      const modelHint = prepared.args.join(" ");
      const costUsd =
        isOfficial && parsed.usage ? estimateDeepSeekCostUsd(modelHint, parsed.usage) : null;
      return {
        ok,
        outputMarkdown: text,
        sessionId: parsed.sessionId,
        numTurns: parsed.numTurns > 0 ? parsed.numTurns : null,
        costUsd,
        usage: parsed.usage,
        errorSummary: ok
          ? null
          : parsed.errorReason ||
            raw.stderr.trim().slice(-600) ||
            `dsh exited with code ${raw.exitCode}`,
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
      errorSummary: ok ? null : raw.stderr.trim().slice(-600) || `dsh exited with code ${raw.exitCode}`,
    };
  },
};

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "deepseek-harness",
  pluginId: PLUGIN_ID,
  name: "DeepSeek Harness",
  description: DESCRIPTION,
  icon: DEEPSEEK_ICON,
  version: "1.1.0",
  kind: "domain",
  layer: "domain",
  trustTier: "official_isolated",
  deps: [
    pluginDep("airalogy.core"),
    pluginDep("airalogy.agents"),
    pluginDep("airalogy.ai-gateway", { optional: true }),
    pluginDep("airalogy.deepseek-api", { optional: true }),
    pluginDep("airalogy.new-api", { optional: true }),
  ],
  extensions: [
    extension("airalogy.agents/providers", "deepseek-harness", {
      driver_id: "deepseek-harness",
      job_type: `${PLUGIN_ID}/run`,
      name: "DeepSeek Harness",
      short_name: "DSH",
      binary: "dsh",
      env_binary_var: "AIRALOGY_DSH_BIN",
      protocol: "anthropic-messages",
      adapter_entrypoint: "@airalogy/plugin-agent-deepseek-harness:agentAdapter",
      supports_mcp: true,
      priority: 100,
      web_console_env: "AIRALOGY_DSH_WEB_URL",
      description: DESCRIPTION,
    }),
  ],
});

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
  });
}

export { createPlugin as createDeepSeekHarnessPlugin };
export default createPlugin;
