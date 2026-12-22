/**
 * Structured AIMD 1.0 -> AIMD 2.0 migrator with fail-closed IR semantic equivalence verification.
 * 100% pure zero-I/O TypeScript.
 */

import { parse as parseToml } from "smol-toml";
import { canonicalizeJcs } from "@airalogy/spec";
import {
  FENCE_OPEN_RE,
  findInlineCodeSpans,
  HEADING_STEP_RE,
  parseAttrTokens,
  parseCheckDirective,
  parseVarDirective,
  parseVarTableDirective,
} from "./aimdParser.js";
import { checkIrCompatibility } from "./compat.js";
import { compileProtocolSources, type EntrypointVerifier } from "./compiler.js";
import { TypeRegistry } from "./types.js";

const LEGACY_DIRECTIVE_RE = /\{\{(var_table|var|check)\|([\s\S]*?)\}\}/g;
const LIST_ONLY_CHECK_RE = /^(\s*)(?:[-*+]|\d+\.)\s+\{\{check\|([\s\S]*?)\}\}\s*$/;
const STANDALONE_CHECK_RE = /^(\s*)\{\{check\|([\s\S]*?)\}\}\s*$/;

const URI_TO_SHORTHAND: Record<string, string> = {
  "airalogy.core/string": "str",
  "airalogy.core/integer": "int",
  "airalogy.core/decimal": "decimal",
  "airalogy.core/boolean": "bool",
  "airalogy.core/datetime": "datetime",
  "airalogy.core/enum": "enum",
  "airalogy.core/file-ref": "file",
  "airalogy.core/entity-ref": "entity_ref",
  "airalogy.core/record-ref": "record_ref",
  "airalogy.core/json-object": "json",
  "airalogy.core/table": "table",
};

export class ProtocolMigrationError extends Error {
  public readonly diffs: string[];

  constructor(message: string, diffs?: string[]) {
    super(message);
    this.name = "ProtocolMigrationError";
    this.diffs = [...(diffs ?? [])];
  }
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === undefined || b === undefined) return a === b;
  try {
    return canonicalizeJcs(a) === canonicalizeJcs(b);
  } catch {
    return false;
  }
}

function tomlEscapeStr(value: string): string {
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\b", "\\b")
    .replaceAll("\f", "\\f")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t");
  return `"${escaped}"`;
}

function tomlQuoteKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlEscapeStr(key);
}

function formatTomlValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ProtocolMigrationError(`Non-finite float ${String(value)} cannot be serialized to TOML`);
    }
    return String(value);
  }
  if (typeof value === "string") return tomlEscapeStr(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => formatTomlValue(v)).join(", ")}]`;
  }
  if (value && typeof value === "object") {
    const items = Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${tomlQuoteKey(k)} = ${formatTomlValue(v)}`)
      .join(", ");
    return items ? `{ ${items} }` : "{}";
  }
  throw new ProtocolMigrationError(`Unsupported value type ${typeof value} in TOML serialization`);
}

function emitTomlTable(lines: string[], path: string[], table: Record<string, unknown>): void {
  const scalars: Array<[string, unknown]> = [];
  const subtables: Array<[string, Record<string, unknown>]> = [];
  const arrayTables: Array<[string, Array<Record<string, unknown>>]> = [];

  for (const [k, v] of Object.entries(table)) {
    if (v === null || v === undefined) continue;
    if (typeof v === "object" && !Array.isArray(v)) {
      subtables.push([k, v as Record<string, unknown>]);
    } else if (
      Array.isArray(v) &&
      v.length > 0 &&
      v.every((item) => item && typeof item === "object" && !Array.isArray(item))
    ) {
      arrayTables.push([k, v as Array<Record<string, unknown>>]);
    } else {
      scalars.push([k, v]);
    }
  }

  if (path.length > 0 && (scalars.length > 0 || (subtables.length === 0 && arrayTables.length === 0))) {
    const header = path.map((p) => tomlQuoteKey(p)).join(".");
    if (lines.length > 0) lines.push("");
    lines.push(`[${header}]`);
    for (const [k, v] of scalars) {
      lines.push(`${tomlQuoteKey(k)} = ${formatTomlValue(v)}`);
    }
  } else if (path.length === 0) {
    for (const [k, v] of scalars) {
      lines.push(`${tomlQuoteKey(k)} = ${formatTomlValue(v)}`);
    }
  }

  for (const [k, sub] of subtables) {
    emitTomlTable(lines, [...path, k], sub);
  }

  for (const [k, arr] of arrayTables) {
    const arrHeader = [...path, k].map((p) => tomlQuoteKey(p)).join(".");
    for (const item of arr) {
      if (lines.length > 0) lines.push("");
      lines.push(`[[${arrHeader}]]`);
      const itemSub: Array<[string, Record<string, unknown>]> = [];
      for (const [ik, iv] of Object.entries(item)) {
        if (iv === null || iv === undefined) continue;
        if (typeof iv === "object" && !Array.isArray(iv)) {
          itemSub.push([ik, iv as Record<string, unknown>]);
        } else {
          lines.push(`${tomlQuoteKey(ik)} = ${formatTomlValue(iv)}`);
        }
      }
      for (const [ik, iv] of itemSub) {
        lines.push(`${tomlQuoteKey(ik)} = ${formatTomlValue(iv)}`);
      }
    }
  }
}

