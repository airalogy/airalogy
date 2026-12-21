/**
 * Lightweight, XSS-safe inline & block Markdown report parser.
 * Renders structured headings, GFM pipe tables, bullet lists, blockquotes, and code fences
 * through pure Vue templates without `v-html`.
 */

export interface InlineTextSpan {
  kind: "text" | "bold" | "code" | "bold_code" | "italic" | "strike" | "link" | "image";
  text: string;
  href?: string;
  src?: string;
}

export interface MarkdownTaskItem {
  checked: boolean;
  spans: InlineTextSpan[];
}

export type ReportBlock =
  | { kind: "heading"; level: 1 | 2 | 3 | 4; spans: InlineTextSpan[] }
  | { kind: "paragraph"; spans: InlineTextSpan[] }
  | { kind: "bullet_list"; items: InlineTextSpan[][] }
  | { kind: "ordered_list"; start: number; items: InlineTextSpan[][] }
  | { kind: "task_list"; items: MarkdownTaskItem[] }
  | { kind: "blockquote"; spans: InlineTextSpan[] }
  | { kind: "table"; headers: InlineTextSpan[][]; rows: InlineTextSpan[][][] }
  | { kind: "code"; lang: string; code: string }
  | { kind: "hr" };

function isSafeMarkdownHref(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("#") || trimmed.startsWith("/")) return true;
  return /^(https?:|mailto:|airalogy:)/i.test(trimmed);
}

function isSafeMarkdownImageSrc(rawSrc: string): boolean {
  const trimmed = rawSrc.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/")) return true;
  return /^(https?:|blob:)/i.test(trimmed);
}

