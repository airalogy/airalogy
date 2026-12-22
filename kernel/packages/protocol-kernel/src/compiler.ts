/**
 * Pure static Protocol Compiler: (protocol.aimd + protocol.toml) -> protocol.ir.json.
 * 100% zero-I/O isomorphic TypeScript — produces byte-for-byte identical ir_digest
 * across Browser, Web Worker, CLI, and Server.
 */

import { parse as parseToml } from "smol-toml";
import {
  computeProtocolIrDigest,
  sha256Jcs,
  validateProtocolIr,
  type CompileDiagnostic,
} from "@airalogy/spec";
import { AimdParseError, parseAimd, parseDurationToSeconds } from "./aimdParser.js";
import { extractExprRefs, parseExpr } from "./expr.js";
import {
  fieldToJsonSchema,
  satisfiesVersionRange,
  TypeRegistry,
  validateTypeParams,
} from "./types.js";

export class ProtocolCompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolCompileError";
  }
}

export type EntrypointVerifier = (entrypoint: string) => void;

export interface CompileProtocolOptions {
  registry?: TypeRegistry | null;
  allowedBlockUris?: ReadonlySet<string> | null;
  verifyPythonEntrypoint?: EntrypointVerifier | null;
}

function lexSort(values: Iterable<string>): string[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function resolveTomlType(rawType: string, registry: TypeRegistry): [string, string, boolean | null] {
  let cleaned = rawType.trim();
  let optionalHint: boolean | null = null;
  if (cleaned.endsWith("?")) {
    optionalHint = true;
    cleaned = cleaned.slice(0, -1).trim();
  }
  if (cleaned === "table") {
    return ["airalogy.core/table", "table", optionalHint];
  }
  const [typeUri, kind] = registry.resolveUri(cleaned);
  return [typeUri, kind, optionalHint];
}

function mergeFieldOverrides(
  varsList: Array<Record<string, unknown>>,
  fieldOverrides: Record<string, unknown>,
  registry: TypeRegistry,
  documentBlocks?: Array<Record<string, unknown>>,
): void {
  const varIndex = new Map<string, Record<string, unknown>>();
  for (const v of varsList) {
    varIndex.set(String(v.id), v);
  }

  for (const [varId, rawOverride] of Object.entries(fieldOverrides)) {
    const target = varIndex.get(varId);
    if (!target) {
      throw new ProtocolCompileError(
        `[fields.${varId}] in protocol.toml references variable not declared in protocol.aimd`,
      );
    }
    const override = rawOverride as Record<string, unknown>;
    const rawType = override.type ?? override.type_uri;
    if (typeof rawType === "string" && rawType.trim()) {
      const [typeUri, kind, optHint] = resolveTomlType(rawType, registry);
      target.type_uri = typeUri;
      target.kind = kind;
      if (!("type_version" in override)) {
        const desc = registry.get(typeUri);
        target.type_version = desc?.type_version ?? 1;
      }
      if (optHint && !("required" in override)) {
        target.required = false;
        target.nullable = true;
      }
      if (kind === "table") {
        if (!("row_id_field" in target)) target.row_id_field = "_row_id";
        if (!("columns" in target)) target.columns = [];
        if (documentBlocks) {
          for (const blk of documentBlocks) {
            if (blk.kind === "var_slot" && blk.ref_id === varId) {
              blk.kind = "var_table_slot";
            }
          }
        }
      }
    }

    for (const key of [
      "title",
      "label",
      "description",
      "role",
      "stage_id",
      "required",
      "nullable",
      "default",
      "min_rows",
      "max_rows",
      "security",
    ] as const) {
      if (key in override) {
        target[key] = override[key];
      }
    }

    if ("ui" in override) {
      if (!override.ui || typeof override.ui !== "object" || Array.isArray(override.ui)) {
        throw new ProtocolCompileError(`[fields.${varId}.ui] must be a table of UI hints.`);
      }
      const mergedUi: Record<string, unknown> = {
        ...((target.ui as Record<string, unknown> | undefined) ?? {}),
      };
      for (const [uiK, uiV] of Object.entries(override.ui as Record<string, unknown>)) {
        if (uiK === "span") {
          const spanVal = Number.parseInt(String(uiV), 10);
          if (![3, 4, 6, 8, 12].includes(spanVal)) {
            throw new ProtocolCompileError(
              `[fields.${varId}.ui] span must be one of 3, 4, 6, 8, 12.`,
            );
          }
          mergedUi.span = spanVal;
        } else if (uiK === "density") {
          if (!["inline", "compact", "panel"].includes(String(uiV))) {
            throw new ProtocolCompileError(
              `[fields.${varId}.ui] density must be inline, compact, or panel.`,
            );
          }
          mergedUi.density = uiV;
        } else if (uiK === "widget") {
          if (!["auto", "pills", "select", "combobox"].includes(String(uiV))) {
            throw new ProtocolCompileError(
              `[fields.${varId}.ui] widget must be auto, pills, select, or combobox.`,
            );
          }
          mergedUi.widget = uiV;
        } else {
          throw new ProtocolCompileError(`Unknown [fields.${varId}.ui] key '${uiK}'.`);
        }
      }
      if (Object.keys(mergedUi).length > 0) {
        target.ui = mergedUi;
      }
    }

    if ("type_version" in override) {
      target.type_version = Number.parseInt(String(override.type_version), 10);
    }
    if ("params" in override && override.params && typeof override.params === "object") {
      target.params = {
        ...((target.params as Record<string, unknown> | undefined) ?? {}),
        ...(override.params as Record<string, unknown>),
      };
    }

    if ("columns" in override && target.kind === "table") {
      const cols = target.columns as Array<Record<string, unknown>>;
      const colIndex = new Map<string, Record<string, unknown>>();
      for (const c of cols) colIndex.set(String(c.id), c);

      for (const [colId, rawColOv] of Object.entries(override.columns as Record<string, unknown>)) {
        const colOv = rawColOv as Record<string, unknown>;
        const existing = colIndex.get(colId);
        if (!existing) {
          const colRawType = String(colOv.type ?? colOv.type_uri ?? "str");
          const [cUri, , cOpt] = resolveTomlType(colRawType, registry);
          const cdesc = registry.get(cUri);
          const newCol: Record<string, unknown> = {
            id: colId,
            type_uri: cUri,
            type_version: Number.parseInt(
              String(colOv.type_version ?? cdesc?.type_version ?? 1),
              10,
            ),
            required: colOv.required !== undefined ? Boolean(colOv.required) : !Boolean(cOpt),
            nullable: colOv.nullable !== undefined ? Boolean(colOv.nullable) : Boolean(cOpt),
            params: { ...((colOv.params as Record<string, unknown> | undefined) ?? {}) },
          };
          for (const ckey of ["label", "description", "default", "security"] as const) {
            if (ckey in colOv) newCol[ckey] = colOv[ckey];
          }
          cols.push(newCol);
          colIndex.set(colId, newCol);
          continue;
        }
        const colRawType = colOv.type ?? colOv.type_uri;
        if (typeof colRawType === "string" && colRawType.trim()) {
          const [cUri, , cOpt] = resolveTomlType(colRawType, registry);
          existing.type_uri = cUri;
          if (!("type_version" in colOv)) {
            const cdesc = registry.get(cUri);
            existing.type_version = cdesc?.type_version ?? 1;
          }
          if (cOpt && !("required" in colOv)) {
            existing.required = false;
            existing.nullable = true;
          }
        }
        if ("type_version" in colOv) {
          existing.type_version = Number.parseInt(String(colOv.type_version), 10);
        }
        for (const ckey of [
          "label",
          "description",
          "required",
          "nullable",
          "default",
          "security",
        ] as const) {
          if (ckey in colOv) existing[ckey] = colOv[ckey];
        }
        if ("params" in colOv && colOv.params && typeof colOv.params === "object") {
          existing.params = {
            ...((existing.params as Record<string, unknown> | undefined) ?? {}),
            ...(colOv.params as Record<string, unknown>),
          };
        }
      }
    }
  }
}

function canonicalPath(path: string, scope: string, tableId?: string): string {
  if (scope === "row" && path.startsWith("row.")) {
    return `${tableId!}[*].${path.slice(4)}`;
  }
  return path;
}

function compileAssigners(
  rawAssigners: Array<Record<string, unknown>>,
  varsList: Array<Record<string, unknown>>,
  runtimeProfiles: Record<string, unknown>,
  verifyPythonEntrypoint?: EntrypointVerifier | null,
): Record<string, unknown> {
  const varIndex = new Map<string, Record<string, unknown>>();
  for (const v of varsList) varIndex.set(String(v.id), v);

  const nodes: Array<Record<string, unknown>> = [];
  const edgeKeys = new Set<string>();
  const edgeTuples: Array<[string, string, string]> = [];
  const outputOwner = new Map<string, string>();

  for (const raw of rawAssigners) {
    const aid = String(raw.id);
    const scope = String(raw.scope ?? "record");
    const tableId = raw.table_id !== undefined ? String(raw.table_id) : undefined;
    if (scope === "row") {
      const tbl = tableId ? varIndex.get(tableId) : undefined;
      if (!tbl || tbl.kind !== "table") {
        throw new ProtocolCompileError(
          `Row assigner '${aid}' references invalid table_id '${String(tableId)}'`,
        );
      }
    }

    const triggerMode = String(raw.trigger_mode ?? "auto_readonly");
    const runtimeKind = String(raw.runtime);
    const outputs = lexSort(new Set((raw.outputs as string[] | undefined) ?? []));
    if (outputs.length === 0) {
      throw new ProtocolCompileError(`Assigner '${aid}' must declare at least one output`);
    }

    let inputs: string[];
    let runtimeObj: Record<string, unknown>;

    if (runtimeKind === "expr-v1") {
      const outputsAst: Record<string, unknown> = {};
      const inferredInputs = new Set<string>();
      if (typeof raw.expr === "string") {
        if (outputs.length !== 1) {
          throw new ProtocolCompileError(
            `Assigner '${aid}' uses single 'expr' string; use 'outputs_expr' map for multiple outputs`,
          );
        }
        const astNode = parseExpr(raw.expr);
        outputsAst[outputs[0]!] = astNode;
        for (const r of extractExprRefs(astNode)) inferredInputs.add(r);
      } else if (raw.outputs_expr && typeof raw.outputs_expr === "object") {
        const exprMap = raw.outputs_expr as Record<string, string>;
        for (const outPath of outputs) {
          if (!(outPath in exprMap)) {
            throw new ProtocolCompileError(
              `Assigner '${aid}' missing outputs_expr formula for '${outPath}'`,
            );
          }
          const astNode = parseExpr(exprMap[outPath]!);
          outputsAst[outPath] = astNode;
          for (const r of extractExprRefs(astNode)) inferredInputs.add(r);
        }
      } else {
        throw new ProtocolCompileError(
          `expr-v1 assigner '${aid}' requires 'expr' or 'outputs_expr'`,
        );
      }

      if (Array.isArray(raw.inputs)) {
        inputs = lexSort(new Set(raw.inputs as string[]));
        const inputSet = new Set(inputs);
        const missing = lexSort([...inferredInputs].filter((r) => !inputSet.has(r)));
        if (missing.length > 0) {
          throw new ProtocolCompileError(
            `Assigner '${aid}' expression references inputs not declared in inputs: ${JSON.stringify(missing)}`,
          );
        }
      } else {
        inputs = lexSort(inferredInputs);
      }

      runtimeObj = {
        kind: "expr-v1",
        deterministic: true,
        outputs_ast: outputsAst,
      };
    } else if (runtimeKind === "ts-sandbox") {
      inputs = lexSort(new Set((raw.inputs as string[] | undefined) ?? []));
      if (typeof raw.source !== "string" || !raw.source.trim()) {
        throw new ProtocolCompileError(`ts-sandbox assigner '${aid}' requires non-empty 'source'`);
      }
      runtimeObj = {
        kind: "ts-sandbox",
        source: raw.source,
        timeout_ms: Number.parseInt(String(raw.timeout_ms ?? 3000), 10),
        memory_mb: Number.parseInt(String(raw.memory_mb ?? 64), 10),
        deterministic: true,
        cancellable: raw.cancellable !== undefined ? Boolean(raw.cancellable) : true,
      };
      if (typeof raw.entrypoint === "string") {
        runtimeObj.entrypoint = raw.entrypoint;
      }
    } else if (runtimeKind === "python-worker") {
      inputs = lexSort(new Set((raw.inputs as string[] | undefined) ?? []));
      const profile = String(raw.profile ?? "default");
      if (!(profile in runtimeProfiles)) {
        throw new ProtocolCompileError(
          `Assigner '${aid}' references undeclared runtime profile '${profile}'`,
        );
      }
      const entrypoint = String(raw.entrypoint);
      if (verifyPythonEntrypoint) {
        verifyPythonEntrypoint(entrypoint);
      }
      runtimeObj = {
        kind: "python-worker",
        entrypoint,
        profile,
        timeout_ms: Number.parseInt(String(raw.timeout_ms ?? 10000), 10),
        memory_mb: Number.parseInt(String(raw.memory_mb ?? 512), 10),
        deterministic: raw.deterministic !== undefined ? Boolean(raw.deterministic) : true,
        cancellable: raw.cancellable !== undefined ? Boolean(raw.cancellable) : true,
      };
    } else if (runtimeKind === "remote-job") {
      inputs = lexSort(new Set((raw.inputs as string[] | undefined) ?? []));
      runtimeObj = {
        kind: "remote-job",
        queue: String(raw.queue),
        job_type: String(raw.job_type),
        timeout_ms: Number.parseInt(String(raw.timeout_ms ?? 300000), 10),
        deterministic: raw.deterministic !== undefined ? Boolean(raw.deterministic) : false,
        cancellable: raw.cancellable !== undefined ? Boolean(raw.cancellable) : true,
      };
      if ("params" in raw && raw.params !== undefined) {
        runtimeObj.params = raw.params;
      }
    } else {
      throw new ProtocolCompileError(`Unsupported assigner runtime '${runtimeKind}'`);
    }

    const node: Record<string, unknown> = {
      id: aid,
      scope,
      trigger_mode: triggerMode,
      inputs,
      outputs,
      runtime: runtimeObj,
    };
    if (scope === "row") node.table_id = tableId;
    if ("allow_override" in raw) node.allow_override = Boolean(raw.allow_override);
    nodes.push(node);

    for (const outPath of outputs) {
      const canonOut = canonicalPath(outPath, scope, tableId);
      const existingOwner = outputOwner.get(canonOut);
      if (existingOwner) {
        throw new ProtocolCompileError(
          `Output '${canonOut}' is produced by multiple assigners: '${existingOwner}' and '${aid}'`,
        );
      }
      outputOwner.set(canonOut, aid);
      for (const inPath of inputs) {
        const canonIn = canonicalPath(inPath, scope, tableId);
        const key = `${canonIn}\0${canonOut}\0${aid}`;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          edgeTuples.push([canonIn, canonOut, aid]);
        }
      }
    }
  }

  nodes.sort((a, b) => {
    const ka = String(a.id);
    const kb = String(b.id);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });

  edgeTuples.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0;
  });

  const sortedEdges = edgeTuples.map(([source, target, assigner_id]) => ({
    assigner_id,
    source,
    target,
  }));

  // Deterministic lexicographic Kahn topological sort
  const nodeIds = nodes.map((n) => String(n.id));
  const inDegree = new Map<string, number>();
  const adj = new Map<string, Set<string>>();
  for (const nid of nodeIds) {
    inDegree.set(nid, 0);
    adj.set(nid, new Set());
  }
  for (const edge of sortedEdges) {
    const producer = outputOwner.get(edge.source);
    const consumer = edge.assigner_id;
    if (producer) {
      if (producer === consumer) {
        throw new ProtocolCompileError(`Self-referential assigner cycle on '${producer}'`);
      }
      const nextSet = adj.get(producer)!;
      if (!nextSet.has(consumer)) {
        nextSet.add(consumer);
        inDegree.set(consumer, (inDegree.get(consumer) ?? 0) + 1);
      }
    }
  }

  const ready = lexSort(nodeIds.filter((nid) => inDegree.get(nid) === 0));
  const topoOrder: string[] = [];
  while (ready.length > 0) {
    const cur = ready.shift()!;
    topoOrder.push(cur);
    const nextNodes = lexSort(adj.get(cur) ?? []);
    for (const nxt of nextNodes) {
      const deg = (inDegree.get(nxt) ?? 0) - 1;
      inDegree.set(nxt, deg);
      if (deg === 0) {
        // Insert keeping sorted lexicographical order (identical to Python heapq)
        let idx = 0;
        while (idx < ready.length && ready[idx]! < nxt) idx += 1;
        ready.splice(idx, 0, nxt);
      }
    }
  }

  if (topoOrder.length !== nodeIds.length) {
    throw new ProtocolCompileError("Assigner dependency cycle detected; DAG must be acyclic");
  }

  return {
    nodes,
    edges: sortedEdges,
    topological_order: topoOrder,
  };
}

