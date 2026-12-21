/**
 * Read-only project artifact listing and multimodal inspection operations for `airalogy.core`.
 *
 * Exposes `artifacts.list`, `artifacts.get_meta`, and `artifacts.inspect` under `resource_domain: "records"`
 * so both Web UI and MCP agents can inspect authorized SHA-256 verified artifacts safely:
 * - Images (`png/jpeg/webp/gif`, <= 5 MB) emit `_mcp_media` for native MCP image blocks.
 * - Text/CSV/TSV/JSON/EML/Markdown/SVG return bounded UTF-8 text (CSV/TSV includes header + first 20 rows).
 * - PDFs extract readable text layers using pure-ESM parsing (`node:zlib` FlateDecode with strict zip-bomb caps),
 *   returning `needs_vision_ocr: true` when no text layer is present.
 */

import type { CommandRouter } from "@airalogy/extension-host";
import { readContribution } from "./resources.js";
import { visibleAt } from "@airalogy/plugin-sdk";
import { inflateRawSync, inflateSync } from "node:zlib";
import {
  OperationError,
  type OperationContext,
  type OperationHandler,
} from "@airalogy/plugin-sdk";

const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_TEXT_BYTES = 32_768;
const HARD_MAX_TEXT_BYTES = 200_000;
const MAX_CSV_PARSE_BYTES = 2 * 1024 * 1024;
const MAX_PDF_INFLATE_PER_STREAM = 4 * 1024 * 1024;
const MAX_PDF_INFLATE_TOTAL = 16 * 1024 * 1024;

export const INLINE_IMAGE_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const TEXT_MEDIA_TYPES = new Set([
  "application/json",
  "application/jsonl",
  "application/x-ndjson",
  "application/xml",
  "text/xml",
  "message/rfc822",
  "image/svg+xml",
  "application/csv",
  "application/javascript",
  "application/x-yaml",
  "text/yaml",
]);

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".csv",
  ".tsv",
  ".md",
  ".markdown",
  ".json",
  ".jsonl",
  ".ndjson",
  ".eml",
  ".svg",
  ".xml",
  ".aimd",
  ".toml",
  ".yaml",
  ".yml",
  ".log",
  ".fasta",
  ".fa",
  ".gb",
  ".gff",
]);

function fileExtension(filename: string): string {
  const lower = filename.trim().toLowerCase();
  const idx = lower.lastIndexOf(".");
  return idx >= 0 ? lower.slice(idx) : "";
}

export function isTextLikeArtifact(mediaType: string, filename: string): boolean {
  if (mediaType.startsWith("text/")) return true;
  if (TEXT_MEDIA_TYPES.has(mediaType)) return true;
  if (mediaType === "application/octet-stream" || !mediaType) {
    return TEXT_EXTENSIONS.has(fileExtension(filename));
  }
  return TEXT_EXTENSIONS.has(fileExtension(filename)) && mediaType.endsWith("+json");
}

function parseDelimitedPreview(
  rawText: string,
  delimiter: "," | "\t",
  maxPreviewRows = 20,
): { headers: string[]; row_count: number; preview_rows: Record<string, string>[]; delimiter: string } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  const text = rawText.replace(/^\uFEFF/, "");

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(cell);
      if (row.some((c) => c.trim().length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      if (row.some((c) => c.trim().length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim().length > 0)) rows.push(row);
  }

  if (rows.length === 0) {
    return { headers: [], row_count: 0, preview_rows: [], delimiter };
  }
  const headers = rows[0]!.map((h, idx) => h.trim() || `col_${idx + 1}`);
  const dataRows = rows.slice(1);
  const previewRows = dataRows.slice(0, maxPreviewRows).map((r) => {
    const obj: Record<string, string> = {};
    for (let i = 0; i < headers.length; i += 1) {
      obj[headers[i]!] = (r[i] ?? "").trim();
    }
    return obj;
  });
  return { headers, row_count: dataRows.length, preview_rows: previewRows, delimiter };
}

