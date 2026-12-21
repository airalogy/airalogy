import type { PluginInsertOption } from "./aimdAuthoring.js";

export type Setting = string | number | boolean;

export interface PluginOption extends PluginInsertOption {
  version: number;
  schema: {
    required?: string[];
    properties?: Record<
      string,
      {
        type?: string;
        format?: string;
        default?: Setting;
        title?: string;
        enum?: Setting[];
        minimum?: number;
        maximum?: number;
      }
    >;
  };
}

export function pluginOptions(
  options: PluginInsertOption[],
  types: Record<string, Record<string, unknown>>,
  blocks: Record<string, Record<string, unknown>>,
): PluginOption[] {
  return options.map((option) => {
    const isBlock = option.kind === "block";
    const meta = (isBlock ? blocks : types)[option.uri]!;
    return {
      ...option,
      version: Number((isBlock ? meta.block_version : meta.type_version) ?? 1),
      schema: ((isBlock ? meta.payload_schema : meta.param_schema) as PluginOption["schema"]) ?? {},
    };
  });
}

export function settingLabel(key: string) {
  return key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
}

export function newPlugin(option: PluginOption): Entry {
  return {
    ...newEntry("plugin"),
    label: option.title,
    required: false,
    plugin: {
      uri: option.uri,
      kind: option.kind,
      version: option.version,
      params: Object.fromEntries(
        Object.entries(option.schema.properties ?? {}).flatMap(([k, prop]) =>
          prop.default === undefined ? [] : [[k, prop.default]],
        ),
      ),
    },
  };
}

export function pluginIssue(guide: Guide, options: PluginOption[]) {
  for (const step of guide.steps) {
    for (const { plugin } of step.entries) {
      if (!plugin) continue;
      const option = options.find((o) => o.uri === plugin.uri && o.kind === plugin.kind);
      if (!option)
        return `Enable the plugin for ${plugin.uri} in Plugin manager or remove this component from the step.`;
      for (const [k, prop] of Object.entries(option.schema.properties ?? {})) {
        const value = plugin.params[k];
        const name = prop.title || settingLabel(k);
        if (value === undefined) {
          if (option.schema.required?.includes(k)) return `${option.title} needs a value for ${name}.`;
          continue;
        }
        if (prop.type === "integer" && typeof value === "number" && !Number.isInteger(value))
          return `${name} must be a whole number.`;
        if (typeof value === "number") {
          if (prop.minimum !== undefined && value < prop.minimum) return `${name} must be at least ${prop.minimum}.`;
          if (prop.maximum !== undefined && value > prop.maximum) return `${name} must be at most ${prop.maximum}.`;
        }
      }
    }
  }
  return "";
}

export interface TableColumnEntry {
  id: string;
  label: string;
  type: string;
  required: boolean;
  nullable?: boolean;
  params?: Record<string, unknown>;
}

export type EntryType =
  | "string"
  | "textarea"
  | "integer"
  | "decimal"
  | "boolean"
  | "datetime"
  | "enum"
  | "json"
  | "table"
  | "file"
  | "entity_ref"
  | "record_ref"
  | "check"
  | "plugin";

export interface Entry {
  id: string;
  label: string;
  type: EntryType;
  plugin?: {
    defaultValue?: unknown;
    uri: string;
    kind: "type" | "block";
    version: number;
    params: Record<string, any>;
  };
  unit: string;
  required: boolean;
  span?: 4 | 6 | 12;
  options?: string[];
  extraParams?: Record<string, unknown>;
  security?: { classification: "standard" | "sensitive" | "restricted"; redact_external: boolean };
  defaultValue?: unknown;
  columns?: TableColumnEntry[];
  minRows?: number;
  maxRows?: number;
}

export interface GuideStep {
  id: string;
  requiredCheck?: boolean;
  title: string;
  instructions: string;
  entries: Entry[];
}

export interface Guide {
  id: string;
  protocolId?: string;
  version: string;
  title: string;
  summary: string;
  steps: GuideStep[];
  requiresToml?: string;
  assignerBlocks?: Array<{ outputs: string[]; tableId?: string; toml: string }>;
  extraFiles?: Record<string, string>;
}

export function newStep(): GuideStep {
  return { id: key("step"), title: "", instructions: "", entries: [] };
}

function key(prefix: string) {
  return prefix + "_" + crypto.randomUUID().slice(0, 12).replace("-", "");
}