function formatPySingleQuotedList(items: string[]): string {
  return `[${items.map((x) => `'${x}'`).join(", ")}]`;
}

function buildExports(
  varsList: Array<Record<string, unknown>>,
  stepsList: Array<Record<string, unknown>>,
  checksList: Array<Record<string, unknown>>,
  assigners: Record<string, unknown>,
  registry: TypeRegistry,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const requiredVars: string[] = [];
  const autoReadonlyTop = new Set<string>();
  for (const node of assigners.nodes as Array<Record<string, unknown>>) {
    if (node.scope === "record" && node.trigger_mode === "auto_readonly") {
      for (const out of node.outputs as string[]) autoReadonlyTop.add(out);
    }
  }

  for (const v of varsList) {
    const subFields = [
      v,
      ...((v.columns as Array<Record<string, unknown>> | undefined) ?? []),
    ];
    for (const field of subFields) {
      const desc = registry.get(String(field.type_uri));
      if (desc) {
        try {
          validateTypeParams(desc, (field.params as Record<string, unknown> | undefined) ?? {});
        } catch (exc) {
          throw new ProtocolCompileError(
            `Field ${String(field.id)}: ${exc instanceof Error ? exc.message : String(exc)}`,
          );
        }
      }
    }
    properties[String(v.id)] = fieldToJsonSchema(v, registry);
    if (v.required && !autoReadonlyTop.has(String(v.id))) {
      requiredVars.push(String(v.id));
    }
  }

  const recordDataSchema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    required: lexSort(requiredVars),
    properties,
  };
  const jsonSchemaDigest = sha256Jcs(recordDataSchema);

  const unsupported: string[] = [];
  const columns: Array<Record<string, unknown>> = [];
  for (const v of varsList) {
    const vid = String(v.id);
    if (autoReadonlyTop.has(vid)) continue;
    const typeUri = String(v.type_uri);
    if (v.kind === "table" || !registry.isTabularSupported(typeUri)) {
      unsupported.push(vid);
    } else {
      const desc = registry.get(typeUri);
      columns.push({
        column_name: vid,
        target_path: `data.${vid}`,
        type_uri: typeUri,
        required: Boolean(v.required),
        format_hint: desc?.format_hint ?? null,
      });
    }
  }

  let tabularContract: Record<string, unknown>;
  if (unsupported.length === 0) {
    for (const st of stepsList) {
      if (st.checkable) {
        columns.push({
          column_name: `step.${String(st.id)}.checked`,
          target_path: `steps.${String(st.id)}.checked`,
          type_uri: "airalogy.core/boolean",
          required: Boolean(st.required_check),
          format_hint: "true|false",
        });
      }
    }
    for (const ck of checksList) {
      columns.push({
        column_name: `check.${String(ck.id)}.checked`,
        target_path: `checks.${String(ck.id)}.checked`,
        type_uri: "airalogy.core/boolean",
        required: Boolean(ck.required),
        format_hint: "true|false",
      });
    }
    tabularContract = {
      csv_compatible: true,
      columns,
      unsupported_fields: [],
      jsonl_required_reason: null,
    };
  } else {
    const unsupportedSorted = lexSort(unsupported);
    const previewList =
      unsupportedSorted.length <= 5
        ? formatPySingleQuotedList(unsupportedSorted)
        : `${formatPySingleQuotedList(unsupportedSorted.slice(0, 5))} (+${unsupportedSorted.length - 5} more)`;
    tabularContract = {
      csv_compatible: false,
      columns: [],
      unsupported_fields: unsupportedSorted,
      jsonl_required_reason: `Protocol contains non-tabular fields ${previewList}; use JSONL or .aira archive for lossless batch import.`,
    };
  }

  return {
    json_schema_digest: jsonSchemaDigest,
    tabular_contract: tabularContract,
  };
}

