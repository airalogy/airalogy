/**
 * Agent Visual Context & Headless Page Renderer ("Agent Visual Lens").
 *
 * Bridges live Web Shell visual state (Light DOM + Shadow DOM + Canvas/SVG) and
 * deterministic headless page/notebook rendering to external AI agents via:
 *   - Core operations (`ui.get_active_page`, `ui.render_page`, `ui.list_snapshots`, `ui.get_snapshot`)
 *   - Multimodal Streamable HTTP MCP (`/api/mcp` returning `{ type: "image" }` + `{ type: "text" }`)
 *   - REST endpoints (`/api/visual/*`)
 *   - Unified CLI (`airalogy visual inspect | active | render`)
 *
 * Security invariants (Fail-Closed, ADR-008):
 *   1. Secret redaction strips scoped tokens (`aira2_*`), Bearer headers, and API keys (`sk-*`, `AIza*`).
 *   2. TokenGrantEnvelope scope guard enforces org, `project_scope`, and required domain read grants
 *      before returning any live browser tab or headlessly rendered page snapshot.
 *   3. Optional headless browser screenshot strictly restricts navigation to the local platform origin
 *      (zero arbitrary external URL / SSRF surface).
 */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { zlibSync } from "fflate";
import { ACCESS_RANK, type ExtensionHost } from "@airalogy/extension-host";
import { newUlidId, OperationError, utcNowIso } from "@airalogy/plugin-sdk";
import { RecordEngine, TypeRegistry, verifyRevisionChain } from "@airalogy/protocol-kernel";
import type { Database } from "./db.js";
import { FollowViewHub } from "./followView.js";
import type { LocalArtifactStore, SqlOperationStore } from "./storage.js";

export type VisualSnapshotSource = "live_browser" | "headless_render" | "headless_browser";

export type VisualElementKind =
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

export interface VisualBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
  in_viewport: boolean;
}

export interface VisualElementState {
  active?: boolean;
  disabled?: boolean;
  readonly?: boolean;
  checked?: boolean;
  required?: boolean;
  invalid?: boolean;
  derived?: boolean;
  stale?: boolean;
  fallback?: boolean;
  shadow_dom?: boolean;
  widget_type?: string;
  widget_mode?: string;
  plugin_id?: string;
}

export interface VisualElementNode {
  ref: string;
  kind: VisualElementKind;
  label: string;
  text?: string;
  value?: string;
  bbox: VisualBoundingBox;
  state?: VisualElementState;
  svg_excerpt?: string;
}

export interface VisualAlertItem {
  level: "error" | "warning" | "info";
  code?: string;
  path?: string;
  message: string;
}

export interface VisualWidgetSummary {
  total_slots: number;
  shadow_dom_widgets: number;
  fallback_widgets: number;
  crashed_widgets: number;
  csp_iframes: number;
  charts_and_svgs: number;
}

export interface VisualDiagnostics {
  toast: { level: string; message: string } | null;
  modals: string[];
  alerts: VisualAlertItem[];
  widget_summary: VisualWidgetSummary;
}

export interface VisualPageContext {
  url: string;
  deep_link: string;
  view_id: string;
  sub_mode?: string | null;
  title: string;
  org_id: string;
  project_id?: string | null;
  project_name?: string | null;
  protocol_id?: string | null;
  protocol_version?: string | null;
  record_id?: string | null;
  record_revision?: number | null;
  lifecycle_state?: string | null;
  viewport: {
    width: number;
    height: number;
    scroll_x: number;
    scroll_y: number;
    device_pixel_ratio: number;
  };
}

export interface VisualMcpImageBlock {
  mimeType: string;
  data: string;
}

export interface VisualMediaLinks {
  svg_artifact_id?: string | null;
  svg_url?: string | null;
  png_artifact_id?: string | null;
  png_url?: string | null;
  svg_inline?: string | null;
  _mcp_images?: VisualMcpImageBlock[];
}

export interface VisualSnapshot {
  snapshot_id: string;
  source: VisualSnapshotSource;
  session_id?: string | null;
  captured_at: string;
  created_by: string;
  pinned: boolean;
  page: VisualPageContext;
  diagnostics: VisualDiagnostics;
  elements: VisualElementNode[];
  markdown_wireframe: string;
  visual_media: VisualMediaLinks;
}

const SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\baira2_[A-Za-z0-9_-]{10,}\b/g, "aira2_[REDACTED]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, "Bearer [REDACTED]"],
  [/\bsk-[A-Za-z0-9_-]{14,}\b/g, "sk-[REDACTED]"],
  [/\bAIza[0-9A-Za-z_-]{16,}\b/g, "AIza[REDACTED]"],
  [/\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g, "gh_[REDACTED]"],
];

/** Fail-closed secret scrubbing across all visual text, values, and wireframes. */
export function redactVisualSecrets(input: string): string {
  if (!input) return "";
  let out = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function truncateText(text: string, maxLen = 180): string {
  const cleaned = redactVisualSecrets(text).replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function charDisplayWidth(cp: number): number {
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0xfe00 && cp <= 0xfe0f)
  ) {
    return 0;
  }
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3ffff)
  ) {
    return 2;
  }
  return 1;
}

/** Truncate text using approximate terminal/visual columns so CJK glyphs do not overflow narrow SVG columns. */
function truncateDisplayWidth(text: string, maxCols: number): string {
  const cleaned = redactVisualSecrets(text).replace(/\s+/g, " ").trim();
  if (maxCols <= 1) return cleaned ? "…" : "";
  let total = 0;
  for (const ch of cleaned) {
    total += charDisplayWidth(ch.codePointAt(0) ?? 0);
  }
  if (total <= maxCols) return cleaned;
  let used = 0;
  let out = "";
  const budget = maxCols - 1; // reserve 1 column for ellipsis
  for (const ch of cleaned) {
    const w = charDisplayWidth(ch.codePointAt(0) ?? 0);
    if (used + w > budget) break;
    out += ch;
    used += w;
  }
  return `${out}…`;
}

function escapeXml(raw: string): string {
  return redactVisualSecrets(raw)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function summarizeValue(val: unknown): string {
  if (val === undefined || val === null) return "—";
  if (typeof val === "string") return truncateText(val, 120) || '""';
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) return `[${val.length} row(s)]`;
  if (typeof val === "object") {
    const rec = val as Record<string, unknown>;
    if (typeof rec.type_uri === "string") {
      if (rec.type_uri === "airalogy.bio/dna-sequence") {
        const seq = String(rec.sequence ?? "");
        const topo = String(rec.topology ?? "linear");
        const anns = Array.isArray(rec.annotations) ? rec.annotations.length : 0;
        return `DNA (${topo}, ${seq.length} bp, ${anns} feature(s))`;
      }
      if (rec.type_uri === "airalogy.timer/countdown") {
        return `Timer ${Number(rec.elapsed_seconds ?? 0)}s / ${Number(rec.target_seconds ?? 0)}s`;
      }
      if (rec.type_uri === "airalogy.measure/reading" || "value" in rec) {
        return `${String(rec.value ?? "—")}${rec.unit ? ` ${String(rec.unit)}` : ""}`;
      }
      if (rec.type_uri === "airalogy.core/file" || "filename" in rec) {
        return `File: ${String(rec.filename ?? rec.artifact_id ?? "attachment")}`;
      }
    }
    return truncateText(JSON.stringify(val), 120);
  }
  return String(val);
}

export function buildDeepLink(params: {
  baseUrl?: string;
  viewId: string;
  projectId?: string | null;
  protocolId?: string | null;
  protocolVersion?: string | null;
  recordId?: string | null;
  subMode?: string | null;
}): string {
  const slug = params.viewId.replace(/^project_/, "").replaceAll("_", "-");
  const qp = new URLSearchParams();
  if (params.projectId) qp.set("project", params.projectId);
  if (params.protocolId) qp.set("protocol", params.protocolId);
  if (params.protocolVersion) qp.set("version", params.protocolVersion);
  if (params.recordId) qp.set("record", params.recordId);
  if (params.subMode) qp.set("mode", params.subMode);
  const queryStr = qp.toString();
  const hash = `#${slug}${queryStr ? `?${queryStr}` : ""}`;
  const base = (params.baseUrl ?? "").replace(/\/+$/, "");
  return base ? `${base}/${hash}` : `/${hash}`;
}

/**
 * Formats a `VisualSnapshot` into a compact, token-efficient spatial Markdown & ASCII wireframe
 * so CLI and MCP agents can grasp page layout, Shadow-DOM widget states, SVG summaries, and errors
 * in < 3 KB of context.
 */
export function formatVisualSnapshotMarkdown(snapshot: Omit<VisualSnapshot, "markdown_wireframe">): string {
  const { page, diagnostics, elements } = snapshot;
  const lines: string[] = [];

  lines.push(`# Airalogy Visual Snapshot — ${redactVisualSecrets(page.title)}`);
  lines.push(
    `- **Snapshot**: \`${snapshot.snapshot_id}\` · **Source**: \`${snapshot.source}\` · **Captured**: \`${snapshot.captured_at}\``,
  );
  lines.push(
    `- **View**: \`${page.view_id}\`${page.sub_mode ? ` (\`${page.sub_mode}\`)` : ""} · **Deep Link**: \`${page.deep_link}\``,
  );
  lines.push(
    `- **Viewport**: \`${page.viewport.width}×${page.viewport.height}\` (scroll \`${page.viewport.scroll_x},${page.viewport.scroll_y}\`)`,
  );

  const ctxParts: string[] = [`org=\`${page.org_id}\``];
  if (page.project_id) {
    ctxParts.push(
      `project=\`${page.project_id}\`${page.project_name ? ` ("${redactVisualSecrets(page.project_name)}")` : ""}`,
    );
  }
  if (page.protocol_id) {
    ctxParts.push(
      `protocol=\`${page.protocol_id}${page.protocol_version ? `@${page.protocol_version}` : ""}\``,
    );
  }
  if (page.record_id) {
    ctxParts.push(
      `record=\`${page.record_id}\`${page.record_revision != null ? ` (rev ${page.record_revision}, ${page.lifecycle_state ?? "unknown"})` : ""}`,
    );
  }
  lines.push(`- **Context**: ${ctxParts.join(" · ")}`);

  // Visual Diagnostics Summary
  const ws = diagnostics.widget_summary;
  lines.push(
    `- **Visual Components**: ${elements.length} element(s) · ${ws.total_slots} widget slot(s) (${ws.shadow_dom_widgets} Shadow-DOM, ${ws.fallback_widgets} fallback, ${ws.crashed_widgets} crashed) · ${ws.charts_and_svgs} SVG/chart(s) · ${ws.csp_iframes} CSP iframe(s)`,
  );

  if (diagnostics.toast || diagnostics.modals.length > 0 || diagnostics.alerts.length > 0) {
    lines.push("");
    lines.push("## Visual Diagnostics & Active Alerts");
    if (diagnostics.toast) {
      lines.push(
        `- **[TOAST:${diagnostics.toast.level.toUpperCase()}]** ${truncateText(diagnostics.toast.message, 220)}`,
      );
    }
    for (const modal of diagnostics.modals) {
      lines.push(`- **[OPEN MODAL]** ${truncateText(modal, 180)}`);
    }
    for (const alert of diagnostics.alerts) {
      const prefix = `[!${alert.level.toUpperCase()}${alert.code ? `:${alert.code}` : ""}]`;
      const loc = alert.path ? ` (\`${alert.path}\`)` : "";
      lines.push(`- **${prefix}**${loc} ${truncateText(alert.message, 240)}`);
    }
  }

  // ASCII Viewport Box Header
  lines.push("");
  lines.push("## Spatial Layout Wireframe");
  lines.push("```text");
  const navActive = elements.find((e) => e.kind === "sidebar-nav" && e.state?.active)?.label ?? page.view_id;
  const topbarEl = elements.find((e) => e.kind === "topbar");
  const crumbText = truncateText(topbarEl?.text || topbarEl?.label || page.title, 58);
  lines.push("+----------------------+------------------------------------------------------+");
  lines.push(
    `| SIDEBAR              | TOPBAR: ${crumbText.padEnd(44, " ").slice(0, 44)} |`,
  );
  lines.push(
    `| > ${truncateText(navActive, 18).padEnd(18, " ").slice(0, 18)} |------------------------------------------------------+`,
  );

  const stageItems = elements
    .filter((e) => e.kind !== "topbar" && e.kind !== "sidebar-nav")
    .slice(0, 18);
  if (stageItems.length === 0) {
    lines.push("|                      | (Empty main stage)                                   |");
  } else {
    for (const el of stageItems) {
      const tag =
        el.kind === "protocol-step"
          ? el.state?.checked
            ? "[x] STEP"
            : "[ ] STEP"
          : el.kind === "protocol-check"
            ? el.state?.checked
              ? "[v] CHK "
              : "[ ] CHK "
            : el.kind === "alert"
              ? "[!] ALRT"
              : el.kind === "widget-slot"
                ? el.state?.invalid
                  ? "[!] SLOT"
                  : "[*] SLOT"
                : el.kind === "table"
                  ? "[#] TBL "
                  : el.kind === "svg-visual" || el.kind === "canvas-visual"
                    ? "[~] VIS "
                    : el.kind === "button"
                      ? "(+) BTN "
                      : "    ITEM";
      const valPart = el.value ? ` = ${el.value}` : el.text ? `: ${el.text}` : "";
      const rowDesc = truncateText(`${el.ref} ${tag} ${el.label}${valPart}`, 52)
        .padEnd(52, " ")
        .slice(0, 52);
      lines.push(`|                      | ${rowDesc} |`);
    }
  }
  lines.push("+----------------------+------------------------------------------------------+");
  lines.push("```");

  lines.push("");
  lines.push("## Ordered Visual Elements (`@ref [kind x,y w×h]`)");
  const ordered = [...elements].sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  for (const el of ordered.slice(0, 80)) {
    const box = `${Math.round(el.bbox.x)},${Math.round(el.bbox.y)} ${Math.round(el.bbox.width)}×${Math.round(el.bbox.height)}${el.bbox.in_viewport ? "" : " offscreen"}`;
    const flags: string[] = [];
    if (el.state?.widget_type) flags.push(el.state.widget_type);
    if (el.state?.widget_mode) flags.push(`mode=${el.state.widget_mode}`);
    if (el.state?.shadow_dom) flags.push("shadow-dom");
    if (el.state?.fallback) flags.push("fallback");
    if (el.state?.checked !== undefined) flags.push(el.state.checked ? "checked" : "unchecked");
    if (el.state?.derived) flags.push(el.state.stale ? "derived:stale" : "derived");
    if (el.state?.invalid) flags.push("INVALID");
    if (el.state?.disabled) flags.push("disabled");
    const flagStr = flags.length > 0 ? ` (${flags.join(", ")})` : "";
    const valStr =
      el.value !== undefined && el.value !== ""
        ? ` → \`${truncateText(el.value, 120)}\``
        : el.text
          ? ` — ${truncateText(el.text, 140)}`
          : "";
    const svgStr = el.svg_excerpt ? ` [SVG: ${truncateText(el.svg_excerpt, 100)}]` : "";
    lines.push(
      `- \`${el.ref}\` **[${el.kind} ${box}]** ${truncateText(el.label, 100)}${flagStr}${valStr}${svgStr}`,
    );
  }
  if (ordered.length > 80) {
    lines.push(`- … (${ordered.length - 80} additional element(s) omitted; inspect JSON \`elements\` for full tree)`);
  }

  return lines.join("\n");
}

