/**
 * Airalogy Agent Visual Lens — In-Browser DOM + Shadow-DOM Visual Scene Extractor,
 * Zero-Dependency SVG/Canvas Compositor, and Live Server Sync Bridge.
 *
 * Exposes `window.__AIRALOGY_VISUAL__` for browser-driving agents (Playwright, CDP,
 * Chrome DevTools MCP, OpenCLI) and powers the Topbar "Agent Lens" popover + live MCP/CLI sync.
 *
 * Security invariants:
 *   1. Pierces open Shadow DOM (`el.shadowRoot`) for official/type widgets & pages,
 *      while NEVER piercing opaque-origin `csp-iframe` sandboxes (`/_sandbox/plugin/*`).
 *   2. Redacts `input[type="password"]`, `[data-testid="issued-token-secret"]`,
 *      `aira2_*` tokens, `Bearer ...`, and `sk-*` / `AIza*` API keys before emission.
 */

import { sessionFetch } from "../api.js";

export type ClientVisualElementKind =
  | "topbar"
  | "sidebar-nav"
  | "heading"
  | "card"
  | "stat"
  | "alert"
  | "toast"
  | "modal"
  | "protocol-step"
  | "protocol-check"
  | "widget-slot"
  | "table"
  | "button"
  | "input"
  | "badge"
  | "svg-visual"
  | "canvas-visual"
  | "csp-iframe"
  | "text-block";

export interface ClientVisualElement {
  ref: string;
  kind: ClientVisualElementKind;
  label: string;
  text?: string;
  value?: string;
  bbox: { x: number; y: number; width: number; height: number; in_viewport: boolean };
  state?: {
    active?: boolean;
    disabled?: boolean;
    readonly?: boolean;
    checked?: boolean;
    required?: boolean;
    invalid?: boolean;
    fallback?: boolean;
    shadow_dom?: boolean;
    widget_type?: string;
    widget_mode?: string;
    plugin_id?: string;
  };
  svg_excerpt?: string;
}

export interface ClientVisualSnapshot {
  page: {
    url: string;
    deep_link: string;
    view_id: string;
    sub_mode: string | null;
    title: string;
    org_id: string;
    project_id: string | null;
    project_name: string | null;
    protocol_id: string | null;
    protocol_version: string | null;
    record_id: string | null;
    viewport: {
      width: number;
      height: number;
      scroll_x: number;
      scroll_y: number;
      device_pixel_ratio: number;
    };
  };
  diagnostics: {
    toast: { level: string; message: string } | null;
    modals: string[];
    alerts: Array<{ level: "error" | "warning" | "info"; message: string }>;
    widget_summary: {
      total_slots: number;
      shadow_dom_widgets: number;
      fallback_widgets: number;
      crashed_widgets: number;
      csp_iframes: number;
      charts_and_svgs: number;
    };
  };
  elements: ClientVisualElement[];
  markdown_wireframe: string;
  svg_inline: string;
}

export interface ClientVisualCue {
  cue_id: string;
  kind: "highlight" | "navigate" | "suggest_values";
  tone: "info" | "warning" | "error";
  message: string;
  actor_id?: string;
  target_ref?: string | null;
  target_label?: string | null;
  deep_link?: string | null;
  suggested_values?: Record<string, unknown> | null;
}

export interface SyncedVisualResult {
  session_id: string;
  snapshot_id: string;
  captured_at: string;
  pending_cues?: ClientVisualCue[];
  visual_media: {
    svg_artifact_id: string | null;
    svg_url: string | null;
    png_artifact_id: string | null;
    png_url: string | null;
  };
}

export interface AiralogyWindowVisualBridge {
  readonly version: "1.0";
  capture: () => ClientVisualSnapshot;
  capturePngDataUrl: () => Promise<string | null>;
  copyForAgent: () => Promise<string>;
  pushSnapshot: (options?: { pinned?: boolean; includePng?: boolean }) => Promise<SyncedVisualResult>;
  applyCue: (cue: ClientVisualCue) => void;
  clearCues: () => void;
  isLiveSyncEnabled: () => boolean;
  setLiveSyncEnabled: (enabled: boolean) => void;
}

declare global {
  interface Window {
    __AIRALOGY_VISUAL__?: AiralogyWindowVisualBridge;
  }
}

const SYNC_STORAGE_KEY = "airalogy2.agent_lens_sync";
const SESSION_STORAGE_KEY = "airalogy2.agent_lens_session_id";
const lastCapturedRefElements = new Map<string, Element>();
const lastCapturedLabelElements = new Map<string, Element>();

const SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\baira2_[A-Za-z0-9_-]{10,}\b/g, "aira2_[REDACTED]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, "Bearer [REDACTED]"],
  [/\bsk-[A-Za-z0-9_-]{14,}\b/g, "sk-[REDACTED]"],
  [/\bAIza[0-9A-Za-z_-]{16,}\b/g, "AIza[REDACTED]"],
  [/\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g, "gh_[REDACTED]"],
];

export function redactClientSecrets(raw: string): string {
  if (!raw) return "";
  let out = raw;
  for (const [re, rep] of SECRET_PATTERNS) {
    out = out.replace(re, rep);
  }
  return out;
}

function cleanText(raw: string | null | undefined, maxLen = 160): string {
  if (!raw) return "";
  const norm = redactClientSecrets(raw).replace(/\s+/g, " ").trim();
  return norm.length <= maxLen ? norm : `${norm.slice(0, maxLen - 1)}…`;
}

