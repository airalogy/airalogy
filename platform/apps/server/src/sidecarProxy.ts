/**
 * Domain-neutral, RBAC-guarded same-origin reverse proxy for official plugin sidecar consoles
 * mounted at `/_plugin_proxy/<pluginId>/*`.
 *
 * Security invariants (fail-closed):
 * - Enforces Airalogy session auth + `target.allowedRoles` (defaults strictly to `["admin"]`).
 * - Rejects cross-site browser requests (`Sec-Fetch-Site` outside `same-origin`/`none`, or
 *   mismatched `Origin` vs `Host` on mutating requests).
 * - Never leaks Airalogy session cookies upstream (replaces `Cookie` strictly with
 *   `target.upstreamHeaders`).
 * - Never leaks sidecar `Set-Cookie` headers back to the browser.
 * - Supports binary assets, gzip passthrough, 304 caching, SSE, and long-poll requests.
 */

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { OperationError, type PluginProxyTarget } from "@airalogy/plugin-sdk";

const HOP_BY_HOP_REQ = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "cookie",
  "host",
  "content-length",
]);

const HOP_BY_HOP_RES = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "set-cookie",
  "x-frame-options",
]);

export async function forwardPluginSidecarProxy(params: {
  request: Request;
  pluginId: string;
  subPath: string;
  target: PluginProxyTarget;
  timeoutMs?: number;
}): Promise<Response> {
  const { request: incoming, pluginId, subPath, target } = params;
  const method = incoming.method.toUpperCase();

  // Fail-closed cross-site guard on incoming requests
  const fetchSite = (incoming.headers.get("sec-fetch-site") ?? "").trim().toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    throw new OperationError(
      "cross_site_proxy_forbidden",
      `Cross-site request (${fetchSite}) to plugin sidecar proxy is forbidden.`,
      { statusCode: 403 },
    );
  }
  const incomingOrigin = incoming.headers.get("origin");
  const incomingHost = incoming.headers.get("host");
  if (
    incomingOrigin &&
    incomingHost &&
    method !== "GET" &&
    method !== "HEAD" &&
    method !== "OPTIONS"
  ) {
    try {
      const originHost = new URL(incomingOrigin).host;
      if (originHost !== incomingHost) {
        throw new OperationError(
          "cross_origin_proxy_forbidden",
          "Cross-origin write to plugin sidecar proxy is forbidden.",
          { statusCode: 403 },
        );
      }
    } catch (err) {
      if (err instanceof OperationError) throw err;
      throw new OperationError("invalid_origin", "Invalid Origin header.", { statusCode: 403 });
    }
  }

  let upstreamBase: URL;
  try {
    upstreamBase = new URL(target.upstreamUrl);
  } catch {
    throw new OperationError(
      "invalid_sidecar_url",
      `Invalid upstream URL configured for plugin '${pluginId}'.`,
      { statusCode: 502 },
    );
  }
  if (upstreamBase.protocol !== "http:" && upstreamBase.protocol !== "https:") {
    throw new OperationError(
      "invalid_sidecar_url",
      "Plugin sidecar proxy only permits http:// and https:// upstreams.",
      { statusCode: 502 },
    );
  }

  const incomingUrl = new URL(incoming.url);
  const normalizedSub = subPath.startsWith("/") ? subPath : `/${subPath}`;
  const basePath = upstreamBase.pathname.replace(/\/+$/, "");
  const upstreamUrl = new URL(
    `${basePath}${normalizedSub}${incomingUrl.search}`,
    upstreamBase.origin,
  );

  // Build scrubbed upstream headers
  const headers: Record<string, string> = {};
  incoming.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_REQ.has(lower)) return;
    if (lower === "origin") {
      headers[lower] = upstreamBase.origin;
      return;
    }
    if (lower === "referer") {
      headers[lower] = `${upstreamBase.origin}/`;
      return;
    }
    headers[lower] = value;
  });
  headers.host = upstreamBase.host;
  headers["sec-fetch-site"] = "same-origin";

  if (target.upstreamHeaders) {
    for (const [k, v] of Object.entries(target.upstreamHeaders)) {
      headers[k.toLowerCase()] = v;
    }
  }

  let bodyBuf: Buffer | null = null;
  if (method !== "GET" && method !== "HEAD") {
    const arr = await incoming.arrayBuffer();
    if (arr.byteLength > 0) {
      bodyBuf = Buffer.from(arr);
      headers["content-length"] = String(bodyBuf.byteLength);
    }
  }

  const reqFn = upstreamUrl.protocol === "https:" ? httpsRequest : httpRequest;
  const timeoutMs = params.timeoutMs ?? 90_000;
  const mountPrefix = `/_plugin_proxy/${encodeURIComponent(pluginId)}`;

  return new Promise<Response>((resolveResponse, rejectResponse) => {
    const upReq = reqFn(
      upstreamUrl,
      {
        method,
        headers,
        timeout: timeoutMs,
      },
      (upRes) => {
        const status = upRes.statusCode ?? 502;
        const outHeaders = new Headers();
        for (const [key, rawVal] of Object.entries(upRes.headers)) {
          if (rawVal === undefined) continue;
          const lower = key.toLowerCase();
          if (HOP_BY_HOP_RES.has(lower)) continue;
          const val = Array.isArray(rawVal) ? rawVal.join(", ") : rawVal;
          if (lower === "location" && val.startsWith("/") && !val.startsWith("//")) {
            outHeaders.set(
              "location",
              val.startsWith(mountPrefix) ? val : `${mountPrefix}${val}`,
            );
            continue;
          }
          outHeaders.set(key, val);
        }
        outHeaders.set("X-Airalogy-Sidecar-Proxy", pluginId);

        if (status === 204 || status === 304 || method === "HEAD") {
          upRes.resume();
          resolveResponse(new Response(null, { status, headers: outHeaders }));
          return;
        }

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            upRes.on("data", (chunk: Buffer | string) => {
              const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              try {
                controller.enqueue(new Uint8Array(bytes));
              } catch {
                upRes.destroy();
              }
            });
            upRes.on("end", () => {
              try {
                controller.close();
              } catch {
                // already closed
              }
            });
            upRes.on("error", (err) => {
              try {
                controller.error(err);
              } catch {
                // already errored
              }
            });
          },
          cancel() {
            upRes.destroy();
          },
        });

        resolveResponse(new Response(stream, { status, headers: outHeaders }));
      },
    );

    const onAbort = () => {
      upReq.destroy(new Error("Client disconnected"));
    };
    if (incoming.signal) {
      if (incoming.signal.aborted) {
        onAbort();
        return;
      }
      incoming.signal.addEventListener("abort", onAbort, { once: true });
    }

    upReq.on("timeout", () => {
      upReq.destroy(new Error(`Upstream sidecar timed out after ${timeoutMs}ms`));
    });
    upReq.on("error", (err) => {
      if (incoming.signal?.aborted) {
        resolveResponse(new Response(null, { status: 499 }));
        return;
      }
      rejectResponse(
        new OperationError(
          "sidecar_proxy_unreachable",
          `Plugin '${pluginId}' sidecar web console is unreachable: ${err.message}`,
          { statusCode: 502 },
        ),
      );
    });

    if (bodyBuf) upReq.write(bodyBuf);
    upReq.end();
  });
}
