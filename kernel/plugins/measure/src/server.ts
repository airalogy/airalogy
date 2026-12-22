/**
 * Official L1 `airalogy.measure` Foundation Plugin (ADR-007 / ADR-008).
 *
 * Provides:
 * - Derivable 5-in-1 base type `airalogy.measure/reading` (value + unit + optional temp compensation + calibration flag)
 * - Isolated relational calibration ledger (`plugin_measure.calibrations`)
 * - Extension point `airalogy.measure/instrument-profiles` for vendor & domain instrument tolerances
 * - Entity provider `measure.instrument` contributed to `airalogy.core/entity-providers`
 */

import {
  checkProject,
  commandsManifest,
  visibleAt,
  definePlugin,
  extension,
  extensionPoint,
  newUlidId,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  utcNowIso,
  utilitySpec,
  widgetDef,
  type OperationContext,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";
import type { CoreTypeDescriptor } from "@airalogy/protocol-kernel";
import { canonicalUnitKey, formatUnitDisplay, unitsEquivalent } from "./units.js";

export { canonicalUnitKey, formatUnitDisplay, unitsEquivalent };

export const READING_URI = "airalogy.measure/reading";

const READING_CELL_RE =
  /^(-?[0-9]+(?:\.[0-9]+)?)(?:\s+|(?=[°º˚℃℉%]))([^@\[]+?)(?:\s*@\s*(-?[0-9]+(?:\.[0-9]+)?)\s*([°º˚]?\s*[CFRK]|℃|℉))?(?:\s*\[(CAL|UNCAL)\])?\s*$/i;

function nonEmptyStringSchema(maxLength = 128, minLength = 1): Record<string, unknown> {
  return { type: "string", minLength, maxLength, pattern: "\\S" };
}

export const READING_PARAMS: Record<string, unknown> = objSchema({
  quantity: { type: "string", minLength: 1, maxLength: 80, title: "Quantity name" },
  unit: { type: "string", minLength: 1, maxLength: 32, title: "Unit" },
  min: { type: "number", title: "Minimum value" },
  max: { type: "number", title: "Maximum value" },
  require_temp_c: { type: "boolean", title: "Require temperature (°C)" },
  require_calibrated: { type: "boolean", title: "Require calibrated instrument" },
  instrument_kind: { type: "string", minLength: 1, maxLength: 64, title: "Instrument profile" },
});

export const READING_WIRE: Record<string, unknown> = objSchema(
  {
    type_uri: { const: READING_URI },
    value: { type: "number" },
    unit: { type: "string", minLength: 1, maxLength: 32 },
    temp_c: {
      anyOf: [{ type: "number", minimum: -273.15, maximum: 2000 }, { type: "null" }],
    },
    calibrated: { type: "boolean" },
    instrument_id: {
      anyOf: [{ type: "string", minLength: 1, maxLength: 128 }, { type: "null" }],
    },
  },
  ["type_uri", "value", "unit", "calibrated"],
);

export const INSTRUMENT_PROFILE_SCHEMA: Record<string, unknown> = objSchema(
  {
    instrument_kind: nonEmptyStringSchema(64),
    title: nonEmptyStringSchema(120),
    default_unit: nonEmptyStringSchema(32),
    slope_min: { type: "number" },
    slope_max: { type: "number" },
    max_offset: { type: "number", minimum: 0 },
    description: { type: "string", maxLength: 400 },
  },
  ["instrument_kind", "title", "default_unit"],
);

export const SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_measure_calibrations",
    statements: [
      'CREATE SCHEMA IF NOT EXISTS "plugin_measure"',
      `CREATE TABLE IF NOT EXISTS "plugin_measure"."calibrations" (
    calibration_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    instrument_serial VARCHAR(128) NOT NULL,
    instrument_kind VARCHAR(80) NOT NULL,
    slope_percent DOUBLE PRECISION,
    offset_value DOUBLE PRECISION,
    passed BOOLEAN NOT NULL,
    note TEXT NOT NULL,
    logged_by VARCHAR(160) NOT NULL,
    logged_at VARCHAR(64) NOT NULL
)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_measure_cal_proj"
    ON "plugin_measure"."calibrations" (org_id, project_id, logged_at)`,
    ],
  },
  {
    id: "0002_measure_telemetry_series",
    statements: [
      `CREATE TABLE IF NOT EXISTS "plugin_measure"."telemetry_series" (
    series_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    name VARCHAR(160) NOT NULL,
    parameter VARCHAR(64) NOT NULL,
    display_unit VARCHAR(32) NOT NULL,
    canonical_unit VARCHAR(32) NOT NULL,
    location VARCHAR(160) NOT NULL DEFAULT '',
    schedule_slots_json TEXT NOT NULL DEFAULT '[]',
    low_threshold DOUBLE PRECISION,
    high_threshold DOUBLE PRECISION,
    notes TEXT NOT NULL DEFAULT '',
    created_by VARCHAR(160) NOT NULL,
    created_at VARCHAR(64) NOT NULL
)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_measure_series_proj"
    ON "plugin_measure"."telemetry_series" (org_id, project_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS "plugin_measure"."telemetry_readings" (
    reading_id VARCHAR(64) PRIMARY KEY,
    series_id VARCHAR(64) NOT NULL,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    recorded_at VARCHAR(64) NOT NULL,
    slot_label VARCHAR(32) NOT NULL DEFAULT '',
    raw_value DOUBLE PRECISION NOT NULL,
    raw_unit VARCHAR(32) NOT NULL,
    canonical_value DOUBLE PRECISION NOT NULL,
    canonical_unit VARCHAR(32) NOT NULL,
    alert_state VARCHAR(16) NOT NULL DEFAULT 'normal',
    note TEXT NOT NULL DEFAULT '',
    logged_by VARCHAR(160) NOT NULL,
    created_at VARCHAR(64) NOT NULL
)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_measure_readings_series"
    ON "plugin_measure"."telemetry_readings" (org_id, project_id, series_id, recorded_at)`,
    ],
  },
];

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "measure",
  name: "Scientific Measurements",
  description:
    "L1 foundation for derivable calibrated sensor readings, recurring environmental telemetry series, unit conversion, and shared instrument calibration logs.",
  version: "1.1.0",
  kind: "hybrid",
  layer: "foundation",
  trustTier: "official_isolated",
  deps: [
    pluginDep("airalogy.core"),
    pluginDep("airalogy.timeline", { versionRange: "^2.0.0", optional: true }),
  ],
  hostCaps: ["storage:plugin:read", "storage:plugin:write", "org:read", "events:publish"],
  domains: [
    {
      domain_id: "plugin:airalogy.measure",
      title: "Scientific Measurements",
      description:
        "L1 foundation for derivable calibrated sensor readings and shared instrument calibration logs.",
    },
  ],
  postgresSchema: "plugin_measure",
  migrationsDir: "migrations",
  extensionPoints: [
    extensionPoint(
      "airalogy.measure/instrument-profiles",
      "Instrument Calibration Profiles",
      INSTRUMENT_PROFILE_SCHEMA,
      "Register vendor or domain instrument calibration bounds (slope, offset, default unit).",
    ),
  ],
  types: [
    {
      type_uri: READING_URI,
      type_version: 1,
      title: "Calibrated Measurement",
      description:
        "Reusable scientific measurement with unit, range, temperature compensation, and calibration metadata.",
      default_role: "observation",
      param_schema: READING_PARAMS,
      wire_value_schema: READING_WIRE,
      validator: {
        entrypoint: "@airalogy/plugin-measure:validateReading",
        execution_mode: "in_process_pure",
      },
      serializers: {
        mcp_policy: {
          readable: true,
          writable: true,
          max_inline_bytes: 65536,
        },
        tabular_codec: {
          supported: true,
          cell_format: "<value> <unit> [@ <temp_c>C] [CAL|UNCAL]",
        },
      },
      widgets: widgetDef("@airalogy/plugin-measure", {
        density: "compact",
        contract: "dom-mount-v2",
        supportedDensities: ["cell", "inline", "panel"],
        footprint: { default_span: 6, min_span: 4, single_line_edit: true },
      }),
      fallback: {
        strategy: "text_template",
        template: "{{value}} {{unit}}",
      },
    },
  ],
  utilities: [
    utilitySpec({
      utilityUri: "airalogy.measure/dilution-calc",
      version: 1,
      title: "Dilution Calculator (C1V1 = C2V2)",
      description:
        "Instant benchtop stock dilution & buffer volume calculator for PCR master mixes and reagent prep.",
      icon: "flask-conical",
      category: "calculation",
      entryEsm: "@airalogy/plugin-measure",
      configSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          c1: { type: "number", minimum: 0 },
          c2: { type: "number", minimum: 0 },
          v2: { type: "number", minimum: 0 },
          unit: { enum: ["uL", "mL"] },
        },
      },
      pinnable: true,
      multiInstance: true,
      topbarPillCapable: true,
    }),
    utilitySpec({
      utilityUri: "airalogy.measure/molarity-calc",
      version: 1,
      title: "Molarity & Mass Calculator",
      description: "Compute reagent mass (mg / g) from molecular weight, target molarity, and final volume.",
      icon: "scale",
      category: "calculation",
      entryEsm: "@airalogy/plugin-measure",
      configSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          mw_g_mol: { type: "number", minimum: 0 },
          molarity_mm: { type: "number", minimum: 0 },
          volume_ml: { type: "number", minimum: 0 },
        },
      },
      pinnable: true,
      multiInstance: true,
      topbarPillCapable: true,
    }),
  ],
  extensions: [
    extension("airalogy.core/history-sources", "calibrations_history", {
      title: "Calibration history",
      title_zh: "设备校准",
      list_operation: "measure.list_calibrations",
      items_path: "items",
      entity_field: "instrument_serial",
      time_field: "logged_at",
      logged_field: "logged_at",
      title_field: "instrument_serial",
      state_field: "status",
      states_zh: { Passed: "合格", Failed: "未通过" },
      detail_field: "instrument_kind",
    }),
    extension("airalogy.core/resource-providers", "calibrations", {
      list_operation: "measure.list_calibrations",
    }),
    extension("airalogy.core/entity-providers", "measure_instrument", {
      entity_type: "measure.instrument",
      title: "Calibrated Instruments",
      list_operation: "measure.list_calibrations",
      items_path: "items",
      id_field: "instrument_serial",
      label_field: "instrument_serial",
      meta_field: "instrument_kind",
      org_scoped: false,
    }),
    extension("airalogy.timeline/sources", "instrument_calibrations", {
      source_id: "instrument_calibrations",
      title: "Instrument Calibration",
      kind: "calibration",
      list_operation: "measure.list",
      items_path: "items",
      id_field: "calibration_id",
      title_field: "instrument_serial",
      date_field: "logged_at",
      meta_field: "instrument_kind",
      target_menu_id: "project_measure",
    }),
    extension("airalogy.measure/instrument-profiles", "mercury_thermometer", {
      instrument_kind: "mercury_thermometer",
      title: "Mercury / Glass Thermometer",
      default_unit: "°C",
      max_offset: 0.5,
      description: "Liquid-in-glass ambient or soil thermometer; supports °C, °R (Réaumur), and °F conversions.",
    }),
    extension("airalogy.measure/instrument-profiles", "mercury_barometer", {
      instrument_kind: "mercury_barometer",
      title: "Mercury / Aneroid Barometer",
      default_unit: "hPa",
      max_offset: 2.0,
      description: "Atmospheric pressure barometer; supports hPa, mmHg, and Pariser Linien conversions.",
    }),
    extension("airalogy.measure/instrument-profiles", "linear_scale", {
      instrument_kind: "linear_scale",
      title: "Linear Scale / Measuring Rod",
      default_unit: "cm",
      max_offset: 0.5,
      description: "Botanical or dimensional measuring rod; supports cm, m, mm, Wiener Fuß, and Zoll.",
    }),
    extension("airalogy.core/project-pulse", "measure_pulse", {
      pulse_id: "measure",
      title: "Instruments & Env",
      unit_label: "readings",
      list_operation: "measure.list",
      items_path: "readings",
      title_field: "series_name",
      meta_field: "recorded_at",
      menu_id: "project_measure",
      org_scoped: false,
      order: 28,
    }),
  ],
  menus: [
    {
      id: "project_measure",
      slot: "project.sidebar",
      group: "instruments",
      label: "Instruments",
      icon: "gauge",
      route_path: "/projects/:projectId/measure",
      order: 280,
    },
  ],
  webRoutes: [
    {
      path: "/projects/:projectId/measure",
      entry_esm: "@airalogy/plugin-measure/page",
      contract: "dom-mount-v1",
      required_domain: "plugin:airalogy.measure",
    },
  ],
  hasCommands: true,
});