function escapeXml(raw: string): string {
  return redactClientSecrets(raw)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Collect visible text inside an element AND any nested open ShadowRoots, respecting secret redaction. */
function collectVisibleTextDeep(root: Element | ShadowRoot, maxLen = 180): string {
  const chunks: string[] = [];
  const visit = (node: Node): void => {
    if (chunks.join(" ").length >= maxLen * 2) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.textContent ?? "").trim();
      if (t) chunks.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.matches("[data-private-visual], [data-private-credential]")) return;
    const tag = el.tagName.toLowerCase();
    if (tag === "style" || tag === "script" || tag === "noscript" || tag === "template") return;
    if (el.getAttribute("aria-hidden") === "true" || el.hasAttribute("hidden")) return;
    if (el.getAttribute("data-testid") === "issued-token-secret") {
      chunks.push("[REDACTED_TOKEN_SECRET]");
      return;
    }
    if (el instanceof HTMLInputElement) {
      if (el.type === "password") {
        chunks.push(el.value ? "••••••••" : "");
      } else if (el.type === "checkbox" || el.type === "radio") {
        chunks.push(el.checked ? "[x]" : "[ ]");
      } else if (el.value) {
        chunks.push(el.value);
      }
      return;
    }
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      if (el.value) chunks.push(el.value);
      return;
    }
    if (el.shadowRoot) {
      for (const child of Array.from(el.shadowRoot.childNodes)) visit(child);
    }
    for (const child of Array.from(el.childNodes)) visit(child);
  };
  for (const child of Array.from(root.childNodes)) visit(child);
  return cleanText(chunks.join(" "), maxLen);
}

function summarizeSvgElement(svg: SVGSVGElement): string {
  const texts = Array.from(svg.querySelectorAll("text"))
    .map((t) => (t.textContent ?? "").trim())
    .filter(Boolean)
    .slice(0, 8);
  const circles = svg.querySelectorAll("circle").length;
  const paths = svg.querySelectorAll("path, polyline, polygon, line").length;
  const rects = svg.querySelectorAll("rect").length;
  const vb = svg.getAttribute("viewBox") ?? "";
  const parts: string[] = [];
  if (vb) parts.push(`viewBox=${vb}`);
  if (circles > 0 || paths > 0 || rects > 0) {
    parts.push(`shapes(${circles}c/${paths}p/${rects}r)`);
  }
  if (texts.length > 0) {
    parts.push(`labels: ${texts.join(" · ")}`);
  }
  return cleanText(parts.join(", "), 160) || "vector graphic";
}

function buildCurrentDeepLink(ctx: {
  viewId: string;
  projectId: string | null;
  protocolId: string | null;
  protocolVersion: string | null;
  recordId: string | null;
  subMode: string | null;
}): string {
  const slug = ctx.viewId.replace(/^project_/, "").replaceAll("_", "-");
  const sp = new URLSearchParams();
  if (ctx.projectId) sp.set("project", ctx.projectId);
  if (ctx.protocolId) sp.set("protocol", ctx.protocolId);
  if (ctx.protocolVersion) sp.set("version", ctx.protocolVersion);
  if (ctx.recordId) sp.set("record", ctx.recordId);
  if (ctx.subMode) sp.set("mode", ctx.subMode);
  const qs = sp.toString();
  return `#${slug}${qs ? `?${qs}` : ""}`;
}

function formatClientMarkdownWireframe(snap: Omit<ClientVisualSnapshot, "markdown_wireframe" | "svg_inline">): string {
  const { page, diagnostics, elements } = snap;
  const lines: string[] = [];
  lines.push(`# Airalogy Live Page Visual Context — ${redactClientSecrets(page.title)}`);
  lines.push(`- **View**: \`${page.view_id}\`${page.sub_mode ? ` (\`${page.sub_mode}\`)` : ""} · **Deep Link**: \`${page.url}\``);
  lines.push(
    `- **Viewport**: \`${page.viewport.width}×${page.viewport.height}\` (scroll \`${page.viewport.scroll_x},${page.viewport.scroll_y}\`, DPR \`${page.viewport.device_pixel_ratio}\`)`,
  );
  const ctx: string[] = [`org=\`${page.org_id}\``];
  if (page.project_id) ctx.push(`project=\`${page.project_id}\`${page.project_name ? ` ("${page.project_name}")` : ""}`);
  if (page.protocol_id) ctx.push(`protocol=\`${page.protocol_id}${page.protocol_version ? `@${page.protocol_version}` : ""}\``);
  if (page.record_id) ctx.push(`record=\`${page.record_id}\``);
  lines.push(`- **Context**: ${ctx.join(" · ")}`);

  const ws = diagnostics.widget_summary;
  lines.push(
    `- **Rendered Components**: ${elements.length} element(s) · ${ws.total_slots} widget slot(s) (${ws.shadow_dom_widgets} Shadow-DOM, ${ws.fallback_widgets} fallback, ${ws.crashed_widgets} crashed) · ${ws.charts_and_svgs} SVG/chart(s) · ${ws.csp_iframes} CSP iframe(s)`,
  );

  if (diagnostics.toast || diagnostics.modals.length > 0 || diagnostics.alerts.length > 0) {
    lines.push("");
    lines.push("## Active Visual Alerts & Modals");
    if (diagnostics.toast) {
      lines.push(`- **[TOAST:${diagnostics.toast.level.toUpperCase()}]** ${diagnostics.toast.message}`);
    }
    for (const m of diagnostics.modals) lines.push(`- **[MODAL]** ${m}`);
    for (const a of diagnostics.alerts) lines.push(`- **[!${a.level.toUpperCase()}]** ${a.message}`);
  }

  lines.push("");
  lines.push("## Ordered Visual Elements (`@ref [kind x,y w×h]`)");
  for (const el of elements.slice(0, 75)) {
    const b = el.bbox;
    const box = `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}×${Math.round(b.height)}${b.in_viewport ? "" : " offscreen"}`;
    const flags: string[] = [];
    if (el.state?.widget_type) flags.push(el.state.widget_type);
    if (el.state?.widget_mode) flags.push(`mode=${el.state.widget_mode}`);
    if (el.state?.shadow_dom) flags.push("shadow-dom");
    if (el.state?.fallback) flags.push("fallback");
    if (el.state?.checked !== undefined) flags.push(el.state.checked ? "checked" : "unchecked");
    if (el.state?.invalid) flags.push("INVALID");
    const flagPart = flags.length ? ` (${flags.join(", ")})` : "";
    const valPart = el.value ? ` → \`${el.value}\`` : el.text ? ` — ${el.text}` : "";
    const svgPart = el.svg_excerpt ? ` [SVG: ${el.svg_excerpt}]` : "";
    lines.push(`- \`${el.ref}\` **[${el.kind} ${box}]** ${el.label}${flagPart}${valPart}${svgPart}`);
  }

  return lines.join("\n");
}

