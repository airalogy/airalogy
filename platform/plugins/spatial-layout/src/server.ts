/**
 * Official L2 `airalogy.spatial-layout` Domain Plugin (unified TypeScript, ADR-008).
 *
 * Universal 2D spatial layout engine covering field plots, greenhouse benches,
 * 96/384-well plates, freezer boxes, and animal cage racks. Provides:
 * - Isolated relational schema `plugin_spatial_layout` (`zones`, `slots`)
 * - Area / capacity accounting (`usable_area_m2` vs allocated slots)
 * - Deterministic adjacency conflict detection (`tall ↔ low` shading risk in plots/greenhouses,
 *   and `quarantine / compromised ↔ active` proximity alerts)
 * - Paired-control linkage across zones (e.g. open-field bed ↔ greenhouse insect-free pot)
 * - Atomic batch slot assignment and physical move/transplant audit action
 */

import {
  definePlugin,
  newUlidId,
  OperationError,
  utcNowIso,
  type OperationContext,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";

const ZONE_KINDS = ["field_plot", "greenhouse", "plate", "freezer", "cage_rack", "room"] as const;
const HEIGHT_CLASSES = ["low", "medium", "tall"] as const;
const SLOT_STATUSES = ["empty", "active", "quarantine", "compromised", "reserved"] as const;

export const PLUGIN_MANIFEST: Record<string, unknown> = {
  manifest_version: 1,
  id: "airalogy.spatial-layout",
  version: "1.1.0",
  name: "Spatial Layout & Plot Map",
  description:
    "Universal 2D coordinate layout for field plots, greenhouse benches, assay plates, freezer boxes, and cage racks with capacity budgets, neighbor-conflict detection, and paired-control links.",
  kind: "domain",
  layer: "domain",
  trust_tier: "official_isolated",
  engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
  dependencies: {
    plugins: [{ id: "airalogy.core", version_range: "^1.0.0" }],
    ts_runtime: { execution_mode: "in_process_pure" },
  },
  permissions: {
    host_adapter: ["events:publish", "storage:plugin:read", "storage:plugin:write"],
    contributed_domains: [
      {
        domain_id: "plugin:airalogy.spatial-layout",
        title: "Spatial Layout",
        description: "Manage 2D spatial zones, slot assignments, neighbor alerts, and physical moves.",
      },
    ],
  },
  storage: {
    postgres_schema: "plugin_spatial_layout",
    migrations_dir: "migrations",
    isolation: "schema_strict",
  },
  contributes: {
    extensions: [
      {
        point: "airalogy.core/entity-providers",
        id: "spatial_zone",
        data: {
          entity_type: "spatial.zone",
          title: "Spatial Zones",
          list_operation: "spatial.list_zones",
          items_path: "zones",
          id_field: "zone_id",
          label_field: "name",
          meta_field: "zone_kind",
          org_scoped: false,
        },
      },
      {
        point: "airalogy.core/project-pulse",
        id: "spatial_pulse",
        data: {
          pulse_id: "spatial",
          title: "Spatial Map",
          unit_label: "slots",
          list_operation: "spatial.list_zones",
          items_path: "slots",
          title_field: "label",
          meta_field: "code",
          menu_id: "project_spatial_layout",
          org_scoped: false,
          order: 15,
        },
      },
    ],
    routes: {
      web_routes: [
        {
          path: "/projects/:projectId/spatial-layout",
          entry_esm: "@airalogy/plugin-spatial-layout",
          contract: "dom-mount-v1",
          required_domain: "plugin:airalogy.spatial-layout",
        },
      ],
    },
    menus: [
      {
        id: "project_spatial_layout",
        slot: "project.sidebar",
        group: "research",
        label: "Spatial Map",
        icon: "layout-grid",
        route_path: "/projects/:projectId/spatial-layout",
        order: 265,
      },
    ],
    commands: ["manifests/commands.json"],
  },
};

const SLOT_INPUT_PROPS: Record<string, unknown> = {
  row_idx: { type: "integer", minimum: 0, maximum: 63 },
  col_idx: { type: "integer", minimum: 0, maximum: 63 },
  code: { type: "string", maxLength: 32 },
  label: { type: "string", maxLength: 160 },
  lot_ref: { type: ["string", "null"], maxLength: 128 },
  record_ref: { type: ["string", "null"], maxLength: 128 },
  area_m2: { type: ["number", "null"], minimum: 0 },
  spacing_cm: { type: ["number", "null"], minimum: 0 },
  item_count: { type: ["integer", "null"], minimum: 0 },
  height_class: { enum: [...HEIGHT_CLASSES, null] },
  status: { enum: [...SLOT_STATUSES] },
  paired_slot_id: { type: ["string", "null"], maxLength: 64 },
  note: { type: "string", maxLength: 500 },
};

const MUTATION_POLICY = {
  risk_level: "low",
  idempotency: { required: true, key_field: "request_key", ttl_seconds: 86400 },
  preview: {
    supported: true,
    produces_diff: false,
    bind_digest_kind: "payload_jcs_digest",
    ttl_seconds: 900,
  },
  direct_execution_allowed: true,
  approval_inbox_routing: "global_approval_inbox",
};

export const COMMAND_MANIFEST: Record<string, unknown> = {
  manifest_version: 1,
  plugin_id: "airalogy.spatial-layout",
  operations: [
    {
      id: "spatial.list_zones",
      kind: "query",
      title: "List Spatial Zones & Slot Analytics",
      description:
        "Return all 2D spatial zones, occupied slots, area capacity utilization, height/shading conflicts, quarantine proximity alerts, and paired-control coverage for a project.",
      target_level: "project",
      resource_domain: "plugin:airalogy.spatial-layout",
      minimum_access: "read",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["project_id"],
        properties: {
          project_id: { type: "string", minLength: 1, maxLength: 128 },
        },
      },
      output_schema: { type: "object", required: ["zones", "slots", "summary"] },
      audit: { event_type: "spatial.zones_listed", record_payload_digest: false },
      error_codes: ["insufficient_scope"],
    },
    {
      id: "spatial.create_zone",
      kind: "command",
      title: "Create Spatial Zone",
      description: "Create a 2D spatial container (field plot, greenhouse bench, plate, freezer box, or rack).",
      target_level: "project",
      resource_domain: "plugin:airalogy.spatial-layout",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "name", "rows", "cols"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          name: { type: "string", minLength: 1, maxLength: 160 },
          zone_kind: { enum: [...ZONE_KINDS] },
          length_m: { type: ["number", "null"], minimum: 0 },
          width_m: { type: ["number", "null"], minimum: 0 },
          usable_area_m2: { type: ["number", "null"], minimum: 0 },
          rows: { type: "integer", minimum: 1, maximum: 64 },
          cols: { type: "integer", minimum: 1, maximum: 64 },
          unit_label: { type: "string", maxLength: 32 },
          notes: { type: "string", maxLength: 1000 },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["zone_id", "name"] },
      mutation_policy: MUTATION_POLICY,
      audit: { event_type: "spatial.zone_created", record_payload_digest: true },
      error_codes: ["insufficient_scope", "invalid_input"],
    },
    {
      id: "spatial.upsert_slot",
      kind: "command",
      title: "Assign or Update Spatial Slot",
      description: "Assign a lot, sample, height class, status, or paired control to a 2D grid coordinate.",
      target_level: "project",
      resource_domain: "plugin:airalogy.spatial-layout",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "zone_id", "row_idx", "col_idx"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          zone_id: { type: "string", minLength: 1, maxLength: 64 },
          ...SLOT_INPUT_PROPS,
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["slot_id", "zone_id", "code"] },
      mutation_policy: MUTATION_POLICY,
      audit: { event_type: "spatial.slot_upserted", record_payload_digest: true },
      error_codes: ["insufficient_scope", "invalid_input", "not_found"],
    },
    {
      id: "spatial.batch_upsert_slots",
      kind: "command",
      title: "Batch Assign Spatial Slots",
      description: "Atomically create or update up to 200 spatial slots inside a zone.",
      target_level: "project",
      resource_domain: "plugin:airalogy.spatial-layout",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "zone_id", "slots"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          zone_id: { type: "string", minLength: 1, maxLength: 64 },
          slots: {
            type: "array",
            minItems: 1,
            maxItems: 200,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["row_idx", "col_idx"],
              properties: SLOT_INPUT_PROPS,
            },
          },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["zone_id", "upserted_count"] },
      mutation_policy: MUTATION_POLICY,
      audit: { event_type: "spatial.slots_batch_upserted", record_payload_digest: true },
      error_codes: ["insufficient_scope", "invalid_input", "not_found"],
    },
    {
      id: "spatial.move_slot",
      kind: "command",
      title: "Move / Transplant Slot Occupancy",
      description: "Relocate an occupied slot's assignment to another coordinate (same or different zone) with move provenance.",
      target_level: "project",
      resource_domain: "plugin:airalogy.spatial-layout",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "from_slot_id", "to_zone_id", "to_row_idx", "to_col_idx"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          from_slot_id: { type: "string", minLength: 1, maxLength: 64 },
          to_zone_id: { type: "string", minLength: 1, maxLength: 64 },
          to_row_idx: { type: "integer", minimum: 0, maximum: 63 },
          to_col_idx: { type: "integer", minimum: 0, maximum: 63 },
          reason: { type: "string", maxLength: 300 },
          leave_source_status: { enum: ["empty", "quarantine"] },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["from_slot_id", "to_slot_id"] },
      mutation_policy: MUTATION_POLICY,
      audit: { event_type: "spatial.slot_moved", record_payload_digest: true },
      error_codes: ["insufficient_scope", "invalid_input", "not_found"],
    },
    {
      id: "spatial.delete_zone",
      kind: "command",
      title: "Delete Spatial Zone",
      description: "Remove a spatial zone and its slot assignments.",
      target_level: "project",
      resource_domain: "plugin:airalogy.spatial-layout",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "zone_id"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          zone_id: { type: "string", minLength: 1, maxLength: 64 },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["zone_id", "deleted"] },
      mutation_policy: MUTATION_POLICY,
      audit: { event_type: "spatial.zone_deleted", record_payload_digest: true },
      error_codes: ["insufficient_scope", "not_found"],
    },
  ],
};