export function serializeProtocolToml(manifest: Record<string, unknown>): string {
  const orderedTop = ["protocol", "requires", "fields", "assigners"];
  const ordered: Record<string, unknown> = {};
  for (const key of orderedTop) {
    if (key in manifest) ordered[key] = manifest[key];
  }
  for (const key of Object.keys(manifest)) {
    if (!(key in ordered)) ordered[key] = manifest[key];
  }
  const lines: string[] = [];
  emitTomlTable(lines, [], ordered);
  return `${lines.join("\n").trim()}\n`;
}

function typeExprForSpec(spec: Record<string, unknown>): string {
  const uri = String(spec.type_uri);
  const base = URI_TO_SHORTHAND[uri] ?? uri;
  if (!spec.required && spec.nullable) return `${base}?`;
  return base;
}

function populateTomlFieldFromIr(
  fieldsTbl: Record<string, unknown>,
  varSpec: Record<string, unknown>,
  isFencedPlugin = false,
): void {
  const vid = String(varSpec.id);
  const entry: Record<string, unknown> = {
    ...((fieldsTbl[vid] as Record<string, unknown> | undefined) ?? {}),
  };

  if (varSpec.kind === "table") {
    delete entry.type;
    if ("label" in varSpec) entry.label = varSpec.label;
    if ("description" in varSpec) entry.description = varSpec.description;
    if (!varSpec.required) entry.required = false;
    if (Boolean(varSpec.nullable) !== !Boolean(varSpec.required)) {
      entry.nullable = varSpec.nullable;
    }
    if ("min_rows" in varSpec) entry.min_rows = varSpec.min_rows;
    if ("max_rows" in varSpec) entry.max_rows = varSpec.max_rows;
    if (varSpec.params && Object.keys(varSpec.params as Record<string, unknown>).length > 0) {
      entry.params = structuredClone(varSpec.params);
    }
    if ("security" in varSpec) entry.security = structuredClone(varSpec.security);

    const colsTbl: Record<string, unknown> = {
      ...((entry.columns as Record<string, unknown> | undefined) ?? {}),
    };
    for (const col of (varSpec.columns as Array<Record<string, unknown>>) ?? []) {
      const cid = String(col.id);
      const centry: Record<string, unknown> = {
        ...((colsTbl[cid] as Record<string, unknown> | undefined) ?? {}),
      };
      const tExpr = typeExprForSpec(col);
      centry.type = tExpr;
      if (Number(col.type_version ?? 1) !== 1) centry.type_version = col.type_version;
      if ("label" in col) centry.label = col.label;
      if ("description" in col) centry.description = col.description;
      if (Boolean(col.required) !== !tExpr.endsWith("?")) centry.required = col.required;
      if (Boolean(col.nullable) !== tExpr.endsWith("?")) centry.nullable = col.nullable;
      if ("default" in col) centry.default = structuredClone(col.default);
      if (col.params && Object.keys(col.params as Record<string, unknown>).length > 0) {
        centry.params = structuredClone(col.params);
      }
      if ("security" in col) centry.security = structuredClone(col.security);
      colsTbl[cid] = centry;
    }
    if (Object.keys(colsTbl).length > 0) entry.columns = colsTbl;
    if (Object.keys(entry).length > 0) fieldsTbl[vid] = entry;
    return;
  }

  if (!isFencedPlugin) {
    const tExpr = typeExprForSpec(varSpec);
    if (tExpr !== "str" || "type" in entry || "type_uri" in entry) {
      entry.type = tExpr;
      delete entry.type_uri;
    }
    if (Number(varSpec.type_version ?? 1) !== 1) entry.type_version = varSpec.type_version;
    if ("label" in varSpec) entry.label = varSpec.label;
    if ("description" in varSpec) entry.description = varSpec.description;
    if (Boolean(varSpec.required) !== !tExpr.endsWith("?")) entry.required = varSpec.required;
    if (Boolean(varSpec.nullable) !== tExpr.endsWith("?")) entry.nullable = varSpec.nullable;
    if ("default" in varSpec) entry.default = structuredClone(varSpec.default);
    if (varSpec.params && Object.keys(varSpec.params as Record<string, unknown>).length > 0) {
      entry.params = structuredClone(varSpec.params);
    }
    if ("security" in varSpec) entry.security = structuredClone(varSpec.security);
    if (Object.keys(entry).length > 0) fieldsTbl[vid] = entry;
  } else {
    if ("security" in varSpec) entry.security = structuredClone(varSpec.security);
    if ("description" in varSpec) entry.description = varSpec.description;
    if (Object.keys(entry).length > 0) fieldsTbl[vid] = entry;
  }
}