export function newEntry(type: Entry["type"]): Entry {
  const base: Entry = { id: key("item"), label: "", type, unit: "", required: true };
  if (type === "enum") {
    base.options = ["Option 1", "Option 2"];
  } else if (type === "table") {
    base.columns = [
      { id: "sample_id", label: "Sample ID", type: "string", required: true },
      { id: "value", label: "Value", type: "decimal", required: true },
    ];
    base.minRows = 1;
  }
  return base;
}

export function newGuide(): Guide {
  return { id: key("guide"), version: "1.0.0", title: "", summary: "", steps: [newStep()] };
}

export function canonicalProtocolId(guide: Guide): string {
  return guide.protocolId?.trim() || "lab." + guide.id.replace("_", "-");
}

export function assignedFieldIds(guide: Guide): Set<string> {
  const out = new Set<string>();
  for (const blk of guide.assignerBlocks ?? []) {
    for (const o of blk.outputs) {
      out.add(o.startsWith("row.") ? o.slice(4) : o);
    }
  }
  return out;
}

export function missingContent(guide: Guide) {
  if (!guide.title.trim()) return "Give your protocol a name.";
  for (const [i, step] of guide.steps.entries()) {
    if (!step.title.trim() && !step.instructions.trim() && !step.entries.length)
      return `Add instructions or a title to step ${i + 1}.`;
    if (step.entries.some((entry) => !entry.label.trim()))
      return `Name each field and check in step ${i + 1}.`;
  }
  return "";
}

