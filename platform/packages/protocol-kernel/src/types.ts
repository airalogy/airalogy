/**
 * Core primitive & parameterized type registry for Airalogy Protocol Kernel.
 * 100% pure zero-I/O TypeScript (runs identically in Browser, Web Worker, Bun, and Node).
 */

import {
  Ajv2020 as Ajv2020Class,
  type Options as AjvOptions,
  type ValidateFunction,
} from "ajv/dist/2020.js";
import addFormatsPlugin, { type FormatsPlugin } from "ajv-formats";
import { SHA256_DIGEST_RE } from "@airalogy/spec";

type Ajv2020Ctor = new (opts?: AjvOptions) => Ajv2020Class;
const Ajv2020: Ajv2020Ctor =
  (Ajv2020Class as unknown as { default?: Ajv2020Ctor }).default ?? Ajv2020Class;
const addFormats: FormatsPlugin =
  (addFormatsPlugin as unknown as { default?: FormatsPlugin }).default ??
  (addFormatsPlugin as unknown as FormatsPlugin);

export const TYPE_URI_RE = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+\/[a-z][a-z0-9-]*$/;
export const ARTIFACT_ID_RE = /^art_[0-9a-hjkmnp-tv-z]{26}$/;
export const RECORD_ID_RE = /^rec_[0-9a-hjkmnp-tv-z]{26}$/;

const TABULAR_FILEREF_RE =
  /^artifact:(art_[0-9a-hjkmnp-tv-z]{26})@(sha256:[0-9a-f]{64})(?:;([a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+))?$/;
const TABULAR_ENTITYREF_RE = /^entity:([^:\s]+):([^\s]+)$/;
const TABULAR_RECORDREF_RE = /^record:(rec_[0-9a-hjkmnp-tv-z]{26})(?:@v([1-9][0-9]*))?$/;

export type TypeValidatorFn = (
  value: unknown,
  params: Record<string, unknown>,
  path: string,
) => string[];
export type TabularEncodeFn = (value: unknown) => string;
export type TabularDecodeFn = (raw: string) => unknown;

export type FieldKind = "scalar" | "object" | "table";

export interface CoreTypeDescriptor {
  readonly type_uri: string;
  readonly kind: FieldKind;
  readonly tabular_supported: boolean;
  readonly format_hint?: string | null;
  readonly validator?: TypeValidatorFn | null;
  readonly tabular_encode?: TabularEncodeFn | null;
  readonly tabular_decode?: TabularDecodeFn | null;
  readonly type_version?: number;
  readonly wire_schema?: Record<string, unknown> | null;
  readonly param_schema?: Record<string, unknown> | null;
  readonly param_rules?: ReadonlyArray<Record<string, unknown>>;
  readonly validate_params?: ((params: Record<string, unknown>) => void) | null;
  readonly base_type_uri?: string | null;
  readonly root_type_uri?: string | null;
  readonly preset_params?: Record<string, unknown> | null;
}

export interface ExportedTypeContract {
  type_uri: string;
  type_version: number;
  kind: FieldKind;
  tabular_supported: boolean;
  format_hint: string | null;
  wire_schema?: Record<string, unknown>;
  param_schema?: Record<string, unknown>;
  param_rules?: Array<Record<string, unknown>>;
  base_type_uri?: string;
  root_type_uri?: string;
  preset_params?: Record<string, unknown>;
}

function deepClone<T>(val: T): T {
  return structuredClone(val);
}

function compileJsonSchema(schema: Record<string, unknown>): ValidateFunction {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  return ajv.compile(schema);
}

function encodeFileRefCell(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected file-ref object");
  }
  const obj = value as Record<string, unknown>;
  const aid = String(obj.artifact_id);
  const sha = String(obj.sha256);
  const mt = obj.media_type;
  return mt ? `artifact:${aid}@${sha};${String(mt)}` : `artifact:${aid}@${sha}`;
}

function decodeFileRefCell(raw: string): Record<string, unknown> {
  const m = TABULAR_FILEREF_RE.exec(raw.trim());
  if (!m) {
    throw new Error(
      `Invalid tabular file-ref '${raw}'; expected 'artifact:<id>@sha256:<hex>[;<media_type>]'`,
    );
  }
  return {
    type_uri: "airalogy.core/file-ref",
    artifact_id: m[1]!,
    sha256: m[2]!,
    media_type: m[3] || "application/octet-stream",
  };
}