function formatGfmCheckLine(chk: Record<string, unknown>, indent = ""): string {
  const cleanTitle =
    String(chk.title ?? "")
      .split(/\r?\n/)
      .join(" ")
      .trim() || String(chk.id);
  const flags = [chk.required ? "required" : "optional"];
  if (chk.allow_annotation === false) flags.push("allow_annotation=false");
  return `${indent}- [ ] ${cleanTitle} {#check:${String(chk.id)} ${flags.join(" ")}}`;
}

function formatGfmTableBlock(tableSpec: Record<string, unknown>): string {
  const headers: string[] = [];
  for (const col of (tableSpec.columns as Array<Record<string, unknown>>) ?? []) {
    const cid = String(col.id);
    const defaultPretty =
      cid
        .split("_")
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ") || cid;
    const pretty = String(col.label ?? defaultPretty)
      .split(/\r?\n/)
      .join(" ")
      .trim();
    const tExpr = typeExprForSpec(col);
    headers.push(tExpr === "str" ? `${pretty} {#${cid}}` : `${pretty} {#${cid}: ${tExpr}}`);
  }

  const attrs: string[] = [];
  if ("label" in tableSpec) attrs.push(`label=${tomlEscapeStr(String(tableSpec.label))}`);
  if (!tableSpec.required) attrs.push("optional");
  if ("min_rows" in tableSpec) attrs.push(`min_rows=${String(tableSpec.min_rows)}`);
  if ("max_rows" in tableSpec) attrs.push(`max_rows=${String(tableSpec.max_rows)}`);
  const attrSuffix = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
  const sepRow = `| ${headers.map(() => "---").join(" | ")} |`;
  return `| ${headers.join(" | ")} |\n${sepRow}\n{#table:${String(tableSpec.id)}${attrSuffix}}`;
}

function formatPluginFenceBlock(varSpec: Record<string, unknown>): string {
  const headerParts = [`\`\`\`${String(varSpec.type_uri)}`, `id=${tomlEscapeStr(String(varSpec.id))}`];
  if (Number(varSpec.type_version ?? 1) !== 1) {
    headerParts.push(`version=${String(varSpec.type_version)}`);
  }
  const bodyLines: string[] = [];
  if ("label" in varSpec) bodyLines.push(`label = ${formatTomlValue(varSpec.label)}`);
  if (!varSpec.required) bodyLines.push("required = false");
  if (Boolean(varSpec.nullable) !== !Boolean(varSpec.required)) {
    bodyLines.push(`nullable = ${formatTomlValue(varSpec.nullable)}`);
  }
  if ("default" in varSpec) bodyLines.push(`default = ${formatTomlValue(varSpec.default)}`);
  for (const [pk, pv] of Object.entries((varSpec.params as Record<string, unknown> | undefined) ?? {})) {
    bodyLines.push(`${tomlQuoteKey(pk)} = ${formatTomlValue(pv)}`);
  }
  return [headerParts.join(" "), ...bodyLines, "```"].join("\n");
}