function formatTomlValue(val: unknown): string {
  if (typeof val === "string") return JSON.stringify(val).replace(/\x7f/g, "\\u007f");
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) return `[${val.map((v) => formatTomlValue(v)).join(", ")}]`;
  if (val && typeof val === "object") {
    const pairs = Object.entries(val as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${/^[a-zA-Z0-9_-]+$/.test(k) ? k : JSON.stringify(k)} = ${formatTomlValue(v)}`);
    return `{ ${pairs.join(", ")} }`;
  }
  return '""';
}

function entryTypeToTomlType(type: EntryType): string {
  switch (type) {
    case "boolean":
      return "bool";
    case "integer":
      return "integer";
    case "decimal":
      return "decimal";
    case "datetime":
      return "datetime";
    case "enum":
      return "enum";
    case "json":
      return "json";
    case "file":
      return "file";
    case "entity_ref":
      return "entity_ref";
    case "record_ref":
      return "record_ref";
    default:
      return "string";
  }
}

function colTypeToAimdHint(rawType: string): string {
  const t = rawType.trim();
  if (!t || t === "string" || t === "str" || t === "airalogy.core/string") return "";
  if (t === "airalogy.core/integer" || t === "int") return "integer";
  if (t === "airalogy.core/decimal" || t === "float") return "decimal";
  if (t === "airalogy.core/boolean" || t === "boolean") return "bool";
  if (t === "airalogy.core/datetime") return "datetime";
  if (t === "airalogy.core/enum") return "enum";
  if (t === "airalogy.core/file-ref") return "file";
  if (t === "airalogy.core/entity-ref") return "entity_ref";
  if (t === "airalogy.core/record-ref") return "record_ref";
  return t;
}

export function guideFiles(guide: Guide): Record<string, string> {
  const title = guide.title.trim() || "Untitled protocol";
  const quote = (s: string) => JSON.stringify(s).replace(/\x7f/g, "\\u007f");
  const body = ["# " + title, guide.summary.trim()];
  const protoId = canonicalProtocolId(guide);
  const manifest = [
    "[protocol]",
    `id = ${quote(protoId)}`,
    `version = "${guide.version}"`,
    'aimd_version = "2.0"',
    'kind = "airalogy.core/experiment"',
    "title = " + quote(title),
    "description = " + quote(guide.summary.trim()),
  ];

  if (guide.requiresToml?.trim()) {
    manifest.push("", guide.requiresToml.trim());
  }

  const activeFieldIds = new Set<string>();
  const activeTableCols = new Map<string, Set<string>>();

  for (const [i, step] of guide.steps.entries()) {
    body.push(`## ${step.title.trim() || "Step " + (i + 1)} {#step:${step.id}${step.requiredCheck ? " required" : ""}}`, step.instructions.trim());
    for (const entry of step.entries) {
      const label = entry.label.trim() || (entry.type === "check" ? "New check" : "New field");
      if (entry.plugin) {
        activeFieldIds.add(entry.id);
        const { uri, kind, version, params } = entry.plugin;
        const tag = kind === "block" ? `plugin ${uri} kind="block"` : uri;
        const payload =
          kind === "block"
            ? params
            : {
                label,
                required: entry.required,
                params,
                default: entry.plugin.defaultValue,
                ...(entry.span ? { ui: { span: entry.span } } : {}),
              };
        body.push(["```" + tag + ` id="${entry.id}" version="${version}"`, JSON.stringify(payload), "```"].join("\n"));
        continue;
      }
      if (entry.type === "check") {
        body.push(`- [ ] ${label} {#check:${entry.id}${entry.required ? " required" : ""}}`);
        continue;
      }
      if (entry.type === "table") {
        activeFieldIds.add(entry.id);
        const cols =
          entry.columns && entry.columns.length > 0
            ? entry.columns
            : [{ id: "col_1", label: "Column 1", type: "string", required: true }];
        activeTableCols.set(entry.id, new Set(cols.map((c) => c.id)));
        const headerCells = cols.map((c) => {
          const hint = colTypeToAimdHint(c.type);
          const optMark = !c.required || c.nullable ? "?" : "";
          const typeSuffix = hint ? `: ${hint}${optMark}` : optMark ? `: str?` : "";
          return `${(c.label || c.id).replaceAll("|", "/")} {#${c.id}${typeSuffix}}`;
        });
        const sepCells = cols.map(() => "---");
        const attrs = [`label=${quote(label)}`];
        if (entry.minRows !== undefined) attrs.push(`min_rows=${entry.minRows}`);
        if (entry.maxRows !== undefined) attrs.push(`max_rows=${entry.maxRows}`);
        body.push(
          [`| ${headerCells.join(" | ")} |`, `| ${sepCells.join(" | ")} |`, `{#table:${entry.id} ${attrs.join(" ")}}`].join(
            "\n",
          ),
        );
        for (const c of cols) {
          if (c.params && Object.keys(c.params).length > 0) {
            manifest.push("", `[fields.${entry.id}.columns.${c.id}.params]`);
            for (const [pk, pv] of Object.entries(c.params)) {
              if (pv !== undefined) manifest.push(`${pk} = ${formatTomlValue(pv)}`);
            }
          }
        }
        continue;
      }

      activeFieldIds.add(entry.id);
      body.push(`{{${entry.id}}}`);
      const tomlType = entryTypeToTomlType(entry.type);
      manifest.push(
        "",
        `[fields.${entry.id}]`,
        "label = " + quote(label),
        `type = "${tomlType}${entry.required ? "" : "?"}"`,
        "required = " + entry.required,
      );
      if (entry.defaultValue !== undefined) {
        manifest.push(`default = ${formatTomlValue(entry.defaultValue)}`);
      }
      if (entry.security) manifest.push(`security = ${formatTomlValue(entry.security)}`);

      const mergedParams: Record<string, unknown> = { ...(entry.extraParams ?? {}) };
      if (!["string", "integer", "decimal"].includes(entry.type)) delete mergedParams.recent_values;
      if ((entry.type === "decimal" || entry.type === "integer") && entry.unit.trim()) {
        mergedParams.unit = entry.unit.trim();
      }
      if (entry.type === "enum") {
        const vals = (entry.options ?? []).map((s) => s.trim()).filter(Boolean);
        mergedParams.values = vals.length > 0 ? vals : ["Option 1"];
      }
      const paramEntries = Object.entries(mergedParams).filter(([, v]) => v !== undefined);
      if (paramEntries.length > 0) {
        manifest.push(`[fields.${entry.id}.params]`);
        for (const [pk, pv] of paramEntries) {
          manifest.push(`${pk} = ${formatTomlValue(pv)}`);
        }
      }
      if (entry.type === "textarea" || entry.span) {
        manifest.push(`[fields.${entry.id}.ui]`);
        if (entry.type === "textarea") manifest.push('density = "panel"');
        if (entry.span) manifest.push(`span = ${entry.span}`);
      }
    }
  }

  for (const blk of guide.assignerBlocks ?? []) {
    const valid = blk.outputs.every((out) => {
      if (out.startsWith("row.") && blk.tableId) {
        return activeTableCols.get(blk.tableId)?.has(out.slice(4)) ?? false;
      }
      return activeFieldIds.has(out);
    });
    if (valid && blk.toml.trim()) {
      manifest.push("", blk.toml.trim());
    }
  }

  return {
    ...(guide.extraFiles ?? {}),
    "protocol.aimd": body.filter(Boolean).join("\n\n") + "\n",
    "protocol.toml": manifest.join("\n") + "\n",
  };
}

