/**
 * Tier 2 Zero-Capability QuickJS-WASM Micro-Sandbox (ADR-008).
 *
 * Executes untrusted or AI-generated JS code inside an isolated WASM linear memory space:
 * - Zero filesystem, zero network, zero env/process, zero import/require.
 * - Hard memory limit (setMemoryLimit), call-stack limit (setMaxStackSize),
 *   and wall-clock CPU interrupt handler (setInterruptHandler).
 * - Supports synchronous validators, ts-sandbox assigners, and async MCP `run_code` batch scripts.
 */

import { getQuickJS, type QuickJSWASMModule } from "quickjs-emscripten";
import { WorkerExecutionError, type TsSandboxExecuteParams, type TsSandboxExecutor } from "@airalogy/protocol-kernel";

let qjsModulePromise: Promise<QuickJSWASMModule> | null = null;

async function loadQuickJS(): Promise<QuickJSWASMModule> {
  if (!qjsModulePromise) {
    qjsModulePromise = getQuickJS();
  }
  return qjsModulePromise;
}

export class SandboxViolationError extends Error {
  public readonly code: "timeout" | "memory_limit" | "runtime_error" | "call_limit";

  constructor(
    code: "timeout" | "memory_limit" | "runtime_error" | "call_limit",
    message: string,
  ) {
    super(message);
    this.name = "SandboxViolationError";
    this.code = code;
  }
}

export interface QuickJsLimits {
  timeoutMs?: number;
  memoryMb?: number;
  maxStackKb?: number;
}

export interface McpCodeRunOptions extends QuickJsLimits {
  maxCalls?: number;
  maxConcurrency?: number;
  maxOutputBytes?: number;
}

export interface McpCodeRunResult {
  logs: string[];
  result: unknown;
  callCount: number;
  truncated: boolean;
}

function classifyQuickJsError(rawErr: unknown, timedOut: boolean): SandboxViolationError {
  const text =
    typeof rawErr === "string"
      ? rawErr
      : rawErr && typeof rawErr === "object"
        ? String((rawErr as Record<string, unknown>).message ?? JSON.stringify(rawErr))
        : String(rawErr);

  if (timedOut || /interrupted/i.test(text)) {
    return new SandboxViolationError("timeout", `Sandbox execution timed out: ${text}`);
  }
  if (/out of memory|memory limit/i.test(text)) {
    return new SandboxViolationError("memory_limit", `Sandbox memory limit exceeded: ${text}`);
  }
  return new SandboxViolationError("runtime_error", text);
}

/**
 * Strip lightweight `export default` syntax so user/AI snippets written as ESM
 * `export default (inputs) => ...` run cleanly inside QuickJS script evaluation.
 */
function normalizeCallableSnippet(source: string): string {
  const trimmed = source.trim();
  if (/^export\s+default\s+/.test(trimmed)) {
    return `(${trimmed.replace(/^export\s+default\s+/, "").replace(/;\s*$/, "")})`;
  }
  return `(${trimmed.replace(/;\s*$/, "")})`;
}

export class QuickJsSandbox implements TsSandboxExecutor {
  /**
   * Execute an untrusted pure synchronous function `(arg0, arg1, ...) => json` inside QuickJS-WASM.
   */
  async evalFunction(
    source: string,
    args: unknown[],
    limits?: QuickJsLimits,
  ): Promise<unknown> {
    await this.initialize();
    return this.evalSync(source, args, limits);
  }

  private module?: QuickJSWASMModule;

  async initialize(): Promise<void> {
    this.module ??= await loadQuickJS();
  }

