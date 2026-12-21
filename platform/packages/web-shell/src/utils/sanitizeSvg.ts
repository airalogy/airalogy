/**
 * Fail-Closed SVG Sanitizer for Agent-Generated Scientific Figures.
 *
 * Security invariants:
 *   - Uses strict element & attribute allowlists via DOMParser ("image/svg+xml").
 *   - Strips <script>, <foreignObject>, <iframe>, <image>, <use>, <style>, <a>,
 *     animation/SMIL tags, all `on*` event attributes, and any `javascript:` /
 *     `data:` / external `http(s):` URL references.
 *   - Only allows local fragment references `url(#safeId)` inside clip-path/fill/stroke/marker.
 *   - Returns `null` fail-closed on malformed XML or empty graphics.
 */

const ALLOWED_ELEMENTS = new Map<string, string>([
  ["svg", "svg"],
  ["g", "g"],
  ["path", "path"],
  ["line", "line"],
  ["polyline", "polyline"],
  ["polygon", "polygon"],
  ["rect", "rect"],
  ["circle", "circle"],
  ["ellipse", "ellipse"],
  ["text", "text"],
  ["tspan", "tspan"],
  ["title", "title"],
  ["desc", "desc"],
  ["defs", "defs"],
  ["clippath", "clipPath"],
  ["lineargradient", "linearGradient"],
  ["radialgradient", "radialGradient"],
  ["stop", "stop"],
  ["marker", "marker"],
]);

const GRAPHIC_ELEMENTS = new Set([
  "path",
  "line",
  "polyline",
  "polygon",
  "rect",
  "circle",
  "ellipse",
  "text",
]);

const ALLOWED_ATTRS = new Set([
  "viewbox",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "dx",
  "dy",
  "d",
  "points",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "opacity",
  "transform",
  "text-anchor",
  "dominant-baseline",
  "font-size",
  "font-family",
  "font-weight",
  "letter-spacing",
  "id",
  "clip-path",
  "marker-start",
  "marker-mid",
  "marker-end",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientunits",
  "gradienttransform",
  "markerwidth",
  "markerheight",
  "refx",
  "refy",
  "orient",
  "preserveaspectratio",
  "role",
  "aria-label",
]);

const CANONICAL_ATTR_NAMES: Record<string, string> = {
  viewbox: "viewBox",
  gradientunits: "gradientUnits",
  gradienttransform: "gradientTransform",
  markerwidth: "markerWidth",
  markerheight: "markerHeight",
  refx: "refX",
  refy: "refY",
  preserveaspectratio: "preserveAspectRatio",
};

