/**
 * Static AIMD parser for Airalogy (ADR-002 + ADR-004 + ADR-006).
 * 100% pure zero-I/O TypeScript supporting both AIMD 1.0 and AIMD 2.0 Markdown-native syntax.
 */

import { parse as parseToml } from "smol-toml";
import { TYPE_URI_RE, TypeRegistry } from "./types.js";

export const FENCE_OPEN_RE = /^```([a-zA-Z0-9_./-]*)(.*)$/;
const EXT_ATTR_RE = /([a-z_][a-z0-9_]*)=("([^"]*)"|(\d+)|(true|false))/g;
// Matches EITHER legacy {{(var_table|var|step|check|utility|tool)|...}} OR minimalist {{field_id[: type? = def, ...]}}
const SLOT_RE =
  /\{\{(?:(var_table|var|step|check|utility|tool)\|([\s\S]*?)|([a-z][a-z0-9_]{0,63})(?:\s*([:=,][\s\S]*?))?)\}\}/g;
export const HEADING_STAGE_RE =
  /^(#{1,6})\s+(.+?)\s*\{#stage:([a-z][a-z0-9_]{0,63})(?:\s+([^}]*))?\}\s*$/;
export const HEADING_STEP_RE =
  /^(#{1,6})\s+(.+?)\s*\{#step:([a-z][a-z0-9_]{0,63})(?:\s+([^}]*))?\}\s*$/;
const GFM_CHECK_RE =
  /^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*\{#check:([a-z][a-z0-9_]{0,63})(?:\s+([^}]*))?\}\s*$/;
const GFM_TABLE_ATTR_RE = /^\{#table:([a-z][a-z0-9_]{0,63})(?:\s+([^}]*))?\}\s*$/;
const GFM_TABLE_SEP_RE = /^\|?[\s:-]+\|[\s|:-]+$/;
const HEADER_COL_ATTR_RE = /^(.*?)\s*\{#([a-z][a-z0-9_]{0,63})(?:\s*:\s*([^}]+))?\}\s*$/;
const PLAIN_HEADING_RE = /^(#{1,6})\s+(.+)$/;
const CONTAINER_OPEN_RE = /^:::\s*(grid|card|callout)(?:\s+(.*))?$/i;
const CONTAINER_CLOSE_RE = /^:::\s*$/;

const VALID_UI_SPANS = new Set([3, 4, 6, 8, 12]);
const VALID_UI_DENSITIES = new Set(["inline", "compact", "panel"]);
const VALID_UI_WIDGETS = new Set(["auto", "pills", "select", "combobox"]);
const VALID_LAYOUT_TONES = new Set(["info", "warn", "danger", "neutral"]);
const VALID_VAR_ROLES = new Set(["context", "lineage", "input", "observation", "verdict"]);
const UNSET = Symbol("UNSET");

/** Parse human-friendly duration tokens (e.g. "30s", "15m", "12h", "7d", "2w", "240d", or integer seconds). */
export function parseDurationToSeconds(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return Math.floor(raw);
  }
  const str = String(raw ?? "").trim().toLowerCase();
  if (!str) return 0;
  if (/^\d+$/.test(str)) return Number.parseInt(str, 10);
  const m = /^(\d+(?:\.\d+)?)\s*(s|sec|secs|m|min|mins|h|hr|hrs|d|day|days|w|wk|wks|y|yr|yrs)$/.exec(str);
  if (!m) {
    throw new AimdParseError(`Invalid duration literal '${str}'; expected e.g. '30m', '12h', '7d', '2w', or seconds.`);
  }
  const qty = Number.parseFloat(m[1]!);
  const unit = m[2]!;
  if (unit.startsWith("s")) return Math.round(qty);
  if (unit.startsWith("m")) return Math.round(qty * 60);
  if (unit.startsWith("h")) return Math.round(qty * 3600);
  if (unit.startsWith("d")) return Math.round(qty * 86_400);
  if (unit.startsWith("w")) return Math.round(qty * 7 * 86_400);
  if (unit.startsWith("y")) return Math.round(qty * 365 * 86_400);
  return Math.round(qty);
}

export class AimdParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AimdParseError";
  }
}

export interface ParsedAimd {
  document_blocks: Array<Record<string, unknown>>;
  stages: Array<Record<string, unknown>>;
  vars: Array<Record<string, unknown>>;
  steps: Array<Record<string, unknown>>;
  checks: Array<Record<string, unknown>>;
  extension_blocks: Array<Record<string, unknown>>;
  utilities: Array<Record<string, unknown>>;
}

function splitTopLevel(text: string, sep = ","): string[] {
  const parts: string[] = [];
  let buf = "";
  let depthBracket = 0;
  let depthBrace = 0;
  let inQuote: string | null = null;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (escaped) {
      buf += ch;
      escaped = false;
      continue;
    }
    if (inQuote !== null) {
      buf += ch;
      if (ch === "\\") {
        escaped = true;
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      buf += ch;
    } else if (ch === "[") {
      depthBracket += 1;
      buf += ch;
    } else if (ch === "]") {
      depthBracket -= 1;
      buf += ch;
    } else if (ch === "{") {
      depthBrace += 1;
      buf += ch;
    } else if (ch === "}") {
      depthBrace -= 1;
      buf += ch;
    } else if (ch === sep && depthBracket === 0 && depthBrace === 0) {
      const part = buf.trim();
      if (part) parts.push(part);
      buf = "";
    } else {
      buf += ch;
    }
  }
  const tail = buf.trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseScalarLiteral(raw: string): unknown {
  const cleaned = raw.trim();
  if (!cleaned) return "";
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    return cleaned.slice(1, -1);
  }
  if (cleaned === "true") return true;
  if (cleaned === "false") return false;
  if (cleaned === "null") return null;
  if (cleaned.startsWith("[") && cleaned.endsWith("]")) {
    return splitTopLevel(cleaned.slice(1, -1), ",").map((item) => parseScalarLiteral(item));
  }
  if (/^[+-]?\d+$/.test(cleaned)) {
    const iv = Number.parseInt(cleaned, 10);
    if (Number.isSafeInteger(iv)) return iv;
  }
  if (/^[+-]?(?:\d+\.\d+|\d+\.|\.\d+)(?:[eE][+-]?\d+)?$/.test(cleaned)) {
    const fv = Number.parseFloat(cleaned);
    if (Number.isFinite(fv)) return fv;
  }
  return cleaned;
}

function parseKvOptions(items: string[]): Record<string, unknown> {
  const opts: Record<string, unknown> = {};
  for (const item of items) {
    const eqIdx = item.indexOf("=");
    if (eqIdx === -1) {
      throw new AimdParseError(`Expected key=value option, got '${item}'`);
    }
    const k = item.slice(0, eqIdx).trim();
    const v = item.slice(eqIdx + 1);
    opts[k] = parseScalarLiteral(v);
  }
  return opts;
}

export function parseAttrTokens(rawAttrs?: string | null): [Set<string>, Record<string, unknown>] {
  const bareFlags = new Set<string>();
  const opts: Record<string, unknown> = {};
  if (!rawAttrs) return [bareFlags, opts];

  const tokens: string[] = [];
  let buf = "";
  let inQuote: string | null = null;
  for (const ch of rawAttrs.trim()) {
    if (inQuote !== null) {
      buf += ch;
      if (ch === inQuote) inQuote = null;
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
      buf += ch;
    } else if (/\s/.test(ch)) {
      if (buf) {
        tokens.push(buf);
        buf = "";
      }
    } else {
      buf += ch;
    }
  }
  if (buf) tokens.push(buf);

  for (const tok of tokens) {
    const eqIdx = tok.indexOf("=");
    if (eqIdx !== -1) {
      opts[tok.slice(0, eqIdx).trim()] = parseScalarLiteral(tok.slice(eqIdx + 1));
    } else {
      bareFlags.add(tok.trim().toLowerCase());
    }
  }
  return [bareFlags, opts];
}

function inferLabelFromContext(before: string): string | null {
  if (!before) return null;
  const lines = before.split(/\r?\n/);
  const lastNonEmpty = lines[lines.length - 1]?.trim() ?? "";
  // Python's before.splitlines()[-1] ignores a single trailing newline!
  const pyLines = before.replace(/\r?\n$/, "").split(/\r?\n/);
  const lastLine = (pyLines[pyLines.length - 1] ?? lastNonEmpty).trim();
  if (!lastLine || (!lastLine.endsWith(":") && !lastLine.endsWith("："))) {
    return null;
  }
  let cleaned = lastLine.replace(/^(?:[-*+]|\d+\.)\s+/, "");
  cleaned = cleaned.replace(/[:：]+$/, "").trim();
  cleaned = cleaned.replaceAll("**", "").replaceAll("*", "").replaceAll("`", "").trim();
  if (!cleaned || cleaned.length > 80 || cleaned.includes("{{") || cleaned.includes("}}")) {
    return null;
  }
  return cleaned;
}