function encodeEntityRefCell(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected entity-ref object");
  }
  const obj = value as Record<string, unknown>;
  return `entity:${String(obj.entity_type)}:${String(obj.entity_id)}`;
}

function decodeEntityRefCell(raw: string): Record<string, unknown> {
  const m = TABULAR_ENTITYREF_RE.exec(raw.trim());
  if (!m) {
    throw new Error(`Invalid tabular entity-ref '${raw}'; expected 'entity:<type>:<id>'`);
  }
  return {
    type_uri: "airalogy.core/entity-ref",
    entity_type: m[1]!,
    entity_id: m[2]!,
  };
}

function encodeRecordRefCell(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected record-ref object");
  }
  const obj = value as Record<string, unknown>;
  const rev = obj.revision;
  return rev !== undefined && rev !== null
    ? `record:${String(obj.record_id)}@v${String(rev)}`
    : `record:${String(obj.record_id)}`;
}

function decodeRecordRefCell(raw: string): Record<string, unknown> {
  const m = TABULAR_RECORDREF_RE.exec(raw.trim());
  if (!m) {
    throw new Error(`Invalid tabular record-ref '${raw}'; expected 'record:<rec_id>[@v<rev>]'`);
  }
  const out: Record<string, unknown> = {
    type_uri: "airalogy.core/record-ref",
    record_id: m[1]!,
  };
  if (m[2] !== undefined) {
    out.revision = Number.parseInt(m[2], 10);
  }
  return out;
}

function decodeBoolCell(raw: string): boolean {
  const low = raw.trim().toLowerCase();
  if (low === "true" || low === "1" || low === "yes") return true;
  if (low === "false" || low === "0" || low === "no") return false;
  throw new Error(`Invalid boolean literal '${raw}'`);
}

function decodeIntCell(raw: string): number {
  const trimmed = raw.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) {
    throw new Error(`Invalid integer literal '${raw}'`);
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(num)) {
    throw new Error(`Integer out of safe range '${raw}'`);
  }
  return num;
}