// Restore only builder output. The caller verifies the original digest before editing.
export function restoreGuide(ir: Record<string, any>): Guide {
  const { protocol, fields, document } = ir;
  const unsupported = new Error("This protocol contains content that the form editor cannot reproduce.");
  if (fields.checks?.some((c: any) => c.guard) || !/^lab\.guide-[a-f0-9]+$/.test(protocol.id) || !/^\d+\.\d+\.\d+$/.test(protocol.version))
    throw unsupported;
  const guide: Guide = {
    id: protocol.id.slice(4),
    version: protocol.version,
    title: protocol.title,
    summary: protocol.description ?? "",
    steps: [],
  };
  const steps = new Map<string, string>(fields.steps.map((s: any) => [s.id, s.title]));
  const entries = new Map<string, Entry>();
  const parseSpan = (ui: Record<string, any> | undefined): Entry["span"] =>
    ui?.span === 4 || ui?.span === 6 || ui?.span === 12 ? ui.span : undefined;
  for (const v of fields.vars) {
    const span = parseSpan(v.ui);
    if (!v.type_uri.startsWith("airalogy.core/")) {
      entries.set(v.id, {
        id: v.id,
        type: "plugin",
        label: v.label,
        required: v.required,
        unit: "",
        ...(span ? { span } : {}),
        plugin: {
          defaultValue: v.default,
          uri: v.type_uri,
          kind: "type",
          version: v.type_version,
          params: { ...v.params },
        },
      });
      continue;
    }
    const type = v.type_uri.split("/")[1].replace("-", "_");
    if (!["string", "integer", "decimal", "file_ref", "entity_ref", "record_ref"].includes(type)) throw unsupported;
    const restoredType: EntryType =
      type === "file_ref"
        ? "file"
        : type === "string" && v.ui?.density === "panel"
          ? "textarea"
          : (type as EntryType);
    const { unit = "", ...extraParams } = v.params ?? {};
    entries.set(v.id, {
      id: v.id,
      type: restoredType,
      label: v.label,
      required: v.required,
      unit,
      ...(Object.keys(extraParams).length ? { extraParams } : {}),
      ...(v.security ? { security: { ...v.security } } : {}),
      ...(v.default !== undefined ? { defaultValue: v.default } : {}),
      ...(span ? { span } : {}),
    });
  }
  for (const b of fields.extension_blocks ?? []) {
    entries.set(b.id, {
      id: b.id,
      type: "plugin",
      label: b.block_uri,
      required: false,
      unit: "",
      plugin: { uri: b.block_uri, kind: "block", version: b.block_version, params: { ...b.payload } },
    });
  }
  for (const c of fields.checks)
    entries.set(c.id, { id: c.id, type: "check", label: c.title, required: c.required, unit: "" });

  for (const block of document.blocks) {
    const current = guide.steps.at(-1);
    if (block.kind === "step_slot") {
      const title = steps.get(block.ref_id);
      if (!title) throw unsupported;
      guide.steps.push({ id: block.ref_id, title, instructions: "", entries: [] });
    } else if (block.kind === "markdown") {
      // The opening title and purpose are already available in protocol metadata.
      if (current) current.instructions = [current.instructions, block.markdown].filter(Boolean).join("\n\n");
    } else if (
      current &&
      (block.kind === "var_slot" || block.kind === "check_slot" || block.kind === "extension_block_slot")
    ) {
      const entry = entries.get(block.ref_id);
      if (!entry) throw unsupported;
      current.entries.push(entry);
    } else throw unsupported;
  }
  if (!guide.steps.length) throw unsupported;
  return guide;
}

