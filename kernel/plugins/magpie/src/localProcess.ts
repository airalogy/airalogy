/**
 * Native single-binary lifecycle manager for Magpie (`magpie serve --web=...`).
 *
 * Enables lightweight, zero-Docker single-machine usage while remaining 100% compatible
 * with external Docker Compose or remote Magpie deployments:
 * - Auto-detects `AIRALOGY_MAGPIE_BIN`, `PATH`, `~/.local/bin/magpie`, `~/.airalogy/bin/magpie`.
 * - Runs strictly on `127.0.0.1` inside a scrubbed environment (zero Airalogy secret leakage)
 *   with isolated persistent state under `${AIRALOGY_DATA_DIR:-.airalogy-data}/sidecars/magpie`.
 * - Auto-provisions `MAGPIE_WEB_KEY` and an `airalogy-control` local-admin/issuer gateway key
 *   on first boot so the native Magpie Web Console and Airalogy AI Gateway work immediately.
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

const DEFAULT_API_PORT = 13425;
const DEFAULT_WEB_PORT = 13430;
const DEFAULT_DESKTOP_API_URL = "http://127.0.0.1:3425";
const DEFAULT_DESKTOP_WEB_URL = "http://127.0.0.1:3430";
const DESKTOP_PROBE_TTL_MS = 5_000;

export interface DetectedDesktopMagpie {
  readonly detected: boolean;
  readonly url: string;
  readonly web_url: string;
  readonly version: string | null;
  readonly models_count: number;
  readonly first_model: string;
  readonly keyless: boolean;
}

const SAFE_AMBIENT_KEYS = [
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TERM",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
];

export interface LocalMagpieStatus {
  readonly installed: boolean;
  readonly binary_path: string | null;
  readonly version: string | null;
  readonly managed: boolean;
  readonly running: boolean;
  readonly pid: number | null;
  readonly api_port: number;
  readonly web_port: number;
  readonly api_url: string;
  readonly web_url: string;
  readonly data_dir: string;
  readonly started_at: string | null;
  readonly last_error: string | null;
}

export interface StartLocalMagpieOptions {
  readonly apiPort?: number;
  readonly webPort?: number;
  readonly airalogyPublicUrl?: string;
  readonly existingWebKey?: string;
  readonly existingAdminKey?: string;
  readonly dataDir?: string;
  readonly startupTimeoutMs?: number;
}

export interface StartLocalMagpieResult {
  readonly status: LocalMagpieStatus;
  readonly internalUrl: string;
  readonly webUrl: string;
  readonly webKey: string;
  readonly adminKey: string;
  readonly version: string | null;
  readonly alreadyRunning: boolean;
}

interface ManagedMagpieState {
  child: ChildProcess | null;
  binaryPath: string | null;
  apiPort: number;
  webPort: number;
  dataDir: string;
  webKey: string;
  adminKey: string;
  startedAt: string | null;
  lastError: string | null;
  stderrTail: string;
  version: string | null;
}

const state: ManagedMagpieState = {
  child: null,
  binaryPath: null,
  apiPort: DEFAULT_API_PORT,
  webPort: DEFAULT_WEB_PORT,
  dataDir: "",
  webKey: "",
  adminKey: "",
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
  const explicit = getEnv("AIRALOGY_MAGPIE_DATA_DIR");
  if (explicit) return resolve(explicit);
  const root = getEnv("AIRALOGY_DATA_DIR") || ".airalogy-data";
  return resolve(root, "sidecars", "magpie");
}

function defaultApiPort(override?: number): number {
  const raw = override ?? Number(getEnv("AIRALOGY_MAGPIE_LOCAL_PORT") || DEFAULT_API_PORT);
  return Number.isInteger(raw) && raw >= 1024 && raw <= 65535 ? raw : DEFAULT_API_PORT;
}

function defaultWebPort(override?: number): number {
  const raw = override ?? Number(getEnv("AIRALOGY_MAGPIE_LOCAL_WEB_PORT") || DEFAULT_WEB_PORT);
  return Number.isInteger(raw) && raw >= 1024 && raw <= 65535 ? raw : DEFAULT_WEB_PORT;
}

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveLocalMagpieBinary(): string | null {
  const override = getEnv("AIRALOGY_MAGPIE_BIN");
  let binaryName = "magpie";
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
  if (binaryName === "magpie") {
    const macAppBin = "/Applications/magpie.app/Contents/MacOS/magpie";
    if (isExecutable(macAppBin)) return macAppBin;
  }
  return null;
}

export function isLoopbackUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

let desktopProbeCache: {
  targetUrl: string;
  value: DetectedDesktopMagpie | null;
  at: number;
} | null = null;

function resolveDesktopAutoDetectUrl(): string | null {
  const disabledFlag = getEnv("AIRALOGY_MAGPIE_AUTODETECT").toLowerCase();
  if (disabledFlag === "0" || disabledFlag === "false" || disabledFlag === "off") {
    return null;
  }
  const explicit = getEnv("AIRALOGY_MAGPIE_AUTODETECT_URL");
  if (explicit) {
    return explicit.replace(/\/+$/, "");
  }
  // Keep unit/integration tests deterministic when a developer also runs Magpie Desktop locally
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return null;
  }
  return DEFAULT_DESKTOP_API_URL;
}

export function clearDesktopMagpieCache(): void {
  desktopProbeCache = null;
}

export function getCachedDesktopMagpie(): DetectedDesktopMagpie | null {
  const targetUrl = resolveDesktopAutoDetectUrl();
  if (!targetUrl || !desktopProbeCache) return null;
  if (desktopProbeCache.targetUrl !== targetUrl) return null;
  if (isProcessAlive(state.child) && targetUrl === `http://127.0.0.1:${state.apiPort}`) {
    return null;
  }
  return desktopProbeCache.value;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs: number): Promise<T | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": "Airalogy-Magpie-Plugin/2.1" },
      signal: ac.signal,
    });
    if (!resp.ok) return null;
    return (await resp.json().catch(() => null)) as T | null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function probeRunningDesktopMagpie(options?: {
  force?: boolean;
}): Promise<DetectedDesktopMagpie | null> {
  const targetUrl = resolveDesktopAutoDetectUrl();
  if (!targetUrl) {
    desktopProbeCache = null;
    return null;
  }
  if (isProcessAlive(state.child) && targetUrl === `http://127.0.0.1:${state.apiPort}`) {
    return null;
  }

  const now = Date.now();
  if (
    !options?.force &&
    desktopProbeCache &&
    desktopProbeCache.targetUrl === targetUrl &&
    now - desktopProbeCache.at < DESKTOP_PROBE_TTL_MS
  ) {
    return desktopProbeCache.value;
  }

  const hello = await fetchJsonWithTimeout<{ name?: unknown; version?: unknown }>(
    `${targetUrl}/api/hello`,
    600,
  );
  if (!hello || String(hello.name ?? "").toLowerCase() !== "magpie") {
    desktopProbeCache = { targetUrl, value: null, at: Date.now() };
    return null;
  }

  const version = typeof hello.version === "string" && hello.version.trim() ? hello.version.trim() : null;
  let modelsData: Array<{ id?: unknown }> = [];
  const chatModels = await fetchJsonWithTimeout<{ data?: Array<{ id?: unknown }> }>(
    `${targetUrl}/v1/models?kind=chat`,
    1_400,
  );
  if (chatModels && Array.isArray(chatModels.data) && chatModels.data.length > 0) {
    modelsData = chatModels.data;
  } else {
    const allModels = await fetchJsonWithTimeout<{ data?: Array<{ id?: unknown }> }>(
      `${targetUrl}/v1/models`,
      1_400,
    );
    if (allModels && Array.isArray(allModels.data)) {
      modelsData = allModels.data;
    }
  }

  const modelIds = modelsData.map((m) => String(m.id ?? "").trim()).filter(Boolean);
  const detected: DetectedDesktopMagpie = {
    detected: true,
    url: targetUrl,
    web_url: targetUrl === DEFAULT_DESKTOP_API_URL ? DEFAULT_DESKTOP_WEB_URL : "",
    version,
    models_count: modelIds.length,
    first_model: modelIds[0] ?? "",
    keyless: isLoopbackUrl(targetUrl),
  };
  desktopProbeCache = { targetUrl, value: detected, at: Date.now() };
  return detected;
}

function buildIsolatedMagpieEnv(dataDir: string, extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of SAFE_AMBIENT_KEYS) {
    const v = process.env[k];
    if (typeof v === "string" && v.length > 0) out[k] = v;
  }
  const homeDir = join(dataDir, "home");
  const configDir = join(dataDir, "config");
  const cacheDir = join(dataDir, "cache");
  const xdgDataDir = join(dataDir, "data");
  const stateDir = join(dataDir, "state");
  for (const d of [homeDir, configDir, cacheDir, xdgDataDir, stateDir]) {
    mkdirSync(d, { recursive: true });
  }
  return {
    ...out,
    HOME: homeDir,
    XDG_CONFIG_HOME: configDir,
    XDG_CACHE_HOME: cacheDir,
    XDG_DATA_HOME: xdgDataDir,
    XDG_STATE_HOME: stateDir,
    MAGPIE_NO_ACCOUNTS: "1",
    MAGPIE_NO_KEYCHAIN: "1",
    DO_NOT_TRACK: "1",
    ...extra,
  };
}

function runShortCommand(
  command: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs = 8_000,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      resolvePromise({ exitCode, stdout, stderr });
    };
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(124);
    }, timeoutMs);
    child.stdout.on("data", (c: Buffer) => {
      if (stdout.length < 16_384) stdout += c.toString("utf8");
    });
    child.stderr.on("data", (c: Buffer) => {
      if (stderr.length < 16_384) stderr += c.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      stderr += err.message;
      finish(1);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish(typeof code === "number" ? code : 1);
    });
  });
}

let cachedBinaryVersion: { path: string; version: string | null; at: number } | null = null;

async function probeMagpieBinaryVersion(binaryPath: string): Promise<string | null> {
  const now = Date.now();
  if (
    cachedBinaryVersion &&
    cachedBinaryVersion.path === binaryPath &&
    now - cachedBinaryVersion.at < 30_000
  ) {
    return cachedBinaryVersion.version;
  }
  const res = await runShortCommand(binaryPath, ["--version"], { PATH: process.env.PATH ?? "" }, 3_500);
  const raw = (res.stdout || res.stderr).trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
  const version = raw && raw.length <= 80 && !/usage:/i.test(raw) ? raw : null;
  cachedBinaryVersion = { path: binaryPath, version, at: now };
  return version;
}

function readSecretFile(filePath: string): string {
  if (!existsSync(filePath)) return "";
  try {
    return readFileSync(filePath, "utf8").trim();
  } catch {
    return "";
  }
}

function writeSecretFile(filePath: string, value: string): void {
  writeFileSync(filePath, `${value.trim()}\n`, { encoding: "utf8", mode: 0o600 });
}

async function ensureMagpieAdminKey(
  binaryPath: string,
  dataDir: string,
  existingAdminKey?: string,
): Promise<string> {
  if (existingAdminKey && existingAdminKey.trim()) {
    return existingAdminKey.trim();
  }
  const adminKeyFile = join(dataDir, "admin.key");
  const saved = readSecretFile(adminKeyFile);
  if (saved) return saved;

  const env = buildIsolatedMagpieEnv(dataDir);
  const addRes = await runShortCommand(binaryPath, ["gateway-key", "add", "airalogy-control"], env);
  const keyMatch = /(sk-magpie-key-[A-Za-z0-9_-]+)/.exec(`${addRes.stdout}\n${addRes.stderr}`);
  if (!keyMatch) {
    return "";
  }
  const newKey = keyMatch[1]!;

  // Grant admin + issuer privileges so Airalogy can manage providers & issue scoped keys
  const listRes = await runShortCommand(binaryPath, ["gateway-key", "list"], env);
  const line = listRes.stdout
    .split(/\r?\n/)
    .find((l) => l.includes("airalogy-control"));
  const idMatch = line ? /^([a-f0-9]{12,64})\s+/i.exec(line.trim()) : null;
  if (idMatch) {
    const keyId = idMatch[1]!;
    await runShortCommand(binaryPath, ["gateway-key", "admin", keyId, "local"], env);
    await runShortCommand(binaryPath, ["gateway-key", "issuer", keyId, "on"], env);
  }
  writeSecretFile(adminKeyFile, newKey);
  return newKey;
}

function ensureWebKey(dataDir: string, existingWebKey?: string): string {
  if (existingWebKey && existingWebKey.trim().length >= 16) {
    return existingWebKey.trim();
  }
  const webKeyFile = join(dataDir, "web.key");
  const saved = readSecretFile(webKeyFile);
  if (saved.length >= 16) return saved;
  const fresh = randomBytes(16).toString("hex");
  writeSecretFile(webKeyFile, fresh);
  return fresh;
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

async function waitForMagpieHello(
  internalUrl: string,
  child: ChildProcess,
  timeoutMs: number,
): Promise<{ version: string | null }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(child)) {
      throw new Error(
        `Local Magpie process exited prematurely (code=${child.exitCode ?? "unknown"}): ${state.stderrTail.slice(-400)}`,
      );
    }
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 1_200);
      try {
        const resp = await fetch(`${internalUrl}/api/hello`, { signal: ac.signal });
        if (resp.ok) {
          const body = (await resp.json().catch(() => ({}))) as { version?: string };
          return { version: typeof body.version === "string" ? body.version : null };
        }
      } finally {
        clearTimeout(t);
      }
    } catch {
      // retry until deadline
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `Local Magpie did not become ready at ${internalUrl}/api/hello within ${Math.round(timeoutMs / 1000)}s. ${state.stderrTail.slice(-300)}`,
  );
}

export async function getLocalMagpieStatus(): Promise<LocalMagpieStatus> {
  const binaryPath = state.binaryPath || resolveLocalMagpieBinary();
  const running = isProcessAlive(state.child);
  const apiPort = running ? state.apiPort : defaultApiPort();
  const webPort = running ? state.webPort : defaultWebPort();
  const dataDir = running && state.dataDir ? state.dataDir : defaultDataDir();
  const version = running
    ? state.version
    : binaryPath
      ? await probeMagpieBinaryVersion(binaryPath)
      : null;

  return {
    installed: Boolean(binaryPath),
    binary_path: binaryPath,
    version,
    managed: running,
    running,
    pid: running ? (state.child?.pid ?? null) : null,
    api_port: apiPort,
    web_port: webPort,
    api_url: `http://127.0.0.1:${apiPort}`,
    web_url: `http://127.0.0.1:${webPort}`,
    data_dir: dataDir,
    started_at: running ? state.startedAt : null,
    last_error: state.lastError,
  };
}

export async function startLocalMagpie(
  options: StartLocalMagpieOptions = {},
): Promise<StartLocalMagpieResult> {
  const binaryPath = resolveLocalMagpieBinary();
  if (!binaryPath) {
    throw new Error(
      "Local 'magpie' binary was not found in AIRALOGY_MAGPIE_BIN, PATH, ~/.local/bin, or ~/.airalogy/bin.",
    );
  }

  const apiPort = defaultApiPort(options.apiPort);
  const webPort = defaultWebPort(options.webPort);
  if (apiPort === webPort) {
    throw new Error("api_port and web_port must be different ports.");
  }

  if (isProcessAlive(state.child)) {
    const internalUrl = `http://127.0.0.1:${state.apiPort}`;
    const webUrl = `http://127.0.0.1:${state.webPort}`;
    return {
      status: await getLocalMagpieStatus(),
      internalUrl,
      webUrl,
      webKey: state.webKey,
      adminKey: state.adminKey,
      version: state.version,
      alreadyRunning: true,
    };
  }

  const dataDir = defaultDataDir(options.dataDir);
  mkdirSync(dataDir, { recursive: true });

  const webKey = ensureWebKey(dataDir, options.existingWebKey);
  const adminKey = await ensureMagpieAdminKey(binaryPath, dataDir, options.existingAdminKey);
  const publicBase = (
    options.airalogyPublicUrl ||
    getEnv("AIRALOGY_PUBLIC_URL") ||
    "http://127.0.0.1:8000"
  ).replace(/\/+$/, "");

  const env = buildIsolatedMagpieEnv(dataDir, {
    MAGPIE_ADDR: `127.0.0.1:${apiPort}`,
    MAGPIE_WEB_KEY: webKey,
    MAGPIE_WEB_URL: `${publicBase}/_plugin_proxy/airalogy.magpie`,
  });

  state.stderrTail = "";
  state.lastError = null;
  const child = spawn(binaryPath, ["serve", `--web=127.0.0.1:${webPort}`], {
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
        state.lastError = `magpie exited with code ${code}`;
      }
      state.child = null;
      state.startedAt = null;
    }
  });

  state.child = child;
  state.binaryPath = binaryPath;
  state.apiPort = apiPort;
  state.webPort = webPort;
  state.dataDir = dataDir;
  state.webKey = webKey;
  state.adminKey = adminKey;
  state.startedAt = new Date().toISOString();
  registerExitCleanup();

  const internalUrl = `http://127.0.0.1:${apiPort}`;
  const webUrl = `http://127.0.0.1:${webPort}`;
  try {
    const hello = await waitForMagpieHello(internalUrl, child, options.startupTimeoutMs ?? 15_000);
    state.version = hello.version;
    return {
      status: await getLocalMagpieStatus(),
      internalUrl,
      webUrl,
      webKey,
      adminKey,
      version: hello.version,
      alreadyRunning: false,
    };
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err);
    await stopLocalMagpie();
    throw err;
  }
}

export async function stopLocalMagpie(): Promise<{ stopped: boolean; status: LocalMagpieStatus }> {
  const child = state.child;
  if (!child || !isProcessAlive(child)) {
    state.child = null;
    state.startedAt = null;
    return { stopped: false, status: await getLocalMagpieStatus() };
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
  return { stopped: true, status: await getLocalMagpieStatus() };
}