  /** Synchronous type hooks can run after asynchronous host startup. */
  evalSync(source: string, args: unknown[], limits?: QuickJsLimits): unknown {
    const qjs = this.module;
    if (!qjs) throw new SandboxViolationError("runtime_error", "Sandbox not initialized");
    const timeoutMs = limits?.timeoutMs ?? 200;
    const memoryBytes = (limits?.memoryMb ?? 32) * 1024 * 1024;
    const maxStackBytes = (limits?.maxStackKb ?? 512) * 1024;

    const runtime = qjs.newRuntime();
    runtime.setMemoryLimit(memoryBytes);
    runtime.setMaxStackSize(maxStackBytes);

    let timedOut = false;
    const deadline = Date.now() + timeoutMs;
    runtime.setInterruptHandler(() => {
      if (Date.now() > deadline) {
        timedOut = true;
        return true;
      }
      return false;
    });

    const vm = runtime.newContext();
    try {
      const fnExpr = normalizeCallableSnippet(source);
      const argsJson = JSON.stringify(args);
      const wrapper = `
        (() => {
          "use strict";
          const __fn = ${fnExpr};
          if (typeof __fn !== "function") {
            throw new TypeError("Sandbox snippet must evaluate to a function");
          }
          const __args = JSON.parse(${JSON.stringify(argsJson)});
          const __res = __fn(...__args);
          return JSON.stringify(__res === undefined ? null : __res);
        })()
      `;
      const result = vm.evalCode(wrapper, "sandbox.js");
      if (result.error) {
        const dumped = vm.dump(result.error);
        result.error.dispose();
        throw classifyQuickJsError(dumped, timedOut);
      }
      const rawJson = vm.dump(result.value);
      result.value.dispose();
      if (typeof rawJson !== "string") return null;
      return JSON.parse(rawJson) as unknown;
    } finally {
      vm.dispose();
      runtime.dispose();
    }
  }

  /**
   * Tier-2 isolated Type Plugin validator runner (`(value, params, path) => string[]`).
   */
  async runValidator(
    source: string,
    value: unknown,
    params: Record<string, unknown>,
    path: string,
    limits?: QuickJsLimits,
  ): Promise<string[]> {
    const raw = await this.evalFunction(source, [value, params, path], {
      timeoutMs: limits?.timeoutMs ?? 50,
      memoryMb: limits?.memoryMb ?? 32,
      maxStackKb: limits?.maxStackKb ?? 256,
    });
    if (!Array.isArray(raw)) {
      throw new SandboxViolationError(
        "runtime_error",
        `Type validator must return string[], got ${typeof raw}`,
      );
    }
    return raw.map((item) => String(item));
  }