function extractTomlRequiresAndAssigners(tomlSource: string): {
  requiresToml: string;
  assignerBlocks: Array<{ outputs: string[]; tableId?: string; toml: string }>;
} {
  if (!tomlSource.trim()) return { requiresToml: "", assignerBlocks: [] };
  const lines = tomlSource.replace(/\r\n/g, "\n").split("\n");
  const requiresChunks: string[] = [];
  const assignerChunks: string[] = [];

  let mode: "other" | "requires" | "assigner" = "other";
  let currentBuf: string[] = [];

  const flush = () => {
    const text = currentBuf.join("\n").trim();
    if (text) {
      if (mode === "requires") requiresChunks.push(text);
      else if (mode === "assigner") assignerChunks.push(text);
    }
    currentBuf = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[\[assigners\]\]\s*$/.test(trimmed)) {
      flush();
      mode = "assigner";
      currentBuf.push(line);
      continue;
    }
    const secMatch = /^\[\s*([^\[\]]+?)\s*\]\s*$/.exec(trimmed);
    if (secMatch) {
      const secName = secMatch[1]!.trim();
      if (secName === "requires" || secName.startsWith("requires.") || secName.startsWith("checks.")) {
        if (mode !== "requires") {
          flush();
          mode = "requires";
        }
        currentBuf.push(line);
      } else if (mode === "assigner" && secName.startsWith("assigners.")) {
        currentBuf.push(line);
      } else {
        flush();
        mode = "other";
      }
      continue;
    }
    if (mode === "requires" || mode === "assigner") {
      currentBuf.push(line);
    }
  }
  flush();

  const assignerBlocks = assignerChunks.map((chunk) => {
    const outMatch = /outputs\s*=\s*\[([^\]]*)\]/.exec(chunk);
    const outputs = outMatch
      ? [...outMatch[1]!.matchAll(/"([^"]+)"|'([^']+)'/g)].map((m) => (m[1] ?? m[2] ?? "").trim()).filter(Boolean)
      : [];
    const tblMatch = /^\s*table_id\s*=\s*["']([^"']+)["']/m.exec(chunk);
    return {
      outputs,
      ...(tblMatch?.[1] ? { tableId: tblMatch[1] } : {}),
      toml: chunk,
    };
  });

  return {
    requiresToml: requiresChunks.join("\n\n"),
    assignerBlocks,
  };
}

function cleanStepInstructionMarkdown(rawMd: string, nextBlockIsVar: boolean, isOpeningBlock: boolean): string {
  let lines = rawMd.replace(/\r\n/g, "\n").split("\n");
  // Drop opening H1 document title on the first block since Visual Canvas renders guide.title in the masthead
  if (isOpeningBlock && lines.length > 0 && /^#\s+/.test(lines[0]!.trim())) {
    lines = lines.slice(1);
  }
  // If this markdown chunk immediately precedes a {{field}} slot, strip the trailing `- Field Label:` caption line
  if (nextBlockIsVar) {
    while (lines.length > 0 && !lines[lines.length - 1]!.trim()) {
      lines.pop();
    }
    if (lines.length > 0) {
      const last = lines[lines.length - 1]!.trim();
      if ((last.endsWith(":") || last.endsWith("：")) && last.length <= 96 && !last.includes("{{")) {
        lines.pop();
      }
    }
  }
  return lines.join("\n").trim();
}

/**
 * Universal Protocol IR -> Visual Canvas `Guide` importer.
 * Converts ANY valid AIMD 1.0/2.0 protocol (Co-Pilot drafts, templates, or published protocols)
 * into the direct-manipulation Visual Canvas model while preserving plugin widgets, enum choices,
 * repeatable tables, `[requires]`, `[[assigners]]`, and companion worker scripts.
 */
