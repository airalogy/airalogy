/**
 * Dynamic provider discovery, binary detection, scrubbed subprocess environment,
 * and adapter resolution for independent plugins contributing to `airalogy.agents/providers`.
 *
 * Zero hardcoded agent CLIs live in this foundation — enabling or disabling an
 * individual agent plugin (DeepSeek Harness, Claude Code, Codex, Gemini CLI, OpenCode,
 * or third-party agents) immediately updates the active provider registry.
 */

import { spawn } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { AgentProviderAdapter, ExtensionEntry } from "@airalogy/plugin-sdk";

export type AgentProtocol =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "google-generative-ai";

export interface AgentProviderSpec {
  readonly plugin_id: string;
  readonly driver_id: string;
  readonly job_type: string;
  readonly name: string;
  readonly short_name: string;
  readonly binary: string;
  readonly env_binary_var: string;
  readonly protocol: AgentProtocol;
  readonly adapter_entrypoint: string;
  readonly supports_mcp: boolean;
  readonly priority: number;
  readonly web_console_env: string | null;
  readonly description: string;
}

export interface DetectedAgentProvider extends AgentProviderSpec {
  readonly installed: boolean;
  readonly resolved_path: string | null;
  readonly version: string | null;
  readonly web_console_url: string | null;
}

const SAFE_AMBIENT_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TERM",
  "COLORTERM",
  "NO_COLOR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
];

function getEnv(name: string): string {
  return (process.env[name] ?? "").trim();
}

export function buildScrubbedEnv(extra: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of SAFE_AMBIENT_ENV_KEYS) {
    const val = process.env[key];
    if (typeof val === "string" && val.length > 0) {
      out[key] = val;
    }
  }
  const home = homedir();
  const cwdBin = join(process.cwd(), "node_modules", ".bin");
  const extraPaths = [
    cwdBin,
    join(home, ".npm-global", "bin"),
    join(home, ".local", "bin"),
    join(home, ".opencode", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const existingPath = out.PATH ? out.PATH.split(delimiter) : [];
  for (const p of extraPaths) {
    if (!existingPath.includes(p) && existsSync(p)) {
      existingPath.push(p);
    }
  }
  out.PATH = existingPath.join(delimiter);
  out.DO_NOT_TRACK = "1";
  out.CI = "1";
  for (const [k, v] of Object.entries(extra)) {
    out[k] = v;
  }
  return out;
}

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveBinaryPath(binaryName: string, envVarName: string): string | null {
  const envOverride = getEnv(envVarName);
  if (envOverride) {
    if (envOverride.includes("/") || envOverride.includes("\\")) {
      return isExecutableFile(envOverride) ? envOverride : null;
    }
    binaryName = envOverride;
  }

  const home = homedir();
  const cwdBin = join(process.cwd(), "node_modules", ".bin");
  const searchDirs = [
    cwdBin,
    ...(process.env.PATH ? process.env.PATH.split(delimiter) : []),
    join(home, ".npm-global", "bin"),
    join(home, ".local", "bin"),
    join(home, ".opencode", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const seen = new Set<string>();
  for (const dir of searchDirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const candidate = join(dir, binaryName);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function probeBinaryVersion(binaryPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const child = spawn(binaryPath, ["--version"], {
      env: buildScrubbedEnv({}),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(null);
    }, 4_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < 1024) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 1024) stderr += chunk.toString("utf8");
    });
    child.on("error", () => {
      clearTimeout(timer);
      finish(null);
    });
    child.on("close", () => {
      clearTimeout(timer);
      const raw = (stdout || stderr).trim();
      const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? "";
      finish(firstLine ? firstLine.slice(0, 80) : null);
    });
  });
}

export function parseProviderExtension(ext: ExtensionEntry): AgentProviderSpec | null {
  const d = ext.data;
  const driverId = typeof d.driver_id === "string" && d.driver_id.trim() ? d.driver_id.trim() : ext.id;
  const jobType =
    typeof d.job_type === "string" && d.job_type.trim()
      ? d.job_type.trim()
      : `${ext.plugin_id}/run`;
  const binary = typeof d.binary === "string" ? d.binary.trim() : "";
  const envBinaryVar = typeof d.env_binary_var === "string" ? d.env_binary_var.trim() : "";
  const adapterEntrypoint =
    typeof d.adapter_entrypoint === "string" ? d.adapter_entrypoint.trim() : "";
  const protocol = String(d.protocol ?? "openai-completions") as AgentProtocol;
  if (!driverId || !binary || !envBinaryVar || !adapterEntrypoint) return null;

  return {
    plugin_id: ext.plugin_id,
    driver_id: driverId,
    job_type: jobType,
    name: typeof d.name === "string" && d.name.trim() ? d.name.trim() : driverId,
    short_name:
      typeof d.short_name === "string" && d.short_name.trim() ? d.short_name.trim() : driverId,
    binary,
    env_binary_var: envBinaryVar,
    protocol,
    adapter_entrypoint: adapterEntrypoint,
    supports_mcp: Boolean(d.supports_mcp ?? true),
    priority: Number.isFinite(Number(d.priority)) ? Number(d.priority) : 50,
    web_console_env:
      typeof d.web_console_env === "string" && d.web_console_env.trim()
        ? d.web_console_env.trim()
        : null,
    description: typeof d.description === "string" ? d.description : "",
  };
}