function canonicalVarContract(
  varSpec: Record<string, unknown>,
  requireLabel: boolean,
): Record<string, unknown> {
  const keys = [
    "id",
    "kind",
    "type_uri",
    "type_version",
    "required",
    "nullable",
    "default",
    "params",
    "security",
    "min_rows",
    "max_rows",
    "row_id_field",
    "description",
  ] as const;
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (k in varSpec) out[k] = varSpec[k];
  }
  if (requireLabel && "label" in varSpec) out.label = varSpec.label;
  if (varSpec.kind === "table") {
    out.columns = ((varSpec.columns as Array<Record<string, unknown>>) ?? []).map((col) => {
      const cOut: Record<string, unknown> = {};
      for (const ck of [
        "id",
        "type_uri",
        "type_version",
        "required",
        "nullable",
        "default",
        "params",
        "security",
        "description",
      ] as const) {
        if (ck in col) cOut[ck] = col[ck];
      }
      return cOut;
    });
  }
  return out;
}

export function verifyIrMigrationSemantics(
  beforeIr: Record<string, unknown>,
  afterIr: Record<string, unknown>,
): string[] {
  const diffs: string[] = [];
  const compat = checkIrCompatibility(beforeIr, afterIr);
  for (const ch of compat.changes) {
    diffs.push(`[${ch.code}] ${ch.path}: ${ch.message}`);
  }

  const bFields = beforeIr.fields as Record<string, Array<Record<string, unknown>>>;
  const aFields = afterIr.fields as Record<string, Array<Record<string, unknown>>>;
  const bVars = bFields.vars ?? [];
  const aVars = aFields.vars ?? [];
  const bIds = bVars.map((v) => String(v.id));
  const aIds = aVars.map((v) => String(v.id));

  if (!jsonEqual(bIds, aIds)) {
    diffs.push(`Variable IDs/order changed: ${JSON.stringify(bIds)} -> ${JSON.stringify(aIds)}`);
  } else {
    for (let idx = 0; idx < bVars.length; idx += 1) {
      const bv = bVars[idx]!;
      const av = aVars[idx]!;
      const hasExplicitLabel = "label" in bv;
      const bc = canonicalVarContract(bv, hasExplicitLabel);
      const ac = canonicalVarContract(av, hasExplicitLabel);
      if (!jsonEqual(bc, ac)) {
        diffs.push(`Variable '${String(bv.id)}' semantic spec drifted`);
      }
    }
  }

  if (!jsonEqual(bFields.checks, aFields.checks)) {
    diffs.push(
      `Checks drifted (before=${(bFields.checks ?? []).length}, after=${(aFields.checks ?? []).length})`,
    );
  }

  const pickStep = (s: Record<string, unknown>) => ({
    id: s.id,
    parent_id: s.parent_id ?? null,
    ordinal: s.ordinal,
    title: s.title,
    checkable: s.checkable,
    required_check: s.required_check,
    allow_annotation: s.allow_annotation,
  });
  if (!jsonEqual((bFields.steps ?? []).map(pickStep), (aFields.steps ?? []).map(pickStep))) {
    diffs.push("Steps drifted");
  }

  if (!jsonEqual(bFields.extension_blocks, aFields.extension_blocks)) {
    diffs.push("Extension blocks drifted.");
  }
  if (!jsonEqual(beforeIr.assigners, afterIr.assigners)) {
    diffs.push("Assigner DAG drifted.");
  }
  if (!jsonEqual(beforeIr.exports, afterIr.exports)) {
    diffs.push("Exports contract drifted.");
  }
  return diffs;
}

export interface MigrateAimdResult {
  aimd: string;
  toml: string;
  converted_count: number;
  ir_digest_before: string;
  ir_digest_after: string;
  semantic_verified: true;
}