/**
 * Generates a crisp, self-contained Vector Visual Page Card (`image/svg+xml`) representing
 * the Airalogy shell Chrome (sidebar + topbar), diagnostic banners, protocol steps, checks,
 * Shadow-DOM widget slots, tables, and embedded SVG summaries.
 */
export function renderVisualSnapshotSvg(snapshot: Omit<VisualSnapshot, "visual_media">): string {
  const width = 1280;
  const stageItems = snapshot.elements.filter((e) => e.kind !== "topbar" && e.kind !== "sidebar-nav");
  const alertCount = snapshot.diagnostics.alerts.length;
  const alertBannerHeight = alertCount > 0 ? 36 + Math.min(3, alertCount) * 22 : 0;
  const rowsHeight = Math.max(420, stageItems.slice(0, 22).length * 54 + 120 + alertBannerHeight);
  const height = Math.min(1800, 76 + rowsHeight);

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', 'Microsoft YaHei', 'Segoe UI', Inter, sans-serif">`,
  );
  parts.push(
    `<defs>` +
      `<clipPath id="clip-crumb"><rect x="260" y="0" width="796" height="56"/></clipPath>` +
      `<clipPath id="clip-header"><rect x="280" y="0" width="956" height="${height}"/></clipPath>` +
      `<clipPath id="clip-ref"><rect x="276" y="0" width="74" height="${height}"/></clipPath>` +
      `<clipPath id="clip-label-narrow"><rect x="358" y="0" width="350" height="${height}"/></clipPath>` +
      `<clipPath id="clip-label-wide"><rect x="358" y="0" width="706" height="${height}"/></clipPath>` +
      `<clipPath id="clip-detail"><rect x="716" y="0" width="348" height="${height}"/></clipPath>` +
      `<clipPath id="clip-kind"><rect x="1072" y="0" width="170" height="${height}"/></clipPath>` +
      `</defs>`,
  );
  // Background
  parts.push(`<rect width="${width}" height="${height}" fill="#F8FAFC"/>`);

  // Sidebar
  parts.push(`<rect x="0" y="0" width="236" height="${height}" fill="#0F172A"/>`);
  parts.push(`<rect x="18" y="16" width="32" height="32" rx="8" fill="#2563EB"/>`);
  parts.push(`<text x="34" y="37" fill="#FFFFFF" font-size="13" font-weight="700" text-anchor="middle">A2</text>`);
  parts.push(`<text x="60" y="37" fill="#F8FAFC" font-size="15" font-weight="700">Airalogy 2.1</text>`);

  const navLabels: Array<{ id: string; label: string }> = [
    { id: "projects", label: "All Projects" },
    { id: "project_overview", label: "Overview" },
    { id: "project_protocols", label: "Protocols" },
    { id: "project_records", label: "Records" },
    { id: "approvals", label: "Approval Inbox" },
    { id: "tokens", label: "External AI & Tokens" },
    { id: "plugins", label: "Plugin Manager" },
  ];
  let navY = 82;
  for (const item of navLabels) {
    const isActive =
      snapshot.page.view_id === item.id ||
      (item.id === "project_protocols" && snapshot.page.view_id === "protocol") ||
      (item.id === "project_records" && snapshot.page.view_id === "record");
    if (isActive) {
      parts.push(`<rect x="12" y="${navY - 18}" width="212" height="32" rx="8" fill="#1E293B"/>`);
      parts.push(`<rect x="12" y="${navY - 12}" width="4" height="20" rx="2" fill="#38BDF8"/>`);
    }
    parts.push(
      `<text x="28" y="${navY + 3}" fill="${isActive ? "#F8FAFC" : "#94A3B8"}" font-size="13" font-weight="${isActive ? "600" : "400"}">${escapeXml(item.label)}</text>`,
    );
    navY += 38;
  }

  // Topbar
  parts.push(`<rect x="236" y="0" width="${width - 236}" height="56" fill="#FFFFFF"/>`);
  parts.push(`<line x1="236" y1="56" x2="${width}" y2="56" stroke="#E2E8F0" stroke-width="1"/>`);
  const crumb = `${snapshot.page.org_id}${snapshot.page.project_name ? ` / ${snapshot.page.project_name}` : snapshot.page.project_id ? ` / ${snapshot.page.project_id}` : ""} / ${snapshot.page.title}`;
  parts.push(
    `<text x="264" y="34" fill="#0F172A" font-size="14" font-weight="600" clip-path="url(#clip-crumb)">${escapeXml(truncateDisplayWidth(crumb, 96))}</text>`,
  );

  // Source badge in topbar
  const badgeColor = snapshot.source === "live_browser" ? "#059669" : "#2563EB";
  const badgeBg = snapshot.source === "live_browser" ? "#ECFDF5" : "#EFF6FF";
  parts.push(`<rect x="${width - 210}" y="14" width="186" height="28" rx="14" fill="${badgeBg}" stroke="${badgeColor}" stroke-opacity="0.35"/>`);
  parts.push(
    `<text x="${width - 117}" y="32" fill="${badgeColor}" font-size="11" font-weight="600" text-anchor="middle">Agent Lens · ${escapeXml(snapshot.source)}</text>`,
  );

  let curY = 78;

  // Page header card
  parts.push(`<rect x="264" y="${curY}" width="988" height="62" rx="12" fill="#FFFFFF" stroke="#E2E8F0"/>`);
  parts.push(
    `<text x="284" y="${curY + 26}" fill="#0F172A" font-size="18" font-weight="700" clip-path="url(#clip-header)">${escapeXml(truncateDisplayWidth(snapshot.page.title, 88))}</text>`,
  );
  parts.push(
    `<text x="284" y="${curY + 46}" fill="#64748B" font-size="12" clip-path="url(#clip-header)">${escapeXml(truncateDisplayWidth(`Deep link: ${snapshot.page.deep_link} · Viewport ${snapshot.page.viewport.width}×${snapshot.page.viewport.height}`, 124))}</text>`,
  );
  curY += 76;

  // Diagnostic alerts banner if present
  if (alertCount > 0) {
    parts.push(
      `<rect x="264" y="${curY}" width="988" height="${alertBannerHeight}" rx="10" fill="#FEF2F2" stroke="#FCA5A5"/>`,
    );
    parts.push(
      `<text x="282" y="${curY + 22}" fill="#991B1B" font-size="12" font-weight="700">Visual Diagnostics (${alertCount} issue${alertCount > 1 ? "s" : ""})</text>`,
    );
    snapshot.diagnostics.alerts.slice(0, 3).forEach((al, idx) => {
      parts.push(
        `<text x="282" y="${curY + 42 + idx * 20}" fill="#B91C1C" font-size="12" clip-path="url(#clip-header)">• [${escapeXml(al.level.toUpperCase())}] ${escapeXml(truncateDisplayWidth(`${al.path ? `${al.path}: ` : ""}${al.message}`, 118))}</text>`,
      );
    });
    curY += alertBannerHeight + 14;
  }

  // Main visual elements
  for (const el of stageItems.slice(0, 22)) {
    const isErr = Boolean(el.state?.invalid) || el.kind === "alert";
    const isStep = el.kind === "protocol-step" || el.kind === "protocol-check";
    const bg = isErr ? "#FFF1F2" : isStep ? "#F8FAFC" : "#FFFFFF";
    const border = isErr ? "#FDA4AF" : isStep ? "#CBD5E1" : "#E2E8F0";

    parts.push(`<rect x="264" y="${curY}" width="988" height="44" rx="8" fill="${bg}" stroke="${border}"/>`);
    // Ref pill
    parts.push(`<rect x="276" y="${curY + 11}" width="74" height="22" rx="6" fill="#F1F5F9"/>`);
    parts.push(
      `<text x="313" y="${curY + 26}" fill="#475569" font-size="11" font-weight="600" text-anchor="middle" clip-path="url(#clip-ref)">${escapeXml(truncateDisplayWidth(el.ref, 10))}</text>`,
    );

    let titleX = 362;
    if (isStep) {
      const checked = Boolean(el.state?.checked);
      parts.push(
        `<rect x="362" y="${curY + 13}" width="18" height="18" rx="4" fill="${checked ? "#10B981" : "#FFFFFF"}" stroke="${checked ? "#059669" : "#94A3B8"}" stroke-width="1.5"/>`,
      );
      if (checked) {
        parts.push(
          `<path d="M366 ${curY + 22} l3 3 l6 -7" stroke="#FFFFFF" stroke-width="2" fill="none" stroke-linecap="round"/>`,
        );
      }
      titleX = 388;
    }

    const detail = el.value !== undefined && el.value !== "" ? el.value : el.svg_excerpt ? `SVG: ${el.svg_excerpt}` : el.text ?? "";
    const labelClip = detail ? "clip-label-narrow" : "clip-label-wide";
    const labelMaxCols = detail ? 44 : 88;
    parts.push(
      `<text x="${titleX}" y="${curY + 27}" fill="#0F172A" font-size="13" font-weight="600" clip-path="url(#${labelClip})">${escapeXml(truncateDisplayWidth(el.label, labelMaxCols))}</text>`,
    );

    if (detail) {
      parts.push(
        `<text x="720" y="${curY + 27}" fill="${isErr ? "#BE123C" : "#334155"}" font-size="12" clip-path="url(#clip-detail)">${escapeXml(truncateDisplayWidth(detail, 46))}</text>`,
      );
    }

    const kindBadge = el.state?.widget_type ?? el.kind;
    parts.push(
      `<text x="1238" y="${curY + 26}" fill="#64748B" font-size="11" text-anchor="end" clip-path="url(#clip-kind)">${escapeXml(truncateDisplayWidth(kindBadge, 24))}</text>`,
    );

    curY += 52;
  }

  parts.push("</svg>");
  return parts.join("\n");
}

// ---------------------------------------------------------------------------
// Pure-TypeScript Zero-Dependency PNG Wireframe Encoder (uses `fflate.zlibSync`)
// Ensures `image/png` multimodal MCP blocks work 100% deterministically even
// in minimal headless containers without Chromium!
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  const crcVal = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crcVal, false);
  return out;
}

