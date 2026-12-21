/**
 * Runtime configuration for Airalogy Platform 2.1 TS-Native Server (ADR-008).
 */

import { randomBytes } from "node:crypto";
import { resolve } from "node:path";

export interface PlatformConfig {
  readonly multiInstance?: boolean;
  readonly databaseUrl: string;
  readonly storageDir: string;
  readonly webDistDir: string | null;
  readonly host: string;
  readonly port: number;
  readonly defaultOrgId: string;
  readonly defaultOrgName: string;
  readonly corsOrigins: readonly string[];
  readonly authRequired: boolean;
  readonly sessionCookieName: string;
  readonly sessionTtlDays: number;
  readonly sandboxHmacSecret: string;
  readonly maxArtifactBytes: number;
  readonly version: string;
}

export function createConfig(overrides?: Partial<PlatformConfig>): PlatformConfig {
  const dataRoot = resolve(process.env.AIRALOGY_DATA_DIR || ".airalogy-data");
  const defaultDbUrl = `sqlite:///${resolve(dataRoot, "airalogy2.db")}`;
  const corsRaw = process.env.AIRALOGY_CORS_ORIGINS;
  const corsOrigins = corsRaw
    ? corsRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
      ];

  const multiInstance = overrides?.multiInstance ?? /^(true|1)$/i.test(process.env.AIRALOGY_MULTI_INSTANCE ?? "");
  const sandboxSecret = overrides?.sandboxHmacSecret ?? process.env.AIRALOGY_SANDBOX_HMAC_SECRET;
  const master = process.env.AIRALOGY_SECRET_KEY?.trim();
  if (multiInstance && (!sandboxSecret || !master || sandboxSecret.trim().length < 32 || master.length < 32 ||
      sandboxSecret.trim() === master || master.startsWith("replace-with-") || sandboxSecret.startsWith("replace-with-"))) {
    throw new Error("Multi-instance mode requires distinct shared AIRALOGY_SECRET_KEY and AIRALOGY_SANDBOX_HMAC_SECRET (32+ characters each).");
  }
  return {
    multiInstance,
    databaseUrl: process.env.AIRALOGY_DATABASE_URL || defaultDbUrl,
    storageDir: resolve(dataRoot, "storage"),
    webDistDir: process.env.AIRALOGY_WEB_DIST_DIR
      ? resolve(process.env.AIRALOGY_WEB_DIST_DIR)
      : null,
    host: process.env.AIRALOGY_HOST || "127.0.0.1",
    port: Number(process.env.AIRALOGY_PORT || 8000),
    defaultOrgId: process.env.AIRALOGY_DEFAULT_ORG_ID || "org_demo_lab",
    defaultOrgName: process.env.AIRALOGY_DEFAULT_ORG_NAME || "Demo Research Lab",
    corsOrigins,
    // Only an explicitly embedded test harness can disable account enforcement.
    authRequired: true,
    sessionCookieName: "airalogy_session",
    sessionTtlDays: Math.min(90, Math.max(1, Math.floor(Number(process.env.AIRALOGY_SESSION_TTL_DAYS)) || 14)),
    sandboxHmacSecret: sandboxSecret || randomBytes(32).toString("hex"),
    maxArtifactBytes: Math.max(
      1024,
      Number(process.env.AIRALOGY_MAX_ARTIFACT_BYTES || 25 * 1024 * 1024),
    ),
    version: "2.1.0-alpha.1",
    ...overrides,
  };
}