function renderClientViewportSvg(snap: Omit<ClientVisualSnapshot, "svg_inline">): string {
  const width = 1280;
  const items = snap.elements.filter((e) => e.kind !== "topbar" && e.kind !== "sidebar-nav");
  const alertH = snap.diagnostics.alerts.length > 0 ? 58 : 0;
  const height = Math.min(1800, Math.max(480, 170 + alertH + items.slice(0, 20).length * 48));
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif">`,
  );
  out.push(`<rect width="${width}" height="${height}" fill="#F8FAFC"/>`);
  out.push(`<rect x="0" y="0" width="224" height="${height}" fill="#0F172A"/>`);
  out.push(`<rect x="16" y="14" width="28" height="28" rx="7" fill="#2563EB"/>`);
  out.push(`<text x="30" y="33" fill="#FFFFFF" font-size="12" font-weight="700" text-anchor="middle">A2</text>`);
  out.push(`<text x="54" y="33" fill="#F8FAFC" font-size="14" font-weight="700">Airalogy Live</text>`);

  // Sidebar items
  const navs = snap.elements.filter((e) => e.kind === "sidebar-nav");
  let ny = 76;
  for (const n of (navs.length > 0 ? navs : [{ label: snap.page.view_id, state: { active: true } }]).slice(0, 9)) {
    if (n.state?.active) {
      out.push(`<rect x="10" y="${ny - 16}" width="204" height="28" rx="7" fill="#1E293B"/>`);
      out.push(`<rect x="10" y="${ny - 11}" width="3" height="18" rx="1.5" fill="#38BDF8"/>`);
    }
    out.push(
      `<text x="24" y="${ny + 2}" fill="${n.state?.active ? "#FFFFFF" : "#94A3B8"}" font-size="12" font-weight="${n.state?.active ? "600" : "400"}">${escapeXml(cleanText(n.label, 24))}</text>`,
    );
    ny += 34;
  }

  // Topbar
  out.push(`<rect x="224" y="0" width="${width - 224}" height="52" fill="#FFFFFF"/>`);
  out.push(`<line x1="224" y1="52" x2="${width}" y2="52" stroke="#E2E8F0"/>`);
  const topbarText = snap.elements.find((e) => e.kind === "topbar")?.text ?? snap.page.title;
  out.push(`<text x="248" y="31" fill="#0F172A" font-size="13" font-weight="600">${escapeXml(cleanText(topbarText, 88))}</text>`);
  out.push(`<rect x="${width - 178}" y="12" width="156" height="26" rx="13" fill="#ECFDF5" stroke="#10B981" stroke-opacity="0.4"/>`);
  out.push(`<text x="${width - 100}" y="29" fill="#047857" font-size="11" font-weight="600" text-anchor="middle">Live Browser Lens</text>`);

  let cy = 70;
  out.push(`<rect x="248" y="${cy}" width="1004" height="54" rx="10" fill="#FFFFFF" stroke="#E2E8F0"/>`);
  out.push(`<text x="266" y="${cy + 23}" fill="#0F172A" font-size="16" font-weight="700">${escapeXml(cleanText(snap.page.title, 74))}</text>`);
  out.push(
    `<text x="266" y="${cy + 42}" fill="#64748B" font-size="11">${escapeXml(cleanText(`${snap.page.deep_link} · ${snap.page.viewport.width}×${snap.page.viewport.height}`, 115))}</text>`,
  );
  cy += 66;

  if (snap.diagnostics.alerts.length > 0) {
    out.push(`<rect x="248" y="${cy}" width="1004" height="44" rx="8" fill="#FEF2F2" stroke="#FCA5A5"/>`);
    out.push(
      `<text x="264" y="${cy + 26}" fill="#B91C1C" font-size="12" font-weight="600">! ${escapeXml(cleanText(snap.diagnostics.alerts[0]!.message, 110))}</text>`,
    );
    cy += 54;
  }

  for (const el of items.slice(0, 20)) {
    const isErr = Boolean(el.state?.invalid) || el.kind === "alert";
    out.push(
      `<rect x="248" y="${cy}" width="1004" height="40" rx="7" fill="${isErr ? "#FFF1F2" : "#FFFFFF"}" stroke="${isErr ? "#FDA4AF" : "#E2E8F0"}"/>`,
    );
    out.push(`<rect x="258" y="${cy + 9}" width="54" height="22" rx="5" fill="#F1F5F9"/>`);
    out.push(`<text x="285" y="${cy + 24}" fill="#475569" font-size="10" font-weight="600" text-anchor="middle">${escapeXml(cleanText(el.ref, 8))}</text>`);
    out.push(`<text x="324" y="${cy + 25}" fill="#0F172A" font-size="12" font-weight="600">${escapeXml(cleanText(el.label, 46))}</text>`);
    const detail = el.value ?? (el.svg_excerpt ? `SVG: ${el.svg_excerpt}` : el.text ?? "");
    if (detail) {
      out.push(
        `<text x="690" y="${cy + 25}" fill="${isErr ? "#BE123C" : "#334155"}" font-size="11">${escapeXml(cleanText(detail, 56))}</text>`,
      );
    }
    out.push(
      `<text x="1238" y="${cy + 24}" fill="#64748B" font-size="10" text-anchor="end">${escapeXml(cleanText(el.state?.widget_type ?? el.kind, 24))}</text>`,
    );
    cy += 46;
  }

  out.push("</svg>");
  return out.join("\n");
}