function parseProtocolInputs(aimdSource: string, manifestToml: string, reg: TypeRegistry) {
  let manifest: Record<string, unknown>;
  try {
    manifest = parseToml(manifestToml) as Record<string, unknown>;
  } catch (exc) {
    throw new ProtocolCompileError(
      `Invalid protocol.toml syntax: ${exc instanceof Error ? exc.message : String(exc)}`,
    );
  }

  const protoSection = manifest.protocol;
  if (!protoSection || typeof protoSection !== "object" || Array.isArray(protoSection)) {
    throw new ProtocolCompileError("protocol.toml must contain a [protocol] table");
  }
  const proto = protoSection as Record<string, unknown>;
  for (const reqKey of ["id", "version", "title"] as const) {
    if (!(reqKey in proto)) {
      throw new ProtocolCompileError(`protocol.toml [protocol] missing required key '${reqKey}'`);
    }
  }

  const aimdVersion = String(proto.aimd_version ?? "1.0");
  if (aimdVersion !== "1.0" && aimdVersion !== "2.0") {
    throw new ProtocolCompileError(
      `Unsupported [protocol].aimd_version '${aimdVersion}'; expected '1.0' or '2.0'`,
    );
  }

  const protocolMeta: Record<string, unknown> = {
    id: proto.id,
    version: proto.version,
    kind: proto.kind ?? "airalogy.core/experiment",
    title: proto.title,
  };
  for (const optKey of ["description", "authors", "license"] as const) {
    if (optKey in proto) {
      protocolMeta[optKey] = proto[optKey];
    }
  }

  let parsed;
  try {
    parsed = parseAimd(aimdSource, { registry: reg, aimdVersion });
  } catch (exc) {
    if (exc instanceof AimdParseError || exc instanceof Error) {
      throw new ProtocolCompileError(exc.message);
    }
    throw new ProtocolCompileError(String(exc));
  }

  const fieldOverrides = manifest.fields;
  if (fieldOverrides && typeof fieldOverrides === "object" && !Array.isArray(fieldOverrides)) {
    try {
      mergeFieldOverrides(
        parsed.vars,
        fieldOverrides as Record<string, unknown>,
        reg,
        parsed.document_blocks,
      );
    } catch (exc) {
      throw new ProtocolCompileError(exc instanceof Error ? exc.message : String(exc));
    }
  }

  if (manifest.checks !== undefined) {
    const checks = manifest.checks;
    if (!checks || typeof checks !== "object" || Array.isArray(checks)) {
      throw new ProtocolCompileError("Use [checks.<id>] with a condition and message.");
    }
    for (const [id, raw] of Object.entries(checks)) {
      const target = parsed.checks.find((c) => c.id === id);
      if (!target || !raw || typeof raw !== "object" || Array.isArray(raw) ||
          Object.keys(raw).some((key) => key !== "condition" && key !== "message") ||
          typeof raw.condition !== "string" || typeof raw.message !== "string" || !raw.message.trim()) {
        throw new ProtocolCompileError(`[checks.${id}] needs a declared check, a condition and a failure message.`);
      }
      try {
        target.guard = { condition: parseExpr(raw.condition), message: raw.message.trim() };
      } catch (err) {
        throw new ProtocolCompileError(`[checks.${id}] invalid condition: ${String(err)}`);
      }
    }
  }
  return { manifest, proto, protocolMeta, parsed, reg };
}