/** Compact 5×7 bitmap font for uppercase ASCII, digits, and common UI symbols. */
const GLYPH_5X7: Record<string, readonly number[]> = {
  " ": [0, 0, 0, 0, 0, 0, 0],
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  B: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
  C: [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
  D: [0b11100, 0b10010, 0b10001, 0b10001, 0b10001, 0b10010, 0b11100],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  F: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
  G: [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01110],
  H: [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  I: [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  J: [0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100],
  K: [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
  L: [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
  M: [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
  N: [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
  O: [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  P: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
  Q: [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101],
  R: [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
  S: [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
  T: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  U: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  V: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100],
  W: [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
  X: [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
  Y: [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
  Z: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
  "0": [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
  "1": [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  "2": [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
  "3": [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
  "4": [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
  "5": [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
  "6": [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],
  "7": [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
  "8": [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
  "9": [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110],
  ":": [0b00000, 0b00100, 0b00100, 0b00000, 0b00100, 0b00100, 0b00000],
  ".": [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00100, 0b00100],
  "-": [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000],
  "_": [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b11111],
  "/": [0b00001, 0b00010, 0b00010, 0b00100, 0b01000, 0b01000, 0b10000],
  "@": [0b01110, 0b10001, 0b10111, 0b10101, 0b10111, 0b10000, 0b01110],
  "[": [0b01110, 0b01000, 0b01000, 0b01000, 0b01000, 0b01000, 0b01110],
  "]": [0b01110, 0b00010, 0b00010, 0b00010, 0b00010, 0b00010, 0b01110],
  "(": [0b00010, 0b00100, 0b01000, 0b01000, 0b01000, 0b00100, 0b00010],
  ")": [0b01000, 0b00100, 0b00010, 0b00010, 0b00010, 0b00100, 0b01000],
  "!": [0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00000, 0b00100],
  "?": [0b01110, 0b10001, 0b00010, 0b00100, 0b00100, 0b00000, 0b00100],
  "=": [0b00000, 0b00000, 0b11111, 0b00000, 0b11111, 0b00000, 0b00000],
  "+": [0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000],
  "#": [0b01010, 0b01010, 0b11111, 0b01010, 0b11111, 0b01010, 0b01010],
  "&": [0b01100, 0b10010, 0b10100, 0b01000, 0b10101, 0b10010, 0b01101],
  ",": [0b00000, 0b00000, 0b00000, 0b00000, 0b00100, 0b00100, 0b01000],
  ";": [0b00000, 0b00100, 0b00000, 0b00000, 0b00100, 0b00100, 0b01000],
  "'": [0b00100, 0b00100, 0b01000, 0b00000, 0b00000, 0b00000, 0b00000],
  '"': [0b01010, 0b01010, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000],
  "%": [0b11001, 0b11010, 0b00010, 0b00100, 0b01000, 0b01011, 0b10011],
  "<": [0b00010, 0b00100, 0b01000, 0b10000, 0b01000, 0b00100, 0b00010],
  ">": [0b01000, 0b00100, 0b00010, 0b00001, 0b00010, 0b00100, 0b01000],
  "*": [0b00000, 0b10101, 0b01110, 0b11111, 0b01110, 0b10101, 0b00000],
  "|": [0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  "\\": [0b10000, 0b01000, 0b01000, 0b00100, 0b00010, 0b00010, 0b00001],
  "{": [0b00110, 0b01000, 0b01000, 0b10000, 0b01000, 0b01000, 0b00110],
  "}": [0b01100, 0b00010, 0b00010, 0b00001, 0b00010, 0b00010, 0b01100],
  "~": [0b00000, 0b00000, 0b01001, 0b10110, 0b00000, 0b00000, 0b00000],
  "^": [0b00100, 0b01010, 0b10001, 0b00000, 0b00000, 0b00000, 0b00000],
  "$": [0b00100, 0b01111, 0b10100, 0b01110, 0b00101, 0b11110, 0b00100],
  "`": [0b01000, 0b00100, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000],
  // Common scientific & typographic Unicode symbols
  "°": [0b01100, 0b10010, 0b10010, 0b01100, 0b00000, 0b00000, 0b00000],
  µ: [0b00000, 0b00000, 0b10010, 0b10010, 0b10010, 0b11101, 0b10000],
  "♀": [0b01110, 0b10001, 0b01110, 0b00100, 0b11111, 0b00100, 0b00100],
  "♂": [0b00111, 0b00011, 0b00101, 0b01100, 0b10010, 0b10010, 0b01100],
  "×": [0b00000, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b00000],
  "÷": [0b00000, 0b00100, 0b00000, 0b11111, 0b00000, 0b00100, 0b00000],
  "±": [0b00100, 0b00100, 0b11111, 0b00100, 0b00000, 0b11111, 0b00000],
  "·": [0b00000, 0b00000, 0b00000, 0b00100, 0b00000, 0b00000, 0b00000],
  "—": [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000],
  "→": [0b00000, 0b00100, 0b00010, 0b11111, 0b00010, 0b00100, 0b00000],
  "←": [0b00000, 0b00100, 0b01000, 0b11111, 0b01000, 0b00100, 0b00000],
  "≥": [0b10000, 0b01000, 0b00100, 0b01000, 0b10000, 0b00000, 0b11111],
  "≤": [0b00001, 0b00010, 0b00100, 0b00010, 0b00001, 0b00000, 0b11111],
  "≠": [0b00010, 0b00100, 0b11111, 0b01000, 0b11111, 0b10000, 0b00000],
};

/** Hollow `.notdef` box used in the zero-dependency 5×7 fallback for glyphs outside `GLYPH_5X7` (e.g. CJK). */
const NOTDEF_5X7: readonly number[] = [
  0b11111, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11111,
];

function normalizeWireframeText(raw: string): string {
  const mapped = redactVisualSecrets(raw)
    .replaceAll("℃", "°C")
    .replaceAll("℉", "°F")
    .replaceAll("…", "...")
    .replaceAll("–", "-")
    .replaceAll("ß", "SS")
    .replaceAll("\u03bc", "µ") // Greek mu -> micro sign (preserved across uppercasing)
    .replaceAll("（", "(")
    .replaceAll("）", ")")
    .replaceAll("：", ":")
    .replaceAll("，", ",")
    .replaceAll("、", ",")
    .replaceAll("。", ".")
    .replaceAll("；", ";")
    .replaceAll("！", "!")
    .replaceAll("？", "?")
    .replace(/[「」『』“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[\u00ba\u02da]/g, "°");
  let out = "";
  for (const ch of mapped) {
    if (ch === "µ") {
      out += ch;
      continue;
    }
    const decomposed = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    out += decomposed.toUpperCase();
  }
  return out;
}

export function encodeRgbaToPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const rowStride = width * 4 + 1;
  const rawScanlines = new Uint8Array(rowStride * height);
  for (let y = 0; y < height; y += 1) {
    rawScanlines[y * rowStride] = 0; // Filter type 0 (None)
    rawScanlines.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * rowStride + 1);
  }
  const compressed = zlibSync(rawScanlines, { level: 6 });

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const cIhdr = pngChunk("IHDR", ihdr);
  const cIdat = pngChunk("IDAT", compressed);
  const cIend = pngChunk("IEND", new Uint8Array(0));

  const png = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let offset = 0;
  for (const part of [sig, cIhdr, cIdat, cIend]) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

/**
 * Pure-TS rasterizer producing a clean color-coded visual wireframe PNG (`image/png`)
 * for headless servers/containers when no live browser PNG is present.
 */
export function encodeVisualWireframePng(snapshot: Omit<VisualSnapshot, "visual_media">): Uint8Array {
  const stageItems = snapshot.elements.filter((e) => e.kind !== "topbar" && e.kind !== "sidebar-nav");
  const visibleRows = stageItems.slice(0, 14);
  const width = 960;
  const height = Math.max(420, 140 + visibleRows.length * 32);
  const rgba = new Uint8Array(width * height * 4);

  const fillRect = (
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    r: number,
    g: number,
    b: number,
  ): void => {
    const x0 = Math.max(0, Math.floor(rx));
    const y0 = Math.max(0, Math.floor(ry));
    const x1 = Math.min(width, Math.floor(rx + rw));
    const y1 = Math.min(height, Math.floor(ry + rh));
    for (let y = y0; y < y1; y += 1) {
      let idx = (y * width + x0) * 4;
      for (let x = x0; x < x1; x += 1) {
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
        rgba[idx + 3] = 255;
        idx += 4;
      }
    }
  };

  const strokeRect = (
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    r: number,
    g: number,
    b: number,
  ): void => {
    fillRect(rx, ry, rw, 1, r, g, b);
    fillRect(rx, ry + rh - 1, rw, 1, r, g, b);
    fillRect(rx, ry, 1, rh, r, g, b);
    fillRect(rx + rw - 1, ry, 1, rh, r, g, b);
  };

  const drawText = (
    tx: number,
    ty: number,
    raw: string,
    r: number,
    g: number,
    b: number,
    scale = 2,
    maxChars = 56,
  ): void => {
    const clean = [...normalizeWireframeText(raw)].slice(0, maxChars);
    let curX = tx;
    for (const ch of clean) {
      const rows = GLYPH_5X7[ch] ?? NOTDEF_5X7;
      if (rows) {
        for (let gy = 0; gy < 7; gy += 1) {
          const bits = rows[gy]!;
          for (let gx = 0; gx < 5; gx += 1) {
            if ((bits & (1 << (4 - gx))) !== 0) {
              fillRect(curX + gx * scale, ty + gy * scale, scale, scale, r, g, b);
            }
          }
        }
      }
      curX += 6 * scale;
      if (curX + 6 * scale > width - 12) break;
    }
  };

  // Background + Sidebar + Topbar
  fillRect(0, 0, width, height, 248, 250, 252);
  fillRect(0, 0, 176, height, 15, 23, 42);
  fillRect(14, 14, 24, 24, 37, 99, 235);
  drawText(18, 20, "A2", 255, 255, 255, 2, 4);
  drawText(46, 20, "AIRALOGY", 248, 250, 252, 2, 10);

  const navItems = ["PROJECTS", "OVERVIEW", "PROTOCOLS", "RECORDS", "APPROVALS", "TOKENS", "PLUGINS"];
  navItems.forEach((label, idx) => {
    const ny = 60 + idx * 28;
    const active = snapshot.page.view_id.toUpperCase().includes(label.slice(0, 5));
    if (active) {
      fillRect(10, ny - 4, 156, 22, 30, 41, 59);
      fillRect(10, ny - 2, 3, 18, 56, 189, 248);
    }
    drawText(22, ny, label, active ? 255 : 148, active ? 255 : 163, active ? 255 : 184, 1, 18);
  });

  // Topbar
  fillRect(176, 0, width - 176, 42, 255, 255, 255);
  fillRect(176, 42, width - 176, 1, 226, 232, 240);
  drawText(194, 14, `${snapshot.page.view_id} / ${snapshot.page.title}`, 15, 23, 42, 2, 44);

  // Header card
  let cy = 56;
  fillRect(194, cy, width - 212, 46, 255, 255, 255);
  strokeRect(194, cy, width - 212, 46, 226, 232, 240);
  drawText(206, cy + 10, snapshot.page.title, 15, 23, 42, 2, 54);
  drawText(206, cy + 30, snapshot.page.deep_link, 100, 116, 139, 1, 110);
  cy += 56;

  if (snapshot.diagnostics.alerts.length > 0) {
    fillRect(194, cy, width - 212, 26, 254, 242, 242);
    strokeRect(194, cy, width - 212, 26, 252, 165, 165);
    drawText(
      206,
      cy + 8,
      `! ${snapshot.diagnostics.alerts.length} ALERT(S): ${snapshot.diagnostics.alerts[0]!.message}`,
      185,
      28,
      28,
      1,
      112,
    );
    cy += 34;
  }

  for (const el of visibleRows) {
    const isErr = Boolean(el.state?.invalid) || el.kind === "alert";
    fillRect(194, cy, width - 212, 26, isErr ? 255 : 255, isErr ? 241 : 255, isErr ? 242 : 255);
    strokeRect(194, cy, width - 212, 26, isErr ? 253 : 226, isErr ? 164 : 232, isErr ? 175 : 240);
    const statusTag =
      el.kind === "protocol-step" || el.kind === "protocol-check"
        ? el.state?.checked
          ? "[X]"
          : "[ ]"
        : "";
    const valPart = el.value ? ` = ${el.value}` : el.text ? ` : ${el.text}` : "";
    drawText(
      204,
      cy + 9,
      `${el.ref} ${statusTag} ${el.label}${valPart}`,
      isErr ? 190 : 30,
      isErr ? 18 : 41,
      isErr ? 60 : 59,
      1,
      114,
    );
    cy += 30;
  }

  return encodeRgbaToPng(width, height, rgba);
}

// ---------------------------------------------------------------------------
// Optional Local SVG-to-PNG Rasterizer (`resvg` / `rsvg-convert`)
// Renders full Unicode/CJK & scientific symbols from our self-contained SVG
// in ~100–250ms, falling back cleanly to `encodeVisualWireframePng` on bare hosts.
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const;

function isPngBytes(buf: Uint8Array): boolean {
  if (buf.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (buf[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

const UNSAFE_SVG_DOC_RE = /<!(?:DOCTYPE|ENTITY)\b/i;
const UNSAFE_SVG_TAG_RE =
  /<(?:script|foreignObject|image|use|iframe|object|embed)\b|\b(?:xlink:)?href\s*=|\burl\s*\(\s*['"]?(?!#)/i;

function isSafeSvgForRasterization(svgText: string): boolean {
  if (!svgText || UNSAFE_SVG_DOC_RE.test(svgText)) return false;
  const tagsOnly = svgText.replace(/>[^<]*</g, "><");
  return !UNSAFE_SVG_TAG_RE.test(tagsOnly);
}

export interface LocalSvgRasterizer {
  readonly kind: "resvg" | "rsvg-convert";
  readonly bin: string;
}

let cachedRasterizerEnv: string | undefined;
let cachedRasterizer: LocalSvgRasterizer | null = null;

/** Detect an installed local SVG-to-PNG binary (`resvg` or `rsvg-convert`). Set `AIRALOGY_SVG_RASTERIZER_BIN=none` to disable. */
export function detectLocalSvgRasterizer(): LocalSvgRasterizer | null {
  const envRaw = (process.env.AIRALOGY_SVG_RASTERIZER_BIN ?? "").trim();
  if (cachedRasterizerEnv === envRaw) return cachedRasterizer;
  cachedRasterizerEnv = envRaw;

  const lowerEnv = envRaw.toLowerCase();
  if (lowerEnv === "none" || lowerEnv === "off" || lowerEnv === "false") {
    cachedRasterizer = null;
    return null;
  }
  if (envRaw && existsSync(envRaw)) {
    const kind = basename(envRaw).toLowerCase().includes("resvg") ? "resvg" : "rsvg-convert";
    cachedRasterizer = { kind, bin: envRaw };
    return cachedRasterizer;
  }

  const candidates: ReadonlyArray<LocalSvgRasterizer> = [
    { kind: "resvg", bin: "/opt/homebrew/bin/resvg" },
    { kind: "resvg", bin: "/usr/local/bin/resvg" },
    { kind: "resvg", bin: "/usr/bin/resvg" },
    { kind: "rsvg-convert", bin: "/opt/homebrew/bin/rsvg-convert" },
    { kind: "rsvg-convert", bin: "/usr/local/bin/rsvg-convert" },
    { kind: "rsvg-convert", bin: "/usr/bin/rsvg-convert" },
  ];
  for (const cand of candidates) {
    if (existsSync(cand.bin)) {
      cachedRasterizer = cand;
      return cachedRasterizer;
    }
  }
  cachedRasterizer = null;
  return null;
}

/**
 * Rasterize a self-contained SVG (strictly free of external references / active tags)
 * into a PNG using a local `resvg` or `rsvg-convert` binary. Returns `null` if unavailable.
 */
export async function rasterizeSvgToPng(
  svgText: string,
  options: { width?: number; timeoutMs?: number } = {},
): Promise<Uint8Array | null> {
  if (!isSafeSvgForRasterization(svgText)) return null;
  const rasterizer = detectLocalSvgRasterizer();
  if (!rasterizer) return null;

  const width = Math.min(2560, Math.max(320, Math.round(options.width ?? 1280)));
  const timeoutMs = Math.min(15_000, Math.max(500, Math.round(options.timeoutMs ?? 5_000)));
  const maxBytes = 16 * 1024 * 1024;

  if (rasterizer.kind === "rsvg-convert") {
    try {
      const bytes = await new Promise<Uint8Array | null>((resolveOut) => {
        const proc = spawn(
          rasterizer.bin,
          ["--width", String(width), "--format", "png"],
          { stdio: ["pipe", "pipe", "ignore"] },
        );
        const chunks: Buffer[] = [];
        let total = 0;
        let settled = false;
        const finish = (val: Uint8Array | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolveOut(val);
        };
        const timer = setTimeout(() => {
          proc.kill("SIGKILL");
          finish(null);
        }, timeoutMs);
        proc.stdout.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            proc.kill("SIGKILL");
            finish(null);
            return;
          }
          chunks.push(chunk);
        });
        proc.on("error", () => finish(null));
        proc.on("close", (code) => {
          if (code !== 0) {
            finish(null);
            return;
          }
          const out = new Uint8Array(Buffer.concat(chunks, total));
          finish(isPngBytes(out) ? out : null);
        });
        proc.stdin.on("error", () => {});
        proc.stdin.end(svgText, "utf8");
      });
      return bytes;
    } catch {
      return null;
    }
  }

  const tempDir = mkdtempSync(join(tmpdir(), "aira2-svg-"));
  const inSvg = join(tempDir, "in.svg");
  const outPng = join(tempDir, "out.png");
  try {
    writeFileSync(inSvg, svgText, "utf8");
    const ok = await new Promise<boolean>((resolveOk) => {
      const proc = spawn(
        rasterizer.bin,
        ["--width", String(width), inSvg, outPng],
        { stdio: "ignore" },
      );
      let settled = false;
      const finish = (v: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveOk(v);
      };
      const timer = setTimeout(() => {
        proc.kill("SIGKILL");
        finish(false);
      }, timeoutMs);
      proc.on("error", () => finish(false));
      proc.on("close", (code) => finish(code === 0));
    });
    if (!ok || !existsSync(outPng)) return null;
    const out = new Uint8Array(readFileSync(outPng));
    return out.length <= maxBytes && isPngBytes(out) ? out : null;
  } catch {
    return null;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Render a visual snapshot to PNG, preferring crisp Unicode/CJK SVG rasterization
 * via local `resvg`/`rsvg-convert` and falling back to the pure-TS wireframe encoder.
 */
export async function renderVisualSnapshotPng(
  snapshot: Omit<VisualSnapshot, "visual_media">,
  options: { width?: number; timeoutMs?: number } = {},
): Promise<Uint8Array> {
  const svgText = renderVisualSnapshotSvg(snapshot);
  const rasterized = await rasterizeSvgToPng(svgText, options);
  if (rasterized) return rasterized;
  return encodeVisualWireframePng(snapshot);
}

// ---------------------------------------------------------------------------
// Optional Local Headless Browser Screenshot (Same-Origin Localhost Only)
// ---------------------------------------------------------------------------

export function detectLocalBrowserBinary(): string | null {
  const envBin = (process.env.AIRALOGY_BROWSER_BIN ?? "").trim();
  if (envBin && existsSync(envBin)) return envBin;

  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        ]
      : [
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/microsoft-edge",
        ];

  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  return null;
}

export async function captureLocalBrowserPng(params: {
  targetUrl: string;
  allowedOrigin: string;
  width?: number;
  height?: number;
  timeoutMs?: number;
}): Promise<Uint8Array | null> {
  const parsedTarget = new URL(params.targetUrl);
  const parsedAllowed = new URL(params.allowedOrigin);
  if (parsedTarget.origin !== parsedAllowed.origin) {
    throw new OperationError(
      "visual_origin_forbidden",
      `Headless browser capture only permits same-origin platform URLs ('${parsedAllowed.origin}').`,
      { statusCode: 403 },
    );
  }
  const browserBin = detectLocalBrowserBinary();
  if (!browserBin) return null;

  const w = Math.min(2560, Math.max(640, Math.round(params.width ?? 1440)));
  const h = Math.min(2400, Math.max(480, Math.round(params.height ?? 960)));
  const timeoutMs = Math.min(20_000, Math.max(2_000, Math.round(params.timeoutMs ?? 12_000)));
  const tempDir = mkdtempSync(join(tmpdir(), "aira2-vis-"));
  const outPng = join(tempDir, "shot.png");

  try {
    await new Promise<void>((resolveOk, rejectErr) => {
      const proc = spawn(
        browserBin,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-first-run",
          "--no-default-browser-check",
          "--hide-scrollbars",
          `--window-size=${w},${h}`,
          "--virtual-time-budget=2500",
          `--screenshot=${outPng}`,
          parsedTarget.toString(),
        ],
        { stdio: "ignore" },
      );
      const timer = setTimeout(() => {
        proc.kill("SIGKILL");
        rejectErr(new Error("Headless browser screenshot timed out"));
      }, timeoutMs);
      proc.on("error", (err) => {
        clearTimeout(timer);
        rejectErr(err);
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0 && existsSync(outPng)) {
          resolveOk();
        } else {
          rejectErr(new Error(`Browser exited with code ${String(code)}`));
        }
      });
    });
    return new Uint8Array(readFileSync(outPng));
  } catch {
    return null;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Isomorphic / Offline Protocol & Record Visual Snapshot Builder
// Shared by Server (`ui.render_page`) and CLI (`airalogy visual inspect`)
// ---------------------------------------------------------------------------

export function buildProtocolAndRecordVisualSnapshot(params: {
  ir: Record<string, unknown>;
  record?: Record<string, unknown> | null;
  typeRegistry?: TypeRegistry;
  activeWidgetTypes?: Set<string>;
  orgId?: string;
  projectId?: string | null;
  projectName?: string | null;
  baseUrl?: string;
  createdBy?: string;
  chainVerified?: boolean;
  chainErrors?: string[];
}): VisualSnapshot {
  const ir = params.ir;
  const rec = params.record ?? null;
  const protoMeta = (ir.protocol as Record<string, unknown> | undefined) ?? {};
  const protoId = String(protoMeta.id ?? "protocol");
  const protoVersion = String(protoMeta.version ?? "1.0.0");
  const protoTitle = String(protoMeta.title ?? protoId);
  const recordId = rec ? String(rec.record_id ?? "rec_local") : null;
  const recordRev = rec && typeof rec.revision === "number" ? rec.revision : null;
  const lifecycle = rec ? String(rec.lifecycle_state ?? "draft") : null;

  const viewId = rec ? "project_records" : "project_protocols";
  const subMode = rec ? "notebook" : "reader";
  const deepLink = buildDeepLink({
    baseUrl: params.baseUrl,
    viewId,
    projectId: params.projectId,
    protocolId: protoId,
    protocolVersion: protoVersion,
    recordId,
    subMode,
  });

  const elements: VisualElementNode[] = [];
  const alerts: VisualAlertItem[] = [];
  let totalSlots = 0;
  let shadowSlots = 0;
  let fallbackSlots = 0;
  let chartsAndSvgs = 0;

  // Validate record if supplied
  const issuePaths = new Map<string, string>();
  if (rec) {
    const engine = new RecordEngine(ir, {
      typeRegistry: params.typeRegistry ?? new TypeRegistry(),
    });
    for (const issue of engine.validateRecord(rec)) {
      alerts.push({
        level: "error",
        code: issue.code,
        path: issue.path,
        message: issue.message,
      });
      issuePaths.set(issue.path, issue.message);
    }
    if (params.chainVerified === false) {
      for (const errMsg of params.chainErrors ?? ["Revision chain digest verification failed"]) {
        alerts.push({ level: "error", code: "revision_chain_broken", message: errMsg });
      }
    }
  }

  // Chrome landmarks
  elements.push({
    ref: "@topbar",
    kind: "topbar",
    label: "Topbar Breadcrumbs",
    text: `${params.orgId ?? "org_local"} / ${params.projectName ?? params.projectId ?? "local"} / ${protoTitle}`,
    bbox: { x: 236, y: 0, width: 1044, height: 56, in_viewport: true },
  });
  elements.push({
    ref: "@nav-active",
    kind: "sidebar-nav",
    label: rec ? "Records" : "Protocols",
    bbox: { x: 12, y: rec ? 180 : 142, width: 212, height: 32, in_viewport: true },
    state: { active: true },
  });

  let curY = 84;
  elements.push({
    ref: "@header",
    kind: "heading",
    label: rec ? `${protoTitle} — Record ${recordId}` : `${protoTitle} (v${protoVersion})`,
    text: rec
      ? `Lifecycle: ${lifecycle} · Revision ${String(recordRev ?? 1)} · Protocol ${protoId}@${protoVersion}`
      : String(protoMeta.description ?? `Protocol ${protoId}@${protoVersion}`),
    bbox: { x: 264, y: curY, width: 988, height: 64, in_viewport: true },
  });
  curY += 76;

  const fields = (ir.fields as Record<string, Array<Record<string, unknown>>> | undefined) ?? {};
  const varsById = new Map((fields.vars ?? []).map((v) => [String(v.id), v]));
  const stepsById = new Map((fields.steps ?? []).map((s) => [String(s.id), s]));
  const checksById = new Map((fields.checks ?? []).map((c) => [String(c.id), c]));
  const assigners = ((ir.assigners as { nodes?: Array<Record<string, unknown>> } | undefined)?.nodes ?? []);
  const derivedOutputs = new Set<string>();
  for (const node of assigners) {
    for (const out of (node.outputs as string[] | undefined) ?? []) {
      derivedOutputs.add(out);
    }
  }

  const dataMap = ((rec?.data as Record<string, unknown> | undefined) ?? {});
  const derivedMap = ((rec?.derived as Record<string, unknown> | undefined) ?? {});
  const provMap = ((rec?.provenance as Record<string, Record<string, unknown>> | undefined) ?? {});
  const stepsData = ((rec?.steps as Record<string, Record<string, unknown>> | undefined) ?? {});
  const checksData = ((rec?.checks as Record<string, Record<string, unknown>> | undefined) ?? {});

  const seenVars = new Set<string>();
  const seenSteps = new Set<string>();
  const seenChecks = new Set<string>();

  const pushVarElement = (varId: string): void => {
    if (seenVars.has(varId)) return;
    seenVars.add(varId);
    const v = varsById.get(varId);
    if (!v) return;
    const kind = String(v.kind ?? "scalar");
    const typeUri = String(v.type_uri ?? "airalogy.core/string");
    const label = String(v.label ?? varId);
    const isDerived = derivedOutputs.has(varId);
    const rawVal = isDerived && varId in derivedMap ? derivedMap[varId] : varId in dataMap ? dataMap[varId] : v.default;
    const prov = provMap[varId];
    const isStale = Boolean(prov?.stale);
    const fieldErr =
      issuePaths.get(`data.${varId}`) ??
      issuePaths.get(`derived.${varId}`) ??
      issuePaths.get(`provenance.${varId}`);

    if (kind === "table") {
      const cols = ((v.columns as Array<Record<string, unknown>> | undefined) ?? []).map((c) =>
        String(c.label ?? c.id),
      );
      const rows = Array.isArray(rawVal) ? rawVal : [];
      elements.push({
        ref: `@table-${varId}`,
        kind: "table",
        label,
        value: `${rows.length} row(s) · Columns: [${cols.join(", ")}]`,
        bbox: { x: 264, y: curY, width: 988, height: 96, in_viewport: curY < 900 },
        state: {
          required: Boolean(v.required),
          invalid: Boolean(fieldErr),
          widget_type: typeUri,
        },
      });
      curY += 108;
      return;
    }

    totalSlots += 1;
    const isCoreBuiltin = typeUri.startsWith("airalogy.core/");
    const hasWidget = isCoreBuiltin || (params.activeWidgetTypes ? params.activeWidgetTypes.has(typeUri) : true);
    if (!isCoreBuiltin && hasWidget) shadowSlots += 1;
    if (!hasWidget) fallbackSlots += 1;
    const isVisualSvgWidget =
      typeUri === "airalogy.bio/dna-sequence" || typeUri.includes("chart") || typeUri.includes("spectrum");
    if (isVisualSvgWidget) chartsAndSvgs += 1;

    elements.push({
      ref: `@var-${varId}`,
      kind: "widget-slot",
      label,
      value: summarizeValue(rawVal),
      text: fieldErr ? `Validation error: ${fieldErr}` : undefined,
      svg_excerpt:
        typeUri === "airalogy.bio/dna-sequence" && rawVal && typeof rawVal === "object"
          ? summarizeValue(rawVal)
          : undefined,
      bbox: { x: 264, y: curY, width: 988, height: 56, in_viewport: curY < 900 },
      state: {
        required: Boolean(v.required),
        readonly: isDerived || lifecycle === "committed",
        derived: isDerived,
        stale: isStale,
        invalid: Boolean(fieldErr),
        shadow_dom: !isCoreBuiltin && hasWidget,
        fallback: !hasWidget,
        widget_type: typeUri,
        widget_mode: lifecycle === "committed" || !rec ? "readonly" : "editor",
      },
    });
    curY += 64;
  };

  const pushStepElement = (stepId: string): void => {
    if (seenSteps.has(stepId)) return;
    seenSteps.add(stepId);
    const s = stepsById.get(stepId);
    if (!s) return;
    const sd = stepsData[stepId];
    const checked = Boolean(sd?.checked);
    const stepErr = issuePaths.get(`steps.${stepId}`);
    const title = String(s.title ?? s.label ?? `Step ${String(s.ordinal ?? stepId)}`);
    const annotation = sd?.annotation ? String(sd.annotation) : String(s.instruction ?? "");
    elements.push({
      ref: `@step-${stepId}`,
      kind: "protocol-step",
      label: title,
      text: annotation || undefined,
      bbox: { x: 264, y: curY, width: 988, height: 58, in_viewport: curY < 900 },
      state: {
        checked,
        required: Boolean(s.required_check),
        invalid: Boolean(stepErr),
      },
    });
    curY += 66;
  };

  const pushCheckElement = (checkId: string): void => {
    if (seenChecks.has(checkId)) return;
    seenChecks.add(checkId);
    const c = checksById.get(checkId);
    if (!c) return;
    const cd = checksData[checkId];
    const checked = Boolean(cd?.checked);
    const chkErr = issuePaths.get(`checks.${checkId}`);
    const title = String(c.label ?? c.title ?? checkId);
    elements.push({
      ref: `@check-${checkId}`,
      kind: "protocol-check",
      label: title,
      text: cd?.annotation ? String(cd.annotation) : undefined,
      bbox: { x: 264, y: curY, width: 988, height: 48, in_viewport: curY < 900 },
      state: {
        checked,
        required: Boolean(c.required),
        invalid: Boolean(chkErr),
      },
    });
    curY += 56;
  };

  const docBlocks = ((ir.document as { blocks?: Array<Record<string, unknown>> } | undefined)?.blocks ?? []);
  for (const blk of docBlocks) {
    const bKind = String(blk.kind ?? "");
    const refId = String(blk.ref_id ?? "");
    if ((bKind === "var_slot" || bKind === "var_table_slot") && refId) {
      pushVarElement(refId);
    } else if (bKind === "step_slot" && refId) {
      pushStepElement(refId);
    } else if (bKind === "check_slot" && refId) {
      pushCheckElement(refId);
    } else if (bKind === "markdown") {
      const md = String(blk.markdown ?? "").trim();
      const headingMatch = /^#{1,3}\s+(.+)$/m.exec(md);
      if (headingMatch && headingMatch[1] && headingMatch[1].trim() !== protoTitle) {
        elements.push({
          ref: `@sec-${elements.length}`,
          kind: "heading",
          label: headingMatch[1].trim(),
          bbox: { x: 264, y: curY, width: 988, height: 36, in_viewport: curY < 900 },
        });
        curY += 44;
      }
    }
  }

  // Append any remaining fields not referenced in document.blocks
  for (const [vid] of varsById) pushVarElement(vid);
  for (const [sid] of stepsById) pushStepElement(sid);
  for (const [cid] of checksById) pushCheckElement(cid);

  const snapshotBase: Omit<VisualSnapshot, "markdown_wireframe"> = {
    snapshot_id: newUlidId("vis"),
    source: "headless_render",
    session_id: null,
    captured_at: utcNowIso(),
    created_by: params.createdBy ?? "airalogy.visual",
    pinned: false,
    page: {
      url: deepLink,
      deep_link: deepLink,
      view_id: viewId,
      sub_mode: subMode,
      title: rec ? `${protoTitle} · ${recordId}` : protoTitle,
      org_id: params.orgId ?? "org_local",
      project_id: params.projectId ?? null,
      project_name: params.projectName ?? null,
      protocol_id: protoId,
      protocol_version: protoVersion,
      record_id: recordId,
      record_revision: recordRev,
      lifecycle_state: lifecycle,
      viewport: {
        width: 1440,
        height: 900,
        scroll_x: 0,
        scroll_y: 0,
        device_pixel_ratio: 2,
      },
    },
    diagnostics: {
      toast: null,
      modals: [],
      alerts,
      widget_summary: {
        total_slots: totalSlots,
        shadow_dom_widgets: shadowSlots,
        fallback_widgets: fallbackSlots,
        crashed_widgets: 0,
        csp_iframes: 0,
        charts_and_svgs: chartsAndSvgs,
      },
    },
    elements,
    visual_media: {},
  };

  const markdown = formatVisualSnapshotMarkdown(snapshotBase);
  const svg = renderVisualSnapshotSvg({ ...snapshotBase, markdown_wireframe: markdown });
  return {
    ...snapshotBase,
    markdown_wireframe: markdown,
    visual_media: {
      svg_inline: svg,
    },
  };
}

// ---------------------------------------------------------------------------
// Per-Runtime VisualContextService (Live Browser Tab Sync + Headless DB Views)
// ---------------------------------------------------------------------------

export interface ActiveVisualSession {
  session_id: string;
  org_id: string;
  actor_id: string;
  user_agent?: string;
  last_seen_at: string;
  latest_snapshot: VisualSnapshot;
}

interface PendingCaptureRequest {
  request_id: string;
  org_id: string;
  project_id: string | null;
  include_png: boolean;
  resolve: (snap: VisualSnapshot) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface BrowserVisualSyncInput {
  session_id?: string;
  pinned?: boolean;
  capture_request_id?: string | null;
  page: Partial<VisualPageContext>;
  diagnostics?: Partial<VisualDiagnostics>;
  elements?: VisualElementNode[];
  svg_inline?: string | null;
  png_base64?: string | null;
  user_agent?: string;
}

export interface VisualCueItem {
  cue_id: string;
  kind: "highlight" | "navigate" | "suggest_values";
  tone: "info" | "warning" | "error";
  message: string;
  actor_id: string;
  org_id: string;
  project_id: string | null;
  session_id: string | null;
  target_ref?: string | null;
  target_label?: string | null;
  deep_link?: string | null;
  suggested_values?: Record<string, unknown> | null;
  created_at: string;
  expires_at: string;
}

export class VisualContextService {
  readonly follow: FollowViewHub;
  private readonly db: Database;
  private readonly artifacts: LocalArtifactStore;
  private readonly host: ExtensionHost;
  private readonly opStore: SqlOperationStore;
  private readonly sessions = new Map<string, ActiveVisualSession>();
  private readonly pendingRequests = new Map<string, PendingCaptureRequest>();
  private readonly sessionCues = new Map<string, VisualCueItem[]>();

  constructor(params: {
    db: Database;
    artifacts: LocalArtifactStore;
    host: ExtensionHost;
    opStore: SqlOperationStore;
  }) {
    this.db = params.db;
    this.artifacts = params.artifacts;
    this.host = params.host;
    this.opStore = params.opStore;
    this.follow = new FollowViewHub(params.db, params.host);
  }

  /**
   * Fail-closed permission guard verifying that the caller's `TokenGrantEnvelope`
   * authorizes viewing the target organization, project_scope, and view domain.
   */
  public assertGrantAllowsSnapshot(
    grant: Record<string, unknown>,
    target: { orgId: string; projectId?: string | null; viewId: string },
  ): void {
    const grantOrg = String(grant.organization_id ?? "");
    if (!grantOrg || grantOrg !== target.orgId) {
      throw new OperationError(
        "insufficient_scope",
        `Token organization '${grantOrg}' cannot access visual context in '${target.orgId}'.`,
        { statusCode: 403 },
      );
    }

    const domainGrants = (grant.domain_grants as Record<string, string> | undefined) ?? {};
    const orgLevel = domainGrants.org ?? String(grant.organization_access ?? "none");
    if ((ACCESS_RANK[orgLevel] ?? 0) < ACCESS_RANK.read!) {
      throw new OperationError(
        "insufficient_scope",
        "Visual inspection requires at least 'org:read' access.",
        { statusCode: 403 },
      );
    }

    // Enforce project_scope whenever the snapshot belongs to a specific project
    if (target.projectId) {
      const scope = grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
      if (!scope || scope.mode === "none") {
        throw new OperationError(
          "insufficient_scope",
          "Token project_scope is 'none'; project visual pages are inaccessible.",
          { statusCode: 403 },
        );
      }
      if (
        scope.mode === "selected" &&
        (!Array.isArray(scope.project_ids) || !scope.project_ids.includes(target.projectId))
      ) {
        throw new OperationError(
          "insufficient_scope",
          `Project '${target.projectId}' is outside this token's selected project_scope.`,
          { statusCode: 403 },
        );
      }
    }

    // Enforce domain-specific read permissions for protocol/record/plugin pages
    const v = target.viewId;
    if (v === "project_protocols" || v === "protocol") {
      if ((ACCESS_RANK[domainGrants.protocols ?? "none"] ?? 0) < ACCESS_RANK.read!) {
        throw new OperationError(
          "insufficient_scope",
          "Token lacks 'protocols:read' grant required to inspect Protocol visual pages.",
          { statusCode: 403 },
        );
      }
    } else if (v === "project_records" || v === "record") {
      if ((ACCESS_RANK[domainGrants.records ?? "none"] ?? 0) < ACCESS_RANK.read!) {
        throw new OperationError(
          "insufficient_scope",
          "Token lacks 'records:read' grant required to inspect Record visual pages.",
          { statusCode: 403 },
        );
      }
    }
  }

  /** Ingest a live browser DOM + Shadow-DOM visual snapshot and resolve any waiting MCP/CLI capture request. */
  async syncBrowserSnapshot(params: {
    orgId: string;
    actorId: string;
    input: BrowserVisualSyncInput;
  }): Promise<{
    snapshot: VisualSnapshot;
    session_id: string;
    pending_capture_request: { request_id: string; include_png: boolean } | null;
    pending_cues: VisualCueItem[];
  }> {
    const sessionId =
      params.input.session_id && params.input.session_id.startsWith("vses_")
        ? params.input.session_id
        : newUlidId("vses");
    const snapshotId = newUlidId("vis");
    const now = utcNowIso();
    const rawPage = params.input.page ?? {};
    const viewId = String(rawPage.view_id ?? "project_overview");
    const projectId = typeof rawPage.project_id === "string" && rawPage.project_id ? rawPage.project_id : null;
    const protocolId = typeof rawPage.protocol_id === "string" && rawPage.protocol_id ? rawPage.protocol_id : null;
    const protocolVersion =
      typeof rawPage.protocol_version === "string" && rawPage.protocol_version ? rawPage.protocol_version : null;
    const recordId = typeof rawPage.record_id === "string" && rawPage.record_id ? rawPage.record_id : null;
    const subMode = typeof rawPage.sub_mode === "string" && rawPage.sub_mode ? rawPage.sub_mode : null;

    const deepLink =
      typeof rawPage.deep_link === "string" && rawPage.deep_link
        ? rawPage.deep_link
        : buildDeepLink({
            viewId,
            projectId,
            protocolId,
            protocolVersion,
            recordId,
            subMode,
          });

    // Sanitize all element labels/values/text through secret redaction
    const cleanElements: VisualElementNode[] = (params.input.elements ?? [])
      .slice(0, 250)
      .map((el, idx) => ({
        ref: String(el.ref || `@v${idx + 1}`),
        kind: el.kind ?? "card",
        label: truncateText(String(el.label ?? el.kind ?? "element"), 140),
        ...(el.text ? { text: truncateText(String(el.text), 240) } : {}),
        ...(el.value !== undefined ? { value: truncateText(String(el.value), 180) } : {}),
        bbox: {
          x: Number(el.bbox?.x ?? 0),
          y: Number(el.bbox?.y ?? 0),
          width: Number(el.bbox?.width ?? 0),
          height: Number(el.bbox?.height ?? 0),
          in_viewport: Boolean(el.bbox?.in_viewport ?? true),
        },
        ...(el.state ? { state: el.state } : {}),
        ...(el.svg_excerpt ? { svg_excerpt: truncateText(String(el.svg_excerpt), 180) } : {}),
      }));

    const rawDiag = params.input.diagnostics ?? {};
    const diagnostics: VisualDiagnostics = {
      toast: rawDiag.toast
        ? {
            level: String(rawDiag.toast.level ?? "info"),
            message: truncateText(String(rawDiag.toast.message ?? ""), 240),
          }
        : null,
      modals: Array.isArray(rawDiag.modals)
        ? rawDiag.modals.map((m) => truncateText(String(m), 160))
        : [],
      alerts: Array.isArray(rawDiag.alerts)
        ? rawDiag.alerts.slice(0, 50).map((a) => ({
            level: a.level === "error" || a.level === "warning" ? a.level : "info",
            ...(a.code ? { code: String(a.code) } : {}),
            ...(a.path ? { path: String(a.path) } : {}),
            message: truncateText(String(a.message ?? ""), 240),
          }))
        : [],
      widget_summary: {
        total_slots: Number(rawDiag.widget_summary?.total_slots ?? 0),
        shadow_dom_widgets: Number(rawDiag.widget_summary?.shadow_dom_widgets ?? 0),
        fallback_widgets: Number(rawDiag.widget_summary?.fallback_widgets ?? 0),
        crashed_widgets: Number(rawDiag.widget_summary?.crashed_widgets ?? 0),
        csp_iframes: Number(rawDiag.widget_summary?.csp_iframes ?? 0),
        charts_and_svgs: Number(rawDiag.widget_summary?.charts_and_svgs ?? 0),
      },
    };

    const page: VisualPageContext = {
      url: redactVisualSecrets(String(rawPage.url ?? deepLink)),
      deep_link: redactVisualSecrets(deepLink),
      view_id: viewId,
      sub_mode: subMode,
      title: truncateText(String(rawPage.title ?? viewId), 160),
      org_id: params.orgId,
      project_id: projectId,
      project_name:
        typeof rawPage.project_name === "string" ? truncateText(rawPage.project_name, 120) : null,
      protocol_id: protocolId,
      protocol_version: protocolVersion,
      record_id: recordId,
      record_revision: typeof rawPage.record_revision === "number" ? rawPage.record_revision : null,
      lifecycle_state:
        typeof rawPage.lifecycle_state === "string" ? rawPage.lifecycle_state : null,
      viewport: {
        width: Number(rawPage.viewport?.width ?? 1440),
        height: Number(rawPage.viewport?.height ?? 900),
        scroll_x: Number(rawPage.viewport?.scroll_x ?? 0),
        scroll_y: Number(rawPage.viewport?.scroll_y ?? 0),
        device_pixel_ratio: Number(rawPage.viewport?.device_pixel_ratio ?? 1),
      },
    };

    const baseWithoutMd: Omit<VisualSnapshot, "markdown_wireframe"> = {
      snapshot_id: snapshotId,
      source: "live_browser",
      session_id: sessionId,
      captured_at: now,
      created_by: params.actorId,
      pinned: Boolean(params.input.pinned),
      page,
      diagnostics,
      elements: cleanElements,
      visual_media: {},
    };

    const markdownWireframe = formatVisualSnapshotMarkdown(baseWithoutMd);
    const svgText =
      typeof params.input.svg_inline === "string" && params.input.svg_inline.includes("<svg")
        ? redactVisualSecrets(params.input.svg_inline)
        : renderVisualSnapshotSvg({ ...baseWithoutMd, markdown_wireframe: markdownWireframe });

    let svgArtifactId: string | null = null;
    let pngArtifactId: string | null = null;

    // Persist SVG & optional PNG into CAS ArtifactStore when pinned, answering a request, or PNG supplied
    const shouldPersistMedia =
      Boolean(params.input.pinned) ||
      Boolean(params.input.capture_request_id) ||
      Boolean(params.input.png_base64);

    if (shouldPersistMedia) {
      const svgMeta = await this.artifacts.putBytes(new TextEncoder().encode(svgText), {
        filename: `${snapshotId}.svg`,
        mediaType: "image/svg+xml",
        orgId: params.orgId,
        projectId,
        uploadedBy: params.actorId,
      });
      svgArtifactId = String(svgMeta.artifact_id);

      if (typeof params.input.png_base64 === "string" && params.input.png_base64.length > 0) {
        const cleanB64 = params.input.png_base64.replace(/^data:image\/png;base64,/, "").trim();
        const pngBytes = new Uint8Array(Buffer.from(cleanB64, "base64"));
        if (pngBytes.byteLength > 0 && pngBytes.byteLength <= 12 * 1024 * 1024) {
          const pngMeta = await this.artifacts.putBytes(pngBytes, {
            filename: `${snapshotId}.png`,
            mediaType: "image/png",
            orgId: params.orgId,
            projectId,
            uploadedBy: params.actorId,
          });
          pngArtifactId = String(pngMeta.artifact_id);
        }
      }
    }

    const snapshot: VisualSnapshot = {
      ...baseWithoutMd,
      markdown_wireframe: markdownWireframe,
      visual_media: {
        svg_artifact_id: svgArtifactId,
        svg_url: svgArtifactId ? `/api/artifacts/${svgArtifactId}/content` : null,
        png_artifact_id: pngArtifactId,
        png_url: pngArtifactId ? `/api/artifacts/${pngArtifactId}/content` : null,
        svg_inline: svgText,
      },
    };

    this.sessions.set(sessionId, {
      session_id: sessionId,
      org_id: params.orgId,
      actor_id: params.actorId,
      user_agent: params.input.user_agent,
      last_seen_at: now,
      latest_snapshot: snapshot,
    });

    await this.persistSnapshotRow(snapshot);

    // Resolve waiting external agent fresh-capture promise if matched
    if (params.input.capture_request_id) {
      const pending = this.pendingRequests.get(params.input.capture_request_id);
      if (pending && pending.org_id === params.orgId) {
        clearTimeout(pending.timer);
        this.pendingRequests.delete(params.input.capture_request_id);
        pending.resolve(snapshot);
      }
    }

    // Check if any external agent is currently waiting for a fresh capture from this org's tab
    let nextPending: { request_id: string; include_png: boolean } | null = null;
    for (const req of this.pendingRequests.values()) {
      if (req.org_id === params.orgId && (!req.project_id || req.project_id === projectId)) {
        nextPending = { request_id: req.request_id, include_png: req.include_png };
        break;
      }
    }

    const nowMs = Date.now();
    const drainKey = (key: string): VisualCueItem[] => {
      const queued = this.sessionCues.get(key);
      if (!queued || queued.length === 0) return [];
      this.sessionCues.delete(key);
      return queued.filter((c) => Date.parse(c.expires_at) > nowMs);
    };
    const pendingCues = [
      ...drainKey(sessionId),
      ...drainKey(`org:${params.orgId}`),
    ];

    return {
      snapshot,
      session_id: sessionId,
      pending_capture_request: nextPending,
      pending_cues: pendingCues,
    };
  }

  /**
   * Queue a non-destructive, human-gated visual co-presence cue (`highlight`, `navigate`, `suggest_values`)
   * for the user's live open Airalogy browser tab.
   */
  public enqueueVisualCue(params: {
    orgId: string;
    actorId: string;
    grant: Record<string, unknown>;
    kind: "highlight" | "navigate" | "suggest_values";
    tone?: "info" | "warning" | "error";
    message: string;
    projectId?: string | null;
    sessionId?: string | null;
    targetRef?: string | null;
    targetLabel?: string | null;
    deepLink?: string | null;
    suggestedValues?: Record<string, unknown> | null;
  }): { cue: VisualCueItem; delivered_to_session: string | null } {
    this.assertGrantAllowsSnapshot(params.grant, {
      orgId: params.orgId,
      projectId: params.projectId ?? null,
      viewId: "projects",
    });

    if (params.deepLink) {
      const cleanLink = params.deepLink.trim();
      if (!cleanLink.startsWith("#") && !cleanLink.startsWith("/#")) {
        throw new OperationError(
          "invalid_deep_link",
          "Visual navigation cue deep_link must be a same-origin Airalogy hash link (starting with '#' or '/#').",
          { statusCode: 422 },
        );
      }
    }

    // Resolve target live session (if connected)
    let targetSessionId: string | null = params.sessionId ?? null;
    if (!targetSessionId) {
      const matching = this.listActiveSessions(params.orgId).filter(
        (s) => !params.projectId || s.project_id === params.projectId,
      );
      targetSessionId = matching[0]?.session_id ?? null;
    } else {
      const existing = this.sessions.get(targetSessionId);
      if (!existing || existing.org_id !== params.orgId) {
        throw new OperationError("visual_session_not_found", `Visual session '${targetSessionId}' not found.`, {
          statusCode: 404,
        });
      }
      if (existing.latest_snapshot.page.project_id) {
        this.assertGrantAllowsSnapshot(params.grant, {
          orgId: params.orgId,
          projectId: existing.latest_snapshot.page.project_id,
          viewId: existing.latest_snapshot.page.view_id,
        });
      }
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 120_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const safeValues =
      params.suggestedValues && typeof params.suggestedValues === "object"
        ? (JSON.parse(redactVisualSecrets(JSON.stringify(params.suggestedValues))) as Record<
            string,
            unknown
          >)
        : null;

    const cue: VisualCueItem = {
      cue_id: newUlidId("vcue"),
      kind: params.kind,
      tone: params.tone ?? "info",
      message: truncateText(params.message, 260),
      actor_id: params.actorId,
      org_id: params.orgId,
      project_id: params.projectId ?? null,
      session_id: targetSessionId,
      target_ref: params.targetRef ? truncateText(params.targetRef, 64) : null,
      target_label: params.targetLabel ? truncateText(params.targetLabel, 120) : null,
      deep_link: params.deepLink ? redactVisualSecrets(params.deepLink.trim()) : null,
      suggested_values: safeValues,
      created_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
      expires_at: expiresAt,
    };

    const queueKey = targetSessionId ?? `org:${params.orgId}`;
    const list = (this.sessionCues.get(queueKey) ?? []).filter(
      (c) => Date.parse(c.expires_at) > now.getTime(),
    );
    list.push(cue);
    this.sessionCues.set(queueKey, list.slice(-10));
    return { cue, delivered_to_session: targetSessionId };
  }

  private async persistSnapshotRow(snapshot: VisualSnapshot): Promise<void> {
    await this.db.execute(
      `INSERT INTO core_visual_snapshots (
        snapshot_id, org_id, project_id, session_id, source, view_id, title, url, pinned,
        page_json, diagnostics_json, elements_json, markdown_wireframe,
        svg_artifact_id, png_artifact_id, created_by, created_at
      ) VALUES (
        :snapshot_id, :org_id, :project_id, :session_id, :source, :view_id, :title, :url, :pinned,
        :page_json, :diagnostics_json, :elements_json, :markdown_wireframe,
        :svg_artifact_id, :png_artifact_id, :created_by, :created_at
      )`,
      {
        snapshot_id: snapshot.snapshot_id,
        org_id: snapshot.page.org_id,
        project_id: snapshot.page.project_id ?? null,
        session_id: snapshot.session_id ?? null,
        source: snapshot.source,
        view_id: snapshot.page.view_id,
        title: snapshot.page.title,
        url: snapshot.page.deep_link,
        pinned: snapshot.pinned,
        page_json: JSON.stringify(snapshot.page),
        diagnostics_json: JSON.stringify(snapshot.diagnostics),
        elements_json: JSON.stringify(snapshot.elements),
        markdown_wireframe: snapshot.markdown_wireframe,
        svg_artifact_id: snapshot.visual_media.svg_artifact_id ?? null,
        png_artifact_id: snapshot.visual_media.png_artifact_id ?? null,
        created_by: snapshot.created_by,
        created_at: snapshot.captured_at,
      },
    );

    // Keep ephemeral unpinned session heartbeats bounded so DB stays compact
    if (snapshot.session_id && !snapshot.pinned) {
      const oldRows = await this.db.queryAll<{ snapshot_id: string }>(
        `SELECT snapshot_id FROM core_visual_snapshots
         WHERE org_id = :org_id AND session_id = :sid AND pinned = :pinned
         ORDER BY created_at DESC`,
        { org_id: snapshot.page.org_id, sid: snapshot.session_id, pinned: false },
      );
      for (const stale of oldRows.slice(5)) {
        await this.db.execute(
          "DELETE FROM core_visual_snapshots WHERE snapshot_id = :id",
          { id: stale.snapshot_id },
        );
      }
    }
  }

  public listActiveSessions(orgId: string): Array<Omit<ActiveVisualSession, "latest_snapshot"> & {
    view_id: string;
    title: string;
    project_id: string | null;
    protocol_id: string | null;
    record_id: string | null;
    deep_link: string;
    snapshot_id: string;
  }> {
    const cutoff = Date.now() - 15 * 60_000;
    const items: Array<Omit<ActiveVisualSession, "latest_snapshot"> & {
      view_id: string;
      title: string;
      project_id: string | null;
      protocol_id: string | null;
      record_id: string | null;
      deep_link: string;
      snapshot_id: string;
    }> = [];

    for (const [sid, sess] of this.sessions.entries()) {
      if (Date.parse(sess.last_seen_at) < cutoff) {
        this.sessions.delete(sid);
        continue;
      }
      if (sess.org_id !== orgId) continue;
      items.push({
        session_id: sess.session_id,
        org_id: sess.org_id,
        actor_id: sess.actor_id,
        user_agent: sess.user_agent,
        last_seen_at: sess.last_seen_at,
        view_id: sess.latest_snapshot.page.view_id,
        title: sess.latest_snapshot.page.title,
        project_id: sess.latest_snapshot.page.project_id ?? null,
        protocol_id: sess.latest_snapshot.page.protocol_id ?? null,
        record_id: sess.latest_snapshot.page.record_id ?? null,
        deep_link: sess.latest_snapshot.page.deep_link,
        snapshot_id: sess.latest_snapshot.snapshot_id,
      });
    }
    return items.sort((a, b) => b.last_seen_at.localeCompare(a.last_seen_at));
  }

  private async attachMcpImageIfRequested(
    snapshot: VisualSnapshot,
    includeImage: boolean,
  ): Promise<VisualSnapshot> {
    if (!includeImage) {
      const { svg_inline: _omitSvg, _mcp_images: _omitImg, ...restMedia } = snapshot.visual_media;
      return { ...snapshot, visual_media: restMedia };
    }
    let pngBytes: Uint8Array | null = null;
    if (snapshot.visual_media.png_artifact_id) {
      try {
        pngBytes = await this.artifacts.readBytes(snapshot.visual_media.png_artifact_id);
      } catch {
        pngBytes = null;
      }
    }
    if (!pngBytes) {
      pngBytes = await renderVisualSnapshotPng(snapshot);
      const pngMeta = await this.artifacts.putBytes(pngBytes, {
        filename: `${snapshot.snapshot_id}.png`,
        mediaType: "image/png",
        orgId: snapshot.page.org_id,
        projectId: snapshot.page.project_id ?? null,
        uploadedBy: snapshot.created_by,
      });
      const pngId = String(pngMeta.artifact_id);
      snapshot = {
        ...snapshot,
        visual_media: {
          ...snapshot.visual_media,
          png_artifact_id: pngId,
          png_url: `/api/artifacts/${pngId}/content`,
        },
      };
      await this.db.execute(
        "UPDATE core_visual_snapshots SET png_artifact_id = :png_id WHERE snapshot_id = :id",
        { png_id: pngId, id: snapshot.snapshot_id },
      );
    }

    return {
      ...snapshot,
      visual_media: {
        ...snapshot.visual_media,
        _mcp_images: [
          {
            mimeType: "image/png",
            data: Buffer.from(pngBytes).toString("base64"),
          },
        ],
      },
    };
  }

  /**
   * Returns the active live browser tab's visual snapshot (optionally requesting a fresh PNG capture),
   * or falls back cleanly to headless rendering if no browser tab is currently connected.
   */
  async getActivePage(params: {
    orgId: string;
    actorId: string;
    grant: Record<string, unknown>;
    sessionId?: string | null;
    projectId?: string | null;
    freshCapture?: boolean;
    includeImage?: boolean;
    waitMs?: number;
    baseUrl?: string;
  }): Promise<VisualSnapshot> {
    const activeSessions = Array.from(this.sessions.values())
      .filter((s) => s.org_id === params.orgId)
      .filter((s) => !params.sessionId || s.session_id === params.sessionId)
      .filter((s) => !params.projectId || s.latest_snapshot.page.project_id === params.projectId)
      .sort((a, b) => b.last_seen_at.localeCompare(a.last_seen_at));

    let chosen = activeSessions[0]?.latest_snapshot ?? null;

    if (chosen && params.freshCapture) {
      const reqId = newUlidId("vreq");
      const timeoutMs = Math.min(4_000, Math.max(300, Number(params.waitMs ?? 1_800)));
      const refreshed = await new Promise<VisualSnapshot | null>((resolveReq) => {
        const timer = setTimeout(() => {
          this.pendingRequests.delete(reqId);
          resolveReq(null);
        }, timeoutMs);
        this.pendingRequests.set(reqId, {
          request_id: reqId,
          org_id: params.orgId,
          project_id: params.projectId ?? null,
          include_png: Boolean(params.includeImage ?? true),
          resolve: (snap) => resolveReq(snap),
          timer,
        });
      });
      if (refreshed) chosen = refreshed;
    }

    if (chosen) {
      this.assertGrantAllowsSnapshot(params.grant, {
        orgId: chosen.page.org_id,
        projectId: chosen.page.project_id,
        viewId: chosen.page.view_id,
      });
      return this.attachMcpImageIfRequested(chosen, Boolean(params.includeImage ?? false));
    }

    // Check most recent persisted snapshot in DB for this org
    const latestRow = await this.db.queryOne<{ snapshot_id: string }>(
      `SELECT snapshot_id FROM core_visual_snapshots
       WHERE org_id = :org_id ${params.projectId ? "AND project_id = :pid" : ""}
       ORDER BY created_at DESC LIMIT 1`,
      params.projectId ? { org_id: params.orgId, pid: params.projectId } : { org_id: params.orgId },
    );
    if (latestRow) {
      return this.getSnapshot({
        orgId: params.orgId,
        grant: params.grant,
        snapshotId: latestRow.snapshot_id,
        includeImage: Boolean(params.includeImage ?? false),
      });
    }

    // Zero browser tab open and zero prior snapshots -> deterministically render Organization/Project visual page!
    return this.renderServerPage({
      orgId: params.orgId,
      actorId: params.actorId,
      grant: params.grant,
      view: params.projectId ? "overview" : "projects",
      projectId: params.projectId ?? null,
      includeImage: Boolean(params.includeImage ?? false),
      baseUrl: params.baseUrl,
    });
  }

  async listSnapshots(params: {
    orgId: string;
    grant: Record<string, unknown>;
    projectId?: string | null;
    viewId?: string | null;
    pinnedOnly?: boolean;
    limit?: number;
  }): Promise<Array<Record<string, unknown>>> {
    this.assertGrantAllowsSnapshot(params.grant, {
      orgId: params.orgId,
      projectId: params.projectId ?? null,
      viewId: "projects",
    });
    const limit = Math.min(100, Math.max(1, Number(params.limit ?? 20)));
    const clauses = ["org_id = :org_id"];
    const q: Record<string, unknown> = { org_id: params.orgId, limit };
    if (params.projectId) {
      clauses.push("project_id = :project_id");
      q.project_id = params.projectId;
    }
    if (params.viewId) {
      clauses.push("view_id = :view_id");
      q.view_id = params.viewId;
    }
    if (params.pinnedOnly) {
      clauses.push("pinned = :pinned");
      q.pinned = true;
    }

    const rows = await this.db.queryAll<{
      snapshot_id: string;
      project_id: string | null;
      session_id: string | null;
      source: string;
      view_id: string;
      title: string;
      url: string;
      pinned: boolean | number;
      svg_artifact_id: string | null;
      png_artifact_id: string | null;
      created_by: string;
      created_at: string;
    }>(
      `SELECT snapshot_id, project_id, session_id, source, view_id, title, url, pinned,
              svg_artifact_id, png_artifact_id, created_by, created_at
       FROM core_visual_snapshots
       WHERE ${clauses.join(" AND ")}
       ORDER BY created_at DESC LIMIT :limit`,
      q,
    );

    const scope = params.grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
    return rows
      .filter((r) => {
        if (!r.project_id) return true;
        if (!scope || scope.mode === "none") return false;
        if (scope.mode === "selected") {
          return Array.isArray(scope.project_ids) && scope.project_ids.includes(r.project_id);
        }
        return true;
      })
      .map((r) => ({
        snapshot_id: r.snapshot_id,
        project_id: r.project_id,
        session_id: r.session_id,
        source: r.source,
        view_id: r.view_id,
        title: r.title,
        deep_link: r.url,
        pinned: Boolean(r.pinned),
        svg_url: r.svg_artifact_id ? `/api/artifacts/${r.svg_artifact_id}/content` : null,
        png_url: r.png_artifact_id ? `/api/artifacts/${r.png_artifact_id}/content` : null,
        created_by: r.created_by,
        created_at: r.created_at,
      }));
  }

  async getSnapshot(params: {
    orgId: string;
    grant: Record<string, unknown>;
    snapshotId: string;
    includeImage?: boolean;
  }): Promise<VisualSnapshot> {
    const row = await this.db.queryOne<{
      snapshot_id: string;
      org_id: string;
      project_id: string | null;
      session_id: string | null;
      source: VisualSnapshotSource;
      view_id: string;
      title: string;
      url: string;
      pinned: boolean | number;
      page_json: string;
      diagnostics_json: string;
      elements_json: string;
      markdown_wireframe: string;
      svg_artifact_id: string | null;
      png_artifact_id: string | null;
      created_by: string;
      created_at: string;
    }>(
      "SELECT * FROM core_visual_snapshots WHERE snapshot_id = :id AND org_id = :org_id",
      { id: params.snapshotId, org_id: params.orgId },
    );

    if (!row) {
      throw new OperationError("visual_snapshot_not_found", `Visual snapshot '${params.snapshotId}' not found.`, {
        statusCode: 404,
      });
    }

    this.assertGrantAllowsSnapshot(params.grant, {
      orgId: row.org_id,
      projectId: row.project_id,
      viewId: row.view_id,
    });

    const snapshot: VisualSnapshot = {
      snapshot_id: row.snapshot_id,
      source: row.source,
      session_id: row.session_id,
      captured_at: row.created_at,
      created_by: row.created_by,
      pinned: Boolean(row.pinned),
      page: JSON.parse(row.page_json) as VisualPageContext,
      diagnostics: JSON.parse(row.diagnostics_json) as VisualDiagnostics,
      elements: JSON.parse(row.elements_json) as VisualElementNode[],
      markdown_wireframe: row.markdown_wireframe,
      visual_media: {
        svg_artifact_id: row.svg_artifact_id,
        svg_url: row.svg_artifact_id ? `/api/artifacts/${row.svg_artifact_id}/content` : null,
        png_artifact_id: row.png_artifact_id,
        png_url: row.png_artifact_id ? `/api/artifacts/${row.png_artifact_id}/content` : null,
      },
    };

    return this.attachMcpImageIfRequested(snapshot, Boolean(params.includeImage ?? false));
  }

  /**
   * Headlessly renders any core Airalogy page (`projects`, `overview`, `protocol`, `record`, `approvals`)
   * directly from live database state into a full `VisualSnapshot` + SVG artifact + optional PNG!
   */
  async renderServerPage(params: {
    orgId: string;
    actorId: string;
    grant: Record<string, unknown>;
    view: "projects" | "overview" | "protocol" | "record" | "approvals";
    projectId?: string | null;
    protocolId?: string | null;
    version?: string | null;
    recordId?: string | null;
    includeImage?: boolean;
    renderer?: "fast_svg" | "browser_png";
    baseUrl?: string;
  }): Promise<VisualSnapshot> {
    const viewMap: Record<string, string> = {
      projects: "projects",
      overview: "project_overview",
      protocol: "project_protocols",
      record: "project_records",
      approvals: "approvals",
    };
    const canonicalViewId = viewMap[params.view] ?? params.view;

    this.assertGrantAllowsSnapshot(params.grant, {
      orgId: params.orgId,
      projectId: params.projectId ?? null,
      viewId: canonicalViewId,
    });

    let projectRow: { id: string; name: string; slug: string; description: string; direct_risk_ceiling: string } | null =
      null;
    if (params.projectId) {
      projectRow = await this.db.queryOne(
        "SELECT id, name, slug, description, direct_risk_ceiling FROM core_projects WHERE id = :id AND org_id = :org_id",
        { id: params.projectId, org_id: params.orgId },
      );
      if (!projectRow) {
        throw new OperationError("project_not_found", `Project '${params.projectId}' not found.`, {
          statusCode: 404,
        });
      }
    }

    let snapshot: VisualSnapshot;

    if (params.view === "protocol" || params.view === "record") {
      if (!projectRow) {
        throw new OperationError("invalid_input", `'project_id' is required to render '${params.view}' view.`, {
          statusCode: 422,
        });
      }
      let protoId = params.protocolId ?? null;
      let protoVer = params.version ?? null;
      let recordEnvelope: Record<string, unknown> | null = null;
      let chainVerified = true;
      let chainErrors: string[] = [];

      if (params.view === "record") {
        // Also require protocols:read when rendering a record notebook against its protocol IR
        this.assertGrantAllowsSnapshot(params.grant, {
          orgId: params.orgId,
          projectId: projectRow.id,
          viewId: "project_protocols",
        });
        const recRow = params.recordId
          ? await this.db.queryOne<{
              protocol_id: string;
              protocol_version: string;
              record_id: string;
              envelope_json: string;
            }>(
              `SELECT protocol_id, protocol_version, record_id, envelope_json
               FROM core_record_revisions
               WHERE project_id = :pid AND record_id = :rid
               ORDER BY revision DESC LIMIT 1`,
              { pid: projectRow.id, rid: params.recordId },
            )
          : await this.db.queryOne<{
              protocol_id: string;
              protocol_version: string;
              record_id: string;
              envelope_json: string;
            }>(
              `SELECT protocol_id, protocol_version, record_id, envelope_json
               FROM core_record_revisions
               WHERE project_id = :pid ${protoId ? "AND protocol_id = :proto_id" : ""}
               ORDER BY created_at DESC, revision DESC LIMIT 1`,
              protoId ? { pid: projectRow.id, proto_id: protoId } : { pid: projectRow.id },
            );

        if (!recRow) {
          throw new OperationError("record_not_found", "Target record not found in project.", {
            statusCode: 404,
          });
        }
        protoId = recRow.protocol_id;
        protoVer = recRow.protocol_version;
        recordEnvelope = JSON.parse(recRow.envelope_json) as Record<string, unknown>;

        const revRows = await this.db.queryAll<{ envelope_json: string }>(
          "SELECT envelope_json FROM core_record_revisions WHERE project_id = :pid AND record_id = :rid ORDER BY revision ASC",
          { pid: projectRow.id, rid: recRow.record_id },
        );
        const chainCheck = verifyRevisionChain(
          revRows.map((r) => JSON.parse(r.envelope_json) as Record<string, unknown>),
        );
        chainVerified = chainCheck.valid;
        chainErrors = chainCheck.errors;
      }

      const protoRow = protoId
        ? await this.db.queryOne<{ ir_json: string }>(
            `SELECT ir_json FROM core_protocol_versions
             WHERE project_id = :pid AND protocol_id = :proto_id ${protoVer ? "AND version = :ver" : ""}
             ORDER BY created_at DESC LIMIT 1`,
            protoVer
              ? { pid: projectRow.id, proto_id: protoId, ver: protoVer }
              : { pid: projectRow.id, proto_id: protoId },
          )
        : await this.db.queryOne<{ ir_json: string }>(
            `SELECT ir_json FROM core_protocol_versions
             WHERE project_id = :pid ORDER BY created_at DESC LIMIT 1`,
            { pid: projectRow.id },
          );

      if (!protoRow) {
        throw new OperationError("protocol_not_found", "Target protocol not found in project.", {
          statusCode: 404,
        });
      }

      const boot = this.host.uiBootstrapPayload();
      const activeWidgetTypes = new Set(Object.keys((boot.types as Record<string, unknown>) ?? {}));

      snapshot = buildProtocolAndRecordVisualSnapshot({
        ir: JSON.parse(protoRow.ir_json) as Record<string, unknown>,
        record: recordEnvelope,
        typeRegistry: this.host.activeTypeRegistry(),
        activeWidgetTypes,
        orgId: params.orgId,
        projectId: projectRow.id,
        projectName: projectRow.name,
        baseUrl: params.baseUrl,
        createdBy: params.actorId,
        chainVerified,
        chainErrors,
      });
    } else if (params.view === "approvals") {
      const items = await this.opStore.listOperations({
        status: null,
        orgId: params.orgId,
      });
      const pendingCount = items.filter((i) => i.status === "pending_approval").length;
      const elements: VisualElementNode[] = [
        {
          ref: "@topbar",
          kind: "topbar",
          label: "Topbar Breadcrumbs",
          text: `${params.orgId} / Approval Inbox (${pendingCount} pending)`,
          bbox: { x: 236, y: 0, width: 1044, height: 56, in_viewport: true },
        },
        {
          ref: "@nav-approvals",
          kind: "sidebar-nav",
          label: "Approval Inbox",
          bbox: { x: 12, y: 218, width: 212, height: 32, in_viewport: true },
          state: { active: true },
        },
        {
          ref: "@header",
          kind: "heading",
          label: "Global Approval Inbox",
          text: `${pendingCount} pending review · ${items.length} total ticket(s)`,
          bbox: { x: 264, y: 84, width: 988, height: 56, in_viewport: true },
        },
      ];
      let cy = 156;
      for (const ticket of items.slice(0, 20)) {
        elements.push({
          ref: `@op-${String(ticket.operation_id).slice(-8)}`,
          kind: "card",
          label: `${String(ticket.operation_spec_id)} [${String(ticket.status)}]`,
          value: `risk=${String(ticket.risk_level)} · actor=${String(ticket.actor_id)}`,
          text: String(ticket.preview_summary ?? ""),
          bbox: { x: 264, y: cy, width: 988, height: 64, in_viewport: cy < 900 },
          state: { invalid: ticket.status === "pending_approval" },
        });
        cy += 72;
      }
      const deepLink = buildDeepLink({ baseUrl: params.baseUrl, viewId: "approvals" });
      const baseSnap: Omit<VisualSnapshot, "markdown_wireframe"> = {
        snapshot_id: newUlidId("vis"),
        source: "headless_render",
        session_id: null,
        captured_at: utcNowIso(),
        created_by: params.actorId,
        pinned: false,
        page: {
          url: deepLink,
          deep_link: deepLink,
          view_id: "approvals",
          sub_mode: "pending_approval",
          title: `Approval Inbox (${pendingCount} pending)`,
          org_id: params.orgId,
          viewport: { width: 1440, height: 900, scroll_x: 0, scroll_y: 0, device_pixel_ratio: 2 },
        },
        diagnostics: {
          toast: null,
          modals: [],
          alerts:
            pendingCount > 0
              ? [
                  {
                    level: "warning",
                    code: "pending_approvals",
                    message: `${pendingCount} operation(s) awaiting human approval in Global Approval Inbox.`,
                  },
                ]
              : [],
          widget_summary: {
            total_slots: 0,
            shadow_dom_widgets: 0,
            fallback_widgets: 0,
            crashed_widgets: 0,
            csp_iframes: 0,
            charts_and_svgs: 0,
          },
        },
        elements,
        visual_media: {},
      };
      const md = formatVisualSnapshotMarkdown(baseSnap);
      snapshot = {
        ...baseSnap,
        markdown_wireframe: md,
        visual_media: { svg_inline: renderVisualSnapshotSvg({ ...baseSnap, markdown_wireframe: md }) },
      };
    } else if (params.view === "overview" && projectRow) {
      const [protoCntRow, recCntRow, pendingOps] = await Promise.all([
        this.db.queryOne<{ cnt: number }>(
          `SELECT COUNT(DISTINCT v.protocol_id) AS cnt FROM core_protocol_versions v
           LEFT JOIN core_reference_datasets d USING (org_id, project_id, protocol_id)
           WHERE v.project_id = :pid AND d.protocol_id IS NULL`,
          { pid: projectRow.id },
        ),
        this.db.queryOne<{ cnt: number }>(
          "SELECT COUNT(DISTINCT record_id) AS cnt FROM core_record_revisions WHERE project_id = :pid",
          { pid: projectRow.id },
        ),
        this.opStore.listOperations({ status: "pending_approval", orgId: params.orgId }),
      ]);
      const activePlugins = this.host.listPlugins().filter((p) => Boolean(p.enabled));
      const protoCnt = Number(protoCntRow?.cnt ?? 0);
      const recCnt = Number(recCntRow?.cnt ?? 0);
      const deepLink = buildDeepLink({
        baseUrl: params.baseUrl,
        viewId: "project_overview",
        projectId: projectRow.id,
      });
      const elements: VisualElementNode[] = [
        {
          ref: "@topbar",
          kind: "topbar",
          label: "Topbar Breadcrumbs",
          text: `${params.orgId} / ${projectRow.name}`,
          bbox: { x: 236, y: 0, width: 1044, height: 56, in_viewport: true },
        },
        {
          ref: "@nav-overview",
          kind: "sidebar-nav",
          label: "Overview",
          bbox: { x: 12, y: 104, width: 212, height: 32, in_viewport: true },
          state: { active: true },
        },
        {
          ref: "@header",
          kind: "heading",
          label: projectRow.name,
          text: projectRow.description || `Project slug: ${projectRow.slug} · Risk ceiling: ${projectRow.direct_risk_ceiling}`,
          bbox: { x: 264, y: 84, width: 988, height: 60, in_viewport: true },
        },
        {
          ref: "@stat-protocols",
          kind: "stat",
          label: "Published Protocols",
          value: String(protoCnt),
          bbox: { x: 264, y: 160, width: 316, height: 84, in_viewport: true },
        },
        {
          ref: "@stat-records",
          kind: "stat",
          label: "Lab Records",
          value: String(recCnt),
          bbox: { x: 600, y: 160, width: 316, height: 84, in_viewport: true },
        },
        {
          ref: "@stat-plugins",
          kind: "stat",
          label: "Active Plugins",
          value: String(activePlugins.length),
          bbox: { x: 936, y: 160, width: 316, height: 84, in_viewport: true },
        },
      ];
      const baseSnap: Omit<VisualSnapshot, "markdown_wireframe"> = {
        snapshot_id: newUlidId("vis"),
        source: "headless_render",
        session_id: null,
        captured_at: utcNowIso(),
        created_by: params.actorId,
        pinned: false,
        page: {
          url: deepLink,
          deep_link: deepLink,
          view_id: "project_overview",
          title: `${projectRow.name} — Project Overview`,
          org_id: params.orgId,
          project_id: projectRow.id,
          project_name: projectRow.name,
          viewport: { width: 1440, height: 900, scroll_x: 0, scroll_y: 0, device_pixel_ratio: 2 },
        },
        diagnostics: {
          toast: null,
          modals: [],
          alerts:
            pendingOps.length > 0
              ? [
                  {
                    level: "info",
                    code: "pending_approvals",
                    message: `${pendingOps.length} operation(s) pending in Global Approval Inbox.`,
                  },
                ]
              : [],
          widget_summary: {
            total_slots: 0,
            shadow_dom_widgets: 0,
            fallback_widgets: 0,
            crashed_widgets: 0,
            csp_iframes: 0,
            charts_and_svgs: 0,
          },
        },
        elements,
        visual_media: {},
      };
      const md = formatVisualSnapshotMarkdown(baseSnap);
      snapshot = {
        ...baseSnap,
        markdown_wireframe: md,
        visual_media: { svg_inline: renderVisualSnapshotSvg({ ...baseSnap, markdown_wireframe: md }) },
      };
    } else {
      // Default: All Projects directory
      const scope = params.grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
      const rows = await this.db.queryAll<{
        id: string;
        slug: string;
        name: string;
        description: string;
        direct_risk_ceiling: string;
      }>("SELECT id, slug, name, description, direct_risk_ceiling FROM core_projects WHERE org_id = :org_id ORDER BY created_at DESC", {
        org_id: params.orgId,
      });
      const visibleProjects = rows.filter((r) => {
        if (!scope || scope.mode === "all_in_org") return true;
        if (scope.mode === "none") return false;
        return Array.isArray(scope.project_ids) && scope.project_ids.includes(r.id);
      });
      const elements: VisualElementNode[] = [
        {
          ref: "@topbar",
          kind: "topbar",
          label: "Topbar Breadcrumbs",
          text: `${params.orgId} / All Projects`,
          bbox: { x: 236, y: 0, width: 1044, height: 56, in_viewport: true },
        },
        {
          ref: "@nav-projects",
          kind: "sidebar-nav",
          label: "All Projects",
          bbox: { x: 12, y: 66, width: 212, height: 32, in_viewport: true },
          state: { active: true },
        },
        {
          ref: "@header",
          kind: "heading",
          label: "All Projects Directory",
          text: `${visibleProjects.length} authorized project(s) in ${params.orgId}`,
          bbox: { x: 264, y: 84, width: 988, height: 56, in_viewport: true },
        },
      ];
      let cy = 156;
      for (const proj of visibleProjects.slice(0, 20)) {
        elements.push({
          ref: `@proj-${proj.slug}`,
          kind: "card",
          label: proj.name,
          value: `id=${proj.id} · slug=${proj.slug} · ceiling=${proj.direct_risk_ceiling}`,
          text: proj.description || undefined,
          bbox: { x: 264, y: cy, width: 988, height: 56, in_viewport: cy < 900 },
        });
        cy += 64;
      }
      const deepLink = buildDeepLink({ baseUrl: params.baseUrl, viewId: "projects" });
      const baseSnap: Omit<VisualSnapshot, "markdown_wireframe"> = {
        snapshot_id: newUlidId("vis"),
        source: "headless_render",
        session_id: null,
        captured_at: utcNowIso(),
        created_by: params.actorId,
        pinned: false,
        page: {
          url: deepLink,
          deep_link: deepLink,
          view_id: "projects",
          title: "All Projects",
          org_id: params.orgId,
          viewport: { width: 1440, height: 900, scroll_x: 0, scroll_y: 0, device_pixel_ratio: 2 },
        },
        diagnostics: {
          toast: null,
          modals: [],
          alerts: [],
          widget_summary: {
            total_slots: 0,
            shadow_dom_widgets: 0,
            fallback_widgets: 0,
            crashed_widgets: 0,
            csp_iframes: 0,
            charts_and_svgs: 0,
          },
        },
        elements,
        visual_media: {},
      };
      const md = formatVisualSnapshotMarkdown(baseSnap);
      snapshot = {
        ...baseSnap,
        markdown_wireframe: md,
        visual_media: { svg_inline: renderVisualSnapshotSvg({ ...baseSnap, markdown_wireframe: md }) },
      };
    }

    // Store generated SVG into CAS ArtifactStore
    const svgText = snapshot.visual_media.svg_inline ?? renderVisualSnapshotSvg(snapshot);
    const svgMeta = await this.artifacts.putBytes(new TextEncoder().encode(svgText), {
      filename: `${snapshot.snapshot_id}.svg`,
      mediaType: "image/svg+xml",
      orgId: params.orgId,
      projectId: snapshot.page.project_id ?? null,
      uploadedBy: params.actorId,
    });
    const svgId = String(svgMeta.artifact_id);

    let pngId: string | null = null;
    let source: VisualSnapshotSource = "headless_render";

    if (params.renderer === "browser_png" && params.baseUrl) {
      const browserPng = await captureLocalBrowserPng({
        targetUrl: snapshot.page.deep_link.startsWith("http")
          ? snapshot.page.deep_link
          : `${params.baseUrl.replace(/\/+$/, "")}${snapshot.page.deep_link}`,
        allowedOrigin: new URL(params.baseUrl).origin,
      });
      if (browserPng) {
        source = "headless_browser";
        const pngMeta = await this.artifacts.putBytes(browserPng, {
          filename: `${snapshot.snapshot_id}.png`,
          mediaType: "image/png",
          orgId: params.orgId,
          projectId: snapshot.page.project_id ?? null,
          uploadedBy: params.actorId,
        });
        pngId = String(pngMeta.artifact_id);
      }
    }

    snapshot = {
      ...snapshot,
      source,
      visual_media: {
        svg_artifact_id: svgId,
        svg_url: `/api/artifacts/${svgId}/content`,
        png_artifact_id: pngId,
        png_url: pngId ? `/api/artifacts/${pngId}/content` : null,
        svg_inline: svgText,
      },
    };

    await this.persistSnapshotRow(snapshot);
    return this.attachMcpImageIfRequested(snapshot, Boolean(params.includeImage ?? false));
  }
}
