import type { RecordVerificationMap } from "../api.js";
import { isScalarOrObjectValidForCommit } from "../composables/useRecordValidation.js";
import type { FlowSegment, InlineTextSpan, NotebookNode } from "./aimdNotebook.js";
import { assignedFieldIds, canonicalProtocolId, type Entry, type Guide } from "./protocolBuilder.js";
import { humanizeFieldLabel } from "./humanize.js";

type FieldSpec = Record<string, any>;

export interface EntryPaste {
  id: string;
  text: string;
}

export interface EntryRow {
  id: string;
  label: string;
  hint: string;
  field: FieldSpec;
  kind: "text" | "integer" | "decimal" | "inline";
  segment: FlowSegment;
}

export interface EntryGroup {
  intro: InlineTextSpan[];
  rows: EntryRow[];
}

/** Canvas emits adjacent slots with their labels in TOML. Handwritten lists carry labels in the text. */
export function entryGroup(
  node: NotebookNode, fields: Map<string, FieldSpec>, readonlyIds: Set<string>,
  recentValues?: Map<string, string[]>,
): EntryGroup | null {
  if (node.kind !== "bullet_list" && node.kind !== "paragraph") return null;
  const intro: InlineTextSpan[] = [];
  const items: FlowSegment[][] = [];
  if (node.kind === "paragraph") {
    // Step instructions may share a paragraph with the first group. Keep interleaved prose intact.
    for (const seg of node.segments) {
      if (seg.kind === "inline_var") items.push([seg]);
      else if (!items.length) intro.push(...seg.spans);
      else return null;
    }
  } else {
    items.push(...node.items);
  }
  if (items.length < 2 && !recentValues?.size) return null;
  const rows: EntryRow[] = [];
  const seen = new Set<string>();
  for (const segments of items) {
    const slot = segments.at(-1);
    if (slot?.kind !== "inline_var" || seen.has(slot.refId)) return null;
    const field = fields.get(slot.refId);
    if (!field || (field.security?.redact_external && field.type_uri !== "airalogy.core/string")) return null;
    seen.add(slot.refId);
    let label: string;
    if (node.kind === "bullet_list") {
      const caption = segments[0];
      if (segments.length !== 2 || caption?.kind !== "spans" || !slot.precededByLabel ||
          caption.spans.some((span) => span.kind !== "text" && span.kind !== "bold")) return null;
      const title = caption.spans.map((span) => span.text).join("").trim();
      if (!/[:：]$/.test(title)) return null;
      label = title.slice(0, -1).trim();
    } else {
      label = humanizeFieldLabel(field.label || slot.refId);
    }
    const parts = /^(.+?)\s*[（(]([^()（）]+)[）)]$/.exec(label);
    const kind = readonlyIds.has(slot.refId) ? "inline"
      : field.type_uri === "airalogy.core/integer" ? "integer"
      : field.type_uri === "airalogy.core/decimal" ? "decimal"
      : field.type_uri === "airalogy.core/string" && !field.params?.values && !field.params?.enum ? "text"
      : "inline";
    rows.push({
      id: slot.refId, label: parts?.[1] ?? label, hint: parts?.[2] ?? "",
      field, kind, segment: { ...slot, precededByLabel: true },
    });
  }
  const inputs = rows.filter(row => row.kind !== "inline");
  const hasHistory = inputs.some(row => recentValues?.has(row.id));
  return inputs.length >= 2 || hasHistory ? { rows, intro } : null;
}

/** Only short, non-sensitive scalar fields can offer a history menu. */
function historyEligible(field: FieldSpec): boolean {
  return ["airalogy.core/string", "airalogy.core/integer", "airalogy.core/decimal"].includes(field.type_uri)
    && !field.security?.redact_external
    && (!field.security?.classification || field.security.classification === "standard")
    && !field.ui?.multiline && field.ui?.density !== "panel"
    && !field.params?.values && !field.params?.enum
    && !/(?:^|_)(?:notes?|comments?|description|report|remarks?|password|secret|token)(?:_|$)/i.test(field.id);
}