export const COMMAND_MANIFEST: Record<string, unknown> = commandsManifest("airalogy.measure", [
  operationSpec({
    id: "measure.list",
    kind: "query",
    title: "List instrument calibrations and active profiles",
    description: "List instrument calibrations and active profiles for the Instruments domain page",
    domain: "plugin:airalogy.measure",
    targetLevel: "project",
    minimumAccess: "read",
    inputSchema: objSchema(
      {
        project_id: nonEmptyStringSchema(128),
      },
      ["project_id"],
    ),
    outputSchema: { type: "object" },
    eventType: "measure.list_calibrations",
    recordPayloadDigest: false,
    errorCodes: ["insufficient_scope", "invalid_input", "revision_conflict"],
  }),
  operationSpec({
    id: "measure.list_calibrations",
    kind: "query",
    title: "List instrument calibrations and active profiles",
    description: "List instrument calibrations and active profiles",
    domain: "plugin:airalogy.measure",
    targetLevel: "project",
    minimumAccess: "read",
    inputSchema: objSchema(
      {
        project_id: nonEmptyStringSchema(128),
      },
      ["project_id"],
    ),
    outputSchema: { type: "object" },
    eventType: "measure.list_calibrations",
    recordPayloadDigest: false,
    errorCodes: ["insufficient_scope", "invalid_input", "revision_conflict"],
  }),
  operationSpec({
    id: "measure.list_profiles",
    kind: "query",
    title: "List registered instrument calibration profiles",
    description: "List registered instrument calibration profiles",
    domain: "plugin:airalogy.measure",
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema({}),
    outputSchema: { type: "object" },
    eventType: "measure.list_profiles",
    recordPayloadDigest: false,
    errorCodes: ["insufficient_scope", "invalid_input", "revision_conflict"],
  }),
  operationSpec({
    id: "measure.log_calibration",
    kind: "command",
    title: "Log instrument calibration check",
    description: "Log instrument calibration check",
    domain: "plugin:airalogy.measure",
    targetLevel: "project",
    minimumAccess: "write_review",
    inputSchema: objSchema(
      {
        project_id: nonEmptyStringSchema(128),
        request_key: nonEmptyStringSchema(128, 4),
        instrument_serial: nonEmptyStringSchema(128),
        instrument_kind: nonEmptyStringSchema(64),
        slope_percent: { type: "number" },
        offset_value: { type: "number" },
        passed: { type: "boolean" },
        note: { type: "string", maxLength: 500 },
        dry_run: { type: "boolean" },
      },
      ["project_id", "request_key", "instrument_serial", "instrument_kind"],
    ),
    outputSchema: { type: "object" },
    riskLevel: "low",
    directExecutionAllowed: true,
    previewSupported: true,
    producesDiff: false,
    bindDigestKind: "payload_jcs_digest",
    previewTtlSeconds: 900,
    idempotencyTtlSeconds: 86_400,
    eventType: "measure.log_calibration",
    recordPayloadDigest: true,
    errorCodes: ["insufficient_scope", "invalid_input", "revision_conflict"],
  }),
  operationSpec({
    id: "measure.list_telemetry",
    kind: "query",
    title: "List environmental telemetry series and readings",
    description: "List recurring environmental/instrument telemetry series with summary stats and readings.",
    domain: "plugin:airalogy.measure",
    targetLevel: "project",
    minimumAccess: "read",
    inputSchema: objSchema(
      {
        project_id: nonEmptyStringSchema(128),
        series_id: { type: "string", maxLength: 64 },
        limit: { type: "integer", minimum: 1, maximum: 1000 },
      },
      ["project_id"],
    ),
    outputSchema: { type: "object" },
    eventType: "measure.list_telemetry",
    recordPayloadDigest: false,
    errorCodes: ["insufficient_scope", "invalid_input"],
  }),
  operationSpec({
    id: "measure.create_series",
    kind: "command",
    title: "Create environmental telemetry series",
    description: "Create a scheduled environmental or instrument measurement series with unit conversion and thresholds.",
    domain: "plugin:airalogy.measure",
    targetLevel: "project",
    minimumAccess: "write_review",
    inputSchema: objSchema(
      {
        project_id: nonEmptyStringSchema(128),
        request_key: nonEmptyStringSchema(128, 4),
        name: nonEmptyStringSchema(160),
        parameter: { type: "string", minLength: 1, maxLength: 64 },
        display_unit: nonEmptyStringSchema(32),
        canonical_unit: { type: "string", minLength: 1, maxLength: 32 },
        location: { type: "string", maxLength: 160 },
        schedule_slots: { type: "array", maxItems: 24, items: { type: "string", maxLength: 32 } },
        low_threshold: { anyOf: [{ type: "number" }, { type: "null" }] },
        high_threshold: { anyOf: [{ type: "number" }, { type: "null" }] },
        notes: { type: "string", maxLength: 1000 },
        dry_run: { type: "boolean" },
      },
      ["project_id", "request_key", "name", "display_unit"],
    ),
    outputSchema: { type: "object" },
    riskLevel: "low",
    directExecutionAllowed: true,
    previewSupported: true,
    producesDiff: false,
    bindDigestKind: "payload_jcs_digest",
    previewTtlSeconds: 900,
    idempotencyTtlSeconds: 86_400,
    eventType: "measure.create_series",
    recordPayloadDigest: true,
    errorCodes: ["insufficient_scope", "invalid_input"],
  }),
  operationSpec({
    id: "measure.log_reading",
    kind: "command",
    title: "Log environmental telemetry reading",
    description: "Record a single measurement against a telemetry series with automatic unit conversion and threshold alert evaluation.",
    domain: "plugin:airalogy.measure",
    targetLevel: "project",
    minimumAccess: "write_review",
    inputSchema: objSchema(
      {
        project_id: nonEmptyStringSchema(128),
        request_key: nonEmptyStringSchema(128, 4),
        series_id: nonEmptyStringSchema(64),
        recorded_at: nonEmptyStringSchema(64),
        slot_label: { type: "string", maxLength: 32 },
        raw_value: { type: "number" },
        raw_unit: { type: "string", minLength: 1, maxLength: 32 },
        note: { type: "string", maxLength: 500 },
        dry_run: { type: "boolean" },
      },
      ["project_id", "request_key", "series_id", "recorded_at", "raw_value"],
    ),
    outputSchema: { type: "object" },
    riskLevel: "low",
    directExecutionAllowed: true,
    previewSupported: true,
    producesDiff: false,
    bindDigestKind: "payload_jcs_digest",
    previewTtlSeconds: 900,
    idempotencyTtlSeconds: 86_400,
    eventType: "measure.log_reading",
    recordPayloadDigest: true,
    errorCodes: ["insufficient_scope", "invalid_input", "not_found"],
  }),
  operationSpec({
    id: "measure.import_readings",
    kind: "command",
    title: "Batch import telemetry readings",
    description: "Atomically import up to 500 telemetry readings into a series with unit conversion and threshold evaluation.",
    domain: "plugin:airalogy.measure",
    targetLevel: "project",
    minimumAccess: "write_review",
    inputSchema: objSchema(
      {
        project_id: nonEmptyStringSchema(128),
        request_key: nonEmptyStringSchema(128, 4),
        series_id: nonEmptyStringSchema(64),
        readings: {
          type: "array",
          minItems: 1,
          maxItems: 500,
          items: objSchema(
            {
              recorded_at: nonEmptyStringSchema(64),
              slot_label: { type: "string", maxLength: 32 },
              raw_value: { type: "number" },
              raw_unit: { type: "string", minLength: 1, maxLength: 32 },
              note: { type: "string", maxLength: 500 },
            },
            ["recorded_at", "raw_value"],
          ),
        },
        dry_run: { type: "boolean" },
      },
      ["project_id", "request_key", "series_id", "readings"],
    ),
    outputSchema: { type: "object" },
    riskLevel: "low",
    directExecutionAllowed: true,
    previewSupported: true,
    producesDiff: false,
    bindDigestKind: "payload_jcs_digest",
    previewTtlSeconds: 900,
    idempotencyTtlSeconds: 86_400,
    eventType: "measure.import_readings",
    recordPayloadDigest: true,
    errorCodes: ["insufficient_scope", "invalid_input", "not_found"],
  }),
]);