const DANGEROUS_VALUE_RE =
  /(?:javascript\s*:|vbscript\s*:|data\s*:|https?\s*:|\/\/|expression\s*\(|@import)/i;
const SAFE_LOCAL_URL_RE = /^url\(#([A-Za-z_][A-Za-z0-9_-]{0,63})\)$/;
const SAFE_VIEWBOX_RE = /^\s*-?\d+(?:\.\d+)?[\s,]+-?\d+(?:\.\d+)?[\s,]+\d+(?:\.\d+)?[\s,]+\d+(?:\.\d+)?\s*$/;
const SAFE_ID_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

function isSafeAttrValue(attrLower: string, rawVal: string): boolean {
  const val = rawVal.trim();
  if (!val || val.length > 8192) return false;
  if (DANGEROUS_VALUE_RE.test(val)) return false;

  if (attrLower === "id") return SAFE_ID_RE.test(val);
  if (attrLower === "viewbox") return SAFE_VIEWBOX_RE.test(val);

  if (val.toLowerCase().includes("url(")) {
    return SAFE_LOCAL_URL_RE.test(val);
  }
  return true;
}

function escapeXmlAttr(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeXmlText(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function serializeSanitizedNode(
  el: Element,
  state: { hasGraphic: boolean; nodeCount: number },
  isRoot: boolean,
): string | null {
  state.nodeCount += 1;
  if (state.nodeCount > 1500) return null;

  const tagLower = el.tagName.toLowerCase();
  const canonicalTag = ALLOWED_ELEMENTS.get(tagLower);
  if (!canonicalTag) return null;
  if (isRoot && canonicalTag !== "svg") return null;

  if (GRAPHIC_ELEMENTS.has(tagLower)) {
    state.hasGraphic = true;
  }

  const attrs: string[] = [];
  let hasViewBox = false;
  let numWidth = 0;
  let numHeight = 0;

  if (isRoot) {
    attrs.push('xmlns="http://www.w3.org/2000/svg"');
  }

  for (const attr of Array.from(el.attributes)) {
    const lower = attr.name.toLowerCase();
    if (lower.startsWith("on")) continue;
    if (lower === "xmlns" || lower.startsWith("xmlns:")) continue;
    if (!ALLOWED_ATTRS.has(lower)) continue;
    if (!isSafeAttrValue(lower, attr.value)) continue;

    if (isRoot && (lower === "width" || lower === "height")) {
      const parsed = Number.parseFloat(attr.value);
      if (Number.isFinite(parsed) && parsed > 0) {
        if (lower === "width") numWidth = parsed;
        if (lower === "height") numHeight = parsed;
      }
      continue;
    }
    if (isRoot && lower === "viewbox") {
      hasViewBox = true;
    }
    const outName = CANONICAL_ATTR_NAMES[lower] ?? lower;
    attrs.push(`${outName}="${escapeXmlAttr(attr.value.trim())}"`);
  }

  if (isRoot && !hasViewBox) {
    const w = numWidth > 0 ? Math.min(2000, Math.round(numWidth)) : 640;
    const h = numHeight > 0 ? Math.min(2000, Math.round(numHeight)) : 260;
    attrs.push(`viewBox="0 0 ${w} ${h}"`);
  }

  const childParts: string[] = [];
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 1) {
      const rendered = serializeSanitizedNode(child as Element, state, false);
      if (rendered) childParts.push(rendered);
    } else if (child.nodeType === 3) {
      if (canonicalTag === "text" || canonicalTag === "tspan" || canonicalTag === "title" || canonicalTag === "desc") {
        const text = child.textContent ?? "";
        if (text) childParts.push(escapeXmlText(text));
      }
    }
  }

  const attrStr = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
  if (childParts.length === 0) {
    return `<${canonicalTag}${attrStr}/>`;
  }
  return `<${canonicalTag}${attrStr}>${childParts.join("")}</${canonicalTag}>`;
}

/**
 * Sanitize an SVG snippet fail-closed. Returns clean serialized SVG markup or `null` if invalid/empty.
 */
export function sanitizeSvg(rawMarkup: string): string | null {
  const trimmed = rawMarkup.trim();
  if (!trimmed || trimmed.length > 160_000) return null;
  if (!/<svg[\s>]/i.test(trimmed)) return null;
  if (typeof DOMParser === "undefined") return null;

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(trimmed, "image/svg+xml");
    const parserErrors = doc.getElementsByTagName("parsererror");
    if (parserErrors && parserErrors.length > 0) return null;

    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== "svg") return null;

    const state = { hasGraphic: false, nodeCount: 0 };
    const serialized = serializeSanitizedNode(root, state, true);
    if (!serialized || !state.hasGraphic) return null;
    return serialized;
  } catch {
    return null;
  }
}

export function extractSvgTitle(sanitizedSvg: string, fallbackIndex = 1): string {
  const match = /<title>([^<]{1,120})<\/title>/i.exec(sanitizedSvg);
  const title = match?.[1]?.trim();
  return title || `Scientific Figure ${fallbackIndex}`;
}

/** Extract all valid sanitized ```svg fenced blocks from Markdown text. */
export function extractSanitizedSvgFigures(
  markdown: string,
): Array<{ title: string; svg: string; index: number }> {
  const figures: Array<{ title: string; svg: string; index: number }> = [];
  const fenceRe = /```svg[ \t]*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(markdown)) !== null) {
    const clean = sanitizeSvg(match[1] ?? "");
    if (!clean) continue;
    const idx = figures.length + 1;
    figures.push({
      title: extractSvgTitle(clean, idx),
      svg: clean,
      index: idx,
    });
  }
  return figures;
}