function decodePdfLiteralString(src: string, startIdx: number): { value: string; nextIdx: number } {
  let i = startIdx + 1;
  let depth = 1;
  const bytes: number[] = [];
  while (i < src.length && depth > 0) {
    const ch = src.charCodeAt(i);
    if (ch === 0x5c /* \ */ && i + 1 < src.length) {
      const next = src.charCodeAt(i + 1);
      if (next === 0x6e) {
        bytes.push(0x0a);
        i += 2;
      } else if (next === 0x72) {
        bytes.push(0x0d);
        i += 2;
      } else if (next === 0x74) {
        bytes.push(0x09);
        i += 2;
      } else if (next === 0x62) {
        bytes.push(0x08);
        i += 2;
      } else if (next === 0x66) {
        bytes.push(0x0c);
        i += 2;
      } else if (next === 0x0a) {
        i += 2;
      } else if (next === 0x0d) {
        i += src.charCodeAt(i + 2) === 0x0a ? 3 : 2;
      } else if (next >= 0x30 && next <= 0x37) {
        let oct = String.fromCharCode(next);
        i += 2;
        for (let k = 0; k < 2 && i < src.length; k += 1) {
          const d = src.charCodeAt(i);
          if (d >= 0x30 && d <= 0x37) {
            oct += String.fromCharCode(d);
            i += 1;
          } else {
            break;
          }
        }
        bytes.push(parseInt(oct, 8) & 0xff);
      } else {
        bytes.push(next & 0xff);
        i += 2;
      }
      continue;
    }
    if (ch === 0x28 /* ( */) {
      depth += 1;
      bytes.push(ch);
    } else if (ch === 0x29 /* ) */) {
      depth -= 1;
      if (depth > 0) bytes.push(ch);
    } else {
      bytes.push(ch & 0xff);
    }
    i += 1;
  }
  const buf = Buffer.from(bytes);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return { value: decodeUtf16Be(buf.subarray(2)), nextIdx: i };
  }
  return { value: buf.toString("latin1"), nextIdx: i };
}

function decodeUtf16Be(buf: Buffer): string {
  let out = "";
  for (let i = 0; i + 1 < buf.length; i += 2) {
    out += String.fromCharCode((buf[i]! << 8) | buf[i + 1]!);
  }
  return out;
}

function decodePdfHexString(hexRaw: string): string {
  const cleaned = hexRaw.replace(/\s+/g, "");
  if (!cleaned) return "";
  const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
  const bytes: number[] = [];
  for (let i = 0; i < padded.length; i += 2) {
    const v = parseInt(padded.slice(i, i + 2), 16);
    if (Number.isFinite(v)) bytes.push(v);
  }
  const buf = Buffer.from(bytes);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return decodeUtf16Be(buf.subarray(2));
  }
  return buf.toString("latin1");
}

function extractTextFromPdfContentStream(content: string): string[] {
  const lines: string[] = [];
  const btRe = /\bBT\b([\s\S]*?)\bET\b/g;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = btRe.exec(content)) !== null) {
    const block = blockMatch[1]!;
    let cur = "";
    let i = 0;
    let lastStr: string | null = null;
    while (i < block.length) {
      const ch = block[i]!;
      if (ch === "(") {
        const { value, nextIdx } = decodePdfLiteralString(block, i);
        lastStr = value;
        i = nextIdx;
        continue;
      }
      if (ch === "<" && block[i + 1] !== "<") {
        const end = block.indexOf(">", i + 1);
        if (end > i) {
          lastStr = decodePdfHexString(block.slice(i + 1, end));
          i = end + 1;
          continue;
        }
      }
      if (ch === "[") {
        let j = i + 1;
        let arrText = "";
        while (j < block.length && block[j] !== "]") {
          const ac = block[j]!;
          if (ac === "(") {
            const { value, nextIdx } = decodePdfLiteralString(block, j);
            arrText += value;
            j = nextIdx;
          } else if (ac === "<" && block[j + 1] !== "<") {
            const end = block.indexOf(">", j + 1);
            if (end > j) {
              arrText += decodePdfHexString(block.slice(j + 1, end));
              j = end + 1;
            } else {
              break;
            }
          } else {
            const numMatch = /^-?\d+(?:\.\d+)?/.exec(block.slice(j));
            if (numMatch) {
              const adj = Number(numMatch[0]);
              if (Number.isFinite(adj) && adj < -120) arrText += " ";
              j += numMatch[0].length;
            } else {
              j += 1;
            }
          }
        }
        const after = block.slice(j + 1).trimStart();
        if (after.startsWith("TJ")) {
          cur += arrText;
          lastStr = null;
        }
        i = j + 1;
        continue;
      }
      if (ch === "T" && block[i + 1] === "j") {
        if (lastStr !== null) {
          cur += lastStr;
          lastStr = null;
        }
        i += 2;
        continue;
      }
      if (ch === "T" && (block[i + 1] === "*" || block[i + 1] === "d" || block[i + 1] === "D")) {
        if (cur.trim()) lines.push(cur.trim());
        cur = "";
        i += 2;
        continue;
      }
      if (ch === "'") {
        if (cur.trim()) lines.push(cur.trim());
        cur = lastStr ?? "";
        lastStr = null;
        i += 1;
        continue;
      }
      if (ch === '"') {
        if (lastStr !== null) {
          if (cur.trim()) lines.push(cur.trim());
          cur = lastStr;
          lastStr = null;
        }
        i += 1;
        continue;
      }
      if (ch === "T" && block[i + 1] === "m") {
        if (cur.trim()) lines.push(cur.trim());
        cur = "";
        i += 2;
        continue;
      }
      i += 1;
    }
    if (cur.trim()) lines.push(cur.trim());
  }
  return lines;
}

