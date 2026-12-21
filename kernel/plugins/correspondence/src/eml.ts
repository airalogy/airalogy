/**
 * Pure zero-dependency RFC 5322 / MIME `.eml` parser and serializer.
 *
 * Supports:
 * - Unfolded header lines and RFC 2047 encoded-words (`=?UTF-8?B?...?=`, `=?UTF-8?Q?...?=`)
 * - `From`, `To`, `Cc`, `Date` (including historical 19th-century RFC 2822 dates),
 *   `Subject`, `Message-ID`, `In-Reply-To`, `References`
 * - Single-part `text/plain` (and `text/html` fallback converted safely to plain text)
 * - Nested `multipart/mixed`, `multipart/alternative`, and `multipart/related`
 * - `base64`, `quoted-printable`, `7bit`, `8bit` transfer encodings
 * - Base64 / inline attachment extraction capped safely against oversized payloads
 */

export interface ParsedEmlAttachment {
  readonly filename: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export interface ParsedEmlMessage {
  readonly from: string;
  readonly to: string[];
  readonly cc: string[];
  readonly subject: string;
  readonly dateIso: string | null;
  readonly messageId: string | null;
  readonly inReplyTo: string | null;
  readonly references: string[];
  readonly bodyText: string;
  readonly attachments: ParsedEmlAttachment[];
}

const MAX_ATTACHMENTS = 20;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_MIME_DEPTH = 6;

function decodeBase64ToBytes(raw: string): Uint8Array {
  const cleaned = raw.replace(/[^A-Za-z0-9+/=]/g, "");
  if (!cleaned) return new Uint8Array(0);
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoa(bin);
}

function decodeQuotedPrintableToBytes(raw: string, headerQ = false): Uint8Array {
  const normalized = raw.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (headerQ && ch === "_") {
      out.push(0x20);
      continue;
    }
    if (ch === "=" && i + 2 < normalized.length) {
      const hex = normalized.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out.push(normalized.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}

function decodeCharset(bytes: Uint8Array, charsetRaw?: string): string {
  const charset = (charsetRaw ?? "utf-8").trim().toLowerCase().replace(/^["']|["']$/g, "");
  try {
    return new TextDecoder(charset || "utf-8", { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

export function decodeRfc2047(value: string): string {
  // Collapse whitespace between adjacent encoded-words per RFC 2047 §6.2
  const collapsed = value.replace(/\?=\s+=\?/g, "?==?");
  return collapsed.replace(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
    (_m, charset: string, enc: string, text: string) => {
      try {
        const bytes =
          enc.toLowerCase() === "b"
            ? decodeBase64ToBytes(text)
            : decodeQuotedPrintableToBytes(text, true);
        return decodeCharset(bytes, charset);
      } catch {
        return text;
      }
    },
  );
}

function splitHeaderAndBody(raw: string): { headerBlock: string; bodyBlock: string } {
  const idxCrlf = raw.indexOf("\r\n\r\n");
  const idxLf = raw.indexOf("\n\n");
  if (idxCrlf === -1 && idxLf === -1) {
    return { headerBlock: raw, bodyBlock: "" };
  }
  if (idxCrlf !== -1 && (idxLf === -1 || idxCrlf < idxLf)) {
    return { headerBlock: raw.slice(0, idxCrlf), bodyBlock: raw.slice(idxCrlf + 4) };
  }
  return { headerBlock: raw.slice(0, idxLf), bodyBlock: raw.slice(idxLf + 2) };
}

function parseHeaders(headerBlock: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const lines = headerBlock.split(/\r?\n/);
  let currentKey: string | null = null;
  let currentVal = "";

  const flush = () => {
    if (!currentKey) return;
    const arr = map.get(currentKey) ?? [];
    arr.push(currentVal.trim());
    map.set(currentKey, arr);
    currentKey = null;
    currentVal = "";
  };

  for (const line of lines) {
    if (/^[ \t]/.test(line) && currentKey) {
      currentVal += ` ${line.trim()}`;
      continue;
    }
    flush();
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    currentKey = line.slice(0, colon).trim().toLowerCase();
    currentVal = line.slice(colon + 1).trim();
  }
  flush();
  return map;
}

function firstHeader(headers: Map<string, string[]>, name: string): string {
  return headers.get(name.toLowerCase())?.[0] ?? "";
}

function parseHeaderParams(raw: string): { value: string; params: Record<string, string> } {
  const parts: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === "\\" && inQuote && i + 1 < raw.length) {
      cur += raw[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuote = !inQuote;
      cur += ch;
      continue;
    }
    if (ch === ";" && !inQuote) {
      parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  const value = (parts[0] ?? "").trim().toLowerCase();
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf("=");
    if (eq <= 0) continue;
    const k = p.slice(0, eq).trim().toLowerCase();
    let v = p.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
      v = v.slice(1, -1).replace(/\\(.)/g, "$1");
    }
    params[k] = decodeRfc2047(v);
  }
  return { value, params };
}

function splitAddressList(raw: string): string[] {
  if (!raw.trim()) return [];
  const out: string[] = [];
  let cur = "";
  let inQuote = false;
  let angleDepth = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === '"') {
      inQuote = !inQuote;
      cur += ch;
    } else if (!inQuote && ch === "<") {
      angleDepth += 1;
      cur += ch;
    } else if (!inQuote && ch === ">" && angleDepth > 0) {
      angleDepth -= 1;
      cur += ch;
    } else if (!inQuote && angleDepth === 0 && ch === ",") {
      const cleaned = decodeRfc2047(cur.trim());
      if (cleaned) out.push(cleaned);
      cur = "";
    } else {
      cur += ch;
    }
  }
  const tail = decodeRfc2047(cur.trim());
  if (tail) out.push(tail);
  return out;
}

function stripMessageIdBrackets(raw: string): string | null {
  const m = /<([^>\s]+)>/.exec(raw);
  if (m?.[1]) return `<${m[1].trim()}>`;
  const trimmed = raw.trim();
  return trimmed || null;
}

function parseReferences(raw: string): string[] {
  const matches = raw.match(/<[^>\s]+>/g);
  if (matches && matches.length > 0) return matches.map((s) => s.trim());
  return raw
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseEmlDate(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text}T00:00:00Z`;
  const parsed = Date.parse(text);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  return null;
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sanitizeFilename(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[/\\\r\n\0]/g, "_").trim();
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned.slice(0, 200) : fallback;
}

function decodeBodyBytes(bodyBlock: string, encoding: string): Uint8Array {
  const enc = encoding.trim().toLowerCase();
  if (enc === "base64") return decodeBase64ToBytes(bodyBlock);
  if (enc === "quoted-printable") return decodeQuotedPrintableToBytes(bodyBlock, false);
  return new TextEncoder().encode(bodyBlock);
}

function walkMimePart(
  headers: Map<string, string[]>,
  bodyBlock: string,
  state: { plainParts: string[]; htmlParts: string[]; attachments: ParsedEmlAttachment[] },
  depth: number,
): void {
  if (depth > MAX_MIME_DEPTH) return;
  const ct = parseHeaderParams(firstHeader(headers, "content-type") || "text/plain; charset=utf-8");
  const cd = parseHeaderParams(firstHeader(headers, "content-disposition"));
  const cte = firstHeader(headers, "content-transfer-encoding") || "7bit";
  const mediaType = ct.value || "text/plain";

  if (mediaType.startsWith("multipart/") && ct.params.boundary) {
    const boundary = ct.params.boundary;
    const delimRe = new RegExp(`(?:^|\\r?\\n)--${escapeRegExp(boundary)}(--)?[ \\t]*(?:\\r?\\n|$)`, "g");
    const matches: Array<{ index: number; end: number; isClosing: boolean }> = [];
    let m: RegExpExecArray | null;
    while ((m = delimRe.exec(bodyBlock)) !== null) {
      matches.push({ index: m.index, end: m.index + m[0].length, isClosing: Boolean(m[1]) });
      if (m[1]) break;
    }
    for (let i = 0; i + 1 < matches.length; i += 1) {
      const partRaw = bodyBlock.slice(matches[i]!.end, matches[i + 1]!.index);
      const { headerBlock: ph, bodyBlock: pb } = splitHeaderAndBody(partRaw);
      walkMimePart(parseHeaders(ph), pb, state, depth + 1);
    }
    return;
  }

  const filenameParam = cd.params.filename || ct.params.name || "";
  const isExplicitAttachment = cd.value === "attachment" || (Boolean(filenameParam) && mediaType !== "text/plain");

  if (isExplicitAttachment) {
    if (state.attachments.length >= MAX_ATTACHMENTS) return;
    const bytes = decodeBodyBytes(bodyBlock, cte);
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) return;
    state.attachments.push({
      filename: sanitizeFilename(filenameParam, `attachment_${state.attachments.length + 1}.bin`),
      mediaType,
      bytes,
    });
    return;
  }

  const bytes = decodeBodyBytes(bodyBlock, cte);
  const text = decodeCharset(bytes, ct.params.charset);
  if (mediaType === "text/plain") {
    state.plainParts.push(text.replace(/\r\n/g, "\n").trimEnd());
  } else if (mediaType === "text/html") {
    state.htmlParts.push(htmlToPlainText(text));
  } else if (mediaType !== "multipart/alternative") {
    if (state.attachments.length < MAX_ATTACHMENTS && bytes.byteLength <= MAX_ATTACHMENT_BYTES) {
      state.attachments.push({
        filename: sanitizeFilename(filenameParam, `part_${state.attachments.length + 1}.bin`),
        mediaType,
        bytes,
      });
    }
  }
}

export function parseEml(rawEml: string): ParsedEmlMessage {
  const { headerBlock, bodyBlock } = splitHeaderAndBody(rawEml);
  const headers = parseHeaders(headerBlock);
  const from = decodeRfc2047(firstHeader(headers, "from")).trim() || "unknown@local";
  const to = splitAddressList((headers.get("to") ?? []).join(", "));
  const cc = splitAddressList((headers.get("cc") ?? []).join(", "));
  const subject = decodeRfc2047(firstHeader(headers, "subject")).trim() || "(No subject)";
  const dateIso = parseEmlDate(firstHeader(headers, "date"));
  const messageId = stripMessageIdBrackets(firstHeader(headers, "message-id"));
  const inReplyTo = stripMessageIdBrackets(firstHeader(headers, "in-reply-to"));
  const references = parseReferences(firstHeader(headers, "references"));

  const state = {
    plainParts: [] as string[],
    htmlParts: [] as string[],
    attachments: [] as ParsedEmlAttachment[],
  };
  walkMimePart(headers, bodyBlock, state, 0);

  const bodyText =
    state.plainParts.length > 0
      ? state.plainParts.join("\n\n").trim()
      : state.htmlParts.join("\n\n").trim();

  return {
    from,
    to,
    cc,
    subject,
    dateIso,
    messageId,
    inReplyTo,
    references,
    bodyText,
    attachments: state.attachments,
  };
}

function wrapBase64(b64: string, width = 76): string {
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += width) {
    lines.push(b64.slice(i, i + width));
  }
  return lines.join("\r\n");
}

function sanitizeHeaderValue(val: string): string {
  return val.replace(/[\r\n]+/g, " ").trim();
}

export function serializeEml(msg: {
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  dateIso?: string | null;
  messageId?: string | null;
  inReplyTo?: string | null;
  bodyText: string;
  attachments?: ReadonlyArray<ParsedEmlAttachment>;
}): string {
  const dateStr = (() => {
    if (msg.dateIso) {
      const d = new Date(msg.dateIso);
      if (Number.isFinite(d.getTime())) return d.toUTCString();
    }
    return new Date().toUTCString();
  })();

  const headers: string[] = [
    `From: ${sanitizeHeaderValue(msg.from)}`,
    ...(msg.to.length > 0 ? [`To: ${sanitizeHeaderValue(msg.to.join(", "))}`] : []),
    ...(msg.cc && msg.cc.length > 0 ? [`Cc: ${sanitizeHeaderValue(msg.cc.join(", "))}`] : []),
    `Subject: ${sanitizeHeaderValue(msg.subject)}`,
    `Date: ${dateStr}`,
    ...(msg.messageId ? [`Message-ID: ${sanitizeHeaderValue(msg.messageId)}`] : []),
    ...(msg.inReplyTo ? [`In-Reply-To: ${sanitizeHeaderValue(msg.inReplyTo)}`] : []),
    "MIME-Version: 1.0",
  ];

  const normalizedBody = msg.bodyText.replace(/\r?\n/g, "\r\n");
  const atts = msg.attachments ?? [];
  if (atts.length === 0) {
    headers.push('Content-Type: text/plain; charset="utf-8"');
    headers.push("Content-Transfer-Encoding: 8bit");
    return `${headers.join("\r\n")}\r\n\r\n${normalizedBody}\r\n`;
  }

  const boundary = `----=_AiralogyPart_${Date.now().toString(36)}_7f3a`;
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);

  const parts: string[] = [
    `--${boundary}\r\nContent-Type: text/plain; charset="utf-8"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${normalizedBody}`,
  ];
  for (const att of atts) {
    const safeName = sanitizeFilename(att.filename, "attachment.bin").replace(/"/g, "_");
    const b64 = wrapBase64(encodeBytesToBase64(att.bytes));
    parts.push(
      `--${boundary}\r\nContent-Type: ${sanitizeHeaderValue(att.mediaType)}; name="${safeName}"\r\nContent-Disposition: attachment; filename="${safeName}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64}`,
    );
  }
  parts.push(`--${boundary}--`);
  return `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}\r\n`;
}