/**
 * Captures the complete live browser page visual state, traversing Light DOM + all open Shadow DOMs.
 */
export function captureLiveBrowserVisualSnapshot(): ClientVisualSnapshot {
  // A bridge installed by the previous workspace can outlive it during account switching.
  if (document.querySelector("[data-private-account]")) {
    throw new Error("Visual capture is unavailable during sign-in and account recovery.");
  }
  const shellEl = document.querySelector<HTMLElement>(".shell-layout");
  const viewId = shellEl?.getAttribute("data-aira-view") || "project_overview";
  const orgId = shellEl?.getAttribute("data-aira-org-id") || "org_demo_lab";
  const projectId = shellEl?.getAttribute("data-aira-project-id") || null;
  const projectName = shellEl?.getAttribute("data-aira-project-name") || null;

  const subStage = document.querySelector<HTMLElement>(
    "[data-aira-protocol-id], [data-aira-record-id], [data-aira-sub-mode]",
  );
  const protocolId = subStage?.getAttribute("data-aira-protocol-id") || null;
  const protocolVersion = subStage?.getAttribute("data-aira-protocol-version") || null;
  const recordId = subStage?.getAttribute("data-aira-record-id") || null;
  const subMode = subStage?.getAttribute("data-aira-sub-mode") || null;

  const vpWidth = window.innerWidth || 1440;
  const vpHeight = window.innerHeight || 900;
  const hasLayoutEngine =
    document.body.getBoundingClientRect().width > 0 ||
    document.documentElement.getBoundingClientRect().width > 0;

  let syntheticY = 60;
  const computeBox = (el: Element): ClientVisualElement["bbox"] | null => {
    const htmlEl = el as HTMLElement;
    if (htmlEl.hasAttribute("hidden") || htmlEl.getAttribute("aria-hidden") === "true") return null;
    if (typeof window.getComputedStyle === "function") {
      const st = window.getComputedStyle(htmlEl);
      if (st.display === "none" || st.visibility === "hidden") return null;
    }
    const rect = el.getBoundingClientRect();
    if (hasLayoutEngine) {
      if (rect.width < 2 && rect.height < 2) return null;
      const inVp =
        rect.bottom > 0 && rect.right > 0 && rect.top < vpHeight && rect.left < vpWidth;
      return {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        in_viewport: inVp,
      };
    }
    syntheticY += 44;
    return { x: 240, y: syntheticY, width: 920, height: 38, in_viewport: true };
  };

  const elements: ClientVisualElement[] = [];
  lastCapturedRefElements.clear();
  lastCapturedLabelElements.clear();
  const trackNode = (el: Element, item: ClientVisualElement): void => {
    elements.push(item);
    lastCapturedRefElements.set(item.ref, el);
    if (item.label) {
      lastCapturedLabelElements.set(item.label.toLowerCase(), el);
    }
  };
  const modals: string[] = [];
  const alerts: Array<{ level: "error" | "warning" | "info"; message: string }> = [];
  let toast: { level: string; message: string } | null = null;
  let totalSlots = 0;
  let shadowSlots = 0;
  let fallbackSlots = 0;
  let crashedSlots = 0;
  let cspIframes = 0;
  let chartsAndSvgs = 0;
  let seq = 0;
  const nextRef = (prefix = "v"): string => `@${prefix}${++seq}`;

  // Topbar
  const topbarEl = document.querySelector(".topbar");
  if (topbarEl) {
    const box = computeBox(topbarEl);
    if (box) {
      const crumbs = cleanText(topbarEl.querySelector(".breadcrumbs")?.textContent, 120);
      elements.push({
        ref: "@topbar",
        kind: "topbar",
        label: "Topbar",
        text: crumbs || document.title,
        bbox: box,
      });
    }
  }

  // Sidebar items
  for (const navBtn of Array.from(document.querySelectorAll<HTMLElement>(".sidebar .nav-item"))) {
    const box = computeBox(navBtn);
    if (!box) continue;
    const isActive = navBtn.classList.contains("active");
    const label = cleanText(navBtn.getAttribute("title") || navBtn.textContent, 60);
    if (label) {
      elements.push({
        ref: nextRef("nav"),
        kind: "sidebar-nav",
        label,
        bbox: box,
        state: { active: isActive },
      });
    }
  }

  // Active toast
  const toastEl = document.querySelector<HTMLElement>('[data-testid="status-banner"]');
  if (toastEl) {
    const msg = cleanText(toastEl.querySelector(".toast-msg")?.textContent || toastEl.textContent, 200);
    const level = toastEl.classList.contains("toast-error")
      ? "error"
      : toastEl.classList.contains("toast-success")
        ? "success"
        : "info";
    if (msg) toast = { level, message: msg };
  }

  // Recursive Light DOM + Open Shadow DOM walker for main content & modals
  const visited = new Set<Node>();
  const walk = (root: ParentNode, insideShadow = false): void => {
    for (const child of Array.from(root.children)) {
      if (visited.has(child) || child.matches("[data-private-visual], [data-private-credential]")) continue;
      visited.add(child);
      const tag = child.tagName.toLowerCase();
      if (tag === "aside" || tag === "header" || tag === "style" || tag === "script") continue;

      const box = computeBox(child);
      if (!box && !child.shadowRoot) continue;

      // Opaque-origin CSP iframe boundary (NEVER pierce!)
      if (tag === "iframe" && child.getAttribute("data-testid") === "domain-plugin-csp-iframe") {
        cspIframes += 1;
        const pid = child.getAttribute("data-plugin-id") || "third-party-plugin";
        if (box) {
          elements.push({
            ref: nextRef("iframe"),
            kind: "csp-iframe",
            label: `Opaque-Origin CSP Sandbox (${pid})`,
            text: "Isolated third-party plugin UI (allow-scripts without allow-same-origin)",
            bbox: box,
            state: { plugin_id: pid },
          });
        }
        continue;
      }

      // Open modal dialogs
      if (child.getAttribute("role") === "dialog" || child.classList.contains("modal-card")) {
        const heading = cleanText(child.querySelector("h1, h2, h3")?.textContent || child.textContent, 100);
        if (heading) modals.push(heading);
      }

      // Alerts & crashed widget boundaries
      if (
        child.getAttribute("data-slot-error") === "true" ||
        child.getAttribute("role") === "alert" ||
        (child.classList.contains("toast-error") && child.getAttribute("data-testid") !== "status-banner")
      ) {
        const msg = collectVisibleTextDeep(child, 220);
        if (child.getAttribute("data-slot-error") === "true") crashedSlots += 1;
        if (msg) {
          alerts.push({ level: "error", message: msg });
          if (box) {
            elements.push({
              ref: nextRef("err"),
              kind: "alert",
              label: "Visual Error / Alert",
              text: msg,
              bbox: box,
              state: { invalid: true },
            });
          }
        }
        continue;
      }

      // Airalogy Type Plugin / Core Widget Slot
      if (child.classList.contains("widget-slot")) {
        totalSlots += 1;
        const typeUri = child.getAttribute("data-aira-widget-type") || "airalogy.core/unknown";
        const mode = child.getAttribute("data-aira-widget-mode") || "editor";
        const label = child.getAttribute("data-aira-widget-label") || typeUri;
        const isFb = child.getAttribute("data-fallback") === "true";
        const hasShadow = Boolean(child.shadowRoot);
        if (hasShadow) shadowSlots += 1;
        if (isFb) fallbackSlots += 1;

        const valSummary = hasShadow && child.shadowRoot
          ? collectVisibleTextDeep(child.shadowRoot, 160)
          : collectVisibleTextDeep(child, 160);
        const innerSvg = (hasShadow ? child.shadowRoot : child)?.querySelector("svg");
        let svgExcerpt: string | undefined;
        if (innerSvg) {
          chartsAndSvgs += 1;
          svgExcerpt = summarizeSvgElement(innerSvg);
        }

        if (box) {
          trackNode(child, {
            ref: nextRef("slot"),
            kind: "widget-slot",
            label,
            value: valSummary || undefined,
            svg_excerpt: svgExcerpt,
            bbox: box,
            state: {
              widget_type: typeUri,
              widget_mode: mode,
              shadow_dom: hasShadow,
              fallback: isFb,
            },
          });
        }
        continue;
      }

      // Headings
      if (tag === "h1" || tag === "h2" || tag === "h3") {
        const title = cleanText(child.textContent, 120);
        if (title && box) {
          trackNode(child, {
            ref: nextRef("h"),
            kind: "heading",
            label: title,
            bbox: box,
          });
        }
        continue;
      }

      // Data Tables & AG Grid
      if (tag === "table" || child.classList.contains("ag-root-wrapper")) {
        const headers = Array.from(child.querySelectorAll("th, .ag-header-cell-text"))
          .map((h) => cleanText(h.textContent, 36))
          .filter(Boolean)
          .slice(0, 10);
        const rowCount = child.querySelectorAll("tbody tr, .ag-center-cols-container .ag-row").length;
        if (box) {
          elements.push({
            ref: nextRef("tbl"),
            kind: "table",
            label: headers.length > 0 ? `Table [${headers.join(", ")}]` : "Data Table",
            value: `${rowCount} visible row(s)`,
            bbox: box,
          });
        }
        continue;
      }

      // Non-icon SVG Diagrams / Charts (exclude small <= 32px UI icons)
      if (tag === "svg" && child instanceof SVGSVGElement) {
        const isLarge = !hasLayoutEngine
          ? Boolean(child.getAttribute("data-chart") || child.querySelectorAll("text, circle").length >= 2 && Number(child.getAttribute("width") ?? 100) > 36)
          : (box?.width ?? 0) > 40 && (box?.height ?? 0) > 40;
        if (isLarge && box) {
          chartsAndSvgs += 1;
          elements.push({
            ref: nextRef("svg"),
            kind: "svg-visual",
            label: cleanText(child.getAttribute("aria-label") || "SVG Visualization", 80),
            svg_excerpt: summarizeSvgElement(child),
            bbox: box,
            state: { shadow_dom: insideShadow },
          });
          continue;
        }
      }

      // Canvas visualizations
      if (tag === "canvas" && box) {
        chartsAndSvgs += 1;
        elements.push({
          ref: nextRef("canvas"),
          kind: "canvas-visual",
          label: cleanText(child.getAttribute("aria-label") || "Canvas Visual", 80),
          value: `${box.width}×${box.height}px`,
          bbox: box,
          state: { shadow_dom: insideShadow },
        });
        continue;
      }

      // Buttons (skip tiny icon-only chrome buttons to keep scene high-signal)
      if (tag === "button" && !child.classList.contains("icon-btn") && !child.classList.contains("toast-close")) {
        const btnLabel = cleanText(child.textContent || child.getAttribute("aria-label") || child.getAttribute("title"), 80);
        if (btnLabel && box) {
          elements.push({
            ref: nextRef("btn"),
            kind: "button",
            label: btnLabel,
            bbox: box,
            state: {
              disabled: (child as HTMLButtonElement).disabled,
              active: child.classList.contains("active") || child.getAttribute("aria-selected") === "true",
              shadow_dom: insideShadow,
            },
          });
        }
        continue;
      }

      // Standalone Form Inputs outside WidgetSlots (e.g. inside Shadow DOM plugin pages or modals)
      if ((tag === "input" || tag === "textarea" || tag === "select") && box) {
        const inp = child as HTMLInputElement;
        if (inp.type === "hidden") continue;
        const lbl =
          cleanText(
            inp.getAttribute("aria-label") ||
              inp.getAttribute("placeholder") ||
              inp.name ||
              inp.type ||
              tag,
            80,
          ) || "Input";
        const val =
          inp.type === "password"
            ? inp.value
              ? "••••••••"
              : ""
            : inp.type === "checkbox" || inp.type === "radio"
              ? inp.checked
                ? "checked"
                : "unchecked"
              : cleanText(inp.value, 100);
        elements.push({
          ref: nextRef("in"),
          kind: "input",
          label: lbl,
          value: val || undefined,
          bbox: box,
          state: {
            disabled: inp.disabled,
            readonly: inp.readOnly,
            checked: inp.type === "checkbox" || inp.type === "radio" ? inp.checked : undefined,
            shadow_dom: insideShadow,
          },
        });
        continue;
      }

      if (child.shadowRoot) {
        walk(child.shadowRoot, true);
      }
      walk(child, insideShadow);
    }
  };

  walk(document.body, false);

  const mainHeading =
    elements.find((e) => e.kind === "heading")?.label ||
    cleanText(document.querySelector("main h1, main h2")?.textContent, 100) ||
    viewId;
  const deepLink = buildCurrentDeepLink({
    viewId,
    projectId,
    protocolId,
    protocolVersion,
    recordId,
    subMode,
  });
  const baseOrigin = window.location.origin && window.location.origin !== "null" ? window.location.origin : "";
  const fullUrl = `${baseOrigin}${window.location.pathname || "/"}${deepLink}`;

  const baseSnap = {
    page: {
      url: fullUrl,
      deep_link: deepLink,
      view_id: viewId,
      sub_mode: subMode,
      title: mainHeading,
      org_id: orgId,
      project_id: projectId,
      project_name: projectName,
      protocol_id: protocolId,
      protocol_version: protocolVersion,
      record_id: recordId,
      viewport: {
        width: vpWidth,
        height: vpHeight,
        scroll_x: Math.round(window.scrollX || 0),
        scroll_y: Math.round(window.scrollY || 0),
        device_pixel_ratio: Number(window.devicePixelRatio || 1),
      },
    },
    diagnostics: {
      toast,
      modals,
      alerts,
      widget_summary: {
        total_slots: totalSlots,
        shadow_dom_widgets: shadowSlots,
        fallback_widgets: fallbackSlots,
        crashed_widgets: crashedSlots,
        csp_iframes: cspIframes,
        charts_and_svgs: chartsAndSvgs,
      },
    },
    elements,
  };

  const markdownWireframe = formatClientMarkdownWireframe(baseSnap);
  const svgInline = renderClientViewportSvg({ ...baseSnap, markdown_wireframe: markdownWireframe });

  return {
    ...baseSnap,
    markdown_wireframe: markdownWireframe,
    svg_inline: svgInline,
  };
}