function describeType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** Validate an `airalogy.measure/reading` (or derived measurement) payload. */
export function validateReading(
  value: unknown,
  params: Record<string, unknown>,
  path: string,
): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [`${path}: expected measurement reading object, got ${describeType(value)}`];
  }

  const obj = value as Record<string, unknown>;
  const errors: string[] = [];

  if (obj.type_uri !== READING_URI) {
    errors.push(`${path}: type_uri must be '${READING_URI}'`);
  }

  const num = obj.value;
  if (typeof num !== "number" || !Number.isFinite(num)) {
    errors.push(`${path}: value must be numeric`);
  } else {
    const lo = params.min;
    const hi = params.max;
    if (lo !== undefined && lo !== null && num < Number(lo)) {
      errors.push(`${path}: value ${num} < min=${String(lo)}`);
    }
    if (hi !== undefined && hi !== null && num > Number(hi)) {
      errors.push(`${path}: value ${num} > max=${String(hi)}`);
    }
  }

  const unit = obj.unit;
  if (typeof unit !== "string" || !unit.trim()) {
    errors.push(`${path}: unit must be a non-empty string`);
  } else if (params.unit && !unitsEquivalent(unit, String(params.unit))) {
    const reqStr = String(params.unit);
    const reqCanon = canonicalUnitKey(reqStr);
    const hint = reqCanon !== reqStr ? ` (canonical '${reqCanon}')` : "";
    errors.push(`${path}: unit '${unit}' must match required unit '${reqStr}'${hint}`);
  }

  const tempC = obj.temp_c;
  if (tempC !== undefined && tempC !== null) {
    if (typeof tempC !== "number" || !Number.isFinite(tempC)) {
      errors.push(`${path}: temp_c must be numeric or null`);
    }
  } else if (params.require_temp_c) {
    errors.push(`${path}: protocol requires temperature compensation (temp_c)`);
  }

  const calibrated = obj.calibrated;
  if (typeof calibrated !== "boolean") {
    errors.push(`${path}: calibrated must be boolean`);
  } else if (params.require_calibrated && !calibrated) {
    errors.push(`${path}: protocol requires calibrated=true measurement`);
  }

  return errors;
}