export function parseInlineMarkdown(raw: string): InlineTextSpan[] {
  const spans: InlineTextSpan[] = [];
  const tokenRe = /(!\[[^\]\n]*\]\([^)\n]+\)|\[[^\]\n]+\]\([^)\n]+\)|\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|\*[^*\n]+\*)/g;
  let last = 0;
  for (const match of raw.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    if (idx > last) {
      spans.push({ kind: "text", text: raw.slice(last, idx) });
    }
    const tok = match[0];
    if (tok.startsWith("![") && tok.endsWith(")")) {
      const im = tok.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (im && isSafeMarkdownImageSrc(im[2] ?? "")) {
        spans.push({ kind: "image", text: (im[1] ?? "").trim(), src: (im[2] ?? "").trim() });
      } else {
        spans.push({ kind: "text", text: tok });
      }
    } else if (tok.startsWith("[") && tok.endsWith(")")) {
      const lm = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (lm && isSafeMarkdownHref(lm[2] ?? "")) {
        spans.push({ kind: "link", text: lm[1] ?? "", href: (lm[2] ?? "").trim() });
      } else {
        spans.push({ kind: "text", text: tok });
      }
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      const inner = tok.slice(2, -2);
      const codeRe = /(`[^`]+`)/g;
      let bLast = 0;
      for (const cm of inner.matchAll(codeRe)) {
        const cIdx = cm.index ?? 0;
        if (cIdx > bLast) spans.push({ kind: "bold", text: inner.slice(bLast, cIdx) });
        spans.push({ kind: "bold_code", text: cm[0].slice(1, -1) });
        bLast = cIdx + cm[0].length;
      }
      if (bLast < inner.length) {
        spans.push({ kind: "bold", text: inner.slice(bLast) });
      }
    } else if (tok.startsWith("~~") && tok.endsWith("~~")) {
      spans.push({ kind: "strike", text: tok.slice(2, -2) });
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      spans.push({ kind: "code", text: tok.slice(1, -1) });
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      spans.push({ kind: "italic", text: tok.slice(1, -1) });
    } else {
      spans.push({ kind: "text", text: tok });
    }
    last = idx + tok.length;
  }
  if (last < raw.length) {
    spans.push({ kind: "text", text: raw.slice(last) });
  }
  return spans;
}

export function parseMarkdownReport(raw: string): ReportBlock[] {
  const blocks: ReportBlock[] = [];
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  let i = 0;

  const parsePipeRow = (line: string): InlineTextSpan[][] =>
    line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => parseInlineMarkdown(cell.trim()));

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    const fenceMatch = trimmed.match(/^(`{3,})(.*)$/);
    if (fenceMatch) {
      const fenceTicks = fenceMatch[1]!;
      const fenceLen = fenceTicks.length;
      const lang = (fenceMatch[2] ?? "").trim();
      const langLow = lang.split(/\s+/)[0]?.toLowerCase() ?? "";
      const allowInnerPluginFences =
        langLow === "aimd" || langLow === "markdown" || langLow === "md";
      const codeLines: string[] = [];
      let innerFenceDepth = 0;
      i++;
      while (i < lines.length) {
        const curLine = lines[i] ?? "";
        const curTrim = curLine.trim();
        const closeCandidate = curTrim.match(/^(`{3,})(.*)$/);
        if (closeCandidate) {
          const curLen = closeCandidate[1]!.length;
          const curRest = (closeCandidate[2] ?? "").trim();
          if (curRest.length > 0) {
            if (allowInnerPluginFences && curLen === fenceLen) {
              innerFenceDepth += 1;
            }
            codeLines.push(curLine);
            i++;
            continue;
          }
          if (curLen >= fenceLen) {
            if (innerFenceDepth > 0 && curLen === fenceLen) {
              innerFenceDepth -= 1;
              codeLines.push(curLine);
              i++;
              continue;
            }
            break;
          }
        }
        codeLines.push(curLine);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: "hr" });
      i++;
      continue;
    }

    const hm = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hm) {
      blocks.push({
        kind: "heading",
        level: Math.min(4, hm[1]!.length) as 1 | 2 | 3 | 4,
        spans: parseInlineMarkdown(hm[2]!.trim()),
      });
      i++;
      continue;
    }

    const nextTrimmed = (lines[i + 1] ?? "").trim();
    if (trimmed.includes("|") && /^\|?[\s:-]+\|[\s|:-]+$/.test(nextTrimmed)) {
      const headers = parsePipeRow(trimmed);
      const rows: InlineTextSpan[][][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = (lines[i] ?? "").trim();
        if (!rowLine || !rowLine.includes("|")) break;
        rows.push(parsePipeRow(rowLine));
        i++;
      }
      blocks.push({ kind: "table", headers, rows });
      continue;
    }

    if (trimmed.startsWith(">")) {
      const qLines: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        qLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ kind: "blockquote", spans: parseInlineMarkdown(qLines.join(" ")) });
      continue;
    }

    if (/^[-*]\s+\[[ xX]\]\s+/.test(trimmed)) {
      const items: MarkdownTaskItem[] = [];
      while (i < lines.length) {
        const tm = (lines[i] ?? "").trim().match(/^[-*]\s+\[([ xX])\]\s+(.*)$/);
        if (!tm) break;
        items.push({
          checked: (tm[1] ?? "").toLowerCase() === "x",
          spans: parseInlineMarkdown(tm[2] ?? ""),
        });
        i++;
      }
      blocks.push({ kind: "task_list", items });
      continue;
    }

    const omStart = trimmed.match(/^(\d+)\.\s+(.*)$/);
    if (omStart) {
      const start = Math.max(1, Number.parseInt(omStart[1] ?? "1", 10) || 1);
      const items: InlineTextSpan[][] = [];
      while (i < lines.length) {
        const om = (lines[i] ?? "").trim().match(/^\d+\.\s+(.*)$/);
        if (!om) break;
        items.push(parseInlineMarkdown(om[1] ?? ""));
        i++;
      }
      blocks.push({ kind: "ordered_list", start, items });
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: InlineTextSpan[][] = [];
      while (i < lines.length) {
        const bm = (lines[i] ?? "").trim().match(/^[-*]\s+(.*)$/);
        if (!bm || /^\[[ xX]\]\s+/.test(bm[1] ?? "")) break;
        items.push(parseInlineMarkdown(bm[1] ?? ""));
        i++;
      }
      blocks.push({ kind: "bullet_list", items });
      continue;
    }

    const pLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const peek = (lines[i] ?? "").trim();
      if (
        !peek ||
        peek.startsWith("#") ||
        peek.startsWith(">") ||
        peek.startsWith("```") ||
        /^([-*]|\d+\.)\s+/.test(peek) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(peek) ||
        (peek.includes("|") && /^\|?[\s:-]+\|[\s|:-]+$/.test((lines[i + 1] ?? "").trim()))
      ) {
        break;
      }
      pLines.push(peek);
      i++;
    }
    blocks.push({ kind: "paragraph", spans: parseInlineMarkdown(pLines.join(" ")) });
  }

  return blocks;
}