/**
 * Rasterizes the captured viewport SVG onto an HTML5 `<canvas>` to yield a real `data:image/png;base64,...`
 * without any third-party screenshot dependency. Returns `null` in non-canvas environments (`happy-dom`).
 */
export async function rasterizeSvgToPngDataUrl(svgMarkup: string): Promise<string | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") return null;
  const canvas = document.createElement("canvas");
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    return null;
  }
  if (!ctx) return null;

  const widthMatch = /width="(\d+)"/.exec(svgMarkup);
  const heightMatch = /height="(\d+)"/.exec(svgMarkup);
  const w = widthMatch ? Number(widthMatch[1]) : 1280;
  const h = heightMatch ? Number(heightMatch[1]) : 720;
  canvas.width = w;
  canvas.height = h;

  const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  return new Promise<string | null>((resolvePng) => {
    const img = new Image();
    const timer = setTimeout(() => resolvePng(null), 1500);
    img.onload = () => {
      clearTimeout(timer);
      try {
        ctx!.fillStyle = "#F8FAFC";
        ctx!.fillRect(0, 0, w, h);
        ctx!.drawImage(img, 0, 0, w, h);
        resolvePng(canvas.toDataURL("image/png"));
      } catch {
        resolvePng(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolvePng(null);
    };
    img.src = svgDataUrl;
  });
}

function getOrCreateSessionId(orgId: string): string | undefined {
  try {
    return window.sessionStorage.getItem(SESSION_STORAGE_KEY + ":" + orgId) || undefined;
  } catch {
    return undefined;
  }
}

function persistSessionId(orgId: string, sid: string): void {
  try {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY + ":" + orgId, sid);
  } catch {
    // ignore private-mode storage block
  }
}

