/**
 * Native single-binary lifecycle manager for New API (`new-api --port ...`).
 *
 * Enables lightweight, zero-Docker single-machine usage while remaining 100% compatible
 * with external Docker Compose or remote New API deployments:
 * - Auto-detects `AIRALOGY_NEW_API_BIN`, `PATH`, `~/.local/bin/new-api`, `~/.airalogy/bin/new-api`.
 * - Runs strictly on `127.0.0.1` inside a scrubbed environment (zero Airalogy secret leakage)
 *   with isolated persistent SQLite DB under `${AIRALOGY_DATA_DIR:-.airalogy-data}/sidecars/new-api`.
 * - Persists random `SESSION_SECRET` and `CRYPTO_SECRET` (`0600`) across restarts so sessions
 *   and stored upstream keys survive restarts cleanly.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const DEFAULT_PORT = 13000;

const SAFE_AMBIENT_KEYS = [
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TERM",
  "TZ",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
];

export interface LocalNewApiStatus {
  readonly installed: boolean;
  readonly binary_path: string | null;
  readonly version: string | null;
  readonly managed: boolean;
  readonly running: boolean;
  readonly pid: number | null;
  readonly port: number;
  readonly url: string;
  readonly data_dir: string;
  readonly started_at: string | null;
  readonly last_error: string | null;
}

export interface StartLocalNewApiOptions {
  readonly port?: number;
  readonly dataDir?: string;
  readonly startupTimeoutMs?: number;
}

export interface StartLocalNewApiResult {
  readonly status: LocalNewApiStatus;
  readonly internalUrl: string;
  readonly consoleUrl: string;
  readonly version: string | null;
  readonly alreadyRunning: boolean;
}

interface ManagedNewApiState {
  child: ChildProcess | null;
  binaryPath: string | null;
  port: number;
  dataDir: string;
  startedAt: string | null;
  lastError: string | null;
  stderrTail: string;
  version: string | null;
}

const state: ManagedNewApiState = {
  child: null,
  binaryPath: null,
  port: DEFAULT_PORT,
  dataDir: "",
  startedAt: null,
  lastError: null,
  stderrTail: "",
  version: null,
};

let cleanupRegistered = false;

function getEnv(name: string): string {
  return (process.env[name] ?? "").trim();
}

function defaultDataDir(override?: string): string {
  if (override && override.trim()) return resolve(override.trim());
  const explicit = getEnv("AIRALOGY_NEW_API_DATA_DIR");
  if (explicit) return resolve(explicit);
  const root = getEnv("AIRALOGY_DATA_DIR") || ".airalogy-data";
  return resolve(root, "sidecars", "new-api");
}

function defaultPort(override?: number): number {
  const raw = override ?? Number(getEnv("AIRALOGY_NEW_API_LOCAL_PORT") || DEFAULT_PORT);
  return Number.isInteger(raw) && raw >= 1024 && raw <= 65535 ? raw : DEFAULT_PORT;
}

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveLocalNewApiBinary(): string | null {
  const override = getEnv("AIRALOGY_NEW_API_BIN");
  let binaryName = "new-api";
  if (override) {
    if (override.includes("/") || override.includes("\\")) {
      return isExecutable(override) ? override : null;
    }
    binaryName = override;
  }
  const home = homedir();
  const dirs = [
    ...(process.env.PATH ? process.env.PATH.split(delimiter) : []),
    join(home, ".local", "bin"),
    join(home, ".airalogy", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const candidate = join(dir, binaryName);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function ensureLocalSecrets(dataDir: string): { sessionSecret: string; cryptoSecret: string } {
  const filePath = join(dataDir, "runtime-secrets.json");
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
        session_secret?: string;
        crypto_secret?: string;
      };
      if (parsed.session_secret && parsed.crypto_secret) {
        return {
          sessionSecret: parsed.session_secret,
          cryptoSecret: parsed.crypto_secret,
        };
      }
    } catch {
      // regenerate below
    }
  }
  const sessionSecret = getEnv("NEW_API_SESSION_SECRET") || randomBytes(24).toString("hex");
  const cryptoSecret = getEnv("NEW_API_CRYPTO_SECRET") || randomBytes(24).toString("hex");
  writeFileSync(
    filePath,
    JSON.stringify({ session_secret: sessionSecret, crypto_secret: cryptoSecret }, null, 2),
    { encoding: "utf8", mode: 0o600 },
  );
  return { sessionSecret, cryptoSecret };
}

function buildIsolatedNewApiEnv(dataDir: string, port: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of SAFE_AMBIENT_KEYS) {
    const v = process.env[k];
    if (typeof v === "string" && v.length > 0) out[k] = v;
  }
  const logsDir = join(dataDir, "logs");
  mkdirSync(logsDir, { recursive: true });
  const { sessionSecret, cryptoSecret } = ensureLocalSecrets(dataDir);
  return {
    ...out,
    HOST: "127.0.0.1",
    PORT: String(port),
    SQLITE_PATH: join(dataDir, "new-api.db"),
    DEFAULT_LANGUAGE: getEnv("NEW_API_DEFAULT_LANGUAGE") || "zh-CN",
    SESSION_SECRET: sessionSecret,
    CRYPTO_SECRET: cryptoSecret,
  };
}

function isProcessAlive(child: ChildProcess | null): boolean {
  return Boolean(child && child.exitCode === null && !child.killed);
}

function registerExitCleanup(): void {
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  const killSync = () => {
    const child = state.child;
    if (child && isProcessAlive(child)) {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
  };
  process.once("exit", killSync);
  process.once("SIGINT", killSync);
  process.once("SIGTERM", killSync);
}

async function waitForNewApiStatus(
  internalUrl: string,
  child: ChildProcess,
  timeoutMs: number,
): Promise<{ version: string | null }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(child)) {
      throw new Error(
        `Local New API process exited prematurely (code=${child.exitCode ?? "unknown"}): ${state.stderrTail.slice(-400)}`,
      );
    }
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 1_500);
      try {
        const resp = await fetch(`${internalUrl}/api/status`, { signal: ac.signal });
        if (resp.ok) {
          const body = (await resp.json().catch(() => ({}))) as {
            success?: boolean;
            data?: { version?: string };
          };
          if (body.success !== false) {
            return { version: typeof body.data?.version === "string" ? body.data.version : null };
          }
        }
      } finally {
        clearTimeout(t);
      }
    } catch {
      // retry until deadline
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(
    `Local New API did not become ready at ${internalUrl}/api/status within ${Math.round(timeoutMs / 1000)}s. ${state.stderrTail.slice(-300)}`,
  );
}

export async function getLocalNewApiStatus(): Promise<LocalNewApiStatus> {
  const binaryPath = state.binaryPath || resolveLocalNewApiBinary();
  const running = isProcessAlive(state.child);
  const port = running ? state.port : defaultPort();
  const dataDir = running && state.dataDir ? state.dataDir : defaultDataDir();
  return {
    installed: Boolean(binaryPath),
    binary_path: binaryPath,
    version: running ? state.version : null,
    managed: running,
    running,
    pid: running ? (state.child?.pid ?? null) : null,
    port,
    url: `http://127.0.0.1:${port}`,
    data_dir: dataDir,
    started_at: running ? state.startedAt : null,
    last_error: state.lastError,
  };
}

export async function startLocalNewApi(
  options: StartLocalNewApiOptions = {},
): Promise<StartLocalNewApiResult> {
  const binaryPath = resolveLocalNewApiBinary();
  if (!binaryPath) {
    throw new Error(
      "Local 'new-api' binary was not found in AIRALOGY_NEW_API_BIN, PATH, ~/.local/bin, or ~/.airalogy/bin.",
    );
  }

  const port = defaultPort(options.port);
  if (isProcessAlive(state.child)) {
    const internalUrl = `http://127.0.0.1:${state.port}`;
    return {
      status: await getLocalNewApiStatus(),
      internalUrl,
      consoleUrl: internalUrl,
      version: state.version,
      alreadyRunning: true,
    };
  }

  const dataDir = defaultDataDir(options.dataDir);
  const logsDir = join(dataDir, "logs");
  mkdirSync(logsDir, { recursive: true });
  const env = buildIsolatedNewApiEnv(dataDir, port);

  state.stderrTail = "";
  state.lastError = null;
  const child = spawn(binaryPath, ["--port", String(port), "--log-dir", logsDir], {
    cwd: dataDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const appendLog = (chunk: Buffer) => {
    const next = state.stderrTail + chunk.toString("utf8");
    state.stderrTail = next.length > 4_000 ? next.slice(-4_000) : next;
  };
  child.stdout.on("data", appendLog);
  child.stderr.on("data", appendLog);
  child.on("exit", (code) => {
    if (state.child === child) {
      if (code !== 0 && code !== null) {
        state.lastError = `new-api exited with code ${code}`;
      }
      state.child = null;
      state.startedAt = null;
    }
  });

  state.child = child;
  state.binaryPath = binaryPath;
  state.port = port;
  state.dataDir = dataDir;
  state.startedAt = new Date().toISOString();
  registerExitCleanup();

  const internalUrl = `http://127.0.0.1:${port}`;
  try {
    const statusRes = await waitForNewApiStatus(
      internalUrl,
      child,
      options.startupTimeoutMs ?? 20_000,
    );
    state.version = statusRes.version;
    return {
      status: await getLocalNewApiStatus(),
      internalUrl,
      consoleUrl: internalUrl,
      version: statusRes.version,
      alreadyRunning: false,
    };
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err);
    await stopLocalNewApi();
    throw err;
  }
}

export async function stopLocalNewApi(): Promise<{ stopped: boolean; status: LocalNewApiStatus }> {
  const child = state.child;
  if (!child || !isProcessAlive(child)) {
    state.child = null;
    state.startedAt = null;
    return { stopped: false, status: await getLocalNewApiStatus() };
  }
  await new Promise<void>((resolveStop) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolveStop();
    };
    child.once("exit", finish);
    try {
      child.kill("SIGTERM");
    } catch {
      finish();
      return;
    }
    setTimeout(() => {
      if (!done) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        setTimeout(finish, 300);
      }
    }, 3_000).unref?.();
  });
  state.child = null;
  state.startedAt = null;
  return { stopped: true, status: await getLocalNewApiStatus() };
}