export function encodeReading(value: unknown): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected measurement reading object");
  }
  const obj = value as Record<string, unknown>;
  const calTag = (obj.calibrated ?? true) ? "CAL" : "UNCAL";
  let base = `${String(obj.value)} ${String(obj.unit)}`;
  if (obj.temp_c !== undefined && obj.temp_c !== null) {
    base += ` @ ${String(obj.temp_c)}C`;
  }
  return `${base} [${calTag}]`;
}

export function decodeReading(raw: string): Record<string, unknown> {
  const m = READING_CELL_RE.exec(raw.trim());
  const rawUnit = m?.[2]?.trim() ?? "";
  if (!m || !rawUnit) {
    throw new Error(
      `Invalid measurement cell '${raw}'; expected '<value> <unit> [@ <temp>°C] [CAL|UNCAL]'`,
    );
  }
  const unit = canonicalUnitKey(rawUnit);
  if (!unit || unit.length > 32) {
    throw new Error(`Invalid measurement unit '${rawUnit}' in cell '${raw}'`);
  }
  const out: Record<string, unknown> = {
    type_uri: READING_URI,
    value: Number.parseFloat(m[1]!),
    unit,
    calibrated: (m[5] ?? "CAL").toUpperCase() === "CAL",
  };
  if (m[3] !== undefined && m[4] !== undefined) {
    const rawTemp = Number.parseFloat(m[3]);
    out.temp_c = convertUnit(rawTemp, m[4], "°C").value;
  }
  return out;
}