const CUE_HOST_ID = "airalogy-agent-cue-overlay";
let cueCleanupTimer: ReturnType<typeof setTimeout> | null = null;

export function clearVisualCues(): void {
  if (cueCleanupTimer !== null) {
    clearTimeout(cueCleanupTimer);
    cueCleanupTimer = null;
  }
  if (typeof document === "undefined") return;
  document.getElementById(CUE_HOST_ID)?.remove();
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-aira-cue-highlighted='true']"))) {
    el.removeAttribute("data-aira-cue-highlighted");
    el.style.outline = "";
    el.style.outlineOffset = "";
  }
}

export function resolveVisualRef(ref: string) {
  return lastCapturedRefElements.get(ref);
}

function findCueTargetElement(cue: ClientVisualCue): Element | null {
  if (cue.target_ref && lastCapturedRefElements.has(cue.target_ref)) {
    return lastCapturedRefElements.get(cue.target_ref) ?? null;
  }
  if (cue.target_label) {
    const low = cue.target_label.toLowerCase();
    if (lastCapturedLabelElements.has(low)) return lastCapturedLabelElements.get(low) ?? null;
    for (const el of Array.from(document.querySelectorAll("[data-aira-widget-label]"))) {
      if ((el.getAttribute("data-aira-widget-label") ?? "").toLowerCase() === low) return el;
    }
  }
  return null;
}