/**
 * Decode PDF ASCII85 (Base85 / `A85`) stream payload with strict output cap.
 * Returns null on malformed input or cap overflow so callers fail closed per stream.
 */
function decodeAscii85(input: Uint8Array, maxBytes: number): Buffer | null {
  const out: number[] = [];
  const group: number[] = [];
  for (let i = 0; i < input.byteLength; i += 1) {
    const b = input[i]!;
    // Skip PDF whitespace
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x0c || b === 0x00) {
      continue;
    }
    // End-of-data marker `~>`
    if (b === 0x7e) {
      break;
    }
    if (b === 0x7a) {
      // 'z' shorthand for four zero bytes (only valid at group boundary)
      if (group.length !== 0) return null;
      if (out.length + 4 > maxBytes) return null;
      out.push(0, 0, 0, 0);
      continue;
    }
    if (b < 0x21 || b > 0x75) {
      return null;
    }
    group.push(b - 33);
    if (group.length === 5) {
      const val =
        group[0]! * 52200625 +
        group[1]! * 614125 +
        group[2]! * 7225 +
        group[3]! * 85 +
        group[4]!;
      if (val > 0xffffffff) return null;
      if (out.length + 4 > maxBytes) return null;
      out.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
      group.length = 0;
    }
  }
  if (group.length === 1) return null;
  if (group.length > 1) {
    const origLen = group.length;
    while (group.length < 5) group.push(84); // pad with 'u'
    const val =
      group[0]! * 52200625 +
      group[1]! * 614125 +
      group[2]! * 7225 +
      group[3]! * 85 +
      group[4]!;
    if (val > 0xffffffff) return null;
    const emit = origLen - 1;
    if (out.length + emit > maxBytes) return null;
    for (let k = 0; k < emit; k += 1) {
      out.push((val >>> (24 - k * 8)) & 0xff);
    }
  }
  return Buffer.from(out);
}

/**
 * Decode PDF ASCIIHex (`AHx`) stream payload with strict output cap.
 */
function decodeAsciiHex(input: Uint8Array, maxBytes: number): Buffer | null {
  const out: number[] = [];
  let hi = -1;
  for (let i = 0; i < input.byteLength; i += 1) {
    const b = input[i]!;
    if (b === 0x3e) break; // '>' EOD
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x0c || b === 0x00) {
      continue;
    }
    let nibble = -1;
    if (b >= 0x30 && b <= 0x39) nibble = b - 0x30;
    else if (b >= 0x41 && b <= 0x46) nibble = b - 0x41 + 10;
    else if (b >= 0x61 && b <= 0x66) nibble = b - 0x61 + 10;
    else return null;
    if (hi === -1) {
      hi = nibble;
    } else {
      if (out.length + 1 > maxBytes) return null;
      out.push((hi << 4) | nibble);
      hi = -1;
    }
  }
  if (hi !== -1) {
    if (out.length + 1 > maxBytes) return null;
    out.push(hi << 4);
  }
  return Buffer.from(out);
}

function parsePdfFilters(dict: string): string[] {
  const arrMatch = /\/Filter\s*\[([^\]]*)\]/.exec(dict);
  if (arrMatch) {
    const names: string[] = [];
    const nameRe = /\/([A-Za-z0-9]+)/g;
    let m: RegExpExecArray | null;
    while ((m = nameRe.exec(arrMatch[1]!)) !== null) {
      names.push(m[1]!);
    }
    return names;
  }
  const singleMatch = /\/Filter\s*\/([A-Za-z0-9]+)/.exec(dict);
  return singleMatch ? [singleMatch[1]!] : [];
}