export function importProtocolToGuide(
  ir: Record<string, any>,
  files?: Record<string, string>,
): Guide {
  const proto = (ir.protocol ?? {}) as Record<string, any>;
  const fields = (ir.fields ?? {}) as Record<string, any>;
  const docBlocks = ((ir.document?.blocks ?? []) as Array<Record<string, any>>);

  const rawProtoId = String(proto.id ?? "").trim();
  const isNativeGuideId = /^lab\.guide-[a-f0-9]+$/.test(rawProtoId);
  const guideId = isNativeGuideId
    ? rawProtoId.slice(4)
    : rawProtoId
      ? rawProtoId.replace(/[^a-zA-Z0-9_-]/g, "_")
      : key("guide");

  const title = String(proto.title ?? "").trim();
  const summary = String(proto.description ?? "").trim();
  const version = /^\d+\.\d+\.\d+/.test(String(proto.version ?? "")) ? String(proto.version) : "1.0.0";

  const { requiresToml, assignerBlocks } = extractTomlRequiresAndAssigners(files?.["protocol.toml"] ?? "");
  const sections = new Set(requiresToml.split("\n").map((line) => line.trim()));
  for (const check of fields.checks ?? []) {
    if (check.guard && !sections.has("[checks." + check.id + "]")) {
      throw new Error("The original TOML is needed to preserve sign-off conditions.");
    }
  }
  const extraFiles: Record<string, string> = {};
  if (files) {
    for (const [k, v] of Object.entries(files)) {
      if (k !== "protocol.aimd" && k !== "protocol.toml") {
        extraFiles[k] = v;
      }
    }
  }

  const guide: Guide = {
    id: guideId,
    ...(isNativeGuideId || !rawProtoId || rawProtoId === "draft.preview" ? {} : { protocolId: rawProtoId }),
    version,
    title,
    summary,
    steps: [],
    ...(requiresToml ? { requiresToml } : {}),
    ...(assignerBlocks.length > 0 ? { assignerBlocks } : {}),
    ...(Object.keys(extraFiles).length > 0 ? { extraFiles } : {}),
  };

  const stepTitleMap = new Map<string, string>(
    ((fields.steps ?? []) as Array<Record<string, any>>).map((s) => [String(s.id), String(s.title ?? s.id)]),
  );

  const parseSpan = (ui: Record<string, any> | undefined): Entry["span"] =>
    ui?.span === 4 || ui?.span === 6 || ui?.span === 12 ? ui.span : undefined;

  const entries = new Map<string, Entry>();
  for (const v of (fields.vars ?? []) as Array<Record<string, any>>) {
    const vid = String(v.id);
    const span = parseSpan(v.ui);
    const label = String(v.label ?? vid).trim() || vid;
    const required = v.required !== false;
    const rawParams = (v.params && typeof v.params === "object" ? { ...v.params } : {}) as Record<string, any>;

    if (v.kind === "table" || v.type_uri === "airalogy.core/table") {
      const cols: TableColumnEntry[] = ((v.columns ?? []) as Array<Record<string, any>>).map((c) => ({
        id: String(c.id),
        label: String(c.label ?? c.id),
        type: String(c.type_uri ?? "string"),
        required: c.required !== false,
        ...(c.nullable ? { nullable: true } : {}),
        ...(c.params && Object.keys(c.params).length > 0 ? { params: { ...c.params } } : {}),
      }));
      entries.set(vid, {
        id: vid,
        type: "table",
        label,
        required,
        unit: "",
        columns: cols,
        ...(v.min_rows !== undefined ? { minRows: Number(v.min_rows) } : {}),
        ...(v.max_rows !== undefined ? { maxRows: Number(v.max_rows) } : {}),
      });
      continue;
    }

    const typeUri = String(v.type_uri ?? "airalogy.core/string");
    if (!typeUri.startsWith("airalogy.core/")) {
      entries.set(vid, {
        id: vid,
        type: "plugin",
        label,
        required,
        unit: "",
        ...(span ? { span } : {}),
        plugin: {
          defaultValue: v.default,
          uri: typeUri,
          kind: "type",
          version: Number(v.type_version ?? 1),
          params: rawParams,
        },
      });
      continue;
    }

    const coreSub = typeUri.slice("airalogy.core/".length);
    const unit = typeof rawParams.unit === "string" ? rawParams.unit : "";
    const options =
      coreSub === "enum" && Array.isArray(rawParams.values) ? rawParams.values.map((x: unknown) => String(x)) : undefined;
    const extraParams = { ...rawParams };
    delete extraParams.unit;
    delete extraParams.values;

    const mappedType: EntryType =
      coreSub === "integer"
        ? "integer"
        : coreSub === "decimal"
          ? "decimal"
          : coreSub === "boolean"
            ? "boolean"
            : coreSub === "datetime"
              ? "datetime"
              : coreSub === "enum"
                ? "enum"
                : coreSub === "file-ref"
                  ? "file"
                  : coreSub === "entity-ref"
                    ? "entity_ref"
                    : coreSub === "record-ref"
                      ? "record_ref"
                      : coreSub === "json-object"
                        ? "json"
                        : v.ui?.density === "panel"
                          ? "textarea"
                          : "string";

    entries.set(vid, {
      id: vid,
      type: mappedType,
      label,
      required,
      unit,
      ...(span ? { span } : {}),
      ...(options ? { options } : {}),
      ...(Object.keys(extraParams).length > 0 ? { extraParams } : {}),
      ...(v.security ? { security: { ...v.security } } : {}),
      ...(v.default !== undefined ? { defaultValue: v.default } : {}),
    });
  }

  for (const b of (fields.extension_blocks ?? []) as Array<Record<string, any>>) {
    const bid = String(b.id);
    entries.set(bid, {
      id: bid,
      type: "plugin",
      label: String(b.block_uri ?? bid),
      required: false,
      unit: "",
      plugin: {
        uri: String(b.block_uri),
        kind: "block",
        version: Number(b.block_version ?? 1),
        params: { ...(b.payload ?? {}) },
      },
    });
  }

  for (const c of (fields.checks ?? []) as Array<Record<string, any>>) {
    const cid = String(c.id);
    entries.set(cid, {
      id: cid,
      type: "check",
      label: String(c.title ?? cid),
      required: Boolean(c.required),
      unit: "",
    });
  }

  const placedIds = new Set<string>();
  const ensureStep = (): GuideStep => {
    let cur = guide.steps.at(-1);
    if (!cur) {
      cur = { id: "overview_setup", title: "Overview & Setup", instructions: "", entries: [] };
      guide.steps.push(cur);
    }
    return cur;
  };

  let pendingIntroProse = "";
  const hasExplicitSteps = docBlocks.some((b) => b.kind === "step_slot");

  for (let idx = 0; idx < docBlocks.length; idx += 1) {
    const blk = docBlocks[idx]!;
    const nextKind = docBlocks[idx + 1]?.kind;
    if (blk.kind === "layout_open" || blk.kind === "layout_close") {
      continue;
    }
    if (blk.kind === "step_slot") {
      const sid = String(blk.ref_id);
      const rawTitle = stepTitleMap.get(sid) ?? sid;
      // Strip leading `1. ` or `Step 1: ` numbering since Visual Canvas shows `STEP 01` pill automatically
      const cleanTitle = rawTitle.replace(/^\d+\.\s+/, "").trim() || rawTitle;
      const initialInstructions = pendingIntroProse;
      pendingIntroProse = "";
      const step = (fields.steps ?? []).find((s: Record<string, unknown>) => s.id === sid);
      guide.steps.push({ id: sid, title: cleanTitle, instructions: initialInstructions, entries: [],
        ...(step?.required_check ? { requiredCheck: true } : {}) });
      continue;
    }
    if (blk.kind === "markdown") {
      const nextIsVar = nextKind === "var_slot" || nextKind === "var_table_slot";
      const cleaned = cleanStepInstructionMarkdown(String(blk.markdown ?? ""), nextIsVar, idx === 0);
      if (!cleaned) continue;
      if (guide.steps.length === 0 && !nextIsVar) {
        if (!guide.summary && idx <= 1 && !cleaned.startsWith("#")) {
          guide.summary = cleaned;
          continue;
        }
        if (hasExplicitSteps) {
          pendingIntroProse = [pendingIntroProse, cleaned].filter(Boolean).join("\n\n");
          continue;
        }
      }
      const cur = ensureStep();
      cur.instructions = [cur.instructions, cleaned].filter(Boolean).join("\n\n");
      continue;
    }
    if (
      blk.kind === "var_slot" ||
      blk.kind === "var_table_slot" ||
      blk.kind === "check_slot" ||
      blk.kind === "extension_block_slot"
    ) {
      const refId = String(blk.ref_id);
      if (placedIds.has(refId)) continue;
      const entry = entries.get(refId);
      if (!entry) continue;
      placedIds.add(refId);
      ensureStep().entries.push(entry);
    }
  }

  // Append any unplaced entries so zero fields are ever dropped
  for (const [eid, entry] of entries) {
    if (!placedIds.has(eid)) {
      ensureStep().entries.push(entry);
    }
  }

  if (guide.steps.length === 0) {
    guide.steps.push(newStep());
  }
  return guide;
}

export function restoreOrImportGuide(
  ir: Record<string, any>,
  files?: Record<string, string>,
): Guide {
  if (!files && /^lab\.guide-[a-f0-9]+$/.test(String(ir?.protocol?.id ?? ""))) {
    try {
      return restoreGuide(ir);
    } catch {
      // Fall through to universal AIMD 2.0 importer
    }
  }
  return importProtocolToGuide(ir, files);
}
