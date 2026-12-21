/**
 * Hardened isolated subprocess runner for independent external CLI Agent plugins.
 *
 * Security & reliability invariants:
 * - Isolated per-run temporary workspace (`work/` + `scratch/`) automatically deleted on exit.
 * - Optional scientific record inputs (`inputs/record_data.json` + `inputs/artifacts/`) staged read-only.
 * - Scrubbed environment (zero Airalogy master keys, DB URLs, or gateway admin tokens).
 * - Hard timeout + AbortSignal cancellation with SIGTERM -> SIGKILL escalation.
 * - Bounded stdout/stderr capture to prevent memory exhaustion.
 */

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type {
  AgentPermissionMode,
  AgentProviderAdapter,
  AgentReasoningEffort,
  ParsedAgentOutput,
  PreparedAgentCommand,
  RawAgentProcessResult,
} from "@airalogy/plugin-sdk";
import { buildScrubbedEnv, type AgentProviderSpec } from "./providerRegistry.js";

const MAX_CAPTURE_BYTES = 512 * 1024;
const STDERR_TAIL_MAX_CHARS = 4_000;

export interface StagedArtifactFile {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly artifactId?: string;
  readonly mediaType?: string;
  readonly sha256?: string;
  readonly caption?: string;
  readonly capturedAt?: string;
}

export interface AgentRunRequest {
  readonly provider: AgentProviderSpec;
  readonly adapter: AgentProviderAdapter;
  readonly binaryPath: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly permissionMode: AgentPermissionMode;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly backendId?: string;
  readonly reasoningEffort?: AgentReasoningEffort;
  readonly sessionId?: string | null;
  readonly persistentThreadDir?: string | null;
  readonly wireApi?: "responses" | "chat";
  readonly mcpUrl?: string;
  readonly mcpToken?: string;
  readonly containerContextMarkdown?: string;
  readonly timeoutMs: number;
  readonly recordInputs?: Record<string, unknown>;
  readonly artifactFiles?: ReadonlyArray<StagedArtifactFile>;
  readonly conversationMarkdown?: string;
  readonly onOutputProgress?: (snapshot: {
    readonly stdout: string;
    readonly stderr: string;
    readonly elapsedMs: number;
  }) => void;
  readonly signal?: { readonly aborted: boolean };
}

export interface AgentRunOutcome {
  readonly ok: boolean;
  readonly status: "succeeded" | "failed" | "timed_out" | "cancelled";
  readonly providerPluginId: string;
  readonly driverId: string;
  readonly model: string;
  readonly outputMarkdown: string;
  readonly sessionId: string | null;
  readonly numTurns: number | null;
  readonly costUsd: number | null;
  readonly usage: Record<string, unknown> | null;
  readonly durationMs: number;
  readonly exitCode: number;
  readonly stderrTail: string;
  readonly errorMessage: string | null;
}

function sanitizeFilename(raw: string): string {
  const base = basename(raw).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base && base !== "." && base !== ".." ? base : "artifact.bin";
}

function appendBounded(buf: string, chunk: Buffer): string {
  if (buf.length >= MAX_CAPTURE_BYTES) return buf;
  const text = chunk.toString("utf8");
  const remaining = MAX_CAPTURE_BYTES - buf.length;
  return buf + (text.length <= remaining ? text : text.slice(0, remaining));
}

function spawnPreparedCommand(
  prepared: PreparedAgentCommand,
  timeoutMs: number,
  signal?: { readonly aborted: boolean },
  onOutputProgress?: (snapshot: {
    readonly stdout: string;
    readonly stderr: string;
    readonly elapsedMs: number;
  }) => void,
): Promise<RawAgentProcessResult & { readonly cancelled: boolean }> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    if (signal?.aborted) {
      resolve({
        exitCode: 130,
        stdout: "",
        stderr: "Cancelled before launch.",
        durationMs: 0,
        timedOut: false,
        cancelled: true,
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    let settled = false;

    const child = spawn(prepared.command, prepared.args, {
      cwd: prepared.cwd,
      env: prepared.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const terminateChild = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (!settled) {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }, 2_000).unref?.();
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminateChild();
    }, Math.max(timeoutMs, 5_000));

    const abortPoll = signal
      ? setInterval(() => {
          if (signal.aborted && !cancelled) {
            cancelled = true;
            terminateChild();
          }
        }, 250)
      : null;

    const cleanupTimers = () => {
      clearTimeout(timeoutTimer);
      if (abortPoll) clearInterval(abortPoll);
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdout = appendBounded(stdout, chunk);
      onOutputProgress?.({ stdout, stderr, elapsedMs: Date.now() - startedAt });
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = appendBounded(stderr, chunk);
      onOutputProgress?.({ stdout, stderr, elapsedMs: Date.now() - startedAt });
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      resolve({
        exitCode: typeof code === "number" ? code : timedOut ? 124 : 1,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
        timedOut,
        cancelled,
      });
    });
  });
}