function slugifyIdentifier(text: string, fallback: string): string {
  let slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!slug || !/^[a-z]/.test(slug)) {
    slug = slug ? `col_${slug}` : fallback;
  }
  return slug.slice(0, 64);
}

function parseVarHeader(
  header: string,
  registry: TypeRegistry,
): [string, string, string, boolean, boolean, unknown] {
  let defaultVal: unknown = UNSET;
  let lhs = header.trim();
  const eqIdx = lhs.indexOf("=");
  if (eqIdx !== -1) {
    defaultVal = parseScalarLiteral(lhs.slice(eqIdx + 1));
    lhs = lhs.slice(0, eqIdx).trim();
  }

  let name: string;
  let rawType: string;
  const colonIdx = lhs.indexOf(":");
  if (colonIdx !== -1) {
    name = lhs.slice(0, colonIdx).trim();
    rawType = lhs.slice(colonIdx + 1).trim();
  } else {
    name = lhs;
    rawType = "str";
  }

  let nullable = false;
  let required = true;
  if (rawType.endsWith("?")) {
    nullable = true;
    required = false;
    rawType = rawType.slice(0, -1).trim();
  }

  const [typeUri, kind] = registry.resolveUri(rawType);
  return [name, typeUri, kind, required, nullable, defaultVal];
}

export function parseVarDirective(
  body: string,
  registry: TypeRegistry,
  options?: { inferredLabel?: string | null },
): Record<string, unknown> {
  const parts = splitTopLevel(body, ",");
  if (parts.length === 0) {
    throw new AimdParseError("Empty {{var|...}} directive");
  }
  const [name, typeUri, kind, initRequired, initNullable, defaultVal] = parseVarHeader(
    parts[0]!,
    registry,
  );
  const opts = parseKvOptions(parts.slice(1));

  let required = initRequired;
  let nullable = initNullable;
  if ("required" in opts) {
    required = Boolean(opts.required);
    delete opts.required;
  }
  if ("nullable" in opts) {
    nullable = Boolean(opts.nullable);
    delete opts.nullable;
  }

  const desc = registry.get(typeUri);
  const defaultTver = desc?.type_version ?? 1;
  const typeVersion = "type_version" in opts ? Number(opts.type_version) : defaultTver;
  delete opts.type_version;

  const fieldDef: Record<string, unknown> = {
    id: name,
    kind,
    type_uri: typeUri,
    type_version: typeVersion,
    required,
    nullable,
    params: {},
  };
  if ("title" in opts) {
    fieldDef.title = String(opts.title);
    delete opts.title;
  }
  if ("label" in opts) {
    fieldDef.label = String(opts.label);
    delete opts.label;
  } else if (options?.inferredLabel) {
    fieldDef.label = options.inferredLabel;
  }
  if ("role" in opts) {
    const roleVal = String(opts.role).toLowerCase();
    if (!VALID_VAR_ROLES.has(roleVal)) {
      throw new AimdParseError(`Invalid role '${roleVal}' on var '${name}'; expected context|lineage|input|observation|verdict.`);
    }
    fieldDef.role = roleVal;
    delete opts.role;
  }
  if ("description" in opts) {
    fieldDef.description = String(opts.description);
    delete opts.description;
  }
  if (defaultVal !== UNSET) {
    fieldDef.default = defaultVal;
  }
  if ("default" in opts) {
    fieldDef.default = opts.default;
    delete opts.default;
  }
  if (Object.keys(opts).length > 0) {
    fieldDef.params = opts;
  }
  return fieldDef;
}