function findPrecedingStreamDict(latin: string, streamKeywordIdx: number): string {
  const sliceStart = Math.max(0, streamKeywordIdx - 2048);
  const headerSlice = latin.slice(sliceStart, streamKeywordIdx);
  const endPos = headerSlice.lastIndexOf(">>");
  if (endPos < 0) return headerSlice;
  let depth = 0;
  for (let i = endPos; i >= 1; i -= 1) {
    const two = headerSlice.slice(i - 1, i + 1);
    if (two === ">>") {
      depth += 1;
      i -= 1;
    } else if (two === "<<") {
      depth -= 1;
      if (depth === 0) {
        return headerSlice.slice(i - 1, endPos + 2);
      }
      i -= 1;
    }
  }
  return headerSlice.slice(Math.max(0, headerSlice.lastIndexOf("<<")), endPos + 2);
}

/**
 * Pure-ESM PDF text-layer extractor (supports uncompressed and stacked ASCII85/ASCIIHex/FlateDecode streams).
 * Strictly bounds decoded/inflated bytes to prevent deflate-bomb memory exhaustion.
 */
export function extractPdfTextLayer(raw: Uint8Array): string {
  const buf = Buffer.from(raw);
  const latin = buf.toString("latin1");
  if (!latin.slice(0, 1024).includes("%PDF-")) {
    return "";
  }
  const chunks: string[] = [];
  let totalInflated = 0;
  const streamRe = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(latin)) !== null) {
    const dataStart = match.index + match[0].length;
    const endIdx = latin.indexOf("endstream", dataStart);
    if (endIdx === -1) break;
    let dataEnd = endIdx;
    while (dataEnd > dataStart && (latin.charCodeAt(dataEnd - 1) === 0x0a || latin.charCodeAt(dataEnd - 1) === 0x0d)) {
      dataEnd -= 1;
    }
    const dict = findPrecedingStreamDict(latin, match.index);
    const filters = parsePdfFilters(dict);
    if (
      /\/Subtype\s*\/Image\b/.test(dict) ||
      filters.some((f) => f === "DCTDecode" || f === "DCT" || f === "JPXDecode" || f === "CCITTFaxDecode" || f === "CCF" || f === "JBIG2Decode")
    ) {
      streamRe.lastIndex = endIdx + 9;
      continue;
    }
    const streamBytes = buf.subarray(dataStart, dataEnd);
    let contentText = "";
    if (filters.length === 0) {
      if (streamBytes.byteLength <= MAX_PDF_INFLATE_PER_STREAM) {
        contentText = streamBytes.toString("latin1");
      }
    } else {
      const remaining = MAX_PDF_INFLATE_TOTAL - totalInflated;
      if (remaining > 0 && streamBytes.byteLength > 0) {
        const cap = Math.min(MAX_PDF_INFLATE_PER_STREAM, remaining);
        let current: Buffer | null = Buffer.from(streamBytes);
        for (const filter of filters) {
          if (!current) break;
          if (filter === "ASCII85Decode" || filter === "A85") {
            current = decodeAscii85(current, cap);
          } else if (filter === "ASCIIHexDecode" || filter === "AHx") {
            current = decodeAsciiHex(current, cap);
          } else if (filter === "FlateDecode" || filter === "Fl") {
            try {
              current = inflateSync(current, { maxOutputLength: cap });
            } catch {
              try {
                current = inflateRawSync(current, { maxOutputLength: cap });
              } catch {
                current = null;
              }
            }
          } else {
            // Unsupported binary filter (e.g. LZWDecode, Crypt, RunLengthDecode) — skip stream safely
            current = null;
          }
        }
        if (current) {
          totalInflated += current.byteLength;
          contentText = current.toString("latin1");
        }
      }
    }
    if (contentText && contentText.includes("BT")) {
      const extracted = extractTextFromPdfContentStream(contentText);
      if (extracted.length > 0) chunks.push(...extracted);
    }
    streamRe.lastIndex = endIdx + 9;
  }

  // Filter out binary noise / control characters and collapse excess whitespace
  const joined = chunks
    .join("\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return joined;
}

async function loadScopedArtifactMeta(
  ctx: OperationContext,
  projectId: string,
  artifactId: string,
): Promise<Record<string, unknown>> {
  const meta = await ctx.host.artifacts.getMeta(artifactId);
  if (!meta || meta.org_id !== ctx.orgId) {
    throw new OperationError("artifact_not_found", `Artifact '${artifactId}' not found.`, {
      statusCode: 404,
    });
  }
  const metaProj = typeof meta.project_id === "string" ? meta.project_id : null;
  if (metaProj !== projectId) {
    throw new OperationError("artifact_not_found", `Artifact '${artifactId}' not found in project.`, {
      statusCode: 404,
    });
  }
  return meta;
}