type ProtocolInputs = ReturnType<typeof parseProtocolInputs>;

function resolveRequirements({ manifest, parsed, reg }: ProtocolInputs, options?: CompileProtocolOptions) {
  const reqSection = (manifest.requires as Record<string, unknown> | undefined) ?? {};
  const explicitTypeRanges = {
    ...((reqSection.types as Record<string, string> | undefined) ?? {}),
  };
  const usedTypes = new Map<string, number>();
  for (const v of parsed.vars) {
    const uri = String(v.type_uri);
    const tver = Number(v.type_version ?? 1);
    usedTypes.set(uri, Math.max(usedTypes.get(uri) ?? 1, tver));
    if (v.kind === "table") {
      for (const col of (v.columns as Array<Record<string, unknown>> | undefined) ?? []) {
        const curi = String(col.type_uri);
        const ctver = Number(col.type_version ?? 1);
        usedTypes.set(curi, Math.max(usedTypes.get(curi) ?? 1, ctver));
      }
    }
  }
  const allTypeUris = lexSort(new Set([...usedTypes.keys(), ...Object.keys(explicitTypeRanges)]));
  if (reg.strict) {
    for (const uri of allTypeUris) {
      const desc = reg.get(uri);
      if (!desc) {
        throw new ProtocolCompileError(
          `Unknown or disabled plugin type '${uri}'; ensure its providing plugin is installed and enabled.`,
        );
      }
      const vRange = explicitTypeRanges[uri] ?? `^${usedTypes.get(uri) ?? desc.type_version ?? 1}`;
      if (!satisfiesVersionRange(desc.type_version ?? 1, vRange)) {
        throw new ProtocolCompileError(
          `Required type '${uri}' version range '${vRange}' is not satisfied by registered type_version=${desc.type_version ?? 1}.`,
        );
      }
    }
  }
  const requiresTypes = allTypeUris.map((uri) => {
    const desc = reg.get(uri);
    return {
      type_uri: uri,
      version_range: explicitTypeRanges[uri] ?? `^${usedTypes.get(uri) ?? desc?.type_version ?? 1}`,
    };
  });

  const explicitBlockRanges = {
    ...((reqSection.blocks as Record<string, string> | undefined) ?? {}),
  };
  const usedBlocks = new Set(parsed.extension_blocks.map((b) => String(b.block_uri)));
  const allBlockUris = lexSort(new Set([...usedBlocks, ...Object.keys(explicitBlockRanges)]));
  if (options?.allowedBlockUris) {
    for (const blockUri of allBlockUris) {
      if (!options.allowedBlockUris.has(blockUri)) {
        throw new ProtocolCompileError(
          `Unknown or disabled extension block '${blockUri}'; ensure its providing plugin is installed and enabled.`,
        );
      }
    }
  }
  const requiresBlocks = allBlockUris.map((uri) => ({
    block_uri: uri,
    version_range: explicitBlockRanges[uri] ?? "^1",
  }));

  const capabilities = lexSort(new Set((reqSection.capabilities as string[] | undefined) ?? []));
  const runtimeProfiles: Record<string, unknown> = {};
  const rawProfiles = (reqSection.runtime_profiles as Record<string, unknown> | undefined) ?? {};
  for (const profName of lexSort(Object.keys(rawProfiles))) {
    const profCfg = rawProfiles[profName] as Record<string, unknown>;
    const kind = String(profCfg.kind ?? "uv");
    if (kind === "uv") {
      const deps = lexSort((profCfg.dependencies as string[] | undefined) ?? []);
      const requiresPython = String(profCfg.requires_python ?? ">=3.13,<3.14");
      const lockSha =
        profCfg.lock_sha256 ??
        sha256Jcs({ requires_python: requiresPython, dependencies: deps });
      runtimeProfiles[profName] = {
        kind: "uv",
        requires_python: requiresPython,
        dependencies: deps,
        lock_sha256: lockSha,
        network: String(profCfg.network ?? "none"),
      };
    } else if (kind === "container") {
      runtimeProfiles[profName] = {
        kind: "container",
        image_ref: profCfg.image_ref,
        image_digest: profCfg.image_digest,
        network: String(profCfg.network ?? "none"),
      };
    } else {
      throw new ProtocolCompileError(`Unknown runtime profile kind '${kind}'`);
    }
  }

  return { reqSection, requiresTypes, requiresBlocks, capabilities, runtimeProfiles };
}