export function parseVarTableDirective(
  body: string,
  registry: TypeRegistry,
): Record<string, unknown> {
  const parts = splitTopLevel(body, ",");
  if (parts.length === 0) {
    throw new AimdParseError("Empty {{var_table|...}} directive");
  }
  const tableId = parts[0]!.trim();
  const rawOpts: Record<string, string> = {};
  for (const item of parts.slice(1)) {
    const eqIdx = item.indexOf("=");
    if (eqIdx === -1) {
      throw new AimdParseError(`Expected key=value in var_table '${tableId}', got '${item}'`);
    }
    rawOpts[item.slice(0, eqIdx).trim()] = item.slice(eqIdx + 1).trim();
  }

  const subvarsRaw = rawOpts.subvars;
  delete rawOpts.subvars;
  if (!subvarsRaw || !subvarsRaw.startsWith("[") || !subvarsRaw.endsWith("]")) {
    throw new AimdParseError(`var_table '${tableId}' requires subvars=[col: type, ...]`);
  }

  const columns: Array<Record<string, unknown>> = [];
  for (const colSpec of splitTopLevel(subvarsRaw.slice(1, -1), ",")) {
    const [colName, colUri, , colReq, colNull, colDef] = parseVarHeader(colSpec, registry);
    const cdesc = registry.get(colUri);
    const colEntry: Record<string, unknown> = {
      id: colName,
      type_uri: colUri,
      type_version: cdesc?.type_version ?? 1,
      required: colReq,
      nullable: colNull,
      params: {},
    };
    if (colDef !== UNSET) {
      colEntry.default = colDef;
    }
    columns.push(colEntry);
  }

  const parsedOpts: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawOpts)) {
    parsedOpts[k] = parseScalarLiteral(v);
  }
  const required = "required" in parsedOpts ? Boolean(parsedOpts.required) : true;
  delete parsedOpts.required;
  const nullable = "nullable" in parsedOpts ? Boolean(parsedOpts.nullable) : false;
  delete parsedOpts.nullable;

  const tableDef: Record<string, unknown> = {
    id: tableId,
    kind: "table",
    type_uri: "airalogy.core/table",
    type_version: 1,
    required,
    nullable,
    row_id_field: "_row_id",
    params: {},
    columns,
  };
  if ("label" in parsedOpts) {
    tableDef.label = String(parsedOpts.label);
    delete parsedOpts.label;
  }
  if ("description" in parsedOpts) {
    tableDef.description = String(parsedOpts.description);
    delete parsedOpts.description;
  }
  if ("min_rows" in parsedOpts) {
    tableDef.min_rows = Number.parseInt(String(parsedOpts.min_rows), 10);
    delete parsedOpts.min_rows;
  }
  if ("max_rows" in parsedOpts) {
    tableDef.max_rows = Number.parseInt(String(parsedOpts.max_rows), 10);
    delete parsedOpts.max_rows;
  }
  if (Object.keys(parsedOpts).length > 0) {
    tableDef.params = parsedOpts;
  }
  return tableDef;
}

function parseGfmTable(
  headerLine: string,
  tableId: string,
  rawAttrs: string | undefined,
  registry: TypeRegistry,
): Record<string, unknown> {
  const [bareFlags, opts] = parseAttrTokens(rawAttrs);
  const rawCells = headerLine
    .trim()
    .replace(/^\|+|\|+$/g, "")
    .split("|")
    .map((c) => c.trim())
    .filter(Boolean);
  if (rawCells.length === 0) {
    throw new AimdParseError(`GFM table '${tableId}' must declare at least one column header`);
  }

  const columns: Array<Record<string, unknown>> = [];
  const seenIds = new Set<string>();
  rawCells.forEach((cell, i) => {
    const idx = i + 1;
    let label = "";
    let colId: string;
    let colUri: string;
    let colReq: boolean;
    let colNull: boolean;
    let colDef: unknown = UNSET;

    const hm = HEADER_COL_ATTR_RE.exec(cell);
    if (hm) {
      label = hm[1]!.trim();
      colId = hm[2]!.trim();
      const rawType = (hm[3] ?? "str").trim();
      [, colUri, , colReq, colNull, colDef] = parseVarHeader(`${colId}: ${rawType}`, registry);
    } else if (/^[a-z][a-z0-9_]{0,63}\s*:\s*.*$/.test(cell)) {
      [colId, colUri, , colReq, colNull, colDef] = parseVarHeader(cell, registry);
    } else {
      label = cell.replaceAll("**", "").replaceAll("`", "").trim();
      colId = slugifyIdentifier(label, `col_${idx}`);
      colUri = "airalogy.core/string";
      colReq = true;
      colNull = false;
    }

    if (seenIds.has(colId)) {
      colId = `${colId}_${idx}`;
    }
    seenIds.add(colId);
    const cdesc = registry.get(colUri);
    const colEntry: Record<string, unknown> = {
      id: colId,
      type_uri: colUri,
      type_version: cdesc?.type_version ?? 1,
      required: colReq,
      nullable: colNull,
      params: {},
    };
    if (label) colEntry.label = label;
    if (colDef !== UNSET) colEntry.default = colDef;
    columns.push(colEntry);
  });

  const required = bareFlags.has("optional")
    ? false
    : "required" in opts
      ? Boolean(opts.required)
      : true;
  delete opts.required;
  const nullable = "nullable" in opts ? Boolean(opts.nullable) : !required;
  delete opts.nullable;

  const tableDef: Record<string, unknown> = {
    id: tableId,
    kind: "table",
    type_uri: "airalogy.core/table",
    type_version: 1,
    required,
    nullable,
    row_id_field: "_row_id",
    params: {},
    columns,
  };
  if ("label" in opts) {
    tableDef.label = String(opts.label);
    delete opts.label;
  }
  if ("description" in opts) {
    tableDef.description = String(opts.description);
    delete opts.description;
  }
  if ("min_rows" in opts) {
    tableDef.min_rows = Number.parseInt(String(opts.min_rows), 10);
    delete opts.min_rows;
  }
  if ("max_rows" in opts) {
    tableDef.max_rows = Number.parseInt(String(opts.max_rows), 10);
    delete opts.max_rows;
  }
  if (Object.keys(opts).length > 0) {
    tableDef.params = opts;
  }
  return tableDef;
}