async function ensureProjectInOrg(ctx: OperationContext, projectId: string): Promise<void> {
  const proj = await checkProject(ctx, projectId);
  if (proj.org_id !== ctx.orgId) {
    throw new OperationError("insufficient_scope", "Project unavailable.", { statusCode: 403 });
  }
}

async function handleListProfiles(
  ctx: OperationContext,
  _args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const entries = ctx.host.extensions.list("airalogy.measure/instrument-profiles");
  return {
    profiles: entries.map((e) => ({
      plugin_id: e.plugin_id,
      id: e.id,
      ...e.data,
    })),
  };
}

async function handleListCalibrations(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProjectInOrg(ctx, projectId);
  const effectiveProjectId = ctx.projectId ?? projectId;
  const rows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:calibrations}} " +
      "WHERE org_id = :org_id AND project_id = :project_id ORDER BY logged_at DESC",
    { org_id: ctx.orgId, project_id: effectiveProjectId },
  );
  const items = rows.map((r) => ({
    calibration_id: r.calibration_id,
    status:Boolean(r.passed)?"Passed":"Failed",
    instrument_serial: r.instrument_serial,
    instrument_kind: r.instrument_kind,
    slope_percent: r.slope_percent ?? null,
    offset_value: r.offset_value ?? null,
    passed: Boolean(r.passed),
    note: r.note,
    logged_by: r.logged_by,
    logged_at: r.logged_at,
  }));
  const profiles = ctx.host.extensions
    .list("airalogy.measure/instrument-profiles")
    .map((e) => ({
      plugin_id: e.plugin_id,
      id: e.id,
      ...e.data,
    }));
  const resources = items.map((r) => ({
    id: String(r.calibration_id),
    title: String(r.instrument_serial),
    category: "Calibration",
    label_zh: "校准",
    detail: String(r.logged_at),
    menu_id: "project_measure",
    state: r.passed ? "Passed" : "Failed",
    state_zh: r.passed ? "合格" : "未通过",
    links: [{ rel: "related", target: "serial:" + String(r.instrument_serial).trim().toLowerCase() }],
  }));
  return { items, profiles, resources };
}

