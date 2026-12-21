/**
 * Reusable Server Launcher (`startServer`, Bun.serve primary with @hono/node-server fallback).
 */

import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { createConfig, type PlatformConfig } from "./config.js";
import type { PlatformRuntimeOptions } from "./runtime.js";

function autoDetectWebDist(): string | null {
  if (process.env.AIRALOGY_WEB_DIST_DIR) return resolve(process.env.AIRALOGY_WEB_DIST_DIR);
  const candidates = [resolve(process.cwd(), "packages", "web-shell", "dist")];
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    candidates.unshift(resolve(here, "..", "..", "..", "packages", "web-shell", "dist"));
  } catch {
    // ignore inside virtual single-binary bundle
  }
  for (const c of candidates) {
    if (existsSync(resolve(c, "index.html"))) return c;
  }
  return null;
}

export async function startServer(
  overrides?: Partial<PlatformConfig>,
  runtimeOptions?: PlatformRuntimeOptions,
): Promise<{ stop: () => Promise<void>; url: string }> {
  const cfg = createConfig({
    webDistDir: overrides?.webDistDir !== undefined ? overrides.webDistDir : autoDetectWebDist(),
    ...overrides,
    authRequired: true,
  });
  const handle = createApp(cfg, { autoDiscoverPlugins: true, ...runtimeOptions });
  await handle.startup();

  const bunGlobal = (
    globalThis as unknown as {
      Bun?: {
        serve(opts: {
          hostname: string;
          port: number;
          idleTimeout?: number;
          fetch: (req: Request) => Response | Promise<Response>;
        }): { stop(closeActive?: boolean): void; port: number };
      };
    }
  ).Bun;

  if (bunGlobal) {
    const server = bunGlobal.serve({
      hostname: cfg.host,
      port: cfg.port,
      idleTimeout: 120,
      fetch: handle.app.fetch,
    });
    const url = `http://${cfg.host}:${server.port}`;
    console.log(
      `[airalogy] TS-native server listening on ${url} (runtime=bun, db=${handle.runtime.db.dialect}, web=${cfg.webDistDir ? "embedded" : "api-only"})`,
    );
    return {
      url,
      stop: async () => {
        server.stop(true);
        await handle.shutdown();
      },
    };
  }

  const { serve } = await import("@hono/node-server");
  const nodeServer = serve({
    fetch: handle.app.fetch,
    hostname: cfg.host,
    port: cfg.port,
  });
  const url = `http://${cfg.host}:${cfg.port}`;
  console.log(
    `[airalogy] TS-native server listening on ${url} (runtime=node, db=${handle.runtime.db.dialect}, web=${cfg.webDistDir ? "embedded" : "api-only"})`,
  );
  return {
    url,
    stop: async () => {
      await new Promise<void>((res) => nodeServer.close(() => res()));
      await handle.shutdown();
    },
  };
}