function parseStepDirective(
  body: string,
  ordinal: number,
  defaultParentId: string | null,
): Record<string, unknown> {
  const parts = splitTopLevel(body, ",");
  if (parts.length === 0) {
    throw new AimdParseError("Empty {{step|...}} directive");
  }
  const stepId = parts[0]!.trim();
  const opts = parts.length > 1 ? parseKvOptions(parts.slice(1)) : {};
  if ("timer" in opts || "timer_seconds" in opts) {
    throw new AimdParseError(
      `Step '${stepId}' uses removed core attribute 'timer'/'timer_seconds' (ADR-002); declare an auditable timer plugin variable instead.`,
    );
  }
  const checkable = Boolean(opts.check ?? opts.checkable ?? true);
  const requiredCheck = Boolean(opts.required_check ?? opts.required ?? checkable);
  if (!checkable && requiredCheck) {
    throw new AimdParseError(
      `Step '${stepId}' cannot require sign-off ('required=true') when check=false.`,
    );
  }
  const rawDefaultTitle = stepId.replaceAll("_", " ");
  const capTitle = rawDefaultTitle.charAt(0).toUpperCase() + rawDefaultTitle.slice(1);
  return {
    id: stepId,
    parent_id: opts.parent_id ?? opts.parent ?? defaultParentId,
    ordinal: opts.ordinal !== undefined ? Number.parseInt(String(opts.ordinal), 10) : ordinal,
    title: String(opts.title ?? capTitle),
    checkable,
    required_check: requiredCheck,
    allow_annotation: opts.allow_annotation !== undefined ? Boolean(opts.allow_annotation) : true,
    heading_level: null,
    source_syntax: "inline_directive",
  };
}

function parseHeadingStep(
  level: number,
  title: string,
  stepId: string,
  rawAttrs: string | undefined,
  ordinal: number,
  parentId: string | null,
  aimdVersion: string,
): Record<string, unknown> {
  const [bareFlags, opts] = parseAttrTokens(rawAttrs);
  if ("timer" in opts || "timer_seconds" in opts) {
    throw new AimdParseError(
      `Heading step '${stepId}' uses removed core attribute 'timer'/'timer_seconds' (ADR-002); declare an auditable timer plugin variable instead.`,
    );
  }

  let requiredCheck: boolean;
  if (bareFlags.has("required")) {
    requiredCheck = true;
  } else if (bareFlags.has("optional")) {
    requiredCheck = false;
  } else {
    requiredCheck = Boolean(opts.required_check ?? opts.required ?? false);
  }

  let checkable: boolean;
  if ("check" in opts || "checkable" in opts) {
    checkable = Boolean(opts.check ?? opts.checkable ?? false);
  } else if (aimdVersion === "1.0") {
    checkable = true;
  } else {
    checkable = requiredCheck;
  }

  if (!checkable && requiredCheck) {
    throw new AimdParseError(
      `Heading step '${stepId}' cannot require sign-off ('required') when check=false.`,
    );
  }

  return {
    id: stepId,
    parent_id: opts.parent_id ?? opts.parent ?? parentId,
    ordinal: opts.ordinal !== undefined ? Number.parseInt(String(opts.ordinal), 10) : ordinal,
    title: title.trim(),
    checkable,
    required_check: requiredCheck,
    allow_annotation: opts.allow_annotation !== undefined ? Boolean(opts.allow_annotation) : true,
    heading_level: level,
    source_syntax: "heading",
  };
}

function parseGfmCheck(
  title: string,
  checkId: string,
  rawAttrs: string | undefined,
): Record<string, unknown> {
  const [bareFlags, opts] = parseAttrTokens(rawAttrs);
  let required: boolean;
  if (bareFlags.has("optional")) {
    required = false;
  } else if (bareFlags.has("required")) {
    required = true;
  } else {
    required = opts.required !== undefined ? Boolean(opts.required) : true;
  }
  return {
    id: checkId,
    title: title.trim(),
    required,
    allow_annotation: opts.allow_annotation !== undefined ? Boolean(opts.allow_annotation) : true,
  };
}

export function parseCheckDirective(body: string): Record<string, unknown> {
  const parts = splitTopLevel(body, ",");
  if (parts.length === 0) {
    throw new AimdParseError("Empty {{check|...}} directive");
  }
  const checkId = parts[0]!.trim();
  const opts = parts.length > 1 ? parseKvOptions(parts.slice(1)) : {};
  const rawTitle = checkId.replaceAll("_", " ");
  const capTitle = rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1);
  return {
    id: checkId,
    title: String(opts.title ?? capTitle),
    required: opts.required !== undefined ? Boolean(opts.required) : true,
    allow_annotation: opts.allow_annotation !== undefined ? Boolean(opts.allow_annotation) : true,
  };
}

