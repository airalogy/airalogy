/**
 * Child-process entrypoint for Tier-3 Supervised Bun Plugin Worker Host (ADR-008).
 * Communicates with the parent Host over stdin/stdout JSON-Lines with strict wireLineMax framing.
 * Holds ZERO database credentials and proxies all host API calls back to GuardedHostAdapter.
 */

import readline from "node:readline";
import { pathToFileURL } from "node:url";

let wireLineMax = 16 * 1024 * 1024;
let maxRssBytes = Infinity;
const memoryUsage = process.memoryUsage.bind(process);
let rpcSeq = 0;
const pendingParentCalls = new Map<
  string,
  { resolve: (v: unknown) => void; reject: (e: Error) => void }
>();

const loadedPlugins = new Map<string, Record<string, unknown>>();

function writeLine(msg: Record<string, unknown>): void {
  if (memoryUsage().rss > maxRssBytes) {
    process.stdout.write(JSON.stringify({ id: msg.id ?? msg.call_id, error: {
      code: "worker_memory_limit", message: "Plugin worker exceeded its memory limit.", statusCode: 500,
    } }) + "\n");
    return;
  }
  const line = `${JSON.stringify(msg)}\n`;
  if (Buffer.byteLength(line, "utf8") > wireLineMax) {
    const id = msg.id;
    if (id !== undefined) {
      process.stdout.write(
        `${JSON.stringify({ id, error: { code: "frame_too_large", message: `Worker reply exceeded ${wireLineMax} bytes` } })}\n`,
      );
    }
    return;
  }
  process.stdout.write(line);
}

function callHost(callId: string, method: string, params: Record<string, unknown>): Promise<unknown> {
  const rpcId = `h_${++rpcSeq}`;
  return new Promise((resolve, reject) => {
    pendingParentCalls.set(rpcId, { resolve, reject });
    writeLine({ type: "host_rpc", rpc_id: rpcId, call_id: callId, method, params });
  });
}

function createProxiedHost(callId: string) {
  return {
    storage: {
      putDocument: (collection: string, docId: string, document: Record<string, unknown>, scope?: unknown) =>
        callHost(callId, "storage.putDocument", { collection, docId, document, scope }),
      compareAndSet: (collection: string, docId: string, document: Record<string, unknown>, options: unknown) =>
        callHost(callId, "storage.compareAndSet", { collection, docId, document, options }),
      getDocument: (collection: string, docId: string) =>
        callHost(callId, "storage.getDocument", { collection, docId }),
      listDocuments: (collection: string, options?: unknown) =>
        callHost(callId, "storage.listDocuments", { collection, options }),
      queryRows: (sql: string, params?: Record<string, unknown>) =>
        callHost(callId, "storage.queryRows", { sql, params }),
      executeSql: (sql: string, params?: Record<string, unknown>) =>
        callHost(callId, "storage.executeSql", { sql, params }),
    },
    artifacts: {
      putBytes: (data: Uint8Array, params: unknown) =>
        callHost(callId, "artifacts.putBytes", {
          dataBase64: Buffer.from(data).toString("base64"),
          params,
        }),
      getMeta: (artifactId: string) => callHost(callId, "artifacts.getMeta", { artifactId }),
      readBytes: async (artifactId: string) => {
        const b64 = (await callHost(callId, "artifacts.readBytes", { artifactId })) as string;
        return new Uint8Array(Buffer.from(b64, "base64"));
      },
      list: (params: unknown) => callHost(callId, "artifacts.list", { params }),
    },
    coreRead: {
      getRole: (orgId: string, actorId: string) => callHost(callId, "coreRead.getRole", { orgId, actorId }),
      getProject: (projectId: string) => callHost(callId, "coreRead.getProject", { projectId }),
      getProtocol: (projectId: string, protocolId: string, version: string) =>
        callHost(callId, "coreRead.getProtocol", { projectId, protocolId, version }),
      getRecord: (projectId: string, recordId: string, revision?: number | null) =>
        callHost(callId, "coreRead.getRecord", { projectId, recordId, revision }),
      getSnapshot: (projectId: string, snapshotId: string) =>
        callHost(callId, "coreRead.getSnapshot", { projectId, snapshotId }),
    },
    events: {
      emit: (params: Record<string, unknown>) => callHost(callId, "events.emit", params),
    },
    extensions: {
      list: (pointId: string) => callHost(callId, "extensions.list", { pointId }),
    },
    plugins: {
      query: (operationId: string, args: Record<string, unknown>) =>
        callHost(callId, "plugins.query", { operationId, args }),
      execute: (operationId: string, args: Record<string, unknown>) =>
        callHost(callId, "plugins.execute", { operationId, args }),
    },
  };
}

