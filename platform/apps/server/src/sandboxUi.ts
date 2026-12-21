/**
 * Opaque-origin CSP Iframe Plugin UI Sandbox (ADR-008, Magpie-inspired).
 *
 * Serves third-party (`trust_tier = "third_party_worker"`) plugin web pages under
 * `/_sandbox/plugin/<hmac_token>/index.html` with:
 * - `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none';`
 * - Zero `allow-same-origin` -> unique opaque origin (`null`), zero cookie/localStorage/parent DOM access.
 * - Typed `postMessage` bridge back to `web-shell` Host API (`invokeCommand` goes through the parent shell).
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export interface SandboxTokenPayload {
  orgId?: string;
  pluginId: string;
  routeId: string;
  projectId: string | null;
  readOnly?: boolean;
  exp: number;
}

export function signSandboxToken(secret: string, payload: SandboxTokenPayload): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifySandboxToken(secret: string, token: string): SandboxTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const expected = createHmac("sha256", secret).update(body).digest();
  const actual = Buffer.from(sig, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SandboxTokenPayload;
    if (typeof parsed.exp !== "number" || Date.now() > parsed.exp) return null;
    if (typeof parsed.pluginId !== "string" || typeof parsed.routeId !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export const SANDBOX_IFRAME_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; frame-ancestors 'self'";

export function renderSandboxBootstrapHtml(params: {
  pluginId: string;
  routeId: string;
  title: string;
  inlineScript?: string;
  readOnly?: boolean;
}): string {
  const safeTitle = params.title.replace(/[<>&"]/g, (ch) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[ch] ?? ch),
  );
  const pluginScript = params.inlineScript ?? "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    :root { color-scheme: light; font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; padding: 18px 20px; background: #ffffff; color: #18181b; font-size: 14px; line-height: 1.5; }
    .sandbox-badge { font-size: 11.5px; font-weight: 600; color: #475569; margin-bottom: 14px; padding: 4px 10px; border-radius: 999px; background: #f4f3ef; border: 1px solid rgba(24,24,27,0.09); display: inline-flex; align-items: center; gap: 6px; }
    h1 { margin: 0 0 4px; font-size: 22px; font-weight: 650; letter-spacing: -0.02em; font-family: "Newsreader", Georgia, serif; }
    p.sub { margin: 0 0 14px; color: #52525b; font-size: 13.5px; }
    .card { background: #fcfbf9; border: 1px solid rgba(24,24,27,0.1); border-radius: 10px; padding: 14px 16px; margin-bottom: 14px; }
    .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
    label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; font-weight: 600; color: #3f3f46; flex: 1 1 160px; }
    input { height: 34px; padding: 6px 10px; border: 1px solid rgba(24,24,27,0.18); border-radius: 7px; font: inherit; background: #fff; color: #18181b; }
    button { cursor: pointer; height: 34px; border: 1px solid rgba(24,24,27,0.18); border-radius: 7px; padding: 0 13px; background: #fff; color: #18181b; font: inherit; font-size: 13px; font-weight: 600; }
    button:hover:not(:disabled) { background: #f7f6f4; }
    button.primary { background: #18181b; color: #fff; border-color: #18181b; }
    button.primary:hover:not(:disabled) { background: #27272a; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .alert { padding: 9px 12px; border-radius: 8px; background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; font-size: 13px; margin-bottom: 12px; display: none; }
    .alert.show { display: block; }
    .table-wrap { border: 1px solid rgba(24,24,27,0.09); border-radius: 10px; overflow-x: auto; background: #fff; }
    table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
    th { padding: 9px 12px; background: #f7f6f4; color: #52525b; font-size: 12px; font-weight: 600; border-bottom: 1px solid rgba(24,24,27,0.09); }
    td { padding: 9px 12px; border-bottom: 1px solid rgba(24,24,27,0.06); }
    tr:last-child td { border-bottom: 0; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600; }
    .badge-ok { background: #ecfdf5; color: #047857; border: 1px solid rgba(4,120,87,0.2); }
    .badge-warn { background: #fffbeb; color: #b45309; border: 1px solid rgba(180,83,9,0.22); }
    .empty { padding: 20px; text-align: center; color: #71717a; font-size: 13px; }
    pre { background: #0f172a; color: #e2e8f0; padding: 10px; border-radius: 8px; overflow: auto; font-size: 12px; }
    [data-follow-point] { outline: 2px solid #0f766e !important; outline-offset: 4px; }
    ${params.readOnly ? 'form:has([type="submit"]):not([role="search"]) { display: none; }' : ""}
  </style>
</head>
<body>
  <div class="sandbox-badge">Isolated plugin · ${safeTitle}</div>
  <div id="plugin-root"></div>
  <script>
    (function () {
      let pointTimer;
      const sensitive = "[data-private],[data-aira-private],[data-sensitive],dialog,[role=dialog],input[type=password],input[type=file],[autocomplete*=password]";
      function shareFocus(event) {
        if (!event.isTrusted || !event.target.closest || event.target.closest(sensitive)) return;
        const el = event.target.closest("[data-follow-ref]");
        if (!el) return;
        if (event.type === "click" && event.altKey) {
          event.preventDefault();
          event.stopPropagation();
        }
        window.parent.postMessage({ channel: "airalogy-sandbox-v1", type: "focus",
          ref: el.dataset.followRef, label: el.dataset.followLabel }, "*");
      }
      document.addEventListener("focusin", shareFocus, true);
      document.addEventListener("click", shareFocus, true);
      const root = document.getElementById("plugin-root");
      const mounted = new MutationObserver(() => {
        if (!root.childElementCount) return;
        mounted.disconnect();
        window.parent.postMessage({ channel: "airalogy-sandbox-v1", type: "mounted" }, "*");
      });
      mounted.observe(root, { childList: true });
      let nextReqId = 1;
      const pending = new Map();
      window.addEventListener("message", (event) => {
        if (event.source !== window.parent) return;
        const msg = event.data;
        if (!msg || msg.channel !== "airalogy-sandbox-v1") return;
        if (msg.type === "locale" && (msg.locale === "en" || msg.locale === "zh-CN")) {
          document.documentElement.lang = msg.locale;
          window.dispatchEvent(new CustomEvent("airalogy:locale", { detail: msg.locale }));
          return;
        }
        if (msg.type === "locate" && event.ports[0]) {
          // Only exact landmark handles are accepted. Never evaluate a selector or operate a control.
          const items = Array.from(document.querySelectorAll("[data-follow-ref]")).filter(
            el => el.dataset.followRef === msg.ref && el.getClientRects().length && !el.closest(sensitive));
          if (items.length === 1) {
            const el = items[0];
            document.querySelectorAll("[data-follow-point]").forEach(node => node.removeAttribute("data-follow-point"));
            el.setAttribute("data-follow-point", "true");
            clearTimeout(pointTimer);
            pointTimer = setTimeout(() => el.removeAttribute("data-follow-point"), 8000);
          }
          event.ports[0].postMessage({ found: items.length === 1 });
          return;
        }
        if (msg.type === "clearPoint") {
          document.querySelectorAll("[data-follow-point]").forEach(node => node.removeAttribute("data-follow-point"));
          return;
        }
        if (msg.type === "response" && pending.has(msg.id)) {
          const { resolve, reject } = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.ok) resolve(msg.result);
          else reject(new Error(msg.error || "Host command failed"));
        }
      });
      window.AiralogySandboxHost = Object.freeze({
        readOnly: ${Boolean(params.readOnly)},
        get locale() { return document.documentElement.lang || "en"; },
        pluginId: ${JSON.stringify(params.pluginId)},
        routeId: ${JSON.stringify(params.routeId)},
        invokeCommand(operationId, args) {
          return new Promise((resolve, reject) => {
            const id = nextReqId++;
            pending.set(id, { resolve, reject });
            window.parent.postMessage({
              channel: "airalogy-sandbox-v1",
              type: "invokeCommand",
              id,
              operationId,
              args: args || {},
            }, "*");
          });
        },
        notifyHeight() {
          window.parent.postMessage({
            channel: "airalogy-sandbox-v1",
            type: "resize",
            height: document.documentElement.scrollHeight,
          }, "*");
        },
      });
      window.parent.postMessage({ channel: "airalogy-sandbox-v1", type: "ready" }, "*");
    })();
  </script>
  <script>
${pluginScript}
  </script>
</body>
</html>`;
}