export async function runExternalAgentTask(req: AgentRunRequest): Promise<AgentRunOutcome> {
  const scratchRoot = mkdtempSync(join(tmpdir(), `airalogy-agent-${req.provider.driver_id}-`));
  const hasPersistentThread = Boolean(req.persistentThreadDir && req.persistentThreadDir.trim());
  const workDir = hasPersistentThread
    ? join(req.persistentThreadDir!.trim(), "work")
    : join(scratchRoot, "work");
  const persistentHomeDir = hasPersistentThread
    ? join(req.persistentThreadDir!.trim(), "dsh-home")
    : null;
  const scratchDir = join(scratchRoot, "scratch");
  mkdirSync(workDir, { recursive: true });
  mkdirSync(scratchDir, { recursive: true });
  if (persistentHomeDir) {
    mkdirSync(persistentHomeDir, { recursive: true });
  }

  try {
    const inputsDir = join(workDir, "inputs");
    if (hasPersistentThread) {
      try {
        rmSync(inputsDir, { recursive: true, force: true });
      } catch {
        // ignore stale inputs cleanup error
      }
    }
    let promptWithContext = req.prompt;
    const hasRecordInputs = req.recordInputs && Object.keys(req.recordInputs).length > 0;
    const hasArtifacts = req.artifactFiles && req.artifactFiles.length > 0;
    const hasContainerCtx = Boolean(req.containerContextMarkdown && req.containerContextMarkdown.trim());
    const hasConversation = Boolean(req.conversationMarkdown && req.conversationMarkdown.trim());

    if (hasRecordInputs || hasArtifacts || hasContainerCtx || hasConversation) {
      mkdirSync(inputsDir, { recursive: true });
      const stagedNotes: string[] = [];
      if (hasContainerCtx && req.containerContextMarkdown) {
        writeFileSync(join(inputsDir, "AIRALOGY_CONTEXT.md"), req.containerContextMarkdown, "utf8");
        stagedNotes.push(
          "- `inputs/AIRALOGY_CONTEXT.md` (live Airalogy container skills, types & visual snapshot context)",
        );
      }
      if (hasConversation && req.conversationMarkdown) {
        writeFileSync(
          join(inputsDir, "CONVERSATION_HISTORY.md"),
          req.conversationMarkdown,
          "utf8",
        );
        stagedNotes.push(
          "- `inputs/CONVERSATION_HISTORY.md` (prior multi-turn conversation history for this project thread)",
        );
      }
      if (hasRecordInputs) {
        writeFileSync(
          join(inputsDir, "record_data.json"),
          JSON.stringify(req.recordInputs, null, 2),
          "utf8",
        );
        stagedNotes.push("- `inputs/record_data.json` (structured scientific record data)");
      }
      if (hasArtifacts && req.artifactFiles) {
        const artDir = join(inputsDir, "artifacts");
        mkdirSync(artDir, { recursive: true });
        const usedNames = new Set<string>(["MANIFEST.json"]);
        const manifestEntries: Array<Record<string, unknown>> = [];
        for (const f of req.artifactFiles) {
          const safe = sanitizeFilename(f.filename);
          const suffix = f.artifactId ? f.artifactId.replace(/^art_/, "").slice(-8) : "";
          const baseCandidate = suffix ? `${suffix}__${safe}` : safe;
          let stagedName = baseCandidate;
          let dup = 2;
          while (usedNames.has(stagedName)) {
            stagedName = `${dup}_${baseCandidate}`;
            dup += 1;
          }
          usedNames.add(stagedName);
          writeFileSync(join(artDir, stagedName), f.bytes);
          manifestEntries.push({
            staged_filename: stagedName,
            original_filename: f.filename,
            size_bytes: f.bytes.byteLength,
            ...(f.artifactId ? { artifact_id: f.artifactId } : {}),
            ...(f.mediaType ? { media_type: f.mediaType } : {}),
            ...(f.sha256 ? { sha256: f.sha256 } : {}),
            ...(f.caption ? { caption: f.caption } : {}),
            ...(f.capturedAt ? { captured_at: f.capturedAt } : {}),
          });
          const idTag = f.artifactId ? ` [${f.artifactId}]` : "";
          const mimeTag = f.mediaType ? `, ${f.mediaType}` : "";
          stagedNotes.push(`- \`inputs/artifacts/${stagedName}\`${idTag} (${f.bytes.byteLength} bytes${mimeTag})`);
        }
        writeFileSync(
          join(artDir, "MANIFEST.json"),
          JSON.stringify({ artifacts: manifestEntries }, null, 2),
          "utf8",
        );
        stagedNotes.push(
          "- `inputs/artifacts/MANIFEST.json` (index mapping staged filenames to original names, `artifact_id`, `media_type`, and `sha256`)",
        );
      }
      promptWithContext =
        `${req.prompt}\n\n` +
        `Staged Airalogy workspace inputs available in current working directory:\n${stagedNotes.join("\n")}` +
        (req.mcpUrl
          ? "\n\nNote: `inputs/` is refreshed on each turn. For prior-turn or unattached project files, call `artifacts__list` and `artifacts__inspect` via the connected Airalogy MCP server."
          : "");
    }

    const baseEnv = buildScrubbedEnv({});
    const prepared = req.adapter.prepareCommand({
      driverId: req.provider.driver_id,
      binaryPath: req.binaryPath,
      workDir,
      scratchDir,
      prompt: promptWithContext,
      systemPrompt: req.systemPrompt,
      permissionMode: req.permissionMode,
      baseUrl: req.baseUrl,
      apiKey: req.apiKey,
      model: req.model,
      backendId: req.backendId,
      reasoningEffort: req.reasoningEffort,
      sessionId: req.sessionId,
      persistentHomeDir,
      wireApi: req.wireApi,
      mcpUrl: req.mcpUrl,
      mcpToken: req.mcpToken,
      baseEnv,
    });

    const raw = await spawnPreparedCommand(
      prepared,
      req.timeoutMs,
      req.signal,
      req.onOutputProgress,
    );
    const parsed: ParsedAgentOutput = req.adapter.parseOutput(raw, prepared);
    const stderrTail = raw.stderr.trim().slice(-STDERR_TAIL_MAX_CHARS);

    if (raw.cancelled) {
      return {
        ok: false,
        status: "cancelled",
        providerPluginId: req.provider.plugin_id,
        driverId: req.provider.driver_id,
        model: req.model,
        outputMarkdown: parsed.outputMarkdown,
        sessionId: parsed.sessionId,
        numTurns: parsed.numTurns,
        costUsd: parsed.costUsd,
        usage: parsed.usage,
        durationMs: raw.durationMs,
        exitCode: raw.exitCode,
        stderrTail,
        errorMessage: "Agent execution cancelled by user.",
      };
    }

    if (raw.timedOut) {
      return {
        ok: false,
        status: "timed_out",
        providerPluginId: req.provider.plugin_id,
        driverId: req.provider.driver_id,
        model: req.model,
        outputMarkdown: parsed.outputMarkdown,
        sessionId: parsed.sessionId,
        numTurns: parsed.numTurns,
        costUsd: parsed.costUsd,
        usage: parsed.usage,
        durationMs: raw.durationMs,
        exitCode: raw.exitCode,
        stderrTail,
        errorMessage: `Agent '${req.provider.driver_id}' timed out after ${Math.round(req.timeoutMs / 1000)}s.`,
      };
    }

    return {
      ok: parsed.ok,
      status: parsed.ok ? "succeeded" : "failed",
      providerPluginId: req.provider.plugin_id,
      driverId: req.provider.driver_id,
      model: req.model,
      outputMarkdown: parsed.outputMarkdown,
      sessionId: parsed.sessionId,
      numTurns: parsed.numTurns,
      costUsd: parsed.costUsd,
      usage: parsed.usage,
      durationMs: raw.durationMs,
      exitCode: raw.exitCode,
      stderrTail,
      errorMessage: parsed.errorSummary,
    };
  } finally {
    try {
      rmSync(scratchRoot, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
}
