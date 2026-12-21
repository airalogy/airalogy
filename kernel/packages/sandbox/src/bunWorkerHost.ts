/**
 * Tier-3 Supervised Bun Plugin Worker Host (magpie-inspired JSON-Lines IPC).
 *
 * Isolates `third_party_worker` plugins in a separate child process with:
 * - Scrubbed environment (zero DB connection strings, zero master secret keys).
 * - Mandatory OS policy before first import, read-only bundle and no direct network access.
 * - Strict frame size guard (`wireLineMax`).
 * - Per-call wall-clock timeouts (kills and restarts hung workers).
 * - Bidirectional Host RPC routing all storage/artifact/plugin calls through GuardedHostAdapter.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { WorkerFiles } from "./workerFiles.js";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OperationError, type HostAdapter, type OperationContext } from "@airalogy/plugin-sdk";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));

export interface BunWorkerHostOptions {
  bunBinary?: string;
  wireLineMax?: number;
  defaultTimeoutMs?: number;
  maxRssBytes?: number;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  hostAdapter?: HostAdapter;
  dispatch: (msg: Record<string, unknown>) => Promise<void>;
}

export class BunPluginWorkerHost {
  private readonly bunBinary: string;
  private readonly wireLineMax: number;
  private readonly defaultTimeoutMs: number;
  private readonly maxRssBytes: number;
  private child: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuf = "";
  private seq = 0;
  private readonly pending = new Map<string, PendingCall>();
  private files?: WorkerFiles;
  private starting?: Promise<void>;
  private plugin?: { pluginId: string; entryPath: string; operations: string[] };
  public lastWorkerPid: number | null = null;

  constructor(options?: BunWorkerHostOptions) {
    this.bunBinary = options?.bunBinary ?? (process.env.AIRALOGY_BUN_BIN || "bun");
    this.wireLineMax = options?.wireLineMax ?? 16 * 1024 * 1024;
    this.maxRssBytes = options?.maxRssBytes ?? 256 * 1024 * 1024;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 15_000;
  }

  private resolveWorkerEntry(): string {
    const jsEntry = join(THIS_DIR, "workerEntry.js");
    const tsEntry = join(THIS_DIR, "workerEntry.ts");
    // In vitest/bun direct TS runs THIS_DIR is src/ (workerEntry.ts), in dist/ it's workerEntry.js
    return THIS_DIR.endsWith("src") ? tsEntry : jsEntry;
  }

  async ensureStarted(): Promise<void> {
    if (this.starting) return this.starting;
    if (this.child) return;
    this.starting = this.start().catch(err => {
      const failure = err instanceof OperationError ? err : new OperationError(
        "worker_isolation_unavailable", "Could not start an OS-isolated plugin worker.", { statusCode: 503 },
      );
      this.killWithError(failure);
      throw failure;
    }).finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private async start(): Promise<void> {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return;
    }
    const entry = this.resolveWorkerEntry();
    const files = this.files ??= new WorkerFiles(entry);
    const launcher = join(THIS_DIR, entry.endsWith(".ts") ? "linuxWorkerLauncher.ts" : "linuxWorkerLauncher.js");
    const { file, args } = files.launch(this.bunBinary, launcher);
    const child = spawn(file, args, {
      cwd: files.root,
      stdio: ["pipe", "pipe", "pipe"],
      // Scrubbed minimal environment: NEVER pass DB credentials or secret keys!
      env: {
        PATH: "/usr/bin:/bin",
        HOME: files.root,
        NODE_ENV: "production",
      },
    });
    this.child = child;
    this.lastWorkerPid = child.pid ?? null;
    this.stdoutBuf = "";

    child.stderr.resume(); // Do not block on diagnostics or forward plugin-controlled output.
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (this.child !== child) return;
      this.stdoutBuf += chunk;
      if (Buffer.byteLength(this.stdoutBuf, "utf8") > this.wireLineMax * 2) {
        this.killWithError(new Error("Plugin worker exceeded maximum wire buffer size"));
        return;
      }
      let nlIdx: number;
      while ((nlIdx = this.stdoutBuf.indexOf("\n")) !== -1) {
        const line = this.stdoutBuf.slice(0, nlIdx);
        this.stdoutBuf = this.stdoutBuf.slice(nlIdx + 1);
        if (Buffer.byteLength(line, "utf8") > this.wireLineMax) {
          this.killWithError(new OperationError("frame_too_large", "Plugin frame exceeded its limit."));
          return;
        }
        if (line.trim()) {
          this.handleMessage(line);
        }
      }
    });

    const fail = (error: Error) => {
      if (this.child === child) this.killWithError(error);
    };
    child.on("error", fail);
    child.stdin.on("error", fail);
    // Linux deployment: observe from the parent even when a plugin blocks its event loop.
    // All platforms also check RSS at RPC boundaries in the child.
    if (process.platform === "linux" && child.pid) {
      const monitor = setInterval(async () => {
        if (this.child !== child || !this.pending.size) return;
        const status = await readFile("/proc/" + child.pid + "/status", "utf8").catch(() => "");
        const rss = /^VmRSS:\s+(\d+)/m.exec(status);
        if (rss && Number(rss[1]) * 1024 > this.maxRssBytes) {
          fail(new OperationError("worker_memory_limit", "Plugin worker exceeded its memory limit."));
        }
      }, 100);
      monitor.unref();
      child.once("close", () => clearInterval(monitor));
    }
    child.on("exit", (code) => {
      if (this.child === child) {
        this.child = null;
        this.failAllPending(new Error(`Plugin worker exited unexpectedly (code=${String(code)})`));
      }
    });

    await this.sendRpc("init", { wireLineMax: this.wireLineMax, maxRssBytes: this.maxRssBytes }, 5000);
    if (this.plugin) await this.sendRpc("load_plugin", this.plugin, 10_000);
  }

  private handleMessage(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (msg.type === "host_rpc") {
      const call = this.pending.get(String(msg.call_id));
      if (call) void call.dispatch(msg);
      else void this.handleHostRpc(msg);
      return;
    }
    const id = String(msg.id ?? "");
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (msg.error) {
      const errObj = msg.error as Record<string, unknown>;
      if (errObj.code === "worker_memory_limit") {
        this.killWithError(new OperationError("worker_memory_limit", "Plugin worker exceeded its memory limit."));
      }
      pending.reject(
        new OperationError(
          String(errObj.code ?? "worker_error"),
          String(errObj.message ?? "Plugin worker call failed"),
          {
            statusCode: Number(errObj.statusCode ?? 500),
            details: (errObj.details as Record<string, unknown> | undefined) ?? {},
          },
        ),
      );
    } else {
      pending.resolve(msg.result);
    }
  }

  private async handleHostRpc(msg: Record<string, unknown>): Promise<void> {
    const rpcId = String(msg.rpc_id);
    const callId = String(msg.call_id);
    const method = String(msg.method);
    const params = (msg.params as Record<string, unknown> | undefined) ?? {};
    const pending = this.pending.get(callId);
    const adapter = pending?.hostAdapter;

    const reply = (payload: Record<string, unknown>): void => {
      if (this.child && !this.child.killed && this.child.stdin.writable) {
        this.child.stdin.write(`${JSON.stringify({ type: "host_rpc_reply", rpc_id: rpcId, ...payload })}\n`);
      }
    };

    if (!adapter) {
      reply({ error: { code: "host_unavailable", message: "No active GuardedHostAdapter for call", statusCode: 403 } });
      return;
    }

    try {
      let result: unknown;
      switch (method) {
        case "storage.putDocument":
          result = await adapter.storage.putDocument(
            String(params.collection),
            String(params.docId),
            params.document as Record<string, unknown>,
            params.scope as { orgId?: string | null; projectId?: string | null } | undefined,
          );
          break;
        case "storage.compareAndSet":
          await adapter.storage.compareAndSet(
            String(params.collection),
            String(params.docId),
            params.document as Record<string, unknown>,
            params.options as { expectedRevision: number; orgId: string; projectId: string | null },
          );
          result = { ok: true };
          break;
        case "storage.getDocument":
          result = await adapter.storage.getDocument(String(params.collection), String(params.docId));
          break;
        case "storage.listDocuments":
          result = await adapter.storage.listDocuments(
            String(params.collection),
            params.options as { projectId?: string | null; limit?: number } | undefined,
          );
          break;
        case "storage.queryRows":
          result = await adapter.storage.queryRows(
            String(params.sql),
            params.params as Record<string, unknown> | undefined,
          );
          break;
        case "storage.executeSql":
          result = await adapter.storage.executeSql(
            String(params.sql),
            params.params as Record<string, unknown> | undefined,
          );
          break;
        case "artifacts.putBytes":
          result = await adapter.artifacts.putBytes(
            new Uint8Array(Buffer.from(String(params.dataBase64), "base64")),
            params.params as never,
          );
          break;
        case "artifacts.getMeta":
          result = await adapter.artifacts.getMeta(String(params.artifactId));
          break;
        case "artifacts.readBytes": {
          const bytes = await adapter.artifacts.readBytes(String(params.artifactId));
          result = Buffer.from(bytes).toString("base64");
          break;
        }
        case "artifacts.list":
          result = await adapter.artifacts.list(params.params as never);
          break;
        case "coreRead.getRole":
          result = await adapter.coreRead.getRole(String(params.orgId), String(params.actorId));
          break;
        case "coreRead.getProject":
          result = await adapter.coreRead.getProject(String(params.projectId));
          break;
        case "coreRead.getProtocol":
          result = await adapter.coreRead.getProtocol(
            String(params.projectId),
            String(params.protocolId),
            String(params.version),
          );
          break;
        case "coreRead.getRecord":
          result = await adapter.coreRead.getRecord(
            String(params.projectId),
            String(params.recordId),
            params.revision as number | null | undefined,
          );
          break;
        case "coreRead.getSnapshot":
          result = await adapter.coreRead.getSnapshot(
            String(params.projectId),
            String(params.snapshotId),
          );
          break;
        case "events.emit":
          result = await adapter.events.emit(params as never);
          break;
        case "extensions.list":
          result = adapter.extensions.list(String(params.pointId));
          break;
        case "plugins.query":
          result = await adapter.plugins.query(
            String(params.operationId),
            (params.args as Record<string, unknown>) ?? {},
          );
          break;
        case "plugins.execute":
          result = await adapter.plugins.execute(
            String(params.operationId),
            (params.args as Record<string, unknown>) ?? {},
          );
          break;
        default:
          throw new OperationError("unknown_host_method", `Disallowed host RPC '${method}'`, {
            statusCode: 403,
          });
      }
      reply({ result: result ?? null });
    } catch (exc) {
      const err = exc as Error & { code?: string; statusCode?: number };
      reply({
        error: {
          code: err.code ?? "host_rpc_error",
          message: err.message ?? String(exc),
          statusCode: err.statusCode ?? 500,
        },
      });
    }
  }

  private sendRpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    hostAdapter?: HostAdapter,
  ): Promise<unknown> {
    if (!this.child || !this.child.stdin.writable) {
      return Promise.reject(new Error("Plugin worker is not running"));
    }
    const id = `c_${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.killWithError(new OperationError("worker_timeout", `Plugin worker timed out after ${timeoutMs}ms`, { statusCode: 504 }));
      }, timeoutMs);
      // stdout belongs to the long-lived worker. Restore the invoking
      // request's transaction for every guarded storage callback.
      const dispatch = AsyncLocalStorage.bind((msg: Record<string, unknown>) => this.handleHostRpc(msg));
      this.pending.set(id, { resolve, reject, timer, hostAdapter, dispatch });
      this.child!.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  private failAllPending(err: Error): void {
    for (const [id, item] of this.pending.entries()) {
      clearTimeout(item.timer);
      this.pending.delete(id);
      item.reject(err);
    }
  }

  private killWithError(err: Error): void {
    const child = this.child;
    this.child = null;
    if (child && !child.killed) {
      child.kill("SIGKILL");
    }
    this.failAllPending(err);
  }

  async loadPlugin(pluginId: string, entryPath: string, operations: string[] = [], files: string[] = []): Promise<void> {
    if (this.plugin) {
      if (this.plugin.pluginId !== pluginId) {
        throw new OperationError("invalid_plugin_registration", "Use one worker per plugin.", { statusCode: 422 });
      }
      await this.ensureStarted();
      await this.sendRpc("load_plugin", { ...this.plugin, operations }, 10_000);
      return;
    }
    const snapshot = this.files ??= new WorkerFiles(this.resolveWorkerEntry());
    try {
      const bundle = { pluginId, entryPath: snapshot.stage(entryPath, files), operations };
      await this.ensureStarted();
      await this.sendRpc("load_plugin", bundle, 10_000);
      this.plugin = bundle;
    } catch (error) {
      this.close();
      if (error instanceof OperationError) throw error;
      throw new OperationError("invalid_plugin_registration", "Invalid plugin bundle.", { statusCode: 422 });
    }
  }

  async invokeHandler(
    pluginId: string,
    operationId: string,
    phase: "handler" | "preview" | "prepare" | "commit",
    ctx: OperationContext,
    args: Record<string, unknown>,
    preparedPayload?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>> {
    await this.ensureStarted();
    const res = await this.sendRpc(
      "invoke_handler",
      {
        pluginId,
        operationId,
        phase,
        args,
        preparedPayload,
        ctx: {
          asOf: ctx.asOf,
          actorId: ctx.actorId,
          orgId: ctx.orgId,
          projectId: ctx.projectId,
          sourceChannel: ctx.sourceChannel,
          operationId: ctx.operationId,
          requestKey: ctx.requestKey,
          dryRun: ctx.dryRun,
          readableDomains: [...ctx.readableDomains],
          callChain: [...ctx.callChain],
        },
      },
      timeoutMs ?? this.defaultTimeoutMs,
      ctx.host,
    );
    return (res as Record<string, unknown>) ?? {};
  }

  async validateType(
    pluginId: string,
    typeUri: string,
    value: unknown,
    params: Record<string, unknown>,
    path: string,
    timeoutMs = 5000,
  ): Promise<string[]> {
    await this.ensureStarted();
    const res = (await this.sendRpc(
      "validate_type",
      { pluginId, typeUri, value, params, path },
      timeoutMs,
    )) as { errors: string[] };
    return res.errors ?? [];
  }

  close(): void {
    this.killWithError(new Error("Plugin worker host closed"));
    this.files?.cleanup();
    this.files = undefined;
    this.plugin = undefined;
  }
}