async function handleRequest(msg: Record<string, unknown>): Promise<void> {
  const id = String(msg.id);
  const method = String(msg.method);
  const params = (msg.params as Record<string, unknown> | undefined) ?? {};

  try {
    if (method === "init") {
      maxRssBytes = Number(params.maxRssBytes);
      if (typeof params.wireLineMax === "number") {
        wireLineMax = params.wireLineMax;
      }
      writeLine({ id, result: { pid: process.pid, ready: true } });
      return;
    }

    if (method === "load_plugin") {
      const pluginId = String(params.pluginId);
      const entryPath = String(params.entryPath);
      const mod = (await import(pathToFileURL(entryPath).href)) as Record<string, unknown>;
      const factory = mod.createPlugin ?? mod.default;
      const pluginDef = typeof factory === "function" ? await factory() : mod;
      if (pluginDef?.pluginId && pluginDef.pluginId !== pluginId) throw Error("Worker identity mismatch");
      for (const name of (params.operations as string[])) {
        if (typeof pluginDef?.handlers?.[name] !== "function") throw Error("Missing worker operation " + name);
      }
      loadedPlugins.set(pluginId, pluginDef as Record<string, unknown>);
      writeLine({ id, result: { loaded: true, pluginId } });
      return;
    }

    if (method === "invoke_handler") {
      const pluginId = String(params.pluginId);
      const operationId = String(params.operationId);
      const phase = String(params.phase ?? "handler");
      const args = (params.args as Record<string, unknown>) ?? {};
      const ctxMeta = (params.ctx as Record<string, unknown>) ?? {};
      const preparedPayload = params.preparedPayload as Record<string, unknown> | undefined;

      const pluginDef = loadedPlugins.get(pluginId);
      if (!pluginDef) {
        throw new Error(`Plugin '${pluginId}' is not loaded in worker`);
      }

      const mapKey =
        phase === "prepare"
          ? "prepareHandlers"
          : phase === "commit"
            ? "commitHandlers"
            : phase === "preview"
              ? "previewHandlers"
              : "handlers";
      const fnMap = pluginDef[mapKey] as Record<string, (...a: unknown[]) => unknown> | undefined;
      const fn = fnMap?.[operationId];
      if (typeof fn !== "function") {
        throw new Error(`Handler '${operationId}' (${phase}) not found on plugin '${pluginId}'`);
      }

      const ctx = {
        ...ctxMeta,
        readableDomains: new Set((ctxMeta.readableDomains as string[] | undefined) ?? []),
        host: createProxiedHost(id),
      };
      const result =
        phase === "commit" ? await fn(ctx, args, preparedPayload ?? {}) : await fn(ctx, args);
      writeLine({ id, result });
      return;
    }

    if (method === "validate_type") {
      const pluginId = String(params.pluginId);
      const typeUri = String(params.typeUri);
      const pluginDef = loadedPlugins.get(pluginId);
      if (!pluginDef) throw new Error(`Plugin '${pluginId}' is not loaded in worker`);
      const descriptors = pluginDef.typeDescriptors as
        | Record<string, { validator?: (v: unknown, p: Record<string, unknown>, path: string) => string[] }>
        | undefined;
      const validator = descriptors?.[typeUri]?.validator;
      if (typeof validator !== "function") {
        throw new Error(`Validator for '${typeUri}' not found on plugin '${pluginId}'`);
      }
      const errors = await validator(
        params.value,
        (params.params as Record<string, unknown>) ?? {},
        String(params.path ?? "$"),
      );
      writeLine({ id, result: { errors } });
      return;
    }

    throw new Error(`Unknown worker method '${method}'`);
  } catch (exc) {
    const err = exc as Error & { code?: string; statusCode?: number; details?: unknown };
    writeLine({
      id,
      error: {
        code: err.code ?? "worker_error",
        message: err.message ?? String(exc),
        statusCode: err.statusCode ?? 500,
        details: err.details ?? {},
      },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  if (parsed.type === "host_rpc_reply") {
    const rpcId = String(parsed.rpc_id);
    const waiter = pendingParentCalls.get(rpcId);
    if (!waiter) return;
    pendingParentCalls.delete(rpcId);
    if (parsed.error) {
      const e = parsed.error as Record<string, unknown>;
      const err = new Error(String(e.message ?? "Host RPC failed")) as Error & {
        code?: string;
        statusCode?: number;
      };
      err.code = String(e.code ?? "host_rpc_error");
      err.statusCode = Number(e.statusCode ?? 500);
      waiter.reject(err);
    } else {
      waiter.resolve(parsed.result);
    }
    return;
  }
  void handleRequest(parsed);
});