export const SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_spatial_layout_relational",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "plugin_spatial_layout"`,
      `CREATE TABLE IF NOT EXISTS "plugin_spatial_layout"."zones" (
        zone_id VARCHAR(64) PRIMARY KEY,
        org_id VARCHAR(128) NOT NULL,
        project_id VARCHAR(128) NOT NULL,
        name VARCHAR(160) NOT NULL,
        zone_kind VARCHAR(32) NOT NULL DEFAULT 'field_plot',
        length_m DOUBLE PRECISION,
        width_m DOUBLE PRECISION,
        usable_area_m2 DOUBLE PRECISION,
        rows INTEGER NOT NULL,
        cols INTEGER NOT NULL,
        unit_label VARCHAR(32) NOT NULL DEFAULT 'plants',
        notes TEXT NOT NULL DEFAULT '',
        created_by VARCHAR(160) NOT NULL,
        created_at VARCHAR(64) NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_spatial_zones_proj"
        ON "plugin_spatial_layout"."zones" (org_id, project_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS "plugin_spatial_layout"."slots" (
        slot_id VARCHAR(64) PRIMARY KEY,
        zone_id VARCHAR(64) NOT NULL,
        org_id VARCHAR(128) NOT NULL,
        project_id VARCHAR(128) NOT NULL,
        row_idx INTEGER NOT NULL,
        col_idx INTEGER NOT NULL,
        code VARCHAR(32) NOT NULL,
        label VARCHAR(160) NOT NULL DEFAULT '',
        lot_ref VARCHAR(128),
        record_ref VARCHAR(128),
        area_m2 DOUBLE PRECISION,
        spacing_cm DOUBLE PRECISION,
        item_count INTEGER,
        height_class VARCHAR(16),
        status VARCHAR(24) NOT NULL DEFAULT 'active',
        paired_slot_id VARCHAR(64),
        metadata_json TEXT NOT NULL DEFAULT '{}',
        updated_by VARCHAR(160) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        CONSTRAINT uq_plugin_spatial_zone_coord UNIQUE (zone_id, row_idx, col_idx)
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_spatial_slots_proj"
        ON "plugin_spatial_layout"."slots" (org_id, project_id, zone_id)`,
    ],
  },
];