function applyStageDefaults(
  { manifest, proto, parsed, reg }: ProtocolInputs,
  assigners: ReturnType<typeof compileAssigners>,
) {
  // Merge optional [stages.<id>] TOML overrides
  const rawStagesOverride = manifest.stages;
  if (rawStagesOverride && typeof rawStagesOverride === "object" && !Array.isArray(rawStagesOverride)) {
    const stageById = new Map(parsed.stages.map((s) => [String(s.id), s]));
    for (const [sid, rawCfg] of Object.entries(rawStagesOverride as Record<string, unknown>)) {
      const cfg = rawCfg as Record<string, unknown>;
      let st = stageById.get(sid);
      if (!st) {
        st = { id: sid, ordinal: parsed.stages.length + 1, title: String(cfg.title ?? sid) };
        parsed.stages.push(st);
        stageById.set(sid, st);
      }
      if (typeof cfg.title === "string" && cfg.title.trim()) st.title = cfg.title.trim();
      if (typeof cfg.description === "string") st.description = cfg.description;
      if (cfg.after !== undefined || cfg.offset !== undefined || cfg.offset_seconds !== undefined) {
        const afterStage = typeof cfg.after === "string" && cfg.after.trim() ? cfg.after.trim() : undefined;
        const offsetSeconds =
          cfg.offset_seconds !== undefined
            ? parseDurationToSeconds(cfg.offset_seconds)
            : cfg.offset !== undefined
              ? parseDurationToSeconds(cfg.offset)
              : 0;
        const sched: Record<string, unknown> = {
          anchor: afterStage ? "stage_sealed" : "protocol_start",
          offset_seconds: offsetSeconds,
          auto_calendar_event: cfg.auto_calendar_event !== false,
        };
        if (afterStage) sched.anchor_stage_id = afterStage;
        if (cfg.window !== undefined) {
          const w = parseDurationToSeconds(cfg.window);
          sched.window_before_seconds = w;
          sched.window_after_seconds = w;
        }
        if (cfg.window_before_seconds !== undefined) {
          sched.window_before_seconds = parseDurationToSeconds(cfg.window_before_seconds);
        }
        if (cfg.window_after_seconds !== undefined) {
          sched.window_after_seconds = parseDurationToSeconds(cfg.window_after_seconds);
        }
        st.schedule = sched;
      }
    }
  }

  const hasV2Features =
    proto.ir_version === "2.0" ||
    parsed.stages.length > 0 ||
    parsed.utilities.length > 0 ||
    parsed.vars.some((v) => v.role !== undefined || v.stage_id !== undefined || v.title !== undefined);

  const irVersion: "1.0" | "2.0" = hasV2Features ? "2.0" : "1.0";

  if (irVersion === "2.0") {
    // Ensure canonical `title` and inferred `role` on every v2 var
    const verdictOuts = new Set<string>();
    const assignerInputs = new Set<string>();
    for (const node of (assigners.nodes as Array<Record<string, unknown>> | undefined) ?? []) {
      if (node.scope === "record") {
        for (const inp of (node.inputs as string[] | undefined) ?? []) assignerInputs.add(inp);
        if (node.trigger_mode === "auto_readonly") {
          for (const out of (node.outputs as string[] | undefined) ?? []) verdictOuts.add(out);
        }
      }
    }
    const defaultStageId = parsed.stages[0]?.id ? String(parsed.stages[0]!.id) : undefined;
    for (const v of parsed.vars) {
      if (!v.title && typeof v.label === "string" && v.label.trim()) {
        v.title = v.label.trim();
      }
      if (!v.label && typeof v.title === "string" && v.title.trim()) {
        v.label = v.title.trim();
      }
      if (defaultStageId && !v.stage_id) {
        v.stage_id = defaultStageId;
      }
      if (!v.role) {
        const vid = String(v.id);
        const uri = String(v.type_uri);
        const desc = reg.get(uri);
        const rootUri = desc?.root_type_uri ?? uri;
        if (verdictOuts.has(vid)) {
          v.role = "verdict";
        } else if (
          rootUri === "airalogy.core/entity-ref" ||
          rootUri === "airalogy.core/record-ref" ||
          rootUri === "airalogy.core/file-ref"
        ) {
          v.role = "lineage";
        } else if (assignerInputs.has(vid)) {
          v.role = "observation";
        } else {
          v.role = "input";
        }
      }
      if (v.kind === "table" && Array.isArray(v.columns)) {
        for (const col of v.columns as Array<Record<string, unknown>>) {
          if (!col.title && typeof col.label === "string" && col.label.trim()) {
            col.title = col.label.trim();
          }
        }
      }
    }
    if (defaultStageId) {
      for (const s of parsed.steps) {
        if (!s.stage_id) s.stage_id = defaultStageId;
      }
      for (const c of parsed.checks) {
        if (!c.stage_id) c.stage_id = defaultStageId;
      }
      for (const u of parsed.utilities) {
        if (!u.stage_id) u.stage_id = defaultStageId;
      }
    }
  }

  return irVersion;
}