/**
 * Renders a non-destructive, human-gated visual co-presence cue (`highlight`, `navigate`, `suggest_values`).
 * Never silently submits forms or mutates data without explicit user interaction.
 */
export function applyVisualCue(cue: ClientVisualCue): void {
  if (typeof document === "undefined") return;
  clearVisualCues();

  const toneColors: Record<string, { border: string; bg: string; text: string }> = {
    info: { border: "#2563EB", bg: "#EFF6FF", text: "#1E40AF" },
    warning: { border: "#D97706", bg: "#FFFBEB", text: "#92400E" },
    error: { border: "#DC2626", bg: "#FEF2F2", text: "#991B1B" },
  };
  const palette = toneColors[cue.tone] ?? toneColors.info!;

  const host = document.createElement("div");
  host.id = CUE_HOST_ID;
  host.setAttribute("data-testid", "agent-visual-cue-banner");
  host.setAttribute("data-cue-kind", cue.kind);
  host.style.cssText = [
    "position:fixed",
    "top:62px",
    "right:20px",
    "z-index:95",
    "max-width:420px",
    "border-radius:10px",
    `border:1.5px solid ${palette.border}`,
    `background:${palette.bg}`,
    `color:${palette.text}`,
    "padding:12px 14px",
    "box-shadow:0 16px 32px -12px rgba(15,23,42,0.28)",
    "font-size:13px",
    "line-height:1.45",
  ].join(";");

  const titleEl = document.createElement("div");
  titleEl.style.cssText = "font-weight:700;margin-bottom:4px;display:flex;justify-content:space-between;gap:12px;";
  const kindLabel =
    cue.kind === "highlight"
      ? "Agent Visual Highlight"
      : cue.kind === "navigate"
        ? "Agent Navigation Suggestion"
        : "Agent Value Suggestion";
  const labelSpan = document.createElement("span");
  labelSpan.textContent = kindLabel;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", "Dismiss agent visual cue");
  closeBtn.style.cssText =
    "border:none;background:transparent;cursor:pointer;font-size:16px;line-height:1;color:inherit;padding:0;";
  closeBtn.addEventListener("click", () => clearVisualCues());
  titleEl.appendChild(labelSpan);
  titleEl.appendChild(closeBtn);
  host.appendChild(titleEl);

  const msgEl = document.createElement("div");
  msgEl.textContent = redactClientSecrets(cue.message);
  host.appendChild(msgEl);

  if (cue.kind === "highlight") {
    const target = findCueTargetElement(cue);
    if (target instanceof HTMLElement) {
      target.setAttribute("data-aira-cue-highlighted", "true");
      target.style.outline = `2.5px solid ${palette.border}`;
      target.style.outlineOffset = "3px";
      if (typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  } else if (cue.kind === "navigate" && cue.deep_link) {
    const safeHash = cue.deep_link.trim();
    if (safeHash.startsWith("#") || safeHash.startsWith("/#")) {
      const actions = document.createElement("div");
      actions.style.cssText = "margin-top:8px;display:flex;gap:8px;";
      const goBtn = document.createElement("button");
      goBtn.type = "button";
      goBtn.setAttribute("data-testid", "agent-cue-navigate-btn");
      goBtn.textContent = "Open Suggested Page";
      goBtn.style.cssText = `border:none;border-radius:6px;padding:5px 10px;background:${palette.border};color:#fff;font-size:12px;font-weight:600;cursor:pointer;`;
      goBtn.addEventListener("click", () => {
        window.location.hash = safeHash.startsWith("/#") ? safeHash.slice(1) : safeHash;
        clearVisualCues();
      });
      actions.appendChild(goBtn);
      host.appendChild(actions);
    }
  } else if (cue.kind === "suggest_values" && cue.suggested_values) {
    const pre = document.createElement("pre");
    pre.style.cssText =
      "margin:8px 0 0;padding:8px;border-radius:6px;background:rgba(255,255,255,0.8);font-size:11.5px;overflow:auto;max-height:140px;";
    pre.textContent = redactClientSecrets(JSON.stringify(cue.suggested_values, null, 2));
    host.appendChild(pre);
    const actions = document.createElement("div");
    actions.style.cssText = "margin-top:8px;display:flex;gap:8px;";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.setAttribute("data-testid", "agent-cue-copy-values-btn");
    copyBtn.textContent = "Copy Suggested Values";
    copyBtn.style.cssText = `border:none;border-radius:6px;padding:5px 10px;background:${palette.border};color:#fff;font-size:12px;font-weight:600;cursor:pointer;`;
    copyBtn.addEventListener("click", () => {
      void navigator.clipboard?.writeText(pre.textContent ?? "");
      copyBtn.textContent = "Copied!";
    });
    actions.appendChild(copyBtn);
    host.appendChild(actions);
  }

  document.body.appendChild(host);
  if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
    window.dispatchEvent(new CustomEvent("airalogy:agent-cue", { detail: cue }));
  }
  cueCleanupTimer = setTimeout(() => clearVisualCues(), 12_000);
}

export async function pushVisualSnapshotToServer(options?: {
  pinned?: boolean;
  includePng?: boolean;
  captureRequestId?: string | null;
}): Promise<SyncedVisualResult> {
  const snap = captureLiveBrowserVisualSnapshot();
  const pngDataUrl = options?.includePng ? await rasterizeSvgToPngDataUrl(snap.svg_inline) : null;

  const res = await sessionFetch("/api/visual/sessions/sync", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      session_id: getOrCreateSessionId(snap.page.org_id),
      pinned: Boolean(options?.pinned),
      capture_request_id: options?.captureRequestId ?? null,
      page: snap.page,
      diagnostics: snap.diagnostics,
      elements: snap.elements,
      svg_inline: snap.svg_inline,
      png_base64: pngDataUrl,
    }),
  });
  if (!res.ok) {
    throw new Error(`Visual sync failed (${res.status})`);
  }
  const data = (await res.json()) as SyncedVisualResult & {
    pending_capture_request?: { request_id: string; include_png: boolean } | null;
    pending_cues?: ClientVisualCue[];
  };
  if (data.session_id) persistSessionId(snap.page.org_id, data.session_id);

  if (Array.isArray(data.pending_cues) && data.pending_cues.length > 0) {
    applyVisualCue(data.pending_cues[data.pending_cues.length - 1]!);
  }

  // Immediately fulfill a waiting external MCP/CLI fresh-capture request if one was queued!
  if (data.pending_capture_request && !options?.captureRequestId) {
    void pushVisualSnapshotToServer({
      pinned: false,
      includePng: data.pending_capture_request.include_png,
      captureRequestId: data.pending_capture_request.request_id,
    }).catch(() => {});
  }

  return data;
}