function rowLabel(idx: number): string {
  let n = idx + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function defaultSlotCode(rowIdx: number, colIdx: number): string {
  return `${rowLabel(rowIdx)}-${String(colIdx + 1).padStart(2, "0")}`;
}

function safeJson(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function optNum(val: unknown): number | null {
  if (val === undefined || val === null || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function optStr(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const t = val.trim();
  return t ? t : null;
}

interface ZoneRow {
  zone_id: string;
  name: string;
  zone_kind: string;
  length_m: number | null;
  width_m: number | null;
  usable_area_m2: number | null;
  rows: number;
  cols: number;
  unit_label: string;
  notes: string;
  created_by: string;
  created_at: string;
}

function mapZone(r: Record<string, unknown>): ZoneRow {
  return {
    zone_id: String(r.zone_id),
    name: String(r.name),
    zone_kind: String(r.zone_kind || "field_plot"),
    length_m: optNum(r.length_m),
    width_m: optNum(r.width_m),
    usable_area_m2: optNum(r.usable_area_m2),
    rows: Number(r.rows),
    cols: Number(r.cols),
    unit_label: String(r.unit_label || "plants"),
    notes: String(r.notes ?? ""),
    created_by: String(r.created_by),
    created_at: String(r.created_at),
  };
}

function mapSlot(r: Record<string, unknown>) {
  const meta = safeJson(r.metadata_json);
  return {
    slot_id: String(r.slot_id),
    zone_id: String(r.zone_id),
    row_idx: Number(r.row_idx),
    col_idx: Number(r.col_idx),
    code: String(r.code),
    label: String(r.label ?? ""),
    lot_ref: optStr(r.lot_ref),
    record_ref: optStr(r.record_ref),
    area_m2: optNum(r.area_m2),
    spacing_cm: optNum(r.spacing_cm),
    item_count: r.item_count !== null && r.item_count !== undefined ? Number(r.item_count) : null,
    height_class: optStr(r.height_class),
    status: String(r.status || "active"),
    paired_slot_id: optStr(r.paired_slot_id),
    note: typeof meta.note === "string" ? meta.note : "",
    move_history: Array.isArray(meta.move_history) ? meta.move_history : [],
    updated_by: String(r.updated_by),
    updated_at: String(r.updated_at),
  };
}

function computeZoneAnalytics(
  zones: ZoneRow[],
  slots: ReturnType<typeof mapSlot>[],
) {
  const slotsByZone = new Map<string, ReturnType<typeof mapSlot>[]>();
  for (const s of slots) {
    const arr = slotsByZone.get(s.zone_id) ?? [];
    arr.push(s);
    slotsByZone.set(s.zone_id, arr);
  }

  const allShading: Array<Record<string, unknown>> = [];
  const allQuarantine: Array<Record<string, unknown>> = [];
  let totalOccupied = 0;
  let totalItems = 0;
  let totalPaired = 0;
  let totalActive = 0;
  let overCapacityZones = 0;

  const enrichedZones = zones.map((z) => {
    const zSlots = (slotsByZone.get(z.zone_id) ?? []).filter((s) => s.status !== "empty");
    const byCoord = new Map<string, ReturnType<typeof mapSlot>>();
    let allocatedArea = 0;
    let itemSum = 0;
    for (const s of zSlots) {
      byCoord.set(`${s.row_idx}:${s.col_idx}`, s);
      if (s.area_m2 != null) allocatedArea += s.area_m2;
      if (s.item_count != null) itemSum += s.item_count;
      if (s.status === "active") {
        totalActive += 1;
        if (s.paired_slot_id) totalPaired += 1;
      }
    }
    totalOccupied += zSlots.length;
    totalItems += itemSum;

    const isPlantZone = z.zone_kind === "field_plot" || z.zone_kind === "greenhouse";
    const shading: Array<Record<string, unknown>> = [];
    const quarantine: Array<Record<string, unknown>> = [];
    const seenPairs = new Set<string>();
    const dirs = [
      [0, 1],
      [1, 0],
    ] as const;

    for (const s of zSlots) {
      for (const [dr, dc] of dirs) {
        const nb = byCoord.get(`${s.row_idx + dr}:${s.col_idx + dc}`);
        if (!nb) continue;
        const pairKey = [s.slot_id, nb.slot_id].sort().join("|");
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);

        if (
          isPlantZone &&
          ((s.height_class === "tall" && nb.height_class === "low") ||
            (s.height_class === "low" && nb.height_class === "tall"))
        ) {
          const tall = s.height_class === "tall" ? s : nb;
          const low = s.height_class === "low" ? s : nb;
          const item = {
            zone_id: z.zone_id,
            zone_name: z.name,
            a_code: tall.code,
            a_label: tall.label || tall.code,
            b_code: low.code,
            b_label: low.label || low.code,
            message: `${tall.code} (${tall.label || "tall"}) borders ${low.code} (${low.label || "low"}) — shading risk.`,
          };
          shading.push(item);
          allShading.push(item);
        }

        const sRisk = s.status === "quarantine" || s.status === "compromised";
        const nRisk = nb.status === "quarantine" || nb.status === "compromised";
        if ((sRisk && nb.status === "active") || (nRisk && s.status === "active")) {
          const flagged = sRisk ? s : nb;
          const active = sRisk ? nb : s;
          const item = {
            zone_id: z.zone_id,
            zone_name: z.name,
            a_code: flagged.code,
            a_status: flagged.status,
            b_code: active.code,
            b_label: active.label || active.code,
            message: `${active.code} (${active.label || active.code}) is adjacent to ${flagged.status} slot ${flagged.code}.`,
          };
          quarantine.push(item);
          allQuarantine.push(item);
        }
      }
    }

    const grossArea =
      z.length_m != null && z.width_m != null ? Math.round(z.length_m * z.width_m * 100) / 100 : null;
    const allocatedRounded = Math.round(allocatedArea * 100) / 100;
    const overCapacity =
      z.usable_area_m2 != null && allocatedRounded > z.usable_area_m2 + 0.001;
    if (overCapacity) overCapacityZones += 1;

    return {
      ...z,
      gross_area_m2: grossArea,
      total_cells: z.rows * z.cols,
      occupied_count: zSlots.length,
      allocated_area_m2: allocatedRounded,
      item_count_total: itemSum,
      over_capacity: overCapacity,
      shading_conflicts: shading,
      quarantine_alerts: quarantine,
    };
  });

  return {
    zones: enrichedZones,
    summary: {
      zone_count: zones.length,
      occupied_slots: totalOccupied,
      active_slots: totalActive,
      paired_active_slots: totalPaired,
      total_items: totalItems,
      over_capacity_zones: overCapacityZones,
      shading_conflict_count: allShading.length,
      quarantine_alert_count: allQuarantine.length,
      shading_conflicts: allShading,
      quarantine_alerts: allQuarantine,
    },
  };
}

async function upsertOneSlot(
  ctx: OperationContext,
  zone: ZoneRow,
  projectId: string,
  input: Record<string, unknown>,
  nowIso: string,
): Promise<ReturnType<typeof mapSlot>> {
  const rowIdx = Math.floor(Number(input.row_idx));
  const colIdx = Math.floor(Number(input.col_idx));
  if (
    !Number.isFinite(rowIdx) ||
    !Number.isFinite(colIdx) ||
    rowIdx < 0 ||
    colIdx < 0 ||
    rowIdx >= zone.rows ||
    colIdx >= zone.cols
  ) {
    throw new OperationError(
      "invalid_input",
      `Coordinate (${rowIdx}, ${colIdx}) is outside zone '${zone.name}' (${zone.rows}×${zone.cols}).`,
      { statusCode: 422 },
    );
  }
  const existingRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:slots}} WHERE zone_id = :zone_id AND row_idx = :row_idx AND col_idx = :col_idx LIMIT 1",
    { zone_id: zone.zone_id, row_idx: rowIdx, col_idx: colIdx },
  );
  const existing = existingRows[0] ? mapSlot(existingRows[0]) : null;
  const slotId = existing?.slot_id ?? newUlidId("slt");
  const code = optStr(input.code) ?? existing?.code ?? defaultSlotCode(rowIdx, colIdx);
  const label = input.label !== undefined ? String(input.label ?? "").trim() : (existing?.label ?? "");
  const lotRef = input.lot_ref !== undefined ? optStr(input.lot_ref) : (existing?.lot_ref ?? null);
  const recordRef = input.record_ref !== undefined ? optStr(input.record_ref) : (existing?.record_ref ?? null);
  const areaM2 = input.area_m2 !== undefined ? optNum(input.area_m2) : (existing?.area_m2 ?? null);
  const spacingCm = input.spacing_cm !== undefined ? optNum(input.spacing_cm) : (existing?.spacing_cm ?? null);
  const itemCountRaw = input.item_count !== undefined ? optNum(input.item_count) : (existing?.item_count ?? null);
  const itemCount = itemCountRaw !== null ? Math.floor(itemCountRaw) : null;
  const heightClass =
    input.height_class !== undefined ? optStr(input.height_class) : (existing?.height_class ?? null);
  const status =
    typeof input.status === "string" && (SLOT_STATUSES as readonly string[]).includes(input.status)
      ? input.status
      : existing?.status ?? (label || lotRef ? "active" : "empty");
  const pairedSlotId =
    input.paired_slot_id !== undefined ? optStr(input.paired_slot_id) : (existing?.paired_slot_id ?? null);
  const prevMeta = existingRows[0] ? safeJson(existingRows[0].metadata_json) : {};
  const nextMeta: Record<string, unknown> = {
    ...prevMeta,
    ...(input.note !== undefined ? { note: String(input.note ?? "").trim() } : {}),
  };

  if (!ctx.dryRun) {
    if (existing) {
      await ctx.host.storage.executeSql(
        `UPDATE {{table:slots}}
         SET code = :code, label = :label, lot_ref = :lot_ref, record_ref = :record_ref,
             area_m2 = :area_m2, spacing_cm = :spacing_cm, item_count = :item_count,
             height_class = :height_class, status = :status, paired_slot_id = :paired_slot_id,
             metadata_json = :metadata_json, updated_by = :updated_by, updated_at = :updated_at
         WHERE slot_id = :slot_id`,
        {
          slot_id: slotId,
          code,
          label,
          lot_ref: lotRef,
          record_ref: recordRef,
          area_m2: areaM2,
          spacing_cm: spacingCm,
          item_count: itemCount,
          height_class: heightClass,
          status,
          paired_slot_id: pairedSlotId,
          metadata_json: JSON.stringify(nextMeta),
          updated_by: ctx.actorId,
          updated_at: nowIso,
        },
      );
    } else {
      await ctx.host.storage.executeSql(
        `INSERT INTO {{table:slots}}
          (slot_id, zone_id, org_id, project_id, row_idx, col_idx, code, label, lot_ref, record_ref,
           area_m2, spacing_cm, item_count, height_class, status, paired_slot_id, metadata_json,
           updated_by, updated_at)
         VALUES
          (:slot_id, :zone_id, :org_id, :project_id, :row_idx, :col_idx, :code, :label, :lot_ref, :record_ref,
           :area_m2, :spacing_cm, :item_count, :height_class, :status, :paired_slot_id, :metadata_json,
           :updated_by, :updated_at)`,
        {
          slot_id: slotId,
          zone_id: zone.zone_id,
          org_id: ctx.orgId,
          project_id: projectId,
          row_idx: rowIdx,
          col_idx: colIdx,
          code,
          label,
          lot_ref: lotRef,
          record_ref: recordRef,
          area_m2: areaM2,
          spacing_cm: spacingCm,
          item_count: itemCount,
          height_class: heightClass,
          status,
          paired_slot_id: pairedSlotId,
          metadata_json: JSON.stringify(nextMeta),
          updated_by: ctx.actorId,
          updated_at: nowIso,
        },
      );
    }
  }

  return mapSlot({
    slot_id: slotId,
    zone_id: zone.zone_id,
    row_idx: rowIdx,
    col_idx: colIdx,
    code,
    label,
    lot_ref: lotRef,
    record_ref: recordRef,
    area_m2: areaM2,
    spacing_cm: spacingCm,
    item_count: itemCount,
    height_class: heightClass,
    status,
    paired_slot_id: pairedSlotId,
    metadata_json: JSON.stringify(nextMeta),
    updated_by: ctx.actorId,
    updated_at: nowIso,
  });
}