export function migrateAimdToV2(
  aimdSource: string,
  manifestToml: string,
  options?: { registry?: TypeRegistry | null; verifyPythonEntrypoint?: EntrypointVerifier | null },
): MigrateAimdResult {
  const reg = options?.registry ?? new TypeRegistry();
  const beforeIr = compileProtocolSources(aimdSource, manifestToml, {
    registry: reg,
    verifyPythonEntrypoint: options?.verifyPythonEntrypoint,
  });

  const manifest = structuredClone(parseToml(manifestToml) as Record<string, unknown>);
  const protoTbl: Record<string, unknown> = {
    ...((manifest.protocol as Record<string, unknown> | undefined) ?? {}),
  };
  const oldAimdVer = String(protoTbl.aimd_version ?? "1.0");

  const bFields = beforeIr.fields as Record<string, Array<Record<string, unknown>>>;
  const beforeVars = new Map((bFields.vars ?? []).map((v) => [String(v.id), v]));
  const beforeSteps = new Map((bFields.steps ?? []).map((s) => [String(s.id), s]));
  const beforeChecks = new Map((bFields.checks ?? []).map((c) => [String(c.id), c]));

  const fieldsTbl: Record<string, unknown> = structuredClone(
    (manifest.fields as Record<string, unknown> | undefined) ?? {},
  );
  let convertedCount = 0;

  const outLines: string[] = [];
  const srcLines = aimdSource.replace(/\r\n/g, "\n").split("\n");
  if (aimdSource.endsWith("\n") && srcLines[srcLines.length - 1] === "") {
    srcLines.pop();
  }

  let i = 0;
  while (i < srcLines.length) {
    const line = srcLines[i]!;
    const stripped = line.trim();

    if (FENCE_OPEN_RE.test(stripped)) {
      outLines.push(line);
      i += 1;
      while (i < srcLines.length) {
        outLines.push(srcLines[i]!);
        if (srcLines[i]!.trim() === "```") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    const hstep = HEADING_STEP_RE.exec(stripped);
    if (hstep) {
      const [, hashes, title, stepId, rawAttrs] = hstep;
      const stSpec = beforeSteps.get(stepId!);
      if (oldAimdVer === "1.0" && stSpec && stSpec.checkable && !stSpec.required_check) {
        const [, opts] = parseAttrTokens(rawAttrs);
        if (!("check" in opts) && !("checkable" in opts)) {
          const extraAttr = rawAttrs ? `${rawAttrs.trim()} check=true`.trim() : "check=true";
          outLines.push(`${hashes!} ${title!.trim()} {#step:${stepId!} ${extraAttr}}`);
          convertedCount += 1;
          i += 1;
          continue;
        }
      }
      outLines.push(line);
      i += 1;
      continue;
    }

    const listChk = LIST_ONLY_CHECK_RE.exec(line);
    const soloChk = listChk ? null : STANDALONE_CHECK_RE.exec(line);
    const chkMatch = listChk ?? soloChk;
    if (chkMatch) {
      const indent = chkMatch[1]!;
      const parsedChk = parseCheckDirective(chkMatch[2]!);
      const chkSpec = beforeChecks.get(String(parsedChk.id)) ?? parsedChk;
      outLines.push(formatGfmCheckLine(chkSpec, indent));
      convertedCount += 1;
      i += 1;
      continue;
    }

    const codeSpans = findInlineCodeSpans(line);
    const inCode = (pos: number): boolean => codeSpans.some(([s, e]) => s <= pos && pos < e);
    LEGACY_DIRECTIVE_RE.lastIndex = 0;
    const matches: RegExpExecArray[] = [];
    let m: RegExpExecArray | null;
    while ((m = LEGACY_DIRECTIVE_RE.exec(line)) !== null) {
      if (!inCode(m.index)) matches.push(m);
    }

    if (matches.length === 0) {
      outLines.push(line);
      i += 1;
      continue;
    }

    const segments: string[] = [];
    const blockEmissions: string[] = [];
    let cursor = 0;
    for (const match of matches) {
      const beforeSeg = line.slice(cursor, match.index);
      const kind = match[1]!;
      const body = (match[2] ?? "").trim();
      convertedCount += 1;

      if (kind === "check") {
        if ((beforeSeg + segments.join("")).trim()) {
          segments.push(beforeSeg);
          const flushed = segments.join("").trimEnd();
          if (flushed) blockEmissions.push(flushed);
          segments.length = 0;
        } else {
          segments.length = 0;
        }
        const parsedChk = parseCheckDirective(body);
        const chkSpec = beforeChecks.get(String(parsedChk.id)) ?? parsedChk;
        blockEmissions.push(formatGfmCheckLine(chkSpec));
      } else if (kind === "var_table") {
        if ((segments.join("") + beforeSeg).trim()) {
          segments.push(beforeSeg);
          blockEmissions.push(segments.join("").trimEnd());
          segments.length = 0;
        } else {
          segments.length = 0;
        }
        const parsedTbl = parseVarTableDirective(body, reg);
        const tblSpec = beforeVars.get(String(parsedTbl.id)) ?? parsedTbl;
        populateTomlFieldFromIr(fieldsTbl, tblSpec);
        blockEmissions.push("", formatGfmTableBlock(tblSpec), "");
      } else if (kind === "var") {
        const parsedV = parseVarDirective(body, reg);
        let vSpec = beforeVars.get(String(parsedV.id)) ?? parsedV;
        const isPluginType = !String(vSpec.type_uri).startsWith("airalogy.core/");
        if (isPluginType) {
          const combinedBefore = (segments.join("") + beforeSeg).trim();
          segments.length = 0;
          if (combinedBefore && !/^(?:[-*+]\s+)?[^:：]{1,72}[:：]$/.test(combinedBefore)) {
            blockEmissions.push(combinedBefore);
          } else if (combinedBefore && !("label" in vSpec)) {
            const inferredLbl = combinedBefore
              .replace(/^(?:[-*+]\s+)?/, "")
              .replace(/[:：]+$/, "")
              .trim();
            if (inferredLbl) vSpec = { ...vSpec, label: inferredLbl };
          }
          populateTomlFieldFromIr(fieldsTbl, vSpec, true);
          blockEmissions.push("", formatPluginFenceBlock(vSpec), "");
        } else {
          populateTomlFieldFromIr(fieldsTbl, vSpec, false);
          segments.push(beforeSeg, `{{${String(vSpec.id)}}}`);
        }
      }
      cursor = match.index + match[0].length;
    }

    const tail = line.slice(cursor);
    if (blockEmissions.length > 0) {
      const rem = (segments.join("") + tail).trim();
      for (const blk of blockEmissions) outLines.push(blk);
      if (rem) outLines.push(rem);
    } else {
      segments.push(tail);
      outLines.push(segments.join(""));
    }
    i += 1;
  }

  if (convertedCount === 0 && oldAimdVer === "2.0") {
    return {
      aimd: aimdSource,
      toml: manifestToml,
      converted_count: 0,
      ir_digest_before: String(beforeIr.ir_digest),
      ir_digest_after: String(beforeIr.ir_digest),
      semantic_verified: true,
    };
  }

  protoTbl.aimd_version = "2.0";
  manifest.protocol = protoTbl;
  if (Object.keys(fieldsTbl).length > 0) {
    manifest.fields = fieldsTbl;
  }

  let newAimd = outLines.join("\n");
  if (aimdSource.endsWith("\n") && !newAimd.endsWith("\n")) {
    newAimd += "\n";
  }
  const newToml = serializeProtocolToml(manifest);

  const afterIr = compileProtocolSources(newAimd, newToml, {
    registry: reg,
    verifyPythonEntrypoint: options?.verifyPythonEntrypoint,
  });
  const diffs = verifyIrMigrationSemantics(beforeIr, afterIr);
  if (diffs.length > 0) {
    throw new ProtocolMigrationError(
      `Aborted AIMD 2.0 modernization due to semantic IR drift (${diffs.length} issue(s)): ${diffs[0]}`,
      diffs,
    );
  }

  return {
    aimd: newAimd,
    toml: newToml,
    converted_count: Math.max(convertedCount, oldAimdVer !== "2.0" ? 1 : 0),
    ir_digest_before: String(beforeIr.ir_digest),
    ir_digest_after: String(afterIr.ir_digest),
    semantic_verified: true,
  };
}