function assembleProtocolIr(
  { parsed, protocolMeta, reg }: ProtocolInputs,
  { reqSection, requiresTypes, requiresBlocks, capabilities, runtimeProfiles }: ReturnType<typeof resolveRequirements>,
  assigners: ReturnType<typeof compileAssigners>,
  irVersion: "1.0" | "2.0",
) {
  const explicitUtilityRanges = {
    ...((reqSection.utilities as Record<string, string> | undefined) ?? {}),
  };
  const usedUtilities = new Map<string, number>();
  for (const u of parsed.utilities) {
    const uri = String(u.utility_uri);
    const uver = Number(u.utility_version ?? 1);
    usedUtilities.set(uri, Math.max(usedUtilities.get(uri) ?? 1, uver));
  }
  const allUtilityUris = lexSort(new Set([...usedUtilities.keys(), ...Object.keys(explicitUtilityRanges)]));
  const requiresUtilities = allUtilityUris.map((uri) => ({
    utility_uri: uri,
    version_range: explicitUtilityRanges[uri] ?? `^${usedUtilities.get(uri) ?? 1}`,
  }));

  const exportsObj = buildExports(parsed.vars, parsed.steps, parsed.checks, assigners, reg);

  const requiresObj: Record<string, unknown> = {
    engine: reqSection.engine ?? ">=2.0.0,<3.0.0",
    types: requiresTypes,
    blocks: requiresBlocks,
    capabilities,
    runtime_profiles: runtimeProfiles,
  };
  if (irVersion === "2.0" || requiresUtilities.length > 0) {
    requiresObj.utilities = requiresUtilities;
  }

  const fieldsObj: Record<string, unknown> = {
    vars: parsed.vars,
    steps: parsed.steps,
    checks: parsed.checks,
    extension_blocks: parsed.extension_blocks,
  };
  if (irVersion === "2.0" || parsed.utilities.length > 0) {
    fieldsObj.utilities = parsed.utilities;
  }

  const ir: Record<string, unknown> = {
    ir_version: irVersion,
    protocol: protocolMeta,
    ...(parsed.stages.length > 0 ? { stages: parsed.stages } : {}),
    requires: requiresObj,
    document: {
      blocks: parsed.document_blocks,
    },
    fields: fieldsObj,
    assigners,
    exports: exportsObj,
  };
  ir.ir_digest = computeProtocolIrDigest(ir);

  const issues = validateProtocolIr(ir);
  if (issues.length > 0) {
    const formatted = issues.map((i) => `[${i.code}] ${i.path}: ${i.message}`).join("; ");
    throw new ProtocolCompileError(`Compiled IR failed contract validation: ${formatted}`);
  }

  return ir;
}