async function requireZone(ctx: OperationContext, projectId: string, zoneId: string): Promise<ZoneRow> {
  const rows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:zones}} WHERE org_id = :org_id AND project_id = :project_id AND zone_id = :zone_id LIMIT 1",
    { org_id: ctx.orgId, project_id: projectId, zone_id: zoneId },
  );
  if (!rows[0]) {
    throw new OperationError("not_found", `Spatial zone '${zoneId}' not found.`, { statusCode: 404 });
  }
  return mapZone(rows[0]);
}

async function handleListZones(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  const zRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:zones}} WHERE org_id = :org_id AND project_id = :project_id ORDER BY created_at ASC",
    { org_id: ctx.orgId, project_id: projectId },
  );
  const sRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:slots}} WHERE org_id = :org_id AND project_id = :project_id ORDER BY row_idx ASC, col_idx ASC",
    { org_id: ctx.orgId, project_id: projectId },
  );
  const zones = zRows.map(mapZone);
  const slots = sRows.map(mapSlot);
  const analytics = computeZoneAnalytics(zones, slots);
  return {
    zones: analytics.zones,
    slots,
    summary: analytics.summary,
  };
}

async function handleCreateZone(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  const zoneId = newUlidId("zon");
  const nowIso = utcNowIso();
  const name = String(args.name).trim();
  const zoneKind = typeof args.zone_kind === "string" ? args.zone_kind : "field_plot";
  const lengthM = optNum(args.length_m);
  const widthM = optNum(args.width_m);
  const usableArea =
    args.usable_area_m2 !== undefined
      ? optNum(args.usable_area_m2)
      : lengthM !== null && widthM !== null
        ? Math.round(lengthM * widthM * 100) / 100
        : null;
  const rows = Math.floor(Number(args.rows));
  const cols = Math.floor(Number(args.cols));
  const unitLabel = optStr(args.unit_label) ?? "plants";
  const notes = typeof args.notes === "string" ? args.notes.trim() : "";

  if (!ctx.dryRun) {
    await ctx.host.storage.executeSql(
      `INSERT INTO {{table:zones}}
        (zone_id, org_id, project_id, name, zone_kind, length_m, width_m, usable_area_m2,
         rows, cols, unit_label, notes, created_by, created_at)
       VALUES
        (:zone_id, :org_id, :project_id, :name, :zone_kind, :length_m, :width_m, :usable_area_m2,
         :rows, :cols, :unit_label, :notes, :created_by, :created_at)`,
      {
        zone_id: zoneId,
        org_id: ctx.orgId,
        project_id: projectId,
        name,
        zone_kind: zoneKind,
        length_m: lengthM,
        width_m: widthM,
        usable_area_m2: usableArea,
        rows,
        cols,
        unit_label: unitLabel,
        notes,
        created_by: ctx.actorId,
        created_at: nowIso,
      },
    );
  }
  return {
    zone_id: zoneId,
    name,
    zone_kind: zoneKind,
    length_m: lengthM,
    width_m: widthM,
    usable_area_m2: usableArea,
    rows,
    cols,
    unit_label: unitLabel,
    notes,
    created_by: ctx.actorId,
    created_at: nowIso,
  };
}