type RouterGetter = () => CommandRouter;
async function witnesses(ctx: OperationContext, router: RouterGetter | undefined, project: string) {
  const dates = new Map<string, string>();
  if (ctx.asOf?.clock !== "effective") return dates;
  for (const entry of ctx.host.extensions.list("airalogy.core/artifact-witnesses")) {
    try {
      const result = await readContribution(ctx, router, entry, project);
      if (!Array.isArray(result.items)) continue;
      for (const item of result.items) {
        const stamp = item[String(entry.data.time_field)],
          materials = item[String(entry.data.material_field)];
        if (!Array.isArray(materials) || !visibleAt(ctx.asOf, stamp, null)) continue;
        for (const material of materials) {
          const key = material.artifact_id + "@" + material.sha256;
          if (!dates.has(key) || Date.parse(stamp) < Date.parse(dates.get(key)!)) dates.set(key, stamp);
        }
      }
    } catch {
      /* Unavailable sources cannot authorize an attachment. */
    }
  }
  return dates;
}
function materialAt(ctx: OperationContext, item: Record<string, unknown>, dates: Map<string, string>) {
  const stamp = dates.get(item.artifact_id + "@" + item.sha256);
  if (stamp && Date.parse(stamp) < Date.parse(String(item.created_at)))
    return { ...item, created_at: stamp, observed_at: stamp };
  return visibleAt(ctx.asOf, null, item.created_at) ? item : null;
}

