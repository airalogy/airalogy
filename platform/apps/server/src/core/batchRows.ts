import { OperationError } from "@airalogy/plugin-sdk";
import type { TypeRegistry } from "@airalogy/protocol-kernel";
import type { ProtocolVersionRow } from "./protocolOps.js";

type Row = Record<string, unknown>;
type ParsedRow = { rowIndex: number; entry: Row } | { rowIndex: number; error: OperationError };

function invalid(reason: string) {
  return new OperationError("record_validation_failed", reason, { statusCode: 422 });
}

/** RFC 4180 compliant CSV parser returning array of header-keyed row objects. */
function parseCsvRows(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
      } else {
        field += ch;
      }
      i += 1;
    } else {
      if (ch === '"') {
        inQuotes = true;
        i += 1;
      } else if (ch === ",") {
        row.push(field);
        field = "";
        i += 1;
      } else if (ch === "\r") {
        row.push(field);
        field = "";
        rows.push(row);
        row = [];
        i += text[i + 1] === "\n" ? 2 : 1;
      } else if (ch === "\n") {
        row.push(field);
        field = "";
        rows.push(row);
        row = [];
        i += 1;
      } else {
        field += ch;
        i += 1;
      }
    }
  }
  if (inQuotes) throw invalid("Unclosed quoted CSV field.");
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const nonEmpty = rows.filter((r) => !(r.length === 1 && r[0] === ""));
  if (nonEmpty.length < 2) return [];
  const headers = nonEmpty[0]!.map((h) => h.trim());
  if (new Set(headers.filter(Boolean)).size !== headers.filter(Boolean).length) throw invalid("Duplicate CSV column name.");
  const out: Array<Record<string, string>> = [];
  for (let rIdx = 1; rIdx < nonEmpty.length; rIdx += 1) {
    const vals = nonEmpty[rIdx]!;
    if (vals.length > headers.length) throw invalid("Extra CSV cells in row " + rIdx + ".");
    const obj: Record<string, string> = Object.create(null);
    for (let c = 0; c < headers.length; c += 1) {
      const h = headers[c]!;
      if (h) obj[h] = vals[c] ?? "";
    }
    out.push(obj);
  }
  return out;
}

function coerceCsvValue(raw: string, typeUri: string, registry: TypeRegistry): unknown {
  try {
    return registry.decodeTabular(raw, typeUri);
  } catch (err) {
    throw new OperationError(
      "record_validation_failed",
      `Invalid CSV cell for '${typeUri}': ${err instanceof Error ? err.message : String(err)}`,
      { statusCode: 422 },
    );
  }
}

function parseJsonRow(stripped: string, idx: number, protoRow: ProtocolVersionRow) {
  let item: unknown;
  try {
    item = JSON.parse(stripped);
  } catch (err) {
    throw new OperationError(
      "record_validation_failed",
      `Invalid JSONL at line ${idx + 1}: ${err instanceof Error ? err.message : String(err)}`,
      { statusCode: 422 },
    );
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new OperationError(
      "record_validation_failed",
      `JSONL line ${idx + 1} must be a JSON object.`,
      { statusCode: 422 },
    );
  }
  const recItem = item as Record<string, unknown>;
  const pref = recItem.protocol_ref as Record<string, unknown> | undefined;
  if (pref && typeof pref === "object") {
    if (
      (pref.id && pref.id !== protoRow.protocol_id) ||
      (pref.version && pref.version !== protoRow.version) ||
      (pref.ir_digest && pref.ir_digest !== protoRow.ir_digest)
    ) {
      throw new OperationError(
        "protocol_context_mismatch",
        `JSONL line ${idx + 1} protocol_ref does not match target ${protoRow.protocol_id}@${protoRow.version}.`,
        { statusCode: 409 },
      );
    }
  }
  return recItem;
}