async function handleUpsertSlot(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  const zone = await requireZone(ctx, projectId, String(args.zone_id));
  return upsertOneSlot(ctx, zone, projectId, args, utcNowIso());
}

async function handleBatchUpsertSlots(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  const zone = await requireZone(ctx, projectId, String(args.zone_id));
  const items = Array.isArray(args.slots) ? (args.slots as Array<Record<string, unknown>>) : [];
  const nowIso = utcNowIso();
  const saved: Array<ReturnType<typeof mapSlot>> = [];
  for (const item of items) {
    saved.push(await upsertOneSlot(ctx, zone, projectId, item, nowIso));
  }
  return { zone_id: zone.zone_id, upserted_count: saved.length, slots: saved };
}

async function handleMoveSlot(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  const fromSlotId = String(args.from_slot_id);
  const fromRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:slots}} WHERE org_id = :org_id AND project_id = :project_id AND slot_id = :sid LIMIT 1",
    { org_id: ctx.orgId, project_id: projectId, sid: fromSlotId },
  );
  if (!fromRows[0]) {
    throw new OperationError("not_found", `Source slot '${fromSlotId}' not found.`, { statusCode: 404 });
  }
  const src = mapSlot(fromRows[0]);
  const toZone = await requireZone(ctx, projectId, String(args.to_zone_id));
  const nowIso = utcNowIso();
  const reason = typeof args.reason === "string" ? args.reason.trim() : "Relocated / transplanted";
  const moved = await upsertOneSlot(
    ctx,
    toZone,
    projectId,
    {
      row_idx: args.to_row_idx,
      col_idx: args.to_col_idx,
      label: src.label,
      lot_ref: src.lot_ref,
      record_ref: src.record_ref,
      area_m2: src.area_m2,
      spacing_cm: src.spacing_cm,
      item_count: src.item_count,
      height_class: src.height_class,
      status: src.status === "empty" ? "active" : src.status,
      paired_slot_id: src.paired_slot_id,
      note: src.note ? `${src.note} [Moved from ${src.code}: ${reason}]` : `Moved from ${src.code}: ${reason}`,
    },
    nowIso,
  );
  if (!ctx.dryRun && moved.slot_id !== src.slot_id) {
    const leaveStatus = args.leave_source_status === "quarantine" ? "quarantine" : "empty";
    const meta = safeJson(fromRows[0].metadata_json);
    const hist = Array.isArray(meta.move_history) ? meta.move_history : [];
    hist.push({ at: nowIso, by: ctx.actorId, to_slot_id: moved.slot_id, to_code: moved.code, reason });
    await ctx.host.storage.executeSql(
      `UPDATE {{table:slots}}
       SET label = '', lot_ref = NULL, record_ref = NULL, item_count = NULL, height_class = NULL,
           status = :status, paired_slot_id = NULL, metadata_json = :meta,
           updated_by = :by, updated_at = :at
       WHERE slot_id = :sid`,
      {
        sid: src.slot_id,
        status: leaveStatus,
        meta: JSON.stringify({ ...meta, move_history: hist }),
        by: ctx.actorId,
        at: nowIso,
      },
    );
  }
  return { from_slot_id: src.slot_id, to_slot_id: moved.slot_id, to_code: moved.code };
}

async function handleDeleteZone(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  const zoneId = String(args.zone_id);
  await requireZone(ctx, projectId, zoneId);
  if (!ctx.dryRun) {
    await ctx.host.storage.executeSql(
      "DELETE FROM {{table:slots}} WHERE org_id = :org_id AND project_id = :project_id AND zone_id = :zone_id",
      { org_id: ctx.orgId, project_id: projectId, zone_id: zoneId },
    );
    await ctx.host.storage.executeSql(
      "DELETE FROM {{table:zones}} WHERE org_id = :org_id AND project_id = :project_id AND zone_id = :zone_id",
      { org_id: ctx.orgId, project_id: projectId, zone_id: zoneId },
    );
  }
  return { zone_id: zoneId, deleted: true };
}

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    handlers: {
      "spatial.list_zones": handleListZones,
      "spatial.create_zone": handleCreateZone,
      "spatial.upsert_slot": handleUpsertSlot,
      "spatial.batch_upsert_slots": handleBatchUpsertSlots,
      "spatial.move_slot": handleMoveSlot,
      "spatial.delete_zone": handleDeleteZone,
    },
    sqlMigrations: SQL_MIGRATIONS,
  });
}

export const createSpatialLayoutPlugin = createPlugin;
export default createPlugin;