function parseFencedPluginVar(
  uri: string,
  attrs: Record<string, unknown>,
  payload: Record<string, unknown>,
  registry: TypeRegistry,
): Record<string, unknown> {
  const body: Record<string, unknown> = { ...payload };
  const fieldId = String(attrs.id ?? body.id ?? "").trim();
  delete body.id;
  if (!fieldId || !/^[a-z][a-z0-9_]{0,63}$/.test(fieldId)) {
    throw new AimdParseError(`Plugin fence '${uri}' requires a valid identifier id="..."`);
  }

  const [typeUri, kind] = registry.resolveUri(uri);
  const desc = registry.get(typeUri);
  const defaultTver = desc?.type_version ?? 1;
  const required = Boolean(body.required ?? attrs.required ?? true);
  delete body.required;
  const nullable = Boolean(body.nullable ?? !required);
  delete body.nullable;
  const typeVersion = Number.parseInt(
    String(body.type_version ?? attrs.version ?? defaultTver),
    10,
  );
  delete body.type_version;

  const fieldDef: Record<string, unknown> = {
    id: fieldId,
    kind,
    type_uri: typeUri,
    type_version: typeVersion,
    required,
    nullable,
    params: {},
  };
  if ("label" in body) {
    fieldDef.label = String(body.label);
    delete body.label;
  } else if ("label" in attrs) {
    fieldDef.label = String(attrs.label);
  }
  if ("description" in body) {
    fieldDef.description = String(body.description);
    delete body.description;
  }
  if ("default" in body) {
    fieldDef.default = body.default;
    delete body.default;
  }
  if ("security" in body) {
    fieldDef.security = body.security;
    delete body.security;
  }

  const rawUi = body.ui;
  delete body.ui;
  const uiHints: Record<string, unknown> =
    rawUi && typeof rawUi === "object" && !Array.isArray(rawUi)
      ? { ...(rawUi as Record<string, unknown>) }
      : {};
  for (const uiKey of ["span", "density", "widget"] as const) {
    if (uiKey in attrs && !(uiKey in uiHints)) {
      uiHints[uiKey] = attrs[uiKey];
    }
  }
  if (Object.keys(uiHints).length > 0) {
    if ("span" in uiHints) {
      const spanVal = Number.parseInt(String(uiHints.span), 10);
      if (!VALID_UI_SPANS.has(spanVal)) {
        throw new AimdParseError(
          `Field '${fieldId}' ui.span must be one of [3, 4, 6, 8, 12], got ${String(spanVal)}`,
        );
      }
      uiHints.span = spanVal;
    }
    if ("density" in uiHints && !VALID_UI_DENSITIES.has(String(uiHints.density))) {
      throw new AimdParseError(`Field '${fieldId}' ui.density must be inline, compact, or panel`);
    }
    if ("widget" in uiHints && !VALID_UI_WIDGETS.has(String(uiHints.widget))) {
      throw new AimdParseError(
        `Field '${fieldId}' ui.widget must be auto, pills, select, or combobox`,
      );
    }
    fieldDef.ui = uiHints;
  }

  if (body.params && typeof body.params === "object" && !Array.isArray(body.params)) {
    const nested = { ...(body.params as Record<string, unknown>) };
    delete body.params;
    fieldDef.params = { ...nested, ...body };
  } else if (Object.keys(body).length > 0) {
    fieldDef.params = body;
  }
  return fieldDef;
}

export function findInlineCodeSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    if (text[i] === "`") {
      const tickStart = i;
      while (i < n && text[i] === "`") i += 1;
      const tickLen = i - tickStart;
      const delim = "`".repeat(tickLen);
      let close = text.indexOf(delim, i);
      while (close !== -1) {
        const beforeOk = close === i || text[close - 1] !== "`";
        const afterOk = close + tickLen === n || text[close + tickLen] !== "`";
        if (beforeOk && afterOk) {
          spans.push([tickStart, close + tickLen]);
          i = close + tickLen;
          break;
        }
        close = text.indexOf(delim, close + 1);
      }
      continue;
    }
    i += 1;
  }
  return spans;
}

function parseFenceAttrs(info: string): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};
  EXT_ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EXT_ATTR_RE.exec(info)) !== null) {
    const key = match[1]!;
    if (match[3] !== undefined) {
      attrs[key] = match[3];
    } else if (match[4] !== undefined) {
      attrs[key] = Number.parseInt(match[4], 10);
    } else if (match[5] !== undefined) {
      attrs[key] = match[5] === "true";
    }
  }
  return attrs;
}

function splitLinesKeepEnds(source: string): string[] {
  if (!source) return [];
  const matches = source.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g);
  if (!matches) return [];
  if (matches.length > 0 && matches[matches.length - 1] === "") {
    matches.pop();
  }
  return matches;
}