function bindCsv(ir: Row, activeTypes: TypeRegistry, payloadText: string) {
  const assignerNodes = ((ir.assigners as Record<string, unknown>)?.nodes ?? []) as Array<
    Record<string, unknown>
  >;
  const autoInitialTop = new Set<string>();
  for (const n of assignerNodes) {
    if (n.scope === "record" && n.trigger_mode === "auto_initial") {
      for (const out of (n.outputs as string[]) ?? []) autoInitialTop.add(out);
    }
  }

  const tab = (ir.exports as Record<string, unknown>).tabular_contract as Record<string, unknown>;
  if (!tab.csv_compatible) {
    throw new OperationError(
      "tabular_codec_unsupported",
      String(
        tab.jsonl_required_reason ||
          "Protocol contains non-tabular fields; use format='jsonl'.",
      ),
      {
        statusCode: 422,
        details: {
          unsupported_fields: tab.unsupported_fields,
          recommended_format: "jsonl",
        },
      },
    );
  }
  const cols = (tab.columns ?? []) as Array<Record<string, unknown>>;
  const colMap = new Map(cols.map((c) => [String(c.column_name), c]));
  const parsedRows = parseCsvRows(payloadText);
  const bind = (rowObj: Record<string, string>) => {
    const data: Record<string, unknown> = {};
    const steps: Record<string, unknown> = {};
    const checks: Record<string, unknown> = {};
    const provenance: Record<string, unknown> = {};
    let performedAtCsv: string | null = null;
    for (const [colName, rawVal] of Object.entries(rowObj)) {
      if (colName === "performed_at") {
        const trimmed = String(rawVal ?? "").trim();
        if (trimmed) performedAtCsv = trimmed;
        continue;
      }
      const spec = colMap.get(colName);
      if (!spec) continue;
      const coerced = coerceCsvValue(rawVal ?? "", String(spec.type_uri), activeTypes);
      const targetPath = String(spec.target_path);
      if (targetPath.startsWith("data.")) {
        if (coerced !== null && coerced !== undefined) {
          const fid = targetPath.slice(5);
          data[fid] = coerced;
          if (autoInitialTop.has(fid)) {
            provenance[fid] = { source: "user_override" };
          }
        }
      } else if (targetPath.startsWith("steps.") && targetPath.endsWith(".checked")) {
        const sid = targetPath.slice(6, -8);
        steps[sid] = { checked: coerced };
      } else if (targetPath.startsWith("checks.") && targetPath.endsWith(".checked")) {
        const cid = targetPath.slice(7, -8);
        checks[cid] = { checked: coerced };
      }
    }
    return {
      data,
      steps,
      checks,
      provenance,
      ...(performedAtCsv ? { performed_at: performedAtCsv } : {}),
    };
  };
  return { parsedRows, bind };
}

/** Bind and diagnose before any assigners or artifact staging run. Preview
 * keeps row errors, while preparation must reject the whole batch. */
export function parseBatchRows(
  fmt: string, payloadText: string, ir: Row, protoRow: ProtocolVersionRow, activeTypes: TypeRegistry,
): ParsedRow[] {
  if (!payloadText.trim()) throw invalid("Batch payload is empty.");
  const rows: ParsedRow[] = [];
  const collect = (parse: () => Row) => {
    const rowIndex = rows.length + 1;
    try {
      rows.push({ rowIndex, entry: parse() });
    } catch (error) {
      if (!(error instanceof OperationError)) throw error;
      rows.push({ rowIndex, error });
    }
  };
  if (fmt === "csv") {
    const { parsedRows, bind } = bindCsv(ir, activeTypes, payloadText);
    for (const row of parsedRows) collect(() => bind(row));
  } else {
    payloadText.split(/\r?\n/).forEach((line, idx) => {
      if (line.trim()) collect(() => parseJsonRow(line.trim(), idx, protoRow));
    });
  }
  if (rows.length === 0) throw invalid("Batch payload contained zero records.");
  return rows;
}