function decodeDecimalCell(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Empty decimal literal");
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid decimal literal '${raw}'`);
  }
  return Object.is(num, -0) ? 0 : num;
}

const SEMVER_TUPLE_RE = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/;
const RANGE_OP_RE = /^(\^|~|>=|<=|==|=|>|<)?\s*(.+)$/;

function parseVersionTuple(raw: number | string): [number, number, number, number] | null {
  if (typeof raw === "number") {
    if (!Number.isInteger(raw)) return null;
    return [raw, 0, 0, 1];
  }
  const text = String(raw).trim();
  const m = SEMVER_TUPLE_RE.exec(text);
  if (!m) return null;
  const major = Number.parseInt(m[1]!, 10);
  const minor = m[2] !== undefined ? Number.parseInt(m[2], 10) : 0;
  const patch = m[3] !== undefined ? Number.parseInt(m[3], 10) : 0;
  const precision = m[2] === undefined ? 1 : m[3] === undefined ? 2 : 3;
  return [major, minor, patch, precision];
}

function compareTuples(a: [number, number, number], b: [number, number, number]): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
  if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1;
  return 0;
}

export function satisfiesVersionRange(version: number | string, versionRange: string): boolean {
  const verParsed = parseVersionTuple(version);
  if (!verParsed) return false;
  const ver: [number, number, number] = [verParsed[0], verParsed[1], verParsed[2]];
  const rawRange = versionRange.trim();
  if (!rawRange || rawRange === "*") return true;
  const clauses = rawRange
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  if (clauses.length === 0) return false;

  for (const clause of clauses) {
    if (clause === "*") continue;
    const m = RANGE_OP_RE.exec(clause);
    if (!m) return false;
    const op = m[1] || "==";
    const targetParsed = parseVersionTuple(m[2]!);
    if (!targetParsed) return false;
    const [tMaj, tMin, tPat, precision] = targetParsed;
    const target: [number, number, number] = [tMaj, tMin, tPat];

    if (op === "^") {
      if (compareTuples(ver, target) < 0) return false;
      let upper: [number, number, number];
      if (tMaj > 0 || precision === 1) {
        upper = [tMaj + 1, 0, 0];
      } else if (tMin > 0 || precision === 2) {
        upper = [0, tMin + 1, 0];
      } else {
        upper = [0, 0, tPat + 1];
      }
      if (compareTuples(ver, upper) >= 0) return false;
    } else if (op === "~") {
      if (compareTuples(ver, target) < 0) return false;
      const upper: [number, number, number] = precision === 1 ? [tMaj + 1, 0, 0] : [tMaj, tMin + 1, 0];
      if (compareTuples(ver, upper) >= 0) return false;
    } else if (op === "==" || op === "=") {
      if (precision === 1 && ver[0] !== tMaj) return false;
      if (precision === 2 && (ver[0] !== tMaj || ver[1] !== tMin)) return false;
      if (precision === 3 && compareTuples(ver, target) !== 0) return false;
    } else if (op === ">=") {
      if (compareTuples(ver, target) < 0) return false;
    } else if (op === "<=") {
      if (compareTuples(ver, target) > 0) return false;
    } else if (op === ">") {
      if (compareTuples(ver, target) <= 0) return false;
    } else if (op === "<") {
      if (compareTuples(ver, target) >= 0) return false;
    } else {
      return false;
    }
  }
  return true;
}

function splitRuleTokens(raw: unknown, pattern: string): string[] {
  if (typeof raw !== "string" || !raw) return [];
  const re = new RegExp(pattern);
  return raw
    .split(re)
    .map((tok) => tok.trim())
    .filter(Boolean);
}

export function validateTypeParams(
  descriptor: CoreTypeDescriptor,
  params: Record<string, unknown>,
): void {
  if (descriptor.param_schema) {
    const validate = compileJsonSchema(descriptor.param_schema);
    if (!validate(params) && validate.errors && validate.errors.length > 0) {
      const sorted = [...validate.errors].sort((a, b) =>
        `${a.instancePath}:${a.message}`.localeCompare(`${b.instancePath}:${b.message}`),
      );
      throw new Error(sorted[0]!.message ?? "Invalid type parameters");
    }
  }

  if (descriptor.param_rules && descriptor.param_rules.length > 0) {
    const effective: Record<string, unknown> = {
      ...(descriptor.preset_params ?? {}),
      ...params,
    };
    const props = (descriptor.param_schema as Record<string, unknown> | undefined)?.properties;
    if (props && typeof props === "object") {
      for (const [key, propSchema] of Object.entries(props as Record<string, unknown>)) {
        if (
          !(key in effective) &&
          propSchema &&
          typeof propSchema === "object" &&
          "default" in propSchema
        ) {
          effective[key] = (propSchema as Record<string, unknown>).default;
        }
      }
    }

    for (const rule of descriptor.param_rules) {
      const when = rule.when;
      if (when && typeof when === "object") {
        let skipped = false;
        for (const [k, allowed] of Object.entries(when as Record<string, unknown>)) {
          if (Array.isArray(allowed) && !allowed.includes(effective[k])) {
            skipped = true;
            break;
          }
        }
        if (skipped) continue;
      }
      const kind = rule.rule;
      const sep = String(rule.separator_pattern ?? "[\\n|]");
      const msg = String(rule.message ?? "Invalid type parameters.");

      if (kind === "delimited_tokens") {
        const tokens = splitRuleTokens(effective[String(rule.field)] ?? "", sep);
        if (rule.skip_if_empty && tokens.length === 0) continue;
        if (rule.min_items !== undefined && tokens.length < Number(rule.min_items)) {
          throw new Error(msg);
        }
        if (rule.max_items !== undefined && tokens.length > Number(rule.max_items)) {
          throw new Error(msg);
        }
        if (rule.unique && new Set(tokens).size !== tokens.length) {
          throw new Error(msg);
        }
        if (
          Array.isArray(rule.allowed_lower) &&
          tokens.some((t) => !(rule.allowed_lower as string[]).includes(t.toLowerCase()))
        ) {
          throw new Error(msg);
        }
      } else if (kind === "delimited_subset") {
        const items = splitRuleTokens(effective[String(rule.field)] ?? "", sep);
        if (items.length === 0) continue;
        const choices = new Set(splitRuleTokens(effective[String(rule.of_field)] ?? "", sep));
        if (rule.min_items !== undefined && items.length < Number(rule.min_items)) {
          throw new Error(msg);
        }
        if (rule.max_items !== undefined && items.length > Number(rule.max_items)) {
          throw new Error(msg);
        }
        if (rule.unique && new Set(items).size !== items.length) {
          throw new Error(msg);
        }
        if (items.some((item) => !choices.has(item))) {
          throw new Error(msg);
        }
      } else if (kind === "numeric_order") {
        const loKey = String(rule.min_field);
        const hiKey = String(rule.max_field);
        if (loKey in effective && hiKey in effective) {
          if (Number(effective[loKey]) > Number(effective[hiKey])) {
            throw new Error(msg);
          }
        }
      }
    }
  }

  if (descriptor.validate_params) {
    descriptor.validate_params(params);
  }
}

export function makeJsonSchemaValueValidator(wireSchema: Record<string, unknown>): TypeValidatorFn {
  const compiled = compileJsonSchema(wireSchema);
  return (value: unknown, _params: Record<string, unknown>, path: string): string[] => {
    if (compiled(value)) return [];
    const errors = [...(compiled.errors ?? [])].sort((a, b) =>
      `${a.instancePath}:${a.message}`.localeCompare(`${b.instancePath}:${b.message}`),
    );
    return errors.map((e) => `${path}: ${e.message ?? "Schema validation failed"}`);
  };
}

export const CORE_TYPE_SHORTHANDS: Record<string, string> = {
  str: "airalogy.core/string",
  string: "airalogy.core/string",
  text: "airalogy.core/string",
  textarea: "airalogy.core/string",
  int: "airalogy.core/integer",
  integer: "airalogy.core/integer",
  float: "airalogy.core/decimal",
  decimal: "airalogy.core/decimal",
  number: "airalogy.core/decimal",
  bool: "airalogy.core/boolean",
  boolean: "airalogy.core/boolean",
  date: "airalogy.core/datetime",
  datetime: "airalogy.core/datetime",
  enum: "airalogy.core/enum",
  file: "airalogy.core/file-ref",
  file_ref: "airalogy.core/file-ref",
  "file-ref": "airalogy.core/file-ref",
  entity: "airalogy.core/entity-ref",
  entity_ref: "airalogy.core/entity-ref",
  "entity-ref": "airalogy.core/entity-ref",
  record_ref: "airalogy.core/record-ref",
  "record-ref": "airalogy.core/record-ref",
  json: "airalogy.core/json-object",
};

export const CORE_TYPES: Record<string, CoreTypeDescriptor> = {
  "airalogy.core/string": {
    type_uri: "airalogy.core/string",
    kind: "scalar",
    tabular_supported: true,
    format_hint: null,
    type_version: 1,
    tabular_encode: (v) => String(v),
    tabular_decode: (s) => s,
  },
  "airalogy.core/integer": {
    type_uri: "airalogy.core/integer",
    kind: "scalar",
    tabular_supported: true,
    format_hint: "integer",
    type_version: 1,
    tabular_encode: (v) => String(v),
    tabular_decode: decodeIntCell,
  },
  "airalogy.core/decimal": {
    type_uri: "airalogy.core/decimal",
    kind: "scalar",
    tabular_supported: true,
    format_hint: "decimal",
    type_version: 1,
    tabular_encode: (v) => String(v),
    tabular_decode: decodeDecimalCell,
  },
  "airalogy.core/boolean": {
    type_uri: "airalogy.core/boolean",
    kind: "scalar",
    tabular_supported: true,
    format_hint: "true|false",
    type_version: 1,
    tabular_encode: (v) => (v ? "true" : "false"),
    tabular_decode: decodeBoolCell,
  },
  "airalogy.core/datetime": {
    type_uri: "airalogy.core/datetime",
    kind: "scalar",
    tabular_supported: true,
    format_hint: "iso-8601",
    type_version: 1,
    tabular_encode: (v) => String(v),
    tabular_decode: (s) => s,
  },
  "airalogy.core/enum": {
    type_uri: "airalogy.core/enum",
    kind: "scalar",
    tabular_supported: true,
    format_hint: "enum",
    type_version: 1,
    tabular_encode: (v) => String(v),
    tabular_decode: (s) => s,
  },
  "airalogy.core/file-ref": {
    type_uri: "airalogy.core/file-ref",
    kind: "object",
    tabular_supported: true,
    format_hint: "artifact:<id>@sha256:<hex>",
    type_version: 1,
    tabular_encode: encodeFileRefCell,
    tabular_decode: decodeFileRefCell,
  },
  "airalogy.core/entity-ref": {
    type_uri: "airalogy.core/entity-ref",
    kind: "object",
    tabular_supported: true,
    format_hint: "entity:<type>:<id>",
    type_version: 1,
    tabular_encode: encodeEntityRefCell,
    tabular_decode: decodeEntityRefCell,
  },
  "airalogy.core/record-ref": {
    type_uri: "airalogy.core/record-ref",
    kind: "object",
    tabular_supported: true,
    format_hint: "record:<id>[@v<rev>]",
    type_version: 1,
    tabular_encode: encodeRecordRefCell,
    tabular_decode: decodeRecordRefCell,
  },
  "airalogy.core/json-object": {
    type_uri: "airalogy.core/json-object",
    kind: "object",
    tabular_supported: false,
    format_hint: null,
    type_version: 1,
  },
  "airalogy.core/table": {
    type_uri: "airalogy.core/table",
    kind: "table",
    tabular_supported: false,
    format_hint: null,
    type_version: 1,
  },
};

export class TypeRegistry {
  private readonly types: Map<string, CoreTypeDescriptor>;
  public readonly strict: boolean;

  constructor(
    extraTypes?: Record<string, CoreTypeDescriptor> | Map<string, CoreTypeDescriptor>,
    options?: { strict?: boolean },
  ) {
    this.types = new Map(Object.entries(CORE_TYPES));
    if (extraTypes instanceof Map) {
      for (const [k, v] of extraTypes.entries()) {
        this.types.set(k, v);
      }
    } else if (extraTypes) {
      for (const [k, v] of Object.entries(extraTypes)) {
        this.types.set(k, v);
      }
    }
    this.strict = options?.strict ?? true;
  }

  register(descriptor: CoreTypeDescriptor): void {
    this.types.set(descriptor.type_uri, descriptor);
  }

  resolveUri(rawType: string): [string, FieldKind] {
    const cleaned = rawType.trim();
    const uri = CORE_TYPE_SHORTHANDS[cleaned] ?? cleaned;
    if (!TYPE_URI_RE.test(uri)) {
      throw new Error(
        `Invalid type reference '${rawType}'; expected core shorthand or '<plugin_id>/<type_name>'.`,
      );
    }
    const desc = this.types.get(uri);
    if (desc) {
      return [desc.type_uri, desc.kind];
    }
    if (this.strict) {
      throw new Error(
        `Unknown or disabled plugin type '${uri}'; ensure its providing plugin is installed and enabled.`,
      );
    }
    return [uri, "object"];
  }

  get(typeUri: string): CoreTypeDescriptor | undefined {
    return this.types.get(typeUri);
  }

  rootTypeUri(typeUri: string): string {
    const desc = this.types.get(typeUri);
    if (!desc) return typeUri;
    return desc.root_type_uri ?? desc.type_uri;
  }

  isTabularSupported(typeUri: string): boolean {
    const desc = this.types.get(typeUri);
    if (!desc || !desc.tabular_supported) return false;
    if (desc.kind === "scalar") return true;
    return Boolean(desc.tabular_decode);
  }

  decodeTabular(raw: string, typeUri: string): unknown {
    const text = raw.trim();
    if (text === "") return null;
    const desc = this.types.get(typeUri);
    if (!desc || !desc.tabular_supported) {
      throw new Error(`Type '${typeUri}' does not support tabular CSV decoding.`);
    }
    if (desc.tabular_decode) {
      return desc.tabular_decode(text);
    }
    if (desc.kind === "scalar") return text;
    throw new Error(`Type '${typeUri}' has no registered tabular_decode codec.`);
  }

  encodeTabular(value: unknown, typeUri: string): string {
    if (value === null || value === undefined) return "";
    const desc = this.types.get(typeUri);
    if (!desc || !desc.tabular_supported) {
      throw new Error(`Type '${typeUri}' does not support tabular CSV encoding.`);
    }
    if (desc.tabular_encode) {
      return desc.tabular_encode(value);
    }
    if (desc.kind === "scalar") return String(value);
    throw new Error(`Type '${typeUri}' has no registered tabular_encode codec.`);
  }

  exportTypeContracts(): ExportedTypeContract[] {
    const uris = [...this.types.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return uris.map((uri) => {
      const desc = this.types.get(uri)!;
      const item: ExportedTypeContract = {
        type_uri: desc.type_uri,
        type_version: desc.type_version ?? 1,
        kind: desc.kind,
        tabular_supported: this.isTabularSupported(uri),
        format_hint: desc.format_hint ?? null,
      };
      if (desc.wire_schema) item.wire_schema = deepClone(desc.wire_schema);
      if (desc.param_schema) item.param_schema = deepClone(desc.param_schema);
      if (desc.param_rules && desc.param_rules.length > 0) {
        item.param_rules = deepClone([...desc.param_rules]);
      }
      if (desc.base_type_uri) item.base_type_uri = desc.base_type_uri;
      if (desc.root_type_uri) item.root_type_uri = desc.root_type_uri;
      if (desc.preset_params && Object.keys(desc.preset_params).length > 0) {
        item.preset_params = deepClone(desc.preset_params);
      }
      return item;
    });
  }

  static fromTypeContracts(
    contracts: ReadonlyArray<ExportedTypeContract | Record<string, unknown>>,
    options?: { strict?: boolean },
  ): TypeRegistry {
    const extra: Record<string, CoreTypeDescriptor> = {};
    for (const raw of contracts) {
      const item = raw as Record<string, unknown>;
      const uri = String(item.type_uri);
      if (uri in CORE_TYPES) continue;
      const tabOk = Boolean(item.tabular_supported);
      const kind = (String(item.kind ?? "object") as FieldKind) || "object";
      const wireSchema =
        item.wire_schema && typeof item.wire_schema === "object"
          ? deepClone(item.wire_schema as Record<string, unknown>)
          : null;
      const paramSchema =
        item.param_schema && typeof item.param_schema === "object"
          ? deepClone(item.param_schema as Record<string, unknown>)
          : null;
      const paramRules = Array.isArray(item.param_rules)
        ? deepClone(item.param_rules as Array<Record<string, unknown>>)
        : [];
      const baseUri = typeof item.base_type_uri === "string" ? item.base_type_uri : null;
      const rootUri = typeof item.root_type_uri === "string" ? item.root_type_uri : null;
      const presetParams =
        item.preset_params && typeof item.preset_params === "object"
          ? deepClone(item.preset_params as Record<string, unknown>)
          : null;
      const rootDesc = rootUri ? CORE_TYPES[rootUri] : undefined;
      const tabEnc: TabularEncodeFn | null =
        rootDesc && tabOk ? (rootDesc.tabular_encode ?? null) : tabOk ? (v) => String(v) : null;
      const tabDec: TabularDecodeFn | null =
        rootDesc && tabOk ? (rootDesc.tabular_decode ?? null) : tabOk ? (s) => s : null;
      extra[uri] = {
        type_uri: uri,
        kind,
        tabular_supported: tabOk,
        format_hint: (item.format_hint as string | null | undefined) ?? null,
        validator: wireSchema ? makeJsonSchemaValueValidator(wireSchema) : null,
        tabular_encode: tabEnc,
        tabular_decode: tabDec,
        type_version: Number(item.type_version ?? 1),
        wire_schema: wireSchema,
        param_schema: paramSchema,
        param_rules: paramRules,
        base_type_uri: baseUri,
        root_type_uri: rootUri,
        preset_params: presetParams,
      };
    }
    return new TypeRegistry(extra, options);
  }
}

export function fieldToJsonSchema(
  field: Record<string, unknown>,
  registry?: TypeRegistry | null,
): Record<string, unknown> {
  const typeUri = String(field.type_uri);
  const params = (field.params as Record<string, unknown> | undefined) ?? {};
  const nullable = Boolean(field.nullable);

  let schema: Record<string, unknown>;
  if (field.kind === "table") {
    const rowProps: Record<string, unknown> = {
      _row_id: { type: "string", minLength: 1 },
    };
    const rowRequired: string[] = ["_row_id"];
    const columns = (field.columns as Array<Record<string, unknown>> | undefined) ?? [];
    for (const col of columns) {
      rowProps[String(col.id)] = fieldToJsonSchema(col, registry);
      if (col.required) {
        rowRequired.push(String(col.id));
      }
    }
    rowRequired.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    schema = {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: rowRequired,
        properties: rowProps,
      },
    };
    if ("min_rows" in field && field.min_rows !== undefined) {
      schema.minItems = field.min_rows;
    }
    if ("max_rows" in field && field.max_rows !== undefined) {
      schema.maxItems = field.max_rows;
    }
  } else if (typeUri === "airalogy.core/string") {
    schema = { type: "string" };
    if ("min_length" in params) schema.minLength = params.min_length;
    if ("max_length" in params) schema.maxLength = params.max_length;
    if ("pattern" in params) schema.pattern = params.pattern;
  } else if (typeUri === "airalogy.core/integer") {
    schema = { type: "integer" };
    if ("min" in params) schema.minimum = params.min;
    if ("max" in params) schema.maximum = params.max;
  } else if (typeUri === "airalogy.core/decimal") {
    schema = { type: "number" };
    if ("min" in params) schema.minimum = params.min;
    if ("max" in params) schema.maximum = params.max;
  } else if (typeUri === "airalogy.core/boolean") {
    schema = { type: "boolean" };
  } else if (typeUri === "airalogy.core/datetime") {
    schema = { type: "string", format: "date-time" };
  } else if (typeUri === "airalogy.core/enum") {
    schema = { type: "string" };
    if (Array.isArray(params.values)) schema.enum = [...params.values];
  } else if (typeUri === "airalogy.core/file-ref") {
    const mediaProp: Record<string, unknown> = { type: "string" };
    if (Array.isArray(params.accept)) {
      mediaProp.enum = [...(params.accept as string[])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    }
    schema = {
      type: "object",
      additionalProperties: false,
      required: ["type_uri", "artifact_id", "media_type", "sha256"],
      properties: {
        type_uri: { const: "airalogy.core/file-ref" },
        artifact_id: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
        media_type: mediaProp,
        sha256: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" },
      },
    };
  } else if (typeUri === "airalogy.core/entity-ref") {
    const entityTypeProp: Record<string, unknown> =
      "entity_type" in params
        ? { const: String(params.entity_type) }
        : { type: "string", minLength: 1 };
    schema = {
      type: "object",
      additionalProperties: false,
      required: ["type_uri", "entity_type", "entity_id"],
      properties: {
        type_uri: { const: "airalogy.core/entity-ref" },
        entity_type: entityTypeProp,
        entity_id: { type: "string", minLength: 1 },
      },
    };
  } else if (typeUri === "airalogy.core/record-ref") {
    schema = {
      type: "object",
      additionalProperties: false,
      required: ["type_uri", "record_id"],
      properties: {
        type_uri: { const: "airalogy.core/record-ref" },
        record_id: { type: "string", pattern: "^rec_[0-9a-hjkmnp-tv-z]{26}$" },
        revision: { type: "integer", minimum: 1 },
      },
    };
  } else {
    const descriptor = registry?.get(typeUri);
    if (descriptor?.wire_schema) {
      schema = deepClone(descriptor.wire_schema);
    } else {
      schema = { type: "object" };
    }
  }

  schema["x-airalogy-type"] = typeUri;
  schema["x-airalogy-type-version"] = field.type_version;
  if (Object.keys(params).length > 0) {
    schema["x-airalogy-params"] = params;
  }

  if (nullable) {
    return { anyOf: [schema, { type: "null" }] };
  }
  return schema;
}

const ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:?\d{2})?$/;

export function validateFieldValue(
  value: unknown,
  field: Record<string, unknown>,
  path: string,
  options?: { registry?: TypeRegistry | null; strictPlugins?: boolean },
): string[] {
  const registry = options?.registry ?? null;
  const strictPlugins = options?.strictPlugins ?? true;

  if (value === null || value === undefined) {
    if (field.nullable) return [];
    return [`${path}: null is not allowed for non-nullable field`];
  }

  const typeUri = String(field.type_uri);
  const params = (field.params as Record<string, unknown> | undefined) ?? {};

  if (registry) {
    const desc = registry.get(typeUri);
    if (desc?.validator) {
      return [...desc.validator(value, params, path)];
    }
  }

  const errors: string[] = [];

  if (typeUri === "airalogy.core/string") {
    if (typeof value !== "string") {
      return [`${path}: expected string, got ${typeof value}`];
    }
    if (typeof params.min_length === "number" && value.length < params.min_length) {
      errors.push(`${path}: string shorter than min_length=${params.min_length}`);
    }
    if (typeof params.max_length === "number" && value.length > params.max_length) {
      errors.push(`${path}: string longer than max_length=${params.max_length}`);
    }
    if (typeof params.pattern === "string") {
      const fullRe = new RegExp(`^(?:${params.pattern})$`);
      if (!fullRe.test(value)) {
        errors.push(`${path}: string does not match pattern '${params.pattern}'`);
      }
    }
  } else if (typeUri === "airalogy.core/integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      return [`${path}: expected integer, got ${typeof value}`];
    }
    if (typeof params.min === "number" && value < params.min) {
      errors.push(`${path}: value ${value} < min ${params.min}`);
    }
    if (typeof params.max === "number" && value > params.max) {
      errors.push(`${path}: value ${value} > max ${params.max}`);
    }
  } else if (typeUri === "airalogy.core/decimal") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return [`${path}: expected decimal number, got ${typeof value}`];
    }
    if (typeof params.min === "number" && value < params.min) {
      errors.push(`${path}: value ${value} < min ${params.min}`);
    }
    if (typeof params.max === "number" && value > params.max) {
      errors.push(`${path}: value ${value} > max ${params.max}`);
    }
  } else if (typeUri === "airalogy.core/boolean") {
    if (typeof value !== "boolean") {
      return [`${path}: expected boolean, got ${typeof value}`];
    }
  } else if (typeUri === "airalogy.core/datetime") {
    if (typeof value !== "string") {
      return [`${path}: expected ISO-8601 datetime string`];
    }
    if (!ISO_DATETIME_RE.test(value) || Number.isNaN(Date.parse(value))) {
      errors.push(`${path}: invalid ISO-8601 datetime '${value}'`);
    }
  } else if (typeUri === "airalogy.core/enum") {
    if (typeof value !== "string") {
      return [`${path}: expected enum string`];
    }
    if (Array.isArray(params.values) && !params.values.includes(value)) {
      errors.push(`${path}: value '${value}' not in allowed enum ${JSON.stringify(params.values)}`);
    }
  } else if (typeUri === "airalogy.core/file-ref") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return [`${path}: expected file-ref object`];
    }
    const obj = value as Record<string, unknown>;
    if (obj.type_uri !== "airalogy.core/file-ref") {
      errors.push(`${path}: file-ref type_uri must be 'airalogy.core/file-ref'`);
    }
    if (typeof obj.artifact_id !== "string" || !ARTIFACT_ID_RE.test(obj.artifact_id)) {
      errors.push(`${path}: invalid file-ref artifact_id ${String(obj.artifact_id)}`);
    }
    if (typeof obj.media_type !== "string" || !obj.media_type) {
      errors.push(`${path}: file-ref media_type must be a non-empty string`);
    }
    if (typeof obj.sha256 !== "string" || !SHA256_DIGEST_RE.test(obj.sha256)) {
      errors.push(`${path}: invalid file-ref sha256 digest`);
    }
    if (Array.isArray(params.accept) && !params.accept.includes(obj.media_type)) {
      errors.push(
        `${path}: media_type '${String(obj.media_type)}' not in accept=${JSON.stringify(params.accept)}`,
      );
    }
  } else if (typeUri === "airalogy.core/entity-ref") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return [`${path}: expected entity-ref object`];
    }
    const obj = value as Record<string, unknown>;
    if (obj.type_uri !== "airalogy.core/entity-ref") {
      errors.push(`${path}: entity-ref type_uri must be 'airalogy.core/entity-ref'`);
    }
    if (typeof obj.entity_type !== "string" || !obj.entity_type.trim()) {
      errors.push(`${path}: entity-ref entity_type must be a non-empty string`);
    } else if ("entity_type" in params && obj.entity_type !== String(params.entity_type)) {
      errors.push(
        `${path}: entity-ref entity_type '${obj.entity_type}' must equal '${String(params.entity_type)}'`,
      );
    }
    if (typeof obj.entity_id !== "string" || !obj.entity_id.trim()) {
      errors.push(`${path}: entity-ref entity_id must be a non-empty string`);
    }
  } else if (typeUri === "airalogy.core/record-ref") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return [`${path}: expected record-ref object`];
    }
    const obj = value as Record<string, unknown>;
    if (obj.type_uri !== "airalogy.core/record-ref") {
      errors.push(`${path}: record-ref type_uri must be 'airalogy.core/record-ref'`);
    }
    if (typeof obj.record_id !== "string" || !RECORD_ID_RE.test(obj.record_id)) {
      errors.push(`${path}: invalid record-ref record_id ${String(obj.record_id)}`);
    }
    if (obj.revision !== undefined && obj.revision !== null) {
      if (typeof obj.revision !== "number" || !Number.isInteger(obj.revision) || obj.revision < 1) {
        errors.push(`${path}: record-ref revision must be an integer >= 1`);
      }
    }
  } else if (typeUri === "airalogy.core/json-object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return [`${path}: expected JSON object, got ${typeof value}`];
    }
  } else if (strictPlugins) {
    errors.push(
      `${path}: required type plugin validator for '${typeUri}' is missing or disabled (fail-closed)`,
    );
  }

  return errors;
}