async function handleLogCalibration(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProjectInOrg(ctx, projectId);
  const effectiveProjectId = ctx.projectId ?? projectId;

  const serial = String(args.instrument_serial).trim();
  const kind = String(args.instrument_kind).trim();
  const slope =
    args.slope_percent !== undefined && args.slope_percent !== null
      ? Number(args.slope_percent)
      : null;
  const offset =
    args.offset_value !== undefined && args.offset_value !== null
      ? Number(args.offset_value)
      : null;

  const profiles = new Map<string, Record<string, unknown>>();
  for (const e of ctx.host.extensions.list("airalogy.measure/instrument-profiles")) {
    profiles.set(String(e.data.instrument_kind), e.data);
  }

  let passed = true;
  const profile = profiles.get(kind);
  if (profile !== undefined) {
    if (slope !== null) {
      if (profile.slope_min !== undefined && profile.slope_min !== null && slope < Number(profile.slope_min)) {
        passed = false;
      }
      if (profile.slope_max !== undefined && profile.slope_max !== null && slope > Number(profile.slope_max)) {
        passed = false;
      }
    }
    if (
      offset !== null &&
      profile.max_offset !== undefined &&
      profile.max_offset !== null &&
      Math.abs(offset) > Number(profile.max_offset)
    ) {
      passed = false;
    }
  }

  if ("passed" in args && args.passed !== undefined) {
    const explicitPassed = Boolean(args.passed);
    if (explicitPassed !== passed && profile !== undefined) {
      throw new OperationError(
        "invalid_input",
        "Explicit pass flag conflicts with registered instrument profile bounds.",
        { statusCode: 422 },
      );
    }
    passed = explicitPassed;
  }

  const calId = newUlidId("cal");
  const ts = utcNowIso();
  const note = typeof args.note === "string" ? args.note : "";

  await ctx.host.storage.executeSql(
    "INSERT INTO {{table:calibrations}} " +
      "(calibration_id, org_id, project_id, instrument_serial, instrument_kind, slope_percent, offset_value, passed, note, logged_by, logged_at) " +
      "VALUES (:calibration_id, :org_id, :project_id, :instrument_serial, :instrument_kind, :slope_percent, :offset_value, :passed, :note, :logged_by, :logged_at)",
    {
      calibration_id: calId,
      org_id: ctx.orgId,
      project_id: effectiveProjectId,
      instrument_serial: serial,
      instrument_kind: kind,
      slope_percent: slope,
      offset_value: offset,
      passed,
      note,
      logged_by: ctx.actorId,
      logged_at: ts,
    },
  );

  return {
    calibration_id: calId,
    instrument_serial: serial,
    instrument_kind: kind,
    slope_percent: slope,
    offset_value: offset,
    passed,
    logged_by: ctx.actorId,
    logged_at: ts,
  };
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/** Deterministic unit converter supporting SI and historical scientific scales. */
export function convertUnit(
  value: number,
  fromUnit: string,
  toUnit: string,
): { value: number; converted: boolean } {
  const from = canonicalUnitKey(fromUnit);
  const to = canonicalUnitKey(toUnit);
  if (from === to) return { value: round4(value), converted: false };

  const tempUnits = new Set(["°C", "°R", "°F", "K"]);
  if (tempUnits.has(from) && tempUnits.has(to)) {
    let c = value;
    if (from === "°R") c = value * 1.25;
    else if (from === "°F") c = ((value - 32) * 5) / 9;
    else if (from === "K") c = value - 273.15;
    let out = c;
    if (to === "°R") out = c * 0.8;
    else if (to === "°F") out = (c * 9) / 5 + 32;
    else if (to === "K") out = c + 273.15;
    return { value: round4(out), converted: true };
  }

  const lengthToCm: Record<string, number> = {
    µm: 0.0001,
    mm: 0.1,
    cm: 1,
    m: 100,
    wf: 31.608,
    zoll: 2.634,
    ft: 30.48,
    in: 2.54,
  };
  if (from in lengthToCm && to in lengthToCm) {
    return { value: round4((value * lengthToCm[from]!) / lengthToCm[to]!), converted: true };
  }

  const pressureToHpa: Record<string, number> = {
    hPa: 1,
    kPa: 10,
    mmHg: 1.33322,
    pl: 3.0075,
  };
  if (from in pressureToHpa && to in pressureToHpa) {
    return { value: round4((value * pressureToHpa[from]!) / pressureToHpa[to]!), converted: true };
  }

  return { value: round4(value), converted: false };
}

function defaultCanonicalUnit(displayUnit: string): string {
  const key = canonicalUnitKey(displayUnit);
  if (key === "°R" || key === "°F" || key === "K") return "°C";
  if (key === "wf" || key === "zoll" || key === "ft" || key === "in" || key === "mm" || key === "m") return "cm";
  if (key === "mmHg" || key === "pl" || key === "kPa") return "hPa";
  return key;
}

function evaluateAlert(
  canonicalValue: number,
  lowThreshold: number | null,
  highThreshold: number | null,
): "normal" | "low" | "high" {
  if (lowThreshold !== null && canonicalValue < lowThreshold) return "low";
  if (highThreshold !== null && canonicalValue > highThreshold) return "high";
  return "normal";
}

function optNumber(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function normalizeRecordedAt(raw: string, slotLabel: string): string {
  const t = raw.trim().replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
    const slotMatch = /^(\d{2}:\d{2})(?::(\d{2}))?$/.exec(slotLabel.trim());
    return slotMatch ? `${t}T${slotMatch[1]}:${slotMatch[2] ?? "00"}Z` : `${t}T00:00:00Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t)) return `${t}:00Z`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(t)) return `${t}Z`;
  return t;
}

function parseSlotsJson(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map((v) => String(v).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

async function queryTelemetry(
  ctx: OperationContext,
  effectiveProjectId: string,
  seriesIdFilter?: string,
  limit = 1000,
): Promise<{ series: Array<Record<string, unknown>>; readings: Array<Record<string, unknown>> }> {
  const seriesRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:telemetry_series}} " +
      "WHERE org_id = :org_id AND project_id = :project_id ORDER BY created_at ASC",
    { org_id: ctx.orgId, project_id: effectiveProjectId },
  );
  const readingRows = seriesIdFilter
    ? await ctx.host.storage.queryRows(
        "SELECT * FROM {{table:telemetry_readings}} " +
          "WHERE org_id = :org_id AND project_id = :project_id AND series_id = :series_id " +
          "ORDER BY recorded_at ASC",
        { org_id: ctx.orgId, project_id: effectiveProjectId, series_id: seriesIdFilter },
      )
    : await ctx.host.storage.queryRows(
        "SELECT * FROM {{table:telemetry_readings}} " +
          "WHERE org_id = :org_id AND project_id = :project_id ORDER BY recorded_at ASC",
        { org_id: ctx.orgId, project_id: effectiveProjectId },
      );

  const seriesNameById = new Map<string, string>();
  const statsBySeries = new Map<
    string,
    {
      count: number;
      min: number | null;
      max: number | null;
      latest: Record<string, unknown> | null;
      low_alerts: number;
      high_alerts: number;
    }
  >();
  for (const s of seriesRows) {
    const sid = String(s.series_id);
    seriesNameById.set(sid, String(s.name));
    statsBySeries.set(sid, { count: 0, min: null, max: null, latest: null, low_alerts: 0, high_alerts: 0 });
  }

  const allReadings = readingRows.map((r) => {
    const sid = String(r.series_id);
    const cv = Number(r.canonical_value);
    const alert = String(r.alert_state || "normal");
    const item = {
      reading_id: String(r.reading_id),
      series_id: sid,
      series_name: seriesNameById.get(sid) ?? sid,
      recorded_at: String(r.recorded_at),
      slot_label: String(r.slot_label ?? ""),
      raw_value: Number(r.raw_value),
      raw_unit: String(r.raw_unit),
      canonical_value: cv,
      canonical_unit: String(r.canonical_unit),
      alert_state: alert,
      note: String(r.note ?? ""),
      logged_by: String(r.logged_by),
      created_at: String(r.created_at),
    };
    const st = statsBySeries.get(sid);
    if (st) {
      st.count += 1;
      if (st.min === null || cv < st.min) st.min = cv;
      if (st.max === null || cv > st.max) st.max = cv;
      st.latest = item;
      if (alert === "low") st.low_alerts += 1;
      if (alert === "high") st.high_alerts += 1;
    }
    return item;
  });

  const series = seriesRows.filter(s=>ctx.asOf?.clock !== "effective" || visibleAt(ctx.asOf,null,s.created_at)||!!statsBySeries.get(String(s.series_id))?.count).map((s) => {
    const sid = String(s.series_id);
    const st = statsBySeries.get(sid)!;
    return {
      series_id: sid,
      name: String(s.name),
      parameter: String(s.parameter),
      display_unit: String(s.display_unit),
      canonical_unit: String(s.canonical_unit),
      location: String(s.location ?? ""),
      schedule_slots: parseSlotsJson(s.schedule_slots_json),
      low_threshold: optNumber(s.low_threshold),
      high_threshold: optNumber(s.high_threshold),
      notes: String(s.notes ?? ""),
      created_by: String(s.created_by),
      created_at: String(s.created_at),
      count: st.count,
      min: st.min,
      max: st.max,
      latest: st.latest,
      low_alerts: st.low_alerts,
      high_alerts: st.high_alerts,
    };
  });

  const sliced = allReadings.length > limit ? allReadings.slice(allReadings.length - limit) : allReadings;
  return { series, readings: sliced };
}

async function handleListTelemetry(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProjectInOrg(ctx, projectId);
  const effectiveProjectId = ctx.projectId ?? projectId;
  const seriesId = typeof args.series_id === "string" && args.series_id.trim() ? args.series_id.trim() : undefined;
  const limit = args.limit !== undefined && args.limit !== null ? Number(args.limit) : 1000;
  return queryTelemetry(ctx, effectiveProjectId, seriesId, limit);
}

async function handleCreateSeries(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProjectInOrg(ctx, projectId);
  const effectiveProjectId = ctx.projectId ?? projectId;
  const name = String(args.name).trim();
  const parameter = typeof args.parameter === "string" && args.parameter.trim() ? args.parameter.trim() : "temperature";
  const displayUnit = canonicalUnitKey(String(args.display_unit));
  const canonicalUnit =
    typeof args.canonical_unit === "string" && args.canonical_unit.trim()
      ? canonicalUnitKey(args.canonical_unit)
      : defaultCanonicalUnit(displayUnit);
  const location = typeof args.location === "string" ? args.location.trim() : "";
  const slots = Array.isArray(args.schedule_slots)
    ? [...new Set(args.schedule_slots.map((s) => String(s ?? "").trim()).filter(Boolean))]
    : [];
  const lowThreshold = optNumber(args.low_threshold);
  const highThreshold = optNumber(args.high_threshold);
  if (lowThreshold !== null && highThreshold !== null && lowThreshold > highThreshold) {
    throw new OperationError("invalid_input", "low_threshold cannot exceed high_threshold.", { statusCode: 422 });
  }
  const notes = typeof args.notes === "string" ? args.notes.trim() : "";
  const seriesId = newUlidId("ser");
  const ts = utcNowIso();

  if (!ctx.dryRun) {
    await ctx.host.storage.executeSql(
      "INSERT INTO {{table:telemetry_series}} " +
        "(series_id, org_id, project_id, name, parameter, display_unit, canonical_unit, location, schedule_slots_json, low_threshold, high_threshold, notes, created_by, created_at) " +
        "VALUES (:series_id, :org_id, :project_id, :name, :parameter, :display_unit, :canonical_unit, :location, :schedule_slots_json, :low_threshold, :high_threshold, :notes, :created_by, :created_at)",
      {
        series_id: seriesId,
        org_id: ctx.orgId,
        project_id: effectiveProjectId,
        name,
        parameter,
        display_unit: displayUnit,
        canonical_unit: canonicalUnit,
        location,
        schedule_slots_json: JSON.stringify(slots),
        low_threshold: lowThreshold,
        high_threshold: highThreshold,
        notes,
        created_by: ctx.actorId,
        created_at: ts,
      },
    );
  }

  return {
    series_id: seriesId,
    name,
    parameter,
    display_unit: displayUnit,
    canonical_unit: canonicalUnit,
    location,
    schedule_slots: slots,
    low_threshold: lowThreshold,
    high_threshold: highThreshold,
    notes,
    created_by: ctx.actorId,
    created_at: ts,
  };
}

async function loadSeriesOrThrow(
  ctx: OperationContext,
  effectiveProjectId: string,
  seriesId: string,
): Promise<Record<string, unknown>> {
  const rows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:telemetry_series}} WHERE org_id = :org_id AND project_id = :project_id AND series_id = :series_id",
    { org_id: ctx.orgId, project_id: effectiveProjectId, series_id: seriesId },
  );
  if (rows.length === 0) {
    throw new OperationError("not_found", `Telemetry series '${seriesId}' not found.`, { statusCode: 404 });
  }
  return rows[0]!;
}

async function handleLogReading(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProjectInOrg(ctx, projectId);
  const effectiveProjectId = ctx.projectId ?? projectId;
  const seriesId = String(args.series_id).trim();
  const series = await loadSeriesOrThrow(ctx, effectiveProjectId, seriesId);

  const rawValue = Number(args.raw_value);
  if (!Number.isFinite(rawValue)) {
    throw new OperationError("invalid_input", "raw_value must be a finite number.", { statusCode: 422 });
  }
  const rawUnit =
    typeof args.raw_unit === "string" && args.raw_unit.trim()
      ? canonicalUnitKey(args.raw_unit)
      : String(series.display_unit);
  const canonicalUnit = String(series.canonical_unit);
  const { value: canonicalValue } = convertUnit(rawValue, rawUnit, canonicalUnit);
  const lowThreshold = optNumber(series.low_threshold);
  const highThreshold = optNumber(series.high_threshold);
  const alertState = evaluateAlert(canonicalValue, lowThreshold, highThreshold);
  const slotLabel = typeof args.slot_label === "string" ? args.slot_label.trim() : "";
  const recordedAt = normalizeRecordedAt(String(args.recorded_at), slotLabel);
  const note = typeof args.note === "string" ? args.note.trim() : "";
  const readingId = newUlidId("rdg");
  const ts = utcNowIso();

  if (!ctx.dryRun) {
    await ctx.host.storage.executeSql(
      "INSERT INTO {{table:telemetry_readings}} " +
        "(reading_id, series_id, org_id, project_id, recorded_at, slot_label, raw_value, raw_unit, canonical_value, canonical_unit, alert_state, note, logged_by, created_at) " +
        "VALUES (:reading_id, :series_id, :org_id, :project_id, :recorded_at, :slot_label, :raw_value, :raw_unit, :canonical_value, :canonical_unit, :alert_state, :note, :logged_by, :created_at)",
      {
        reading_id: readingId,
        series_id: seriesId,
        org_id: ctx.orgId,
        project_id: effectiveProjectId,
        recorded_at: recordedAt,
        slot_label: slotLabel,
        raw_value: rawValue,
        raw_unit: rawUnit,
        canonical_value: canonicalValue,
        canonical_unit: canonicalUnit,
        alert_state: alertState,
        note,
        logged_by: ctx.actorId,
        created_at: ts,
      },
    );
  }

  return {
    reading_id: readingId,
    series_id: seriesId,
    recorded_at: recordedAt,
    slot_label: slotLabel,
    raw_value: rawValue,
    raw_unit: rawUnit,
    canonical_value: canonicalValue,
    canonical_unit: canonicalUnit,
    alert_state: alertState,
    note,
    logged_by: ctx.actorId,
    created_at: ts,
  };
}

async function handleImportReadings(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProjectInOrg(ctx, projectId);
  const effectiveProjectId = ctx.projectId ?? projectId;
  const seriesId = String(args.series_id).trim();
  const series = await loadSeriesOrThrow(ctx, effectiveProjectId, seriesId);
  const rawReadings = Array.isArray(args.readings) ? (args.readings as Array<Record<string, unknown>>) : [];
  if (rawReadings.length === 0 || rawReadings.length > 500) {
    throw new OperationError("invalid_input", "Provide between 1 and 500 readings to import.", { statusCode: 422 });
  }
  const canonicalUnit = String(series.canonical_unit);
  const defaultRawUnit = String(series.display_unit);
  const lowThreshold = optNumber(series.low_threshold);
  const highThreshold = optNumber(series.high_threshold);
  const ts = utcNowIso();

  const prepared = rawReadings.map((r) => {
    const rawValue = Number(r.raw_value);
    if (!Number.isFinite(rawValue)) {
      throw new OperationError("invalid_input", "Each imported reading requires a finite raw_value.", { statusCode: 422 });
    }
    const rawUnit =
      typeof r.raw_unit === "string" && r.raw_unit.trim() ? canonicalUnitKey(r.raw_unit) : defaultRawUnit;
    const { value: canonicalValue } = convertUnit(rawValue, rawUnit, canonicalUnit);
    const alertState = evaluateAlert(canonicalValue, lowThreshold, highThreshold);
    const slotLabel = typeof r.slot_label === "string" ? r.slot_label.trim() : "";
    const recordedAt = normalizeRecordedAt(String(r.recorded_at ?? ""), slotLabel);
    if (!recordedAt) {
      throw new OperationError("invalid_input", "Each imported reading requires recorded_at.", { statusCode: 422 });
    }
    return {
      reading_id: newUlidId("rdg"),
      series_id: seriesId,
      org_id: ctx.orgId,
      project_id: effectiveProjectId,
      recorded_at: recordedAt,
      slot_label: slotLabel,
      raw_value: rawValue,
      raw_unit: rawUnit,
      canonical_value: canonicalValue,
      canonical_unit: canonicalUnit,
      alert_state: alertState,
      note: typeof r.note === "string" ? r.note.trim() : "",
      logged_by: ctx.actorId,
      created_at: ts,
    };
  });

  if (!ctx.dryRun) {
    await ctx.host.storage.transaction(async (tx) => {
      for (const row of prepared) {
        await tx.executeSql(
          "INSERT INTO {{table:telemetry_readings}} " +
            "(reading_id, series_id, org_id, project_id, recorded_at, slot_label, raw_value, raw_unit, canonical_value, canonical_unit, alert_state, note, logged_by, created_at) " +
            "VALUES (:reading_id, :series_id, :org_id, :project_id, :recorded_at, :slot_label, :raw_value, :raw_unit, :canonical_value, :canonical_unit, :alert_state, :note, :logged_by, :created_at)",
          row,
        );
      }
    });
  }

  return {
    imported_count: prepared.length,
    series_id: seriesId,
    low_alerts: prepared.filter((p) => p.alert_state === "low").length,
    high_alerts: prepared.filter((p) => p.alert_state === "high").length,
    dry_run: Boolean(ctx.dryRun),
  };
}

async function handleListAll(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const base = await handleListCalibrations(ctx, args);
  const projectId = String(args.project_id);
  const effectiveProjectId = ctx.projectId ?? projectId;
  const telemetry = await queryTelemetry(ctx, effectiveProjectId);
  return { ...base, ...telemetry };
}

export function createPlugin(): PluginDefinition {
  const readingDescriptor: CoreTypeDescriptor = {
    type_uri: READING_URI,
    kind: "object",
    tabular_supported: true,
    format_hint: "<value> <unit> [@ <temp>°C] [CAL|UNCAL]",
    validator: validateReading,
    tabular_encode: encodeReading,
    tabular_decode: decodeReading,
    wire_schema: READING_WIRE,
    param_schema: READING_PARAMS,
    param_rules: [
      {
        rule: "numeric_order",
        min_field: "min",
        max_field: "max",
        message: "min cannot exceed max.",
      },
    ],
  };

  return definePlugin({
    occurrence: {telemetry_series:"derived",telemetry_readings:["recorded_at"]},
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    typeDescriptors: {
      [READING_URI]: readingDescriptor,
    },
    handlers: {
      "measure.list": handleListAll,
      "measure.list_calibrations": handleListCalibrations,
      "measure.list_profiles": handleListProfiles,
      "measure.log_calibration": handleLogCalibration,
      "measure.list_telemetry": handleListTelemetry,
      "measure.create_series": handleCreateSeries,
      "measure.log_reading": handleLogReading,
      "measure.import_readings": handleImportReadings,
    },
    sqlMigrations: SQL_MIGRATIONS,
  });
}

export const createMeasurePlugin = createPlugin;
export default createPlugin;