export function compileProtocolSources(
  aimdSource: string,
  manifestToml: string,
  options?: CompileProtocolOptions,
): Record<string, unknown> {
  const reg = options?.registry ?? new TypeRegistry();

  const inputs = parseProtocolInputs(aimdSource, manifestToml, reg);
  const requirements = resolveRequirements(inputs, options);
  const { manifest, parsed } = inputs;
  const assigners = compileAssigners(
    (manifest.assigners as Array<Record<string, unknown>> | undefined) ?? [],
    parsed.vars,
    requirements.runtimeProfiles,
    options?.verifyPythonEntrypoint,
  );

  const irVersion = applyStageDefaults(inputs, assigners);
  return assembleProtocolIr(inputs, requirements, assigners, irVersion);
}

/**
 * Semantic & UX protocol linter returning actionable non-fatal diagnostics for authors and AI agents.
 */
export function lintProtocolIr(ir: Record<string, unknown>): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const fields = (ir.fields ?? {}) as {
    vars?: Array<Record<string, unknown>>;
    checks?: Array<Record<string, unknown>>;
    utilities?: Array<Record<string, unknown>>;
  };
  const stages = (ir.stages as Array<Record<string, unknown>> | undefined) ?? [];
  const vars = fields.vars ?? [];
  const checks = fields.checks ?? [];

  for (const v of vars) {
    const vid = String(v.id ?? "");
    const uri = String(v.type_uri ?? "");
    const title = String(v.title ?? v.label ?? "").trim();
    if (uri.startsWith("airalogy.timer/")) {
      const targetSec = Number((v.params as Record<string, unknown> | undefined)?.default_target_seconds ?? 0);
      if (targetSec >= 14_400) {
        diagnostics.push({
          severity: "warning",
          code: "long_timer_should_be_stage",
          path: `fields.vars.${vid}`,
          message: `Variable '${vid}' uses a ${Math.round(targetSec / 3600)}h countdown timer as a persistent data field.`,
          suggestion: `Model multi-hour/multi-day waiting periods as a temporal stage ({#stage:next after="prev" offset="${Math.max(1, Math.round(targetSec / 86400))}d"}) so it projects onto the Lab Calendar without blocking data entry.`,
        });
      } else {
        diagnostics.push({
          severity: "warning",
          code: "utility_misused_as_var",
          path: `fields.vars.${vid}`,
          message: `Variable '${vid}' uses benchtop tool '${uri}' inside persistent record.data.`,
          suggestion: `Replace with a non-blocking benchtop utility slot (\`\`\`utility ${uri} id="${vid}"\`\`\`) so researchers can pin it in the Benchtop Utility Pool without polluting tabular datasets.`,
        });
      }
    }
    if (uri.startsWith("airalogy.quiz/")) {
      diagnostics.push({
        severity: "warning",
        code: "utility_misused_as_var",
        path: `fields.vars.${vid}`,
        message: `Quiz '${vid}' is stored inside persistent record.data.`,
        suggestion: `Declare training quizzes as a non-blocking utility slot (\`\`\`utility airalogy.quiz/self-check\`\`\`).`,
      });
    }
    if (!title || title === vid) {
      diagnostics.push({
        severity: "hint",
        code: "missing_human_title",
        path: `fields.vars.${vid}`,
        message: `Field '${vid}' lacks a human-readable title/label.`,
        suggestion: `Set title = "..." under [fields.${vid}] in protocol.toml.`,
      });
    }
  }

  for (const c of checks) {
    const cid = String(c.id ?? "");
    const title = String(c.title ?? "").trim();
    if (!title || title === cid) {
      diagnostics.push({
        severity: "warning",
        code: "check_missing_human_title",
        path: `fields.checks.${cid}`,
        message: `Check '${cid}' has no human-readable description and will expose raw identifier '${cid}'.`,
        suggestion: `Write GFM check text before the directive, e.g. '- [ ] 确认去雄完成 {#check:${cid} required}'.`,
      });
    }
  }

  if (stages.length === 0 && vars.length > 12) {
    diagnostics.push({
      severity: "hint",
      code: "flat_large_protocol",
      path: "fields.vars",
      message: `Protocol declares ${vars.length} flat variables in a single ungrouped stage.`,
      suggestion: `Group multi-phase steps with '{#stage:phase_id}' headings and annotate [fields.<id>].role (context, lineage, input, observation, verdict) to keep Quick Log focused.`,
    });
  }

  return diagnostics;
}