let liveSyncActive = false;
let liveSyncTimer: ReturnType<typeof setInterval> | null = null;
const syncListeners = new Set<(enabled: boolean) => void>();

export function isAgentLiveSyncEnabled(): boolean {
  return liveSyncActive;
}

export function onAgentLiveSyncChange(cb: (enabled: boolean) => void): () => void {
  syncListeners.add(cb);
  return () => syncListeners.delete(cb);
}

export function setAgentLiveSyncEnabled(enabled: boolean): void {
  liveSyncActive = enabled;
  try {
    if (enabled) window.localStorage.setItem(SYNC_STORAGE_KEY, "1");
    else window.localStorage.removeItem(SYNC_STORAGE_KEY);
  } catch {
    // ignore storage restriction
  }
  if (liveSyncTimer !== null) {
    clearInterval(liveSyncTimer);
    liveSyncTimer = null;
  }
  if (enabled) {
    void pushVisualSnapshotToServer({ pinned: false, includePng: false }).catch(() => {});
    liveSyncTimer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void pushVisualSnapshotToServer({ pinned: false, includePng: false }).catch(() => {});
    }, 2500);
  }
  for (const cb of syncListeners) cb(enabled);
}

export function triggerImmediateLiveSyncIfEnabled(): void {
  if (!liveSyncActive) return;
  void pushVisualSnapshotToServer({ pinned: false, includePng: false }).catch(() => {});
}

export function installWindowVisualBridge(): AiralogyWindowVisualBridge {
  if (typeof window === "undefined") {
    throw new Error("installWindowVisualBridge requires a browser window");
  }
  if (window.__AIRALOGY_VISUAL__) return window.__AIRALOGY_VISUAL__;

  const bridge: AiralogyWindowVisualBridge = {
    version: "1.0",
    capture: () => captureLiveBrowserVisualSnapshot(),
    capturePngDataUrl: async () => {
      const snap = captureLiveBrowserVisualSnapshot();
      return rasterizeSvgToPngDataUrl(snap.svg_inline);
    },
    copyForAgent: async () => {
      const snap = captureLiveBrowserVisualSnapshot();
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(snap.markdown_wireframe);
      }
      return snap.markdown_wireframe;
    },
    pushSnapshot: (opts) =>
      pushVisualSnapshotToServer({
        pinned: Boolean(opts?.pinned ?? true),
        includePng: Boolean(opts?.includePng ?? true),
      }),
    applyCue: (cue) => applyVisualCue(cue),
    clearCues: () => clearVisualCues(),
    isLiveSyncEnabled: () => liveSyncActive,
    setLiveSyncEnabled: (enabled) => setAgentLiveSyncEnabled(enabled),
  };

  window.__AIRALOGY_VISUAL__ = bridge;

  // Restore saved preference or URL `?agent_sync=1`
  try {
    const urlSync = window.location.hash.includes("agent_sync=1") || window.location.search.includes("agent_sync=1");
    const savedSync = window.localStorage.getItem(SYNC_STORAGE_KEY) === "1";
    if (urlSync || savedSync) {
      setAgentLiveSyncEnabled(true);
    }
  } catch {
    // ignore
  }

  return bridge;
}