export function buildArtifactOperations(router?:RouterGetter): Record<string, OperationHandler> {
  return {
    "artifacts.list": async (ctx, args) => {
      const projectId = String(args.project_id ?? "").trim();
      const proj = await ctx.host.coreRead.getProject(projectId);
      if (!proj || proj.org_id !== ctx.orgId) {
        throw new OperationError("project_not_found", `Project '${projectId}' not found.`, {
          statusCode: 404,
        });
      }
      const limit = Math.min(200, Math.max(1, Number(args.limit ?? 50)));
      const offset = Math.max(0, Number(args.offset ?? 0));
      const mediaTypePrefix =
        typeof args.media_type_prefix === "string" && args.media_type_prefix.trim()
          ? args.media_type_prefix.trim()
          : null;
      const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";

      if (ctx.asOf) {
        const dates = await witnesses(ctx, router, projectId);
        const items: Record<string, unknown>[] = [];
        for (let start = 0; ; start += 500) {
          const rows = await ctx.host.artifacts.list({
            orgId: ctx.orgId,
            projectId,
            mediaTypePrefix,
            limit: 500,
            offset: start,
          });
          for (const row of rows) {
            const item = materialAt(ctx, row, dates);
            if (
              item &&
              (!query ||
                [row.filename, row.artifact_id, row.media_type].some((s) =>
                  String(s).toLowerCase().includes(query),
                ))
            )
              items.push(item);
          }
          if (rows.length < 500) break;
        }
        const page = items
          .sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)))
          .slice(offset, offset + limit);
        return { items: page, count: page.length };
      }
      let items = await ctx.host.artifacts.list({
        orgId: ctx.orgId,
        projectId,
        mediaTypePrefix,
        limit: query ? Math.min(500, limit * 4) : limit,
        offset: query ? 0 : offset,
      });
      if (query) {
        items = items
          .filter(
            (it) =>
              String(it.filename ?? "").toLowerCase().includes(query) ||
              String(it.artifact_id ?? "").toLowerCase().includes(query) ||
              String(it.media_type ?? "").toLowerCase().includes(query),
          )
          .slice(offset, offset + limit);
      }
      return { items, count: items.length };
    },

    "artifacts.get_meta": async (ctx, args) => {
      const projectId = String(args.project_id ?? "").trim();
      const artifactId = String(args.artifact_id ?? "").trim();
      const actual = await loadScopedArtifactMeta(ctx, projectId, artifactId);
      const meta = ctx.asOf ? materialAt(ctx, actual, await witnesses(ctx, router, projectId)) : actual;
      if (!meta) throw new OperationError("artifact_not_found", "Artifact unavailable.", { statusCode: 404 });
      return { artifact: meta, ...meta };
    },

    "artifacts.inspect": async (ctx, args) => {
      const projectId = String(args.project_id ?? "").trim();
      const artifactId = String(args.artifact_id ?? "").trim();
      const includeImage = args.include_image !== false;
      const maxTextBytes = Math.min(
        HARD_MAX_TEXT_BYTES,
        Math.max(256, Number(args.max_text_bytes ?? DEFAULT_MAX_TEXT_BYTES)),
      );
      const meta = await loadScopedArtifactMeta(ctx, projectId, artifactId);
      const raw = await ctx.host.artifacts.readBytes(artifactId);
      const mediaType = String(meta.media_type ?? "application/octet-stream")
        .split(";")[0]!
        .trim()
        .toLowerCase();
      const filename = String(meta.filename ?? "");
      const ext = fileExtension(filename);

      if (INLINE_IMAGE_MEDIA_TYPES.has(mediaType)) {
        const withinLimit = raw.byteLength <= MAX_INLINE_IMAGE_BYTES;
        const shouldAttach = includeImage && withinLimit;
        return {
          artifact: meta,
          kind: "image",
          media_type: mediaType,
          size_bytes: raw.byteLength,
          image_included: shouldAttach,
          ...(includeImage && !withinLimit
            ? {
                note: `Image is ${raw.byteLength} bytes, exceeding the 5 MB inline MCP image limit. Use llm.inspect_artifact or download via /api/artifacts/${artifactId}/content.`,
              }
            : {}),
          ...(shouldAttach
            ? {
                _mcp_media: [
                  {
                    kind: "image",
                    mimeType: mediaType,
                    data: Buffer.from(raw).toString("base64"),
                  },
                ],
              }
            : {}),
        };
      }

      if (mediaType === "application/pdf" || ext === ".pdf") {
        const extracted = extractPdfTextLayer(raw);
        const readableChars = extracted.replace(/[^A-Za-z0-9\u00C0-\u024F\u4e00-\u9fff]/g, "").length;
        if (readableChars >= 8) {
          const truncated = extracted.length > maxTextBytes;
          return {
            artifact: meta,
            kind: "pdf",
            media_type: "application/pdf",
            size_bytes: raw.byteLength,
            has_text_layer: true,
            needs_vision_ocr: false,
            text: truncated ? extracted.slice(0, maxTextBytes) : extracted,
            truncated,
            total_text_chars: extracted.length,
          };
        }
        return {
          artifact: meta,
          kind: "pdf",
          media_type: "application/pdf",
          size_bytes: raw.byteLength,
          has_text_layer: false,
          needs_vision_ocr: true,
          text: "",
          truncated: false,
          note: "No readable text layer detected in this PDF (it may be scanned or image-only). Run llm.inspect_artifact on rendered page images or inspect visually.",
        };
      }

      if (isTextLikeArtifact(mediaType, filename)) {
        const truncated = raw.byteLength > maxTextBytes;
        const decoder = new TextDecoder("utf-8", { fatal: false });
        const text = decoder.decode(truncated ? raw.subarray(0, maxTextBytes) : raw);
        const isCsv = mediaType === "text/csv" || mediaType === "application/csv" || ext === ".csv";
        const isTsv = mediaType === "text/tab-separated-values" || ext === ".tsv";
        let csvPreview: Record<string, unknown> | undefined;
        if (isCsv || isTsv) {
          const fullText =
            raw.byteLength <= MAX_CSV_PARSE_BYTES
              ? decoder.decode(raw)
              : decoder.decode(raw.subarray(0, MAX_CSV_PARSE_BYTES));
          csvPreview = {
            ...parseDelimitedPreview(fullText, isTsv ? "\t" : ",", 20),
            parse_truncated: raw.byteLength > MAX_CSV_PARSE_BYTES,
          };
        }
        return {
          artifact: meta,
          kind: isCsv || isTsv ? "dataset" : "text",
          media_type: mediaType,
          size_bytes: raw.byteLength,
          text,
          truncated,
          total_bytes: raw.byteLength,
          ...(csvPreview ? { csv_preview: csvPreview } : {}),
        };
      }

      return {
        artifact: meta,
        kind: mediaType.startsWith("audio/") ? "audio" : "binary",
        media_type: mediaType,
        size_bytes: raw.byteLength,
        note: `Binary artifact (${mediaType}). Download via /api/artifacts/${artifactId}/content.`,
      };
    },
  };
}