export function extractActiveProviders(entries: ReadonlyArray<ExtensionEntry>): AgentProviderSpec[] {
  const list: AgentProviderSpec[] = [];
  for (const ext of entries) {
    const spec = parseProviderExtension(ext);
    if (spec) list.push(spec);
  }
  return list.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.driver_id.localeCompare(b.driver_id);
  });
}

const detectCache = new Map<string, { at: number; item: DetectedAgentProvider }>();
const DETECT_CACHE_TTL_MS = 30_000;

export function clearProviderDetectionCache(): void {
  detectCache.clear();
}

export async function detectProvider(
  spec: AgentProviderSpec,
  options?: { force?: boolean },
): Promise<DetectedAgentProvider> {
  const envOverride = getEnv(spec.env_binary_var);
  const consoleUrl = spec.web_console_env ? getEnv(spec.web_console_env) || null : null;
  const cacheKey = `${spec.plugin_id}:${spec.driver_id}:${envOverride}:${consoleUrl ?? ""}`;
  const now = Date.now();
  const cached = detectCache.get(cacheKey);
  if (!options?.force && cached && now - cached.at < DETECT_CACHE_TTL_MS) {
    return cached.item;
  }

  const resolvedPath = resolveBinaryPath(spec.binary, spec.env_binary_var);
  const version = resolvedPath ? await probeBinaryVersion(resolvedPath) : null;
  const item: DetectedAgentProvider = {
    ...spec,
    installed: Boolean(resolvedPath),
    resolved_path: resolvedPath,
    version,
    web_console_url: consoleUrl,
  };
  detectCache.set(cacheKey, { at: now, item });
  return item;
}

export async function detectAllProviders(
  providers: ReadonlyArray<AgentProviderSpec>,
  options?: { force?: boolean },
): Promise<DetectedAgentProvider[]> {
  return Promise.all(providers.map((p) => detectProvider(p, options)));
}

const adapterRegistry = new Map<string, AgentProviderAdapter>();

export function registerAgentProviderAdapter(
  entrypoint: string,
  adapter: AgentProviderAdapter,
): void {
  adapterRegistry.set(entrypoint, adapter);
}

function isAdapter(candidate: unknown): candidate is AgentProviderAdapter {
  return (
    Boolean(candidate) &&
    typeof candidate === "object" &&
    typeof (candidate as AgentProviderAdapter).prepareCommand === "function" &&
    typeof (candidate as AgentProviderAdapter).parseOutput === "function"
  );
}

async function tryLoadAdapter(
  specifier: string,
  exportName: string,
): Promise<AgentProviderAdapter | null> {
  try {
    const mod = (await import(/* @vite-ignore */ specifier)) as Record<string, unknown>;
    const candidate = mod[exportName];
    return isAdapter(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

export async function resolveProviderAdapter(
  entrypoint: string,
): Promise<AgentProviderAdapter | null> {
  const registered = adapterRegistry.get(entrypoint);
  if (registered) return registered;

  const sepIdx = entrypoint.indexOf(":");
  if (sepIdx <= 0 || sepIdx === entrypoint.length - 1) return null;
  const modName = entrypoint.slice(0, sepIdx);
  const exportName = entrypoint.slice(sepIdx + 1);

  const direct = await tryLoadAdapter(modName, exportName);
  if (direct) {
    adapterRegistry.set(entrypoint, direct);
    return direct;
  }

  // Under strict pnpm workspace isolation, L1 foundation resolves official sibling workspace
  // agent plugins dynamically by package name without hardcoding any agent slug.
  const siblingMatch = /^@airalogy\/plugin-([a-z0-9-]+)$/.exec(modName);
  if (siblingMatch) {
    const slug = siblingMatch[1]!;
    for (const relPath of [`../../${slug}/dist/server.js`, `../../${slug}/src/server.ts`]) {
      const sibling = await tryLoadAdapter(new URL(relPath, import.meta.url).href, exportName);
      if (sibling) {
        adapterRegistry.set(entrypoint, sibling);
        return sibling;
      }
    }
  }
  return null;
}