  /**
   * Implements `TsSandboxExecutor` for `@airalogy/protocol-kernel` `ts-sandbox` assigners.
   */
  async execute(params: TsSandboxExecuteParams): Promise<Record<string, unknown>> {
    try {
      const raw = await this.evalFunction(params.source, [params.inputs], {
        timeoutMs: params.timeoutMs,
        memoryMb: params.memoryMb,
      });
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new WorkerExecutionError(
          `ts-sandbox assigner '${params.assignerId}' must return a plain JSON object`,
        );
      }
      return raw as Record<string, unknown>;
    } catch (exc) {
      if (exc instanceof WorkerExecutionError) throw exc;
      throw new WorkerExecutionError(
        `ts-sandbox assigner '${params.assignerId}' failed: ${exc instanceof Error ? exc.message : String(exc)}`,
      );
    }
  }

  /**
   * Magpie-inspired MCP `run_code` batch orchestrator inside QuickJS-WASM:
   * - Exposes ONLY `tools` (Proxy mapping tool names to async host tool calls), `args`, and `console`.
   * - Zero filesystem/network/import/timer access.
   * - Enforces maxCalls (default 50), maxConcurrency (default 8), timeoutMs (default 30s),
   *   memoryMb (default 64 MiB), and output truncation (default 40 KB).
   */
  async runMcpCode(
    code: string,
    toolNames: string[],
    invokeTool: (toolName: string, args: Record<string, unknown>) => Promise<unknown>,
    options?: McpCodeRunOptions & { args?: Record<string, unknown> },
  ): Promise<McpCodeRunResult> {
    const qjs = await loadQuickJS();
    const timeoutMs = options?.timeoutMs ?? 30_000;
    const memoryBytes = (options?.memoryMb ?? 64) * 1024 * 1024;
    const maxStackBytes = (options?.maxStackKb ?? 512) * 1024;
    const maxCalls = options?.maxCalls ?? 50;
    const maxConcurrency = options?.maxConcurrency ?? 8;
    const maxOutputBytes = options?.maxOutputBytes ?? 40_000;

    const runtime = qjs.newRuntime();
    runtime.setMemoryLimit(memoryBytes);
    runtime.setMaxStackSize(maxStackBytes);

    let timedOut = false;
    const deadline = Date.now() + timeoutMs;
    runtime.setInterruptHandler(() => {
      if (Date.now() > deadline) {
        timedOut = true;
        return true;
      }
      return false;
    });

    const vm = runtime.newContext();
    const logs: string[] = [];
    let callCount = 0;
    let activeCalls = 0;
    const pendingHostPromises = new Set<Promise<void>>();
    const waiters: Array<() => void> = [];

    const notifyWaiters = (): void => {
      while (waiters.length > 0) {
        waiters.shift()!();
      }
    };

    const waitNextHostEvent = (): Promise<void> =>
      new Promise<void>((resolve) => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          timedOut = true;
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          timedOut = true;
          resolve();
        }, Math.min(remaining, 250));
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });

    // Semaphore queue for maxConcurrency
    const concurrencyQueue: Array<() => void> = [];
    const acquireSlot = async (): Promise<void> => {
      if (activeCalls < maxConcurrency) {
        activeCalls += 1;
        return;
      }
      await new Promise<void>((resolve) => concurrencyQueue.push(resolve));
      activeCalls += 1;
    };
    const releaseSlot = (): void => {
      activeCalls -= 1;
      const next = concurrencyQueue.shift();
      if (next) next();
    };

    try {
      // Inject console capture
      const logFn = vm.newFunction("__hostLog", (levelHandle, msgHandle) => {
        const level = vm.getString(levelHandle);
        const msg = vm.getString(msgHandle);
        if (logs.length < 200) {
          logs.push(level === "log" ? msg : `[${level}] ${msg}`);
        }
      });
      vm.setProp(vm.global, "__hostLog", logFn);
      logFn.dispose();

      // Inject async host tool bridge returning a QuickJS Promise
      const callToolFn = vm.newFunction("__hostCallTool", (nameHandle, argsJsonHandle) => {
        const toolName = vm.getString(nameHandle);
        const argsJson = vm.getString(argsJsonHandle);
        const deferred = vm.newPromise();

        if (callCount >= maxCalls) {
          const errHandle = vm.newError(
            `run_code call limit (${maxCalls}) exceeded while invoking '${toolName}'`,
          );
          deferred.reject(errHandle);
          errHandle.dispose();
          return deferred.handle;
        }
        callCount += 1;

        let parsedArgs: Record<string, unknown>;
        try {
          const parsed = JSON.parse(argsJson || "{}");
          parsedArgs =
            parsed && typeof parsed === "object" && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : {};
        } catch {
          const errHandle = vm.newError(`Invalid JSON arguments for tool '${toolName}'`);
          deferred.reject(errHandle);
          errHandle.dispose();
          return deferred.handle;
        }

        const hostTask = (async () => {
          await acquireSlot();
          try {
            if (Date.now() > deadline) {
              throw new Error(`run_code timed out before invoking '${toolName}'`);
            }
            const res = await invokeTool(toolName, parsedArgs);
            if (!timedOut) {
              const serialized = JSON.stringify(res === undefined ? null : res);
              const strHandle = vm.newString(serialized);
              deferred.resolve(strHandle);
              strHandle.dispose();
            }
          } catch (exc) {
            if (!timedOut) {
              const errHandle = vm.newError(exc instanceof Error ? exc.message : String(exc));
              deferred.reject(errHandle);
              errHandle.dispose();
            }
          } finally {
            releaseSlot();
            notifyWaiters();
          }
        })();

        pendingHostPromises.add(hostTask);
        void hostTask.finally(() => {
          pendingHostPromises.delete(hostTask);
          notifyWaiters();
        });

        return deferred.handle;
      });
      vm.setProp(vm.global, "__hostCallTool", callToolFn);
      callToolFn.dispose();

      const bootstrap = `
        "use strict";
        const console = Object.freeze({
          log: (...a) => __hostLog("log", a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ")),
          info: (...a) => __hostLog("info", a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ")),
          warn: (...a) => __hostLog("warn", a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ")),
          error: (...a) => __hostLog("error", a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ")),
        });
        const __knownTools = ${JSON.stringify(toolNames)};
        const __makeToolFn = (name) => async (params = {}) => {
          const raw = await __hostCallTool(name, JSON.stringify(params ?? {}));
          return JSON.parse(raw);
        };
        const __toolTarget = Object.create(null);
        for (const name of __knownTools) {
          __toolTarget[name] = __makeToolFn(name);
          const underscored = name.replace(/[.-]/g, "_");
          if (!(underscored in __toolTarget)) {
            __toolTarget[underscored] = __makeToolFn(name);
          }
        }
        const tools = new Proxy(__toolTarget, {
          get(target, prop) {
            if (typeof prop !== "string") return undefined;
            if (prop in target) return target[prop];
            return __makeToolFn(prop);
          },
        });
        const args = JSON.parse(${JSON.stringify(JSON.stringify(options?.args ?? {}))});
        globalThis.__done = false;
        globalThis.__ok = false;
        globalThis.__valueJson = "null";
        globalThis.__errMsg = "";
        (async () => {
          ${code}
        })().then(
          (val) => {
            globalThis.__done = true;
            globalThis.__ok = true;
            globalThis.__valueJson = JSON.stringify(val === undefined ? null : val);
          },
          (err) => {
            globalThis.__done = true;
            globalThis.__ok = false;
            globalThis.__errMsg = err && err.message ? String(err.message) : String(err);
          },
        );
      `;

      const evalRes = vm.evalCode(bootstrap, "mcp_run_code.js");
      if (evalRes.error) {
        const dumped = vm.dump(evalRes.error);
        evalRes.error.dispose();
        throw classifyQuickJsError(dumped, timedOut);
      }
      evalRes.value.dispose();

      // Cooperative event loop driving QuickJS microtasks + async host tool calls
      while (true) {
        for (;;) {
          const jobRes = runtime.executePendingJobs();
          if (jobRes.error) {
            const dumped = vm.dump(jobRes.error);
            jobRes.error.dispose();
            throw classifyQuickJsError(dumped, timedOut);
          }
          if (jobRes.value === 0) break;
        }

        const doneHandle = vm.getProp(vm.global, "__done");
        const isDone = Boolean(vm.dump(doneHandle));
        doneHandle.dispose();
        if (isDone) break;

        if (timedOut || Date.now() > deadline) {
          throw new SandboxViolationError(
            "timeout",
            `run_code exceeded wall-clock timeout (${timeoutMs} ms)`,
          );
        }

        if (pendingHostPromises.size === 0) {
          throw new SandboxViolationError(
            "runtime_error",
            "run_code promise never settled (no pending tool calls remaining)",
          );
        }
        await waitNextHostEvent();
      }

      const okHandle = vm.getProp(vm.global, "__ok");
      const ok = Boolean(vm.dump(okHandle));
      okHandle.dispose();

      if (!ok) {
        const errMsgHandle = vm.getProp(vm.global, "__errMsg");
        const errMsg = vm.getString(errMsgHandle);
        errMsgHandle.dispose();
        throw new SandboxViolationError("runtime_error", errMsg);
      }

      const valJsonHandle = vm.getProp(vm.global, "__valueJson");
      const valJson = vm.getString(valJsonHandle);
      valJsonHandle.dispose();

      let truncated = false;
      let parsedResult: unknown;
      if (Buffer.byteLength(valJson, "utf8") > maxOutputBytes) {
        truncated = true;
        parsedResult = `${valJson.slice(0, maxOutputBytes)}\n... [truncated ${Buffer.byteLength(valJson, "utf8") - maxOutputBytes} bytes]`;
      } else {
        parsedResult = JSON.parse(valJson) as unknown;
      }

      return { logs, result: parsedResult, callCount, truncated };
    } finally {
      timedOut = true;
      vm.dispose();
      runtime.dispose();
    }
  }
}