export function parseAimd(
  source: string,
  options?: { registry?: TypeRegistry | null; aimdVersion?: string },
): ParsedAimd {
  const aimdVersion = options?.aimdVersion ?? "1.0";
  if (aimdVersion !== "1.0" && aimdVersion !== "2.0") {
    throw new AimdParseError(`Unsupported aimd_version '${aimdVersion}'; expected '1.0' or '2.0'.`);
  }
  const reg = options?.registry ?? new TypeRegistry();
  const parsed: ParsedAimd = {
    document_blocks: [],
    stages: [],
    vars: [],
    steps: [],
    checks: [],
    extension_blocks: [],
    utilities: [],
  };
  const headingStepStack: Array<[number, string]> = [];
  let currentStageId: string | null = null;
  const attachStage = (entry: Record<string, unknown>): Record<string, unknown> => {
    if (currentStageId && !entry.stage_id) {
      entry.stage_id = currentStageId;
    }
    return entry;
  };

  const emitMarkdownWithDirectives = (text: string): void => {
    const codeSpans = findInlineCodeSpans(text);
    const inInlineCode = (pos: number): boolean => codeSpans.some(([s, e]) => s <= pos && pos < e);

    let cursor = 0;
    SLOT_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SLOT_RE.exec(text)) !== null) {
      if (inInlineCode(match.index)) continue;
      const before = text.slice(cursor, match.index);
      const inferredLabel = aimdVersion === "2.0" ? inferLabelFromContext(before) : null;
      if (before.trim()) {
        parsed.document_blocks.push({ kind: "markdown", markdown: before.trim() });
      }
      const legacyKind = match[1];
      if (legacyKind !== undefined) {
        const body = (match[2] ?? "").trim();
        if (legacyKind === "var") {
          const v = attachStage(parseVarDirective(body, reg, { inferredLabel: null }));
          parsed.vars.push(v);
          parsed.document_blocks.push({ kind: "var_slot", ref_id: v.id });
        } else if (legacyKind === "var_table") {
          const t = attachStage(parseVarTableDirective(body, reg));
          parsed.vars.push(t);
          parsed.document_blocks.push({ kind: "var_table_slot", ref_id: t.id });
        } else if (legacyKind === "step") {
          const parentStep =
            headingStepStack.length > 0 ? headingStepStack[headingStepStack.length - 1]![1] : null;
          const s = attachStage(parseStepDirective(body, parsed.steps.length + 1, parentStep));
          parsed.steps.push(s);
          parsed.document_blocks.push({ kind: "step_slot", ref_id: s.id });
        } else if (legacyKind === "check") {
          const c = attachStage(parseCheckDirective(body));
          parsed.checks.push(c);
          parsed.document_blocks.push({ kind: "check_slot", ref_id: c.id });
        } else if (legacyKind === "utility" || legacyKind === "tool") {
          if (aimdVersion !== "2.0") {
            throw new AimdParseError(`Inline utility directive '{{${legacyKind}|...}}' requires aimd_version = "2.0".`);
          }
          const parts = splitTopLevel(body, ",");
          const head = (parts[0] ?? "").trim();
          const colonIdx = head.indexOf(":");
          if (colonIdx === -1) {
            throw new AimdParseError(`Utility directive requires '<id>: <utility_uri>', got '${head}'`);
          }
          const uid = head.slice(0, colonIdx).trim();
          const uUri = head.slice(colonIdx + 1).trim();
          if (!TYPE_URI_RE.test(uUri)) {
            throw new AimdParseError(`Invalid utility URI '${uUri}' in '{{${legacyKind}|...}}'`);
          }
          const cfg: Record<string, unknown> = {};
          let uTitle = uid;
          let uDesc: string | undefined;
          let uVer = 1;
          let telemBinding: "none" | "optional_stamp" = "optional_stamp";
          for (const item of parts.slice(1)) {
            const eq = item.indexOf("=");
            if (eq === -1) continue;
            const k = item.slice(0, eq).trim();
            const v = parseScalarLiteral(item.slice(eq + 1).trim());
            if (k === "title" || k === "label") uTitle = String(v);
            else if (k === "description") uDesc = String(v);
            else if (k === "version") uVer = Number.parseInt(String(v), 10) || 1;
            else if (k === "telemetry") telemBinding = v === "none" ? "none" : "optional_stamp";
            else cfg[k] = v;
          }
          const uEntry: Record<string, unknown> = attachStage({
            id: uid,
            utility_uri: uUri,
            utility_version: uVer,
            title: uTitle,
            ...(uDesc ? { description: uDesc } : {}),
            preset_config: cfg,
            telemetry_binding: telemBinding,
          });
          parsed.utilities.push(uEntry);
          parsed.document_blocks.push({ kind: "utility_slot", ref_id: uid });
        }
      } else {
        const shortId = match[3]!;
        const shortTail = (match[4] ?? "").trim();
        if (aimdVersion !== "2.0") {
          throw new AimdParseError(
            `Minimalist AIMD 2.0 slot '{{${shortId}${shortTail}}}' requires aimd_version = "2.0" in [protocol] of protocol.toml.`,
          );
        }
        const v = attachStage(parseVarDirective(`${shortId}${shortTail}`, reg, { inferredLabel }));
        parsed.vars.push(v);
        parsed.document_blocks.push({ kind: "var_slot", ref_id: v.id });
      }
      cursor = match.index + match[0].length;
    }
    const tail = text.slice(cursor);
    if (tail.trim()) {
      parsed.document_blocks.push({ kind: "markdown", markdown: tail.trim() });
    }
  };

  const lines = splitLinesKeepEnds(source);
  const plainBuf: string[] = [];
  const openLayouts: string[] = [];

  const flushPlain = (): void => {
    if (plainBuf.length > 0) {
      emitMarkdownWithDirectives(plainBuf.join(""));
      plainBuf.length = 0;
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const stripped = line.trim();

    // 0. AIMD 2.0 fenced layout containers
    const containerOpen = CONTAINER_OPEN_RE.exec(stripped);
    if (containerOpen) {
      const layoutKind = containerOpen[1]!.toLowerCase();
      if (aimdVersion !== "2.0") {
        throw new AimdParseError(
          `AIMD layout container '::: ${layoutKind}' requires aimd_version = "2.0" in [protocol] of protocol.toml.`,
        );
      }
      flushPlain();
      const [, copts] = parseAttrTokens(containerOpen[2]);
      const openBlock: Record<string, unknown> = { kind: "layout_open", layout: layoutKind };
      if ("cols" in copts) {
        const colsVal = Number.parseInt(String(copts.cols), 10);
        if (colsVal < 1 || colsVal > 4) {
          throw new AimdParseError(
            `'::: ${layoutKind}' cols must be between 1 and 4, got ${String(colsVal)}`,
          );
        }
        openBlock.cols = colsVal;
      }
      if ("title" in copts && String(copts.title).trim()) {
        openBlock.title = String(copts.title).trim();
      }
      const toneRaw = copts.tone ?? copts.kind;
      if (toneRaw !== undefined) {
        const toneStr = String(toneRaw).toLowerCase();
        if (!VALID_LAYOUT_TONES.has(toneStr)) {
          throw new AimdParseError(
            `'::: ${layoutKind}' tone must be info, warn, danger, or neutral, got '${toneStr}'`,
          );
        }
        openBlock.tone = toneStr;
      }
      parsed.document_blocks.push(openBlock);
      openLayouts.push(layoutKind);
      i += 1;
      continue;
    }

    if (CONTAINER_CLOSE_RE.test(stripped) && openLayouts.length > 0) {
      flushPlain();
      openLayouts.pop();
      parsed.document_blocks.push({ kind: "layout_close" });
      i += 1;
      continue;
    }

    // 1. Fenced blocks
    const fenceMatch = FENCE_OPEN_RE.exec(stripped);
    if (fenceMatch) {
      const lang = fenceMatch[1]!;
      let info = fenceMatch[2]!.trim();
      let pluginUri: string | null = null;
      let utilityUri: string | null = null;
      let isExtBlock = false;

      if (lang === "aimd-ext") {
        isExtBlock = true;
      } else if (lang === "utility" || lang === "tool") {
        const firstSpace = info.search(/\s/);
        const firstPart = firstSpace === -1 ? info : info.slice(0, firstSpace);
        if (firstPart && TYPE_URI_RE.test(firstPart)) {
          utilityUri = firstPart;
          info = firstSpace === -1 ? "" : info.slice(firstSpace + 1).trim();
        }
      } else if (lang === "plugin") {
        const firstSpace = info.search(/\s/);
        const firstPart = firstSpace === -1 ? info : info.slice(0, firstSpace);
        if (firstPart && TYPE_URI_RE.test(firstPart)) {
          pluginUri = firstPart;
          info = firstSpace === -1 ? "" : info.slice(firstSpace + 1).trim();
        }
      } else if (TYPE_URI_RE.test(lang)) {
        pluginUri = lang;
      }

      if (utilityUri !== null) {
        if (aimdVersion !== "2.0") {
          throw new AimdParseError(
            `Benchtop utility fence '${utilityUri}' requires aimd_version = "2.0" in [protocol] of protocol.toml.`,
          );
        }
        flushPlain();
        const attrs = parseFenceAttrs(info);
        const blockLines: string[] = [];
        i += 1;
        while (i < lines.length && lines[i]!.trim() !== "```") {
          blockLines.push(lines[i]!);
          i += 1;
        }
        const rawPayload = blockLines.join("").trim();
        let payload: Record<string, unknown>;
        if (rawPayload.startsWith("{")) {
          payload = JSON.parse(rawPayload) as Record<string, unknown>;
        } else if (rawPayload) {
          payload = parseToml(rawPayload) as Record<string, unknown>;
        } else {
          payload = {};
        }
        const uid = String(attrs.id ?? `tool_${parsed.utilities.length + 1}`);
        const uTitle = String(attrs.title ?? attrs.label ?? uid);
        const uVer = Number.parseInt(String(attrs.version ?? 1), 10) || 1;
        const telemBinding = attrs.telemetry === "none" ? "none" : "optional_stamp";
        const uEntry = attachStage({
          id: uid,
          utility_uri: utilityUri,
          utility_version: uVer,
          title: uTitle,
          ...(attrs.description ? { description: String(attrs.description) } : {}),
          preset_config: payload,
          telemetry_binding: telemBinding,
        });
        parsed.utilities.push(uEntry);
        parsed.document_blocks.push({ kind: "utility_slot", ref_id: uid });
        i += 1;
        continue;
      }

      if (isExtBlock || pluginUri !== null) {
        if (pluginUri !== null && !isExtBlock && aimdVersion !== "2.0") {
          throw new AimdParseError(
            `Unified plugin fence '${pluginUri}' requires aimd_version = "2.0" in [protocol] of protocol.toml.`,
          );
        }
        flushPlain();
        const attrs = parseFenceAttrs(info);
        const blockLines: string[] = [];
        i += 1;
        while (i < lines.length && lines[i]!.trim() !== "```") {
          blockLines.push(lines[i]!);
          i += 1;
        }
        const rawPayload = blockLines.join("").trim();
        let payload: Record<string, unknown>;
        if (rawPayload.startsWith("{")) {
          payload = JSON.parse(rawPayload) as Record<string, unknown>;
        } else if (rawPayload) {
          payload = parseToml(rawPayload) as Record<string, unknown>;
        } else {
          payload = {};
        }

        if (isExtBlock || attrs.kind === "block" || "block_uri" in attrs) {
          const blockUri = String(attrs.block_uri ?? pluginUri ?? "");
          if (!("id" in attrs) || !blockUri) {
            throw new AimdParseError('Extension block requires id="..." and block_uri="..."');
          }
          const extEntry = {
            id: String(attrs.id),
            block_uri: blockUri,
            block_version: Number.parseInt(String(attrs.version ?? 1), 10),
            payload,
          };
          parsed.extension_blocks.push(extEntry);
          parsed.document_blocks.push({ kind: "extension_block_slot", ref_id: extEntry.id });
        } else {
          const varEntry = attachStage(parseFencedPluginVar(pluginUri!, attrs, payload, reg));
          parsed.vars.push(varEntry);
          parsed.document_blocks.push({ kind: "var_slot", ref_id: varEntry.id });
        }
        i += 1;
        continue;
      }

      // Normal Markdown fenced code block preserved verbatim
      flushPlain();
      const codeLines = [line];
      i += 1;
      while (i < lines.length) {
        codeLines.push(lines[i]!);
        if (lines[i]!.trim() === "```") break;
        i += 1;
      }
      parsed.document_blocks.push({ kind: "markdown", markdown: codeLines.join("").trim() });
      i += 1;
      continue;
    }

    // 2. Native GFM pipe table followed by {#table:<id> ...}
    if (
      stripped.includes("|") &&
      i + 1 < lines.length &&
      GFM_TABLE_SEP_RE.test(lines[i + 1]!.trim())
    ) {
      let j = i + 2;
      while (
        j < lines.length &&
        lines[j]!.trim().includes("|") &&
        !GFM_TABLE_ATTR_RE.test(lines[j]!.trim())
      ) {
        j += 1;
      }
      if (j < lines.length) {
        const tattr = GFM_TABLE_ATTR_RE.exec(lines[j]!.trim());
        if (tattr) {
          if (aimdVersion !== "2.0") {
            throw new AimdParseError(
              `Native GFM table '{#table:${tattr[1]}}' requires aimd_version = "2.0" in [protocol] of protocol.toml.`,
            );
          }
          flushPlain();
          const tbl = attachStage(parseGfmTable(stripped, tattr[1]!, tattr[2], reg));
          parsed.vars.push(tbl);
          parsed.document_blocks.push({ kind: "var_table_slot", ref_id: tbl.id });
          i = j + 1;
          continue;
        }
      }
    }

    // 3. Native GFM task-list sign-off check
    const gfmCheckMatch = GFM_CHECK_RE.exec(line.replace(/[\r\n]+$/, ""));
    if (gfmCheckMatch) {
      if (aimdVersion !== "2.0") {
        throw new AimdParseError(
          `GFM check '- [ ] ... {#check:${gfmCheckMatch[3]}}' requires aimd_version = "2.0" in [protocol] of protocol.toml.`,
        );
      }
      flushPlain();
      const chk = attachStage(parseGfmCheck(gfmCheckMatch[2]!, gfmCheckMatch[3]!, gfmCheckMatch[4]));
      parsed.checks.push(chk);
      parsed.document_blocks.push({ kind: "check_slot", ref_id: chk.id });
      i += 1;
      continue;
    }

    // 3b. Heading-attached temporal stage syntax (`## Title {#stage:pollination after="prev" offset="7d" window="1d"}`)
    const hstageMatch = HEADING_STAGE_RE.exec(stripped);
    if (hstageMatch) {
      if (aimdVersion !== "2.0") {
        throw new AimdParseError(
          `Heading-attached stage '{#stage:${hstageMatch[3]}}' requires aimd_version = "2.0" in [protocol] of protocol.toml.`,
        );
      }
      flushPlain();
      const stageTitle = hstageMatch[2]!.trim();
      const stageId = hstageMatch[3]!;
      const [, stageOpts] = parseAttrTokens(hstageMatch[4]);
      const stageEntry: Record<string, unknown> = {
        id: stageId,
        ordinal: parsed.stages.length + 1,
        title: stageTitle,
      };
      if (typeof stageOpts.description === "string" && stageOpts.description.trim()) {
        stageEntry.description = stageOpts.description.trim();
      }
      const afterStage =
        typeof stageOpts.after === "string" && stageOpts.after.trim()
          ? stageOpts.after.trim()
          : undefined;
      const offsetRaw = stageOpts.offset ?? stageOpts.offset_seconds;
      if (afterStage || offsetRaw !== undefined) {
        const offsetSeconds = offsetRaw !== undefined ? parseDurationToSeconds(offsetRaw) : 0;
        const winRaw = stageOpts.window;
        const winBefore =
          stageOpts.window_before !== undefined
            ? parseDurationToSeconds(stageOpts.window_before)
            : winRaw !== undefined
              ? parseDurationToSeconds(winRaw)
              : undefined;
        const winAfter =
          stageOpts.window_after !== undefined
            ? parseDurationToSeconds(stageOpts.window_after)
            : winRaw !== undefined
              ? parseDurationToSeconds(winRaw)
              : undefined;
        const sched: Record<string, unknown> = {
          anchor: afterStage ? "stage_sealed" : "protocol_start",
          offset_seconds: offsetSeconds,
          auto_calendar_event: stageOpts.calendar !== false,
        };
        if (afterStage) sched.anchor_stage_id = afterStage;
        if (winBefore !== undefined) sched.window_before_seconds = winBefore;
        if (winAfter !== undefined) sched.window_after_seconds = winAfter;
        stageEntry.schedule = sched;
      }
      parsed.stages.push(stageEntry);
      parsed.document_blocks.push({ kind: "stage_slot", ref_id: stageId });
      currentStageId = stageId;
      headingStepStack.length = 0;
      i += 1;
      continue;
    }

    // 4. Heading-attached step syntax
    const hstepMatch = HEADING_STEP_RE.exec(stripped);
    if (hstepMatch) {
      flushPlain();
      const level = hstepMatch[1]!.length;
      const title = hstepMatch[2]!;
      const stepId = hstepMatch[3]!;
      const rawAttrs = hstepMatch[4];
      while (
        headingStepStack.length > 0 &&
        headingStepStack[headingStepStack.length - 1]![0] >= level
      ) {
        headingStepStack.pop();
      }
      const parentId =
        headingStepStack.length > 0 ? headingStepStack[headingStepStack.length - 1]![1] : null;
      const stepObj = attachStage(
        parseHeadingStep(
          level,
          title,
          stepId,
          rawAttrs,
          parsed.steps.length + 1,
          parentId,
          aimdVersion,
        ),
      );
      parsed.steps.push(stepObj);
      parsed.document_blocks.push({ kind: "step_slot", ref_id: stepObj.id });
      headingStepStack.push([level, String(stepObj.id)]);
      i += 1;
      continue;
    }

    // Plain heading resets parent scope
    const plainH = PLAIN_HEADING_RE.exec(stripped);
    if (plainH) {
      const level = plainH[1]!.length;
      while (
        headingStepStack.length > 0 &&
        headingStepStack[headingStepStack.length - 1]![0] >= level
      ) {
        headingStepStack.pop();
      }
    }

    plainBuf.push(line);
    i += 1;
  }

  flushPlain();
  if (openLayouts.length > 0) {
    throw new AimdParseError(
      `Unclosed AIMD layout container '::: ${openLayouts[openLayouts.length - 1]}'; expected closing ':::'.`,
    );
  }
  return parsed;
}