function historyEnabled(field: FieldSpec): boolean {
  const setting = field.params?.recent_values;
  return setting === undefined ? field.type_uri === "airalogy.core/string" : setting === true;
}

function entryField(entry: Entry) {
  return {
    id: entry.id, type_uri: "airalogy.core/" + entry.type, security: entry.security,
    params: { ...entry.extraParams, unit: entry.unit },
  };
}

export function entryHistorySetting(entry: Entry): boolean | null {
  const field = entryField(entry);
  return historyEligible(field) ? historyEnabled(field) : null;
}

/** For revisions the published IR proves the origin. The working guide controls eligibility and validation. */
export function recentEntryValues(
  ir: FieldSpec, records: FieldSpec[], verification: RecordVerificationMap, draft?: Guide,
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (!ir.protocol?.id || !ir.protocol.version || !ir.ir_digest) return result;
  if (draft && canonicalProtocolId(draft) !== ir.protocol.id) return result;
  const draftFields = draft && new Map(draft.steps.flatMap(step => step.entries.map(e => [e.id, e] as const)));
  const calculated = draft ? assignedFieldIds(draft) : new Set<string>();
  for (const node of ir.assigners?.nodes ?? []) {
    for (const id of node.outputs ?? []) calculated.add(id);
  }
  const fields: FieldSpec[] = [];
  for (const source of ir.fields?.vars ?? []) {
    if (calculated.has(source.id) || !historyEligible(source)) continue;
    const entry = draftFields?.get(source.id);
    if (draft && !entry) continue;
    const target = entry ? entryField(entry) : source;
    if (source.type_uri !== target.type_uri || !historyEligible(target) || !historyEnabled(target)) continue;
    if ((source.params?.unit ?? "") !== (target.params?.unit ?? "")) continue;
    fields.push(target);
  }
  for (const rec of records) {
    const ref = rec.protocol_ref;
    const checked = verification[rec.record_id];
    if (rec.lifecycle_state !== "committed" || !checked?.integrity_verified || !checked.chain_verified ||
        !ref || ref.id !== ir.protocol.id || ref.version !== ir.protocol.version || ref.ir_digest !== ir.ir_digest) continue;
    for (const field of fields) {
      const value = rec.data?.[field.id];
      if (field.type_uri === "airalogy.core/string") {
        if (typeof value !== "string" || value.length > 80 || /[\r\n]/.test(value)) continue;
      } else if (typeof value !== "number" || (field.type_uri === "airalogy.core/integer" && !Number.isSafeInteger(value))) {
        continue;
      }
      const values = result.get(field.id) ?? [];
      const text = String(value);
      if (values.length >= 8 || values.includes(text) || !isScalarOrObjectValidForCommit(field, value)) continue;
      values.push(text);
      result.set(field.id, values);
    }
  }
  return result;
}

export function isNumeric(row: EntryRow) {
  return row.kind === "integer" || row.kind === "decimal";
}

/** One row or one column only. Never skip blanks, coerce bad numbers or cross a field boundary. */
export function previewNumbers(rows: EntryRow[], raw: string) {
  const cells = raw.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  if (cells.length > 1 && cells.some((s) => s.includes("\t"))) {
    return { error: "Paste one row or one column at a time." };
  }
  const tokens = cells.length === 1 ? cells[0]!.split("\t") : cells;
  if (tokens.length > rows.length) return { error: "Too many values for these fields." };
  const changes: Array<{ row: EntryRow; value: number }> = [];
  for (const [index, token] of tokens.entries()) {
    const row = rows[index]!;
    const value = Number(token);
    const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(token.trim());
    if (!isNumeric(row) || !numeric || !isScalarOrObjectValidForCommit(row.field, value) ||
        (row.kind === "integer" && !Number.isSafeInteger(value))) {
      return { error: "Check the value for “" + row.label + "”." };
    }
    changes.push({ row, value });
  }
  return { changes };
}
