/**
 * Standalone Python Scientific Compute Worker Bridge (ADR-008).
 *
 * Invokes `tools/python-worker/runner.py` in a clean child process ONLY when a protocol
 * explicitly declares `runtime.kind = "python-worker"`. Zero Airalogy Python SDK required!
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  WorkerExecutionError,
  type PythonWorkerExecuteParams,
  type PythonWorkerExecutor,
} from "@airalogy/protocol-kernel";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));

export interface ArtifactStagingBridge {
  readBytes(artifactId: string): Promise<Uint8Array>;
  stageOutputBytes(params: {
    filename: string;
    data: Uint8Array;
    mediaType: string;
    sha256: string;
  }): Promise<Record<string, unknown>>;
}

export interface PythonWorkerBridgeOptions {
  protocolDir: string;
  runnerScriptPath?: string;
  uvBinary?: string;
  pythonBinary?: string;
  artifactBridge?: ArtifactStagingBridge | null;
}

function findRunnerScript(): string {
  const envPath = process.env.AIRALOGY_PYTHON_RUNNER_PATH;
  if (envPath && existsSync(envPath)) return resolve(envPath);
  const roots = [process.cwd(), THIS_DIR];
  for (const start of roots) {
    let cur = start;
    for (let i = 0; i < 8; i += 1) {
      const candidate = join(cur, "tools", "python-worker", "runner.py");
      if (existsSync(candidate)) return candidate;
      const parent = resolve(cur, "..");
      if (parent === cur) break;
      cur = parent;
    }
  }
  throw new Error(
    "Could not locate tools/python-worker/runner.py (set AIRALOGY_PYTHON_RUNNER_PATH for single-binary python-worker execution)",
  );
}

function collectInputFileRefs(obj: unknown, out: Map<string, Record<string, unknown>>): void {
  if (!obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    for (const item of obj) collectInputFileRefs(item, out);
    return;
  }
  const rec = obj as Record<string, unknown>;
  if (
    rec.type_uri === "airalogy.core/file-ref" &&
    typeof rec.artifact_id === "string" &&
    rec.artifact_id
  ) {
    out.set(rec.artifact_id, rec);
    return;
  }
  for (const val of Object.values(rec)) {
    collectInputFileRefs(val, out);
  }
}

async function resolveStagedOutputs(
  obj: unknown,
  stagingOutDir: string,
  artifactBridge?: ArtifactStagingBridge | null,
): Promise<unknown> {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) {
    return Promise.all(obj.map((item) => resolveStagedOutputs(item, stagingOutDir, artifactBridge)));
  }
  const rec = obj as Record<string, unknown>;
  if (typeof rec.$airalogy_staged_artifact === "string") {
    const relName = rec.$airalogy_staged_artifact;
    const filePath = resolve(stagingOutDir, relName);
    if (!filePath.startsWith(resolve(stagingOutDir))) {
      throw new WorkerExecutionError(`Staged artifact path escaped staging directory: ${relName}`);
    }
    const data = new Uint8Array(readFileSync(filePath));
    const actualSha = `sha256:${createHash("sha256").update(data).digest("hex")}`;
    if (typeof rec.sha256 === "string" && rec.sha256 !== actualSha) {
      throw new WorkerExecutionError(`Staged artifact SHA-256 mismatch for ${relName}`);
    }
    if (!artifactBridge) {
      throw new WorkerExecutionError(
        `Python worker emitted staged artifact '${relName}' but no ArtifactStagingBridge is configured`,
      );
    }
    return artifactBridge.stageOutputBytes({
      filename: String(rec.filename ?? relName),
      data,
      mediaType: String(rec.media_type ?? "application/octet-stream"),
      sha256: actualSha,
    });
  }
  const mapped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    mapped[k] = await resolveStagedOutputs(v, stagingOutDir, artifactBridge);
  }
  return mapped;
}

export class PythonWorkerBridge implements PythonWorkerExecutor {
  private readonly protocolDir: string;
  private runnerScriptPath: string | null;
  private readonly uvBinary: string;
  private readonly pythonBinary: string;
  private readonly artifactBridge: ArtifactStagingBridge | null;

  constructor(options: PythonWorkerBridgeOptions) {
    this.protocolDir = resolve(options.protocolDir);
    this.runnerScriptPath = options.runnerScriptPath ?? null;
    this.uvBinary = options.uvBinary ?? (process.env.AIRALOGY_UV_BIN || "uv");
    this.pythonBinary = options.pythonBinary ?? (process.env.AIRALOGY_PYTHON_BIN || "python3");
    this.artifactBridge = options.artifactBridge ?? null;
  }

  private getRunnerScriptPath(): string {
    if (!this.runnerScriptPath) {
      this.runnerScriptPath = findRunnerScript();
    }
    return this.runnerScriptPath;
  }

  async execute(params: PythonWorkerExecuteParams): Promise<Record<string, unknown>> {
    const workDir = mkdtempSync(join(tmpdir(), "airalogy-pywk-"));
    const stagingInDir = join(workDir, "in");
    const stagingOutDir = join(workDir, "out");
    mkdirSync(stagingInDir, { recursive: true });
    mkdirSync(stagingOutDir, { recursive: true });

    try {
      const stagedInputs: Record<string, { rel_path: string; media_type: string }> = {};
      if (this.artifactBridge) {
        const refs = new Map<string, Record<string, unknown>>();
        collectInputFileRefs(params.inputs, refs);
        for (const [aid, refObj] of refs.entries()) {
          const rawBytes = await this.artifactBridge.readBytes(aid);
          const relPath = `${aid}.bin`;
          writeFileSync(join(stagingInDir, relPath), rawBytes);
          stagedInputs[aid] = {
            rel_path: relPath,
            media_type: String(refObj.media_type ?? "application/octet-stream"),
          };
        }
      }

      const runnerScript = this.getRunnerScriptPath();
      const deps = Array.isArray(params.profile.dependencies)
        ? (params.profile.dependencies as string[])
        : [];
      let cmd: string;
      let args: string[];
      if (deps.length > 0) {
        cmd = this.uvBinary;
        args = ["run", "--no-project"];
        for (const dep of deps) {
          args.push("--with", dep);
        }
        args.push("python", runnerScript);
      } else {
        cmd = this.uvBinary;
        args = ["run", "--no-project", "python", runnerScript];
      }

      const payload = JSON.stringify({
        protocol_dir: this.protocolDir,
        entrypoint: params.entrypoint,
        inputs: params.inputs,
        staging_in_dir: stagingInDir,
        staging_out_dir: stagingOutDir,
        staged_inputs: stagedInputs,
      });

      const runOnce = (binary: string, argv: string[]) =>
        new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveProc, rejectProc) => {
          const proc = spawn(binary, argv, {
            cwd: this.protocolDir,
            stdio: ["pipe", "pipe", "pipe"],
            env: {
              PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
              HOME: process.env.HOME ?? "/tmp",
              PYTHONUNBUFFERED: "1",
              PYTHONDONTWRITEBYTECODE: "1", // Keep published protocol sources unchanged.
              MPLBACKEND: "Agg",
            },
          });
          let stdout = "";
          let stderr = "";
          let timedOut = false;
          const timer = setTimeout(() => {
            timedOut = true;
            proc.kill("SIGKILL");
          }, params.timeoutMs);

          proc.stdout.setEncoding("utf8");
          proc.stderr.setEncoding("utf8");
          proc.stdout.on("data", (d: string) => (stdout += d));
          proc.stderr.on("data", (d: string) => (stderr += d));
          proc.on("error", (err) => {
            clearTimeout(timer);
            rejectProc(err);
          });
          proc.on("close", (code) => {
            clearTimeout(timer);
            if (timedOut) {
              rejectProc(
                new WorkerExecutionError(
                  `Python worker '${params.entrypoint}' timed out after ${params.timeoutMs}ms`,
                ),
              );
              return;
            }
            resolveProc({ code, stdout, stderr });
          });
          proc.stdin.write(payload);
          proc.stdin.end();
        });

      let procResult: { code: number | null; stdout: string; stderr: string };
      try {
        procResult = await runOnce(cmd, args);
      } catch (err) {
        if (deps.length === 0 && (err as NodeJS.ErrnoException).code === "ENOENT") {
          procResult = await runOnce(this.pythonBinary, [runnerScript]);
        } else {
          throw err;
        }
      }

      const lines = procResult.stdout
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      const lastLine = lines[lines.length - 1];
      if (!lastLine) {
        throw new WorkerExecutionError(
          `Python worker '${params.entrypoint}' returned empty output (code=${String(procResult.code)}): ${procResult.stderr.slice(0, 500)}`,
        );
      }
      const parsed = JSON.parse(lastLine) as {
        ok: boolean;
        outputs?: Record<string, unknown>;
        error?: string;
      };
      if (!parsed.ok || !parsed.outputs) {
        throw new WorkerExecutionError(
          `Python worker '${params.entrypoint}' failed: ${parsed.error ?? procResult.stderr.slice(0, 500)}`,
        );
      }

      return (await resolveStagedOutputs(
        parsed.outputs,
        stagingOutDir,
        this.artifactBridge,
      )) as Record<string, unknown>;
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }
}
