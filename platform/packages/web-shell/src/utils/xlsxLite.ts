import { parseDelimitedTable } from "@airalogy/plugin-sdk-web";

export interface ParsedSpreadsheetSheet {
  name: string;
  headers: string[];
  rows: Record<string, string>[];
}

export interface ParsedSpreadsheetWorkbook {
  fileName: string;
  kind: "xlsx" | "csv" | "tsv";
  sheets: ParsedSpreadsheetSheet[];
}

export interface MappingTargetField {
  key: string;
  label: string;
  aliases?: string[];
}

const MAX_COMPRESSED_BYTES = 16 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 16 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 200;

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

const BUILTIN_DATE_FMTS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57,
]);

const textDecoder = new TextDecoder("utf-8", { fatal: false });

export function excelSerialToIsoDate(serial: number): string {
  if (!Number.isFinite(serial)) return String(serial);
  // Excel 1900 epoch (adjusting for Excel's historic 1900-02-29 leap year bug for serial >= 60)
  const adjusted = serial >= 60 ? serial - 1 : serial;
  const wholeDays = Math.floor(adjusted);
  const fracDay = adjusted - wholeDays;
  const epochUtc = Date.UTC(1899, 11, 31);
  const ms = epochUtc + wholeDays * 86_400_000 + Math.round(fracDay * 86_400_000);
  const d = new Date(ms);
  const yyyy = String(d.getUTCFullYear()).padStart(4, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  if (Math.abs(fracDay) < 1e-6) {
    return `${yyyy}-${mm}-${dd}`;
  }
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}Z`;
}

function normalizeZipPath(raw: string): string {
  const cleaned = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = cleaned.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      throw new Error(`Unsafe archive entry path: ${raw}`);
    }
    out.push(part);
  }
  return out.join("/");
}

function resolveRelativeZipPath(baseDir: string, target: string): string {
  const cleanTarget = target.replace(/\\/g, "/");
  if (cleanTarget.startsWith("/")) {
    return normalizeZipPath(cleanTarget.slice(1));
  }
  const stack = baseDir ? baseDir.split("/").filter(Boolean) : [];
  for (const seg of cleanTarget.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length === 0) throw new Error(`Unsafe workbook relationship path: ${target}`);
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return stack.join("/");
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function indexZipEntries(bytes: Uint8Array): Map<string, ZipEntry> {
  if (bytes.byteLength < 22) {
    throw new Error("File is too small to be a valid .xlsx archive.");
  }
  if (bytes.byteLength > MAX_COMPRESSED_BYTES) {
    throw new Error("Spreadsheet exceeds the 16 MB size limit.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minOffset = Math.max(0, bytes.byteLength - 65_557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid .xlsx file: ZIP end-of-central-directory record not found.");
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new Error(`Archive contains too many entries (${entryCount} > ${MAX_ZIP_ENTRIES}).`);
  }
  if (cdOffset + cdSize > bytes.byteLength) {
    throw new Error("Invalid .xlsx file: central directory extends past end of file.");
  }

  const entries = new Map<string, ZipEntry>();
  let cursor = cdOffset;
  let declaredTotal = 0;
  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > cdOffset + cdSize || view.getUint32(cursor, true) !== CD_SIG) {
      throw new Error("Invalid .xlsx file: corrupt central directory header.");
    }
    const flags = view.getUint16(cursor + 8, true);
    if ((flags & 0x0001) !== 0) {
      throw new Error("Encrypted .xlsx files are not supported. Remove password protection and retry.");
    }
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error("Invalid .xlsx file: truncated central directory entry.");
    }
    const rawName = textDecoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;
    if (rawName.endsWith("/")) continue;

    if (rawName.startsWith("/") || rawName.includes("..")) {
      throw new Error(`Unsafe archive entry path: ${rawName}`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`Unsupported .xlsx compression method (${method}) for ${rawName}.`);
    }
    declaredTotal += uncompressedSize;
    if (declaredTotal > MAX_UNCOMPRESSED_BYTES) {
      throw new Error("Spreadsheet exceeds the 16 MB uncompressed safety limit.");
    }

    const name = normalizeZipPath(rawName);
    entries.set(name, { name, method, compressedSize, uncompressedSize, localHeaderOffset });
  }
  return entries;
}

async function inflateRawBounded(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("This browser does not support native DecompressionStream; export as CSV instead.");
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(copy);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error("Spreadsheet exceeds the 16 MB uncompressed safety limit.");
        }
        chunks.push(chunk);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function parseXml(xmlText: string, label: string): Document {
  if (typeof DOMParser === "undefined") {
    throw new Error("XML parser is unavailable in this environment.");
  }
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new Error(`Malformed XML inside .xlsx (${label}).`);
  }
  return doc;
}

function byLocalName(root: Document | Element, localName: string): Element[] {
  const ns = root.getElementsByTagNameNS("*", localName);
  if (ns.length > 0) return Array.from(ns);
  return Array.from(root.getElementsByTagName(localName));
}

function colRefToIndex(cellRef: string): number {
  const match = cellRef.match(/^([A-Za-z]+)/);
  if (!match) return -1;
  const letters = match[1]!.toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function isCustomDateFormat(fmtCode: string): boolean {
  const stripped = fmtCode.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
  return /[ymdhs]/i.test(stripped) && !/[#0]/.test(stripped);
}

function parseDateStyleIndices(stylesXml: string | null): Set<number> {
  const dateStyles = new Set<number>();
  if (!stylesXml) return dateStyles;
  try {
    const doc = parseXml(stylesXml, "xl/styles.xml");
    const customFmts = new Map<number, string>();
    for (const nf of byLocalName(doc, "numFmt")) {
      const id = Number(nf.getAttribute("numFmtId"));
      const code = nf.getAttribute("formatCode") ?? "";
      if (Number.isFinite(id)) customFmts.set(id, code);
    }
    const cellXfs = byLocalName(doc, "cellXfs")[0];
    if (!cellXfs) return dateStyles;
    const xfs = Array.from(cellXfs.children).filter(
      (el) => el.localName === "xf" || el.tagName.endsWith(":xf") || el.tagName === "xf",
    );
    xfs.forEach((xf, idx) => {
      const fmtId = Number(xf.getAttribute("numFmtId"));
      if (BUILTIN_DATE_FMTS.has(fmtId)) {
        dateStyles.add(idx);
      } else if (customFmts.has(fmtId) && isCustomDateFormat(customFmts.get(fmtId)!)) {
        dateStyles.add(idx);
      }
    });
  } catch {
    // Non-fatal: fall back to raw cell values
  }
  return dateStyles;
}

function parseSharedStrings(sstXml: string | null): string[] {
  if (!sstXml) return [];
  const doc = parseXml(sstXml, "xl/sharedStrings.xml");
  return byLocalName(doc, "si").map((si) =>
    byLocalName(si, "t")
      .map((t) => t.textContent ?? "")
      .join(""),
  );
}

function parseWorksheet(
  xmlText: string,
  sheetName: string,
  sharedStrings: string[],
  dateStyles: Set<number>,
): ParsedSpreadsheetSheet {
  const doc = parseXml(xmlText, sheetName);
  const rawGrid: string[][] = [];
  for (const rowEl of byLocalName(doc, "row")) {
    const rowVals: string[] = [];
    let nextCol = 0;
    const cells = Array.from(rowEl.children).filter(
      (el) => el.localName === "c" || el.tagName.endsWith(":c") || el.tagName === "c",
    );
    for (const cellEl of cells) {
      const ref = cellEl.getAttribute("r") ?? "";
      const colIdx = ref ? colRefToIndex(ref) : nextCol;
      if (colIdx < 0) continue;
      while (rowVals.length < colIdx) rowVals.push("");
      const cellType = cellEl.getAttribute("t") ?? "";
      const styleIdx = cellEl.getAttribute("s");
      let val = "";
      if (cellType === "s") {
        const vEl = byLocalName(cellEl, "v")[0];
        const sIdx = Number(vEl?.textContent ?? "");
        val = Number.isFinite(sIdx) ? (sharedStrings[sIdx] ?? "") : "";
      } else if (cellType === "inlineStr") {
        val = byLocalName(cellEl, "t")
          .map((t) => t.textContent ?? "")
          .join("");
      } else if (cellType === "b") {
        const vText = (byLocalName(cellEl, "v")[0]?.textContent ?? "").trim();
        val = vText === "1" || vText.toLowerCase() === "true" ? "true" : "false";
      } else if (cellType === "str" || cellType === "e") {
        val = byLocalName(cellEl, "v")[0]?.textContent ?? "";
      } else {
        const raw = (byLocalName(cellEl, "v")[0]?.textContent ?? "").trim();
        if (raw && styleIdx !== null && dateStyles.has(Number(styleIdx))) {
          const num = Number(raw);
          val = Number.isFinite(num) ? excelSerialToIsoDate(num) : raw;
        } else {
          val = raw;
        }
      }
      rowVals[colIdx] = val;
      nextCol = colIdx + 1;
    }
    if (rowVals.some((cell) => cell.trim() !== "")) {
      rawGrid.push(rowVals);
    }
  }

  if (rawGrid.length === 0) {
    return { name: sheetName, headers: [], rows: [] };
  }

  const headerRow = rawGrid[0]!;
  const maxCols = rawGrid.reduce((acc, r) => Math.max(acc, r.length), headerRow.length);
  const usedNames = new Set<string>();
  const headers: string[] = [];
  for (let c = 0; c < maxCols; c += 1) {
    const base = (headerRow[c] ?? "").trim() || `column_${c + 1}`;
    let name = base;
    let suffix = 2;
    while (usedNames.has(name)) {
      name = `${base}_${suffix}`;
      suffix += 1;
    }
    usedNames.add(name);
    headers.push(name);
  }

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < rawGrid.length; r += 1) {
    const src = rawGrid[r]!;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      obj[headers[c]!] = src[c] ?? "";
    }
    rows.push(obj);
  }
  return { name: sheetName, headers, rows };
}

export async function parseXlsxBuffer(
  bytes: Uint8Array,
  fileName = "workbook.xlsx",
): Promise<ParsedSpreadsheetWorkbook> {
  const entries = indexZipEntries(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let consumedUncompressed = 0;

  const readEntryText = async (path: string): Promise<string | null> => {
    const entry = entries.get(normalizeZipPath(path));
    if (!entry) return null;
    const lfh = entry.localHeaderOffset;
    if (lfh + 30 > bytes.byteLength || view.getUint32(lfh, true) !== LFH_SIG) {
      throw new Error(`Invalid .xlsx local header for ${entry.name}.`);
    }
    const nameLen = view.getUint16(lfh + 26, true);
    const extraLen = view.getUint16(lfh + 28, true);
    const dataStart = lfh + 30 + nameLen + extraLen;
    if (dataStart + entry.compressedSize > bytes.byteLength) {
      throw new Error(`Truncated .xlsx entry: ${entry.name}.`);
    }
    const payload = bytes.subarray(dataStart, dataStart + entry.compressedSize);
    const remaining = MAX_UNCOMPRESSED_BYTES - consumedUncompressed;
    let rawBytes: Uint8Array;
    if (entry.method === 0) {
      if (payload.byteLength > remaining) {
        throw new Error("Spreadsheet exceeds the 16 MB uncompressed safety limit.");
      }
      rawBytes = payload;
    } else {
      rawBytes = await inflateRawBounded(payload, remaining);
    }
    consumedUncompressed += rawBytes.byteLength;
    return textDecoder.decode(rawBytes);
  };

  const workbookXml = await readEntryText("xl/workbook.xml");
  if (!workbookXml) {
    throw new Error("Invalid .xlsx file: missing xl/workbook.xml.");
  }
  const relsXml = await readEntryText("xl/_rels/workbook.xml.rels");
  const relMap = new Map<string, string>();
  if (relsXml) {
    const relDoc = parseXml(relsXml, "xl/_rels/workbook.xml.rels");
    for (const rel of byLocalName(relDoc, "Relationship")) {
      const id = rel.getAttribute("Id");
      const target = rel.getAttribute("Target");
      if (id && target) {
        relMap.set(id, resolveRelativeZipPath("xl", target));
      }
    }
  }

  const sharedStrings = parseSharedStrings(await readEntryText("xl/sharedStrings.xml"));
  const dateStyles = parseDateStyleIndices(await readEntryText("xl/styles.xml"));
  const wbDoc = parseXml(workbookXml, "xl/workbook.xml");
  const sheetEls = byLocalName(wbDoc, "sheet");
  if (sheetEls.length === 0) {
    throw new Error("Workbook contains no worksheets.");
  }

  const sheets: ParsedSpreadsheetSheet[] = [];
  for (let i = 0; i < sheetEls.length; i += 1) {
    const el = sheetEls[i]!;
    const name = (el.getAttribute("name") ?? `Sheet${i + 1}`).trim() || `Sheet${i + 1}`;
    const rId =
      el.getAttribute("r:id") ??
      el.getAttributeNS(
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "id",
      );
    const sheetPath = (rId ? relMap.get(rId) : null) ?? `xl/worksheets/sheet${i + 1}.xml`;
    const sheetXml = await readEntryText(sheetPath);
    if (!sheetXml) continue;
    sheets.push(parseWorksheet(sheetXml, name, sharedStrings, dateStyles));
  }

  if (sheets.length === 0) {
    throw new Error("Could not read any worksheet XML from the workbook.");
  }
  return { fileName, kind: "xlsx", sheets };
}

function parseTabDelimited(rawText: string): { headers: string[]; rows: Record<string, string>[] } {
  const lines = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const headers = lines[0]!.split("\t").map((h, i) => h.trim() || `column_${i + 1}`);
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i]!.split("\t");
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = (cols[idx] ?? "").trim();
    });
    rows.push(obj);
  }
  return { headers, rows };
}

export async function parseSpreadsheetFile(file: File): Promise<ParsedSpreadsheetWorkbook> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".xlsx")) {
    const buf = new Uint8Array(await file.arrayBuffer());
    return parseXlsxBuffer(buf, file.name);
  }
  const text = await file.text();
  if (lower.endsWith(".tsv")) {
    const parsed = parseTabDelimited(text);
    return {
      fileName: file.name,
      kind: "tsv",
      sheets: [{ name: file.name, headers: parsed.headers, rows: parsed.rows }],
    };
  }
  const parsed = parseDelimitedTable(text);
  return {
    fileName: file.name,
    kind: "csv",
    sheets: [{ name: file.name, headers: parsed.headers, rows: parsed.rows }],
  };
}

function normKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

export function autoMapColumns(
  headers: string[],
  targets: MappingTargetField[],
): Record<string, string> {
  const mapping: Record<string, string> = {};
  const claimed = new Set<string>();
  const indexed = targets.map((t) => ({
    key: t.key,
    exact: new Set([
      normKey(t.key),
      normKey(t.key.replace(/^(?:data|steps|checks)\./, "").replace(/\.checked$/, "")),
      normKey(t.label),
      ...(t.aliases ?? []).map(normKey),
    ]),
  }));

  // Pass 1: exact normalized match
  for (const h of headers) {
    const nh = normKey(h);
    if (!nh) {
      mapping[h] = "";
      continue;
    }
    const hit = indexed.find((t) => !claimed.has(t.key) && t.exact.has(nh));
    if (hit) {
      mapping[h] = hit.key;
      claimed.add(hit.key);
    } else {
      mapping[h] = "";
    }
  }

  // Pass 2: soft substring match for remaining headers (length >= 4)
  for (const h of headers) {
    if (mapping[h]) continue;
    const nh = normKey(h);
    if (nh.length < 4) continue;
    const hit = indexed.find(
      (t) =>
        !claimed.has(t.key) &&
        [...t.exact].some((alias) => alias.length >= 4 && (alias.includes(nh) || nh.includes(alias))),
    );
    if (hit) {
      mapping[h] = hit.key;
      claimed.add(hit.key);
    }
  }
  return mapping;
}

function coerceMappedValue(raw: string, typeUri: string | undefined): unknown {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  if (typeUri === "airalogy.core/integer") {
    if (/^-?\d+$/.test(trimmed)) return parseInt(trimmed, 10);
    return trimmed; // Preserve raw string so server preview reports a precise row-level error
  }
  if (typeUri === "airalogy.core/decimal" || typeUri === "airalogy.core/number") {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : trimmed;
  }
  if (typeUri === "airalogy.core/boolean") {
    const low = trimmed.toLowerCase();
    if (["true", "1", "yes", "y", "pass", "passed", "✓"].includes(low)) return true;
    if (["false", "0", "no", "n", "fail", "failed", "✗"].includes(low)) return false;
    return trimmed;
  }
  return trimmed;
}

export function serializeMappedRowsToJsonl(
  rows: Record<string, string>[],
  mapping: Record<string, string>,
  fieldTypes: Record<string, string>,
): string {
  const lines: string[] = [];
  const activePairs = Object.entries(mapping).filter(([, target]) => Boolean(target));
  for (const row of rows) {
    const data: Record<string, unknown> = {};
    const steps: Record<string, { checked: unknown }> = {};
    const checks: Record<string, { checked: unknown }> = {};
    let performedAt: string | null = null;

    for (const [header, target] of activePairs) {
      const raw = row[header] ?? "";
      if (target === "performed_at") {
        const trimmed = raw.trim();
        if (trimmed) performedAt = trimmed;
      } else if (target.startsWith("data.")) {
        const fid = target.slice(5);
        const val = coerceMappedValue(raw, fieldTypes[fid]);
        if (val !== undefined) data[fid] = val;
      } else if (target.startsWith("steps.") && target.endsWith(".checked")) {
        const sid = target.slice(6, -8);
        const val = coerceMappedValue(raw, "airalogy.core/boolean");
        if (val !== undefined) steps[sid] = { checked: val };
      } else if (target.startsWith("checks.") && target.endsWith(".checked")) {
        const cid = target.slice(7, -8);
        const val = coerceMappedValue(raw, "airalogy.core/boolean");
        if (val !== undefined) checks[cid] = { checked: val };
      }
    }

    lines.push(
      JSON.stringify({
        data,
        steps,
        checks,
        capture_mode: "batch_import",
        ...(performedAt ? { performed_at: performedAt } : {}),
      }),
    );
  }
  return lines.join("\n");
}
