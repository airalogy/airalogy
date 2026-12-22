/**
 * Official L1 `airalogy.inventory` Foundation Plugin (ADR-007 + ADR-008).
 * Stock is tracked per project, lot, and location in isolated relational tables inside `plugin_inventory`.
 */

import {
  agentSkillSpec,
  commandsManifest,
  definePlugin,
  projectEvidenceProvider,
  derivedType,
  extension,
  extensionPoint,
  newUlidId,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  utcNowIso,
  type OperationContext,
  type OperationHandler,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";

const evidence = projectEvidenceProvider("inventory", {
  stock: { title: "Stock", table: "stock_items", column: "item_id" },
});

const PLUGIN_ID = "airalogy.inventory";
const RESOURCE_DOMAIN = `plugin:${PLUGIN_ID}`;
const QTY_SCALE = 1_000_000n;
const MAX_QTY_SCALED = 1_000_000_000n * QTY_SCALE;
const DECIMAL_RE = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;

function nonBlankStr(maxLength = 128, minLength = 1): Record<string, unknown> {
  return { type: "string", minLength, maxLength, pattern: "\\S" };
}

const QTY: Record<string, unknown> = { type: "number", minimum: 0, maximum: 1_000_000_000 };
const POSITIVE: Record<string, unknown> = { ...QTY, exclusiveMinimum: 0 };

export const ITEM_PROFILE_EXT_SCHEMA: Record<string, unknown> = objSchema(
  {
    category: nonBlankStr(64),
    features: { type: "array", items: { enum: ["harvest", "living_control"] }, uniqueItems: true },
    title: nonBlankStr(120),
    default_unit: nonBlankStr(32),
    storage_temp: nonBlankStr(64),
    biosafety_level: nonBlankStr(32),
    description: nonBlankStr(400),
  },
  ["category", "title", "default_unit"],
);

const INVENTORY_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_inventory_relational",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "plugin_inventory"`,
      `CREATE TABLE IF NOT EXISTS "plugin_inventory"."stock_items" (
    item_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    item_order INTEGER NOT NULL,
    name VARCHAR(255) NOT NULL,
    unit VARCHAR(64) NOT NULL,
    location VARCHAR(255) NOT NULL,
    lot VARCHAR(255) NOT NULL,
    expires_on VARCHAR(64),
    minimum VARCHAR(64) NOT NULL,
    on_hand VARCHAR(64) NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CONSTRAINT uq_plugin_inventory_lot UNIQUE (project_id, name, location, lot)
)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_inventory_items_proj"
    ON "plugin_inventory"."stock_items" (org_id, project_id, item_order)`,
      `CREATE TABLE IF NOT EXISTS "plugin_inventory"."stock_reservations" (
    reservation_id VARCHAR(64) PRIMARY KEY,
    item_id VARCHAR(64) NOT NULL REFERENCES "plugin_inventory"."stock_items"(item_id),
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    quantity VARCHAR(64) NOT NULL,
    actor VARCHAR(160) NOT NULL,
    expires_at VARCHAR(64),
    note TEXT NOT NULL,
    status VARCHAR(32) NOT NULL,
    created_at VARCHAR(64) NOT NULL
)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_inventory_res_item"
    ON "plugin_inventory"."stock_reservations" (item_id, status)`,
      `CREATE TABLE IF NOT EXISTS "plugin_inventory"."stock_events" (
    event_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    item_id VARCHAR(64) NOT NULL,
    event_order INTEGER NOT NULL,
    action VARCHAR(64) NOT NULL,
    at VARCHAR(64) NOT NULL,
    actor VARCHAR(160) NOT NULL,
    note TEXT NOT NULL,
    event_json TEXT NOT NULL
)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_inventory_events_proj"
    ON "plugin_inventory"."stock_events" (org_id, project_id, event_order)`,
    ],
  },
  {
    id: "0002_inventory_lineage_and_supplier",
    statements: [
      `ALTER TABLE "plugin_inventory"."stock_items" ADD COLUMN supplier VARCHAR(255) NOT NULL DEFAULT ''`,
      `ALTER TABLE "plugin_inventory"."stock_items" ADD COLUMN category VARCHAR(64) NOT NULL DEFAULT 'general'`,
      `ALTER TABLE "plugin_inventory"."stock_items" ADD COLUMN status_tag VARCHAR(64) NOT NULL DEFAULT 'active'`,
      `ALTER TABLE "plugin_inventory"."stock_items" ADD COLUMN parent_item_id VARCHAR(64)`,
      `ALTER TABLE "plugin_inventory"."stock_items" ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}'`,
    ],
  },
];

interface StockReservation {
  id: string;
  quantity: string;
  actor: string;
  expires_at: string | null;
  note: string;
  status: string;
}

function requireCondition(condition: unknown, message: string, forbidden = false): asserts condition {
  if (!condition) {
    throw new OperationError(
      forbidden ? "insufficient_scope" : "invalid_input",
      message,
      { statusCode: forbidden ? 403 : 422 },
    );
  }
}

async function ensureProject(ctx: OperationContext, projectId: string): Promise<void> {
  const project = await ctx.host.coreRead.getProject(projectId);
  requireCondition(project && project.org_id === ctx.orgId, "Project unavailable.", true);
}

/**
 * Parse a non-negative quantity up to 6 decimal places and <= 1e9 into exact micro-units (10^-6).
 */
export function parseQuantity(value: unknown): bigint {
  const invalidMsg = "Use up to six decimal places and at most 1 billion units.";
  let raw: string;
  if (typeof value === "number") {
    requireCondition(Number.isFinite(value), invalidMsg);
    raw = String(value);
  } else if (typeof value === "string") {
    raw = value.trim();
  } else {
    throw new OperationError("invalid_input", invalidMsg, { statusCode: 422 });
  }

  const match = DECIMAL_RE.exec(raw);
  requireCondition(match !== null, invalidMsg);
  const negative = match[1] === "-";
  const intPart = match[2] ?? "";
  const fracPart = match[3] ?? match[4] ?? "";
  const expPart = match[5] !== undefined ? Number.parseInt(match[5], 10) : 0;
  requireCondition(Number.isSafeInteger(expPart), invalidMsg);

  const exponent = expPart - fracPart.length;
  requireCondition(exponent >= -6, invalidMsg);

  const digitsRaw = `${intPart}${fracPart}`.replace(/^0+/, "");
  const digits = digitsRaw.length > 0 ? BigInt(digitsRaw) : 0n;
  requireCondition(!(negative && digits > 0n), invalidMsg);

  if (digits === 0n) {
    return 0n;
  }

  const scaleShift = 6 + exponent;
  requireCondition(scaleShift >= 0 && scaleShift <= 20, invalidMsg);
  const scaled = digits * (10n ** BigInt(scaleShift));
  requireCondition(scaled >= 0n && scaled <= MAX_QTY_SCALED, invalidMsg);
  return scaled;
}

export function formatQuantity(scaled: bigint): string {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const whole = abs / QTY_SCALE;
  const frac = abs % QTY_SCALE;
  const prefix = negative ? "-" : "";
  if (frac === 0n) {
    return `${prefix}${whole.toString()}`;
  }
  const fracStr = frac.toString().padStart(6, "0").replace(/0+$/, "");
  return `${prefix}${whole.toString()}.${fracStr}`;
}

function parseIsoMs(iso: string): number {
  const ms = Date.parse(iso);
  requireCondition(Number.isFinite(ms), `Invalid ISO timestamp '${iso}'.`);
  return ms;
}

function isReservationActive(reservation: StockReservation, atMs: number): boolean {
  return (
    reservation.status === "reserved" &&
    (!reservation.expires_at || parseIsoMs(reservation.expires_at) > atMs)
  );
}

function rowToReservation(row: Record<string, unknown>): StockReservation {
  return {
    id: String(row.reservation_id),
    quantity: String(row.quantity),
    actor: String(row.actor),
    expires_at: row.expires_at !== null && row.expires_at !== undefined ? String(row.expires_at) : null,
    note: String(row.note ?? ""),
    status: String(row.status),
  };
}

const DERIVATION_KINDS = [
  "purchased",
  "selfed_harvest",
  "single_plant_isolation",
  "reciprocal_cross",
  "split",
  "rescue_transplant",
] as const;

const DERIVATION_KIND_SET = new Set<string>(DERIVATION_KINDS);

function normalizeAliases(raw: unknown): string[] {
  if (typeof raw === "string") {
    return [...new Set(raw.split(/[|;,]/).map((s) => s.trim()).filter(Boolean))];
  }
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((s) => String(s ?? "").trim()).filter(Boolean))];
}

function normalizeDerivationKind(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return DERIVATION_KIND_SET.has(v) ? v : null;
}

function normalizeOptNum(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function normalizeTraits(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = String(k).trim();
    const val = String(v ?? "").trim();
    if (!key || !val) continue;
    out[key] = val.slice(0, 160);
    count += 1;
    if (count >= 40) break;
  }
  return out;
}

function mergeProvenanceMetadata(
  base: Record<string, unknown>,
  src: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...base };
  if (src.aliases !== undefined) {
    next.aliases = normalizeAliases(src.aliases);
  }
  if (src.derivation_kind !== undefined) {
    next.derivation_kind = normalizeDerivationKind(src.derivation_kind);
  }
  if (src.ordered_qty !== undefined) {
    next.ordered_qty = normalizeOptNum(src.ordered_qty);
  }
  if (src.rejected_qty !== undefined) {
    next.rejected_qty = normalizeOptNum(src.rejected_qty);
  }
  if (src.rejection_reason !== undefined) {
    const r = typeof src.rejection_reason === "string" ? src.rejection_reason.trim() : "";
    next.rejection_reason = r || null;
  }
  if (src.invoice_ref !== undefined) {
    const inv = typeof src.invoice_ref === "string" ? src.invoice_ref.trim() : "";
    next.invoice_ref = inv || null;
  }
  if (src.traits !== undefined) {
    next.traits = normalizeTraits(src.traits);
  }
  if (src.annual_living_control !== undefined) {
    next.annual_living_control = Boolean(src.annual_living_control);
  }
  if (src.retirement_reason !== undefined) {
    const rr = typeof src.retirement_reason === "string" ? src.retirement_reason.trim() : "";
    next.retirement_reason = rr || null;
  }
  if (src.custody_holder !== undefined) {
    const ch = typeof src.custody_holder === "string" ? src.custody_holder.trim() : "";
    next.custody_holder = ch || null;
  }
  return next;
}

function formatItem(
  row: Record<string, unknown>,
  reservations: ReadonlyArray<StockReservation>,
  atMs: number,
): Record<string, unknown> {
  const activeRes = reservations.filter((r) => isReservationActive(r, atMs));
  let reserved = 0n;
  for (const r of activeRes) {
    reserved += parseQuantity(r.quantity);
  }
  const onHand = parseQuantity(row.on_hand);
  let metadata: Record<string, unknown> = {};
  if (typeof row.metadata_json === "string" && row.metadata_json.trim()) {
    try {
      const parsed = JSON.parse(row.metadata_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      metadata = {};
    }
  }
  return {
    item_id: String(row.item_id),
    name: String(row.name),
    unit: String(row.unit),
    location: String(row.location),
    lot: String(row.lot),
    supplier: typeof row.supplier === "string" ? row.supplier : "",
    category: typeof row.category === "string" && row.category ? row.category : "general",
    status_tag: typeof row.status_tag === "string" && row.status_tag ? row.status_tag : "active",
    parent_item_id:
      row.parent_item_id !== null && row.parent_item_id !== undefined
        ? String(row.parent_item_id)
        : null,
    metadata,
    aliases: normalizeAliases(metadata.aliases),
    derivation_kind: normalizeDerivationKind(metadata.derivation_kind),
    ordered_qty: normalizeOptNum(metadata.ordered_qty),
    rejected_qty: normalizeOptNum(metadata.rejected_qty),
    rejection_reason:
      typeof metadata.rejection_reason === "string" && metadata.rejection_reason.trim()
        ? metadata.rejection_reason.trim()
        : null,
    invoice_ref:
      typeof metadata.invoice_ref === "string" && metadata.invoice_ref.trim()
        ? metadata.invoice_ref.trim()
        : null,
    traits: normalizeTraits(metadata.traits),
    annual_living_control: Boolean(metadata.annual_living_control),
    retirement_reason:
      typeof metadata.retirement_reason === "string" && metadata.retirement_reason.trim()
        ? metadata.retirement_reason.trim()
        : null,
    custody_holder:
      typeof metadata.custody_holder === "string" && metadata.custody_holder.trim()
        ? metadata.custody_holder.trim()
        : null,
    yield_summary:
      metadata.yield_summary && typeof metadata.yield_summary === "object" && !Array.isArray(metadata.yield_summary)
        ? (metadata.yield_summary as Record<string, unknown>)
        : null,
    expires_on: row.expires_on !== null && row.expires_on !== undefined ? String(row.expires_on) : null,
    minimum: String(row.minimum),
    on_hand: String(row.on_hand),
    reserved: formatQuantity(reserved),
    available: formatQuantity(onHand - reserved),
    reservations: activeRes,
  };
}

function stockDescriptor(row: Record<string, unknown>) {
  const { category, supplier, minimum, parent_item_id, expires_on, metadata_json } = row;
  return { category, supplier, minimum, parent_item_id, expires_on, metadata_json };
}

async function overview(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const atMs = ctx.asOf ? Date.parse(ctx.asOf.until) : Date.now();
  const params = { org_id: ctx.orgId, project_id: ctx.projectId };

  const itemRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:stock_items}} " +
      "WHERE org_id = :org_id AND project_id = :project_id ORDER BY item_order ASC",
    params,
  );
  const resRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:stock_reservations}} " +
      "WHERE org_id = :org_id AND project_id = :project_id ORDER BY created_at ASC",
    params,
  );

  const resByItem = new Map<string, StockReservation[]>();
  for (const r of resRows) {
    const itemId = String(r.item_id);
    const list = resByItem.get(itemId) ?? [];
    list.push(rowToReservation(r));
    resByItem.set(itemId, list);
  }

  const eventRows = await ctx.host.storage.queryRows(
    "SELECT event_json FROM {{table:stock_events}} " +
      "WHERE org_id = :org_id AND project_id = :project_id ORDER BY event_order DESC",
    params,
  );

  const events = eventRows.map((r) => JSON.parse(String(r.event_json)) as Record<string, unknown>);
  let items;
  if (ctx.asOf?.clock === "effective") {
    // Rebuild each balance and hold with the movements known at the cutoff.
    // Legacy create events omitted the category. It is invariant only for lots
    // with no subsequent edits. Never use current balances, labels or statuses.
    const edited = new Set(events.filter((e) => e.action === "update_lot").map((e) => e.item_id));
    const category = new Map(itemRows.filter((i) => !edited.has(i.item_id)).map((i) => [i.item_id, i.category]));
    const holds = new Map(resRows.map((r) => [r.reservation_id, r]));
    const active = new Map<unknown, StockReservation & { item: unknown }>();
    const state = new Map<unknown, Record<string, unknown>>();
    const stamp = (e: Record<string, unknown>) =>
      Date.parse(String(e.at || e.logged_at));
    const ordered = [...events].reverse().sort((a, b) => stamp(a) - stamp(b));
    for (const e of ordered) {
      if (!e.item_id || e.after == null) continue;
      const row: Record<string, unknown> = {
        item_id: e.item_id,
        minimum: "0",
        lot: "",
        category: category.get(e.item_id),
        ...state.get(e.item_id),
        ...(e.descriptor as Record<string, unknown>),
        on_hand: e.after,
      };
      for (const key of ["name", "location", "unit", "lot", "status_tag"]) if (e[key] != null) row[key] = e[key];
      state.set(e.item_id, row);
      if (e.destination_id && e.destination_balance != null)
        state.set(e.destination_id, {
          ...row,
          ...state.get(e.destination_id),
          item_id: e.destination_id,
          location: e.destination,
          on_hand: e.destination_balance,
        });
      if (e.reservation_id) {
        const hold = holds.get(e.reservation_id);
        if (e.action === "reserve" && hold)
          active.set(e.reservation_id, { ...rowToReservation(hold), status: "reserved", item: e.item_id });
        else active.delete(e.reservation_id);
      }
    }
    items = [...state.values()].map((row) =>
      formatItem(
        row,
        [...active.values()].filter((h) => h.item === row.item_id),
        atMs,
      ),
    );
  } else {
    items = itemRows.map((row) => formatItem(row, resByItem.get(String(row.item_id)) ?? [], atMs));
  }
  const profiles = ctx.host.extensions.list("airalogy.inventory/item-profiles").map((e) => ({
    plugin_id: e.plugin_id,
    id: e.id,
    ...e.data,
  }));

  return { items, events, profiles, revision: events.length };
}

async function verifyLotStep(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const stepParams = (args.step_params as Record<string, unknown> | undefined) ?? {};
  const itemId = stepParams.item_id;
  requireCondition(
    typeof itemId === "string" && itemId.trim().length > 0,
    "Select an inventory lot before completing this step.",
  );

  const rows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:stock_items}} " +
      "WHERE org_id = :org_id AND project_id = :project_id AND item_id = :item_id",
    { org_id: ctx.orgId, project_id: ctx.projectId, item_id: itemId },
  );
  requireCondition(rows.length > 0, `Unknown inventory lot '${itemId}'.`);
  const row = rows[0]!;

  const resRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:stock_reservations}} " +
      "WHERE org_id = :org_id AND project_id = :project_id AND item_id = :item_id",
    { org_id: ctx.orgId, project_id: ctx.projectId, item_id: itemId },
  );
  const formatted = formatItem(row, resRows.map(rowToReservation), Date.now());
  requireCondition(
    parseQuantity(formatted.available) > 0n,
    "Selected inventory lot has zero available balance.",
  );

  return {
    item_id: formatted.item_id,
    available: formatted.available,
    receipt: {
      inventory_lot: {
        item_id: formatted.item_id,
        name: formatted.name,
        lot: formatted.lot,
        available: formatted.available,
        unit: formatted.unit,
      },
    },
  };
}

type InventoryAction =
  | "create"
  | "update_lot"
  | "receive"
  | "adjust"
  | "reserve"
  | "release"
  | "consume"
  | "transfer";

const VALID_CATEGORIES = new Set([
  "general",
  "seed_lot",
  "reagent",
  "plasmid",
  "cell_line",
  "consumable",
  "specimen",
]);

const VALID_STATUS_TAGS = new Set([
  "active",
  "trial",
  "verified_pure",
  "quarantined",
  "identity_compromised",
  "retired",
  "archived",
]);

const PROTECTED_FROM_COMPROMISED = new Set(["active", "trial", "verified_pure"]);

const categorySchema = { type: "string", pattern: "^[a-z][a-z0-9_.-]{0,63}$" };
function normalizeCategory(ctx: OperationContext, raw: unknown): string {
  if (raw === undefined) return "general";
  const val = String(raw);
  const declared = VALID_CATEGORIES.has(val) || [lotViews, "airalogy.inventory/item-profiles"].some(
    point => ctx.host.extensions.list(point).some(e => e.data.category === val),
  );
  requireCondition(declared, "Unknown or disabled stock category.");
  return val;
}

function normalizeStatusTag(raw: unknown): string {
  const val = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return VALID_STATUS_TAGS.has(val) ? val : "active";
}

function normalizeMetadata(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as Record<string, unknown>;
}

function normalizeOccurredAt(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return `${trimmed}T09:00:00Z`;
  return trimmed;
}

async function applyAction(
  ctx: OperationContext,
  args: Record<string, unknown>,
  action: InventoryAction,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const atMs = Date.now();
  const ts = utcNowIso();
  let qty = parseQuantity(args.quantity ?? 0);

  let linkedRecord: Record<string, unknown> | null = null;
  if (action === "consume") {
    requireCondition(
      !(args.quantity !== undefined && args.reservation_id !== undefined),
      "Use a quantity or a reservation.",
    );
    requireCondition(args.revision === undefined || !!args.record_id, "A revision requires a record.");
    if (typeof args.record_id === "string" && args.record_id) {
      const rec = await ctx.host.coreRead.getRecord(ctx.projectId!, args.record_id, args.revision as number | undefined);
      requireCondition(rec && rec.state === "committed", "Select a committed project record.");
      linkedRecord = {
        record_id: rec.record_id,
        revision: rec.revision,
        digest: rec.digest,
      };
    }
  }

  const eventAt = normalizeOccurredAt(args.occurred_at) ?? ts;
  const event: Record<string, unknown> = {
    id: newUlidId("move"),
    action,
    at: eventAt,
    logged_at: ts,
    actor: ctx.actorId,
    note: typeof args.note === "string" ? args.note : "",
  };
  if (linkedRecord) {
    Object.assign(event, linkedRecord);
  }

  const scope = { org_id: ctx.orgId, project_id: ctx.projectId };
  const conflict = new OperationError(
    "revision_conflict",
    "Changes detected. Refresh and retry.",
    { statusCode: 409 },
  );

  let itemRow!: Record<string, unknown>;
  let itemReservations: StockReservation[] = [];

  await ctx.host.storage.transaction(async (tx) => {
    let before: bigint;
    if (action === "create") {
      const name = String(args.name).trim();
      const unit = String(args.unit).trim();
      const location = String(args.location).trim();
      const lot = typeof args.lot === "string" ? args.lot.trim() : "";
      const supplier = typeof args.supplier === "string" ? args.supplier.trim() : "";
      const category = normalizeCategory(ctx, args.category);
      const statusTag = normalizeStatusTag(args.status_tag);
      const parentItemId =
        typeof args.parent_item_id === "string" && args.parent_item_id.trim()
          ? args.parent_item_id.trim()
          : null;
      const metadata = mergeProvenanceMetadata(normalizeMetadata(args.metadata), args);

      if (parentItemId) {
        const parentRows = await tx.queryRows(
          "SELECT item_id FROM {{table:stock_items}} " +
            "WHERE org_id = :org_id AND project_id = :project_id AND item_id = :parent_id",
          { ...scope, parent_id: parentItemId },
        );
        requireCondition(parentRows.length > 0, `Unknown parent inventory lot '${parentItemId}'.`);
      }

      const dup = await tx.queryRows(
        "SELECT item_id FROM {{table:stock_items}} " +
          "WHERE org_id = :org_id AND project_id = :project_id " +
          "AND name = :name AND location = :location AND lot = :lot",
        { ...scope, name, location, lot },
      );
      requireCondition(
        dup.length === 0,
        "This item already exists here. Receive stock against the existing lot.",
      );

      const ordRows = await tx.queryRows(
        "SELECT COALESCE(MAX(item_order), 0) AS max_ord FROM {{table:stock_items}} " +
          "WHERE org_id = :org_id AND project_id = :project_id",
        scope,
      );
      const nextOrder = Number(ordRows[0]?.max_ord ?? 0) + 1;
      const itemId = newUlidId("stock");
      const onHandStr = formatQuantity(qty);
      itemRow = {
        item_id: itemId,
        org_id: ctx.orgId,
        project_id: ctx.projectId,
        item_order: nextOrder,
        name,
        unit,
        location,
        lot,
        supplier,
        category,
        status_tag: statusTag,
        parent_item_id: parentItemId,
        metadata_json: JSON.stringify(metadata),
        expires_on: typeof args.expires_on === "string" ? args.expires_on : null,
        minimum: formatQuantity(parseQuantity(args.minimum ?? 0)),
        on_hand: onHandStr,
        revision: 1,
        created_at: ts,
        updated_at: ts,
      };
      await tx.executeSql(
        "INSERT INTO {{table:stock_items}} " +
          "(item_id, org_id, project_id, item_order, name, unit, location, lot, supplier, category, status_tag, parent_item_id, metadata_json, expires_on, " +
          "minimum, on_hand, revision, created_at, updated_at) " +
          "VALUES (:item_id, :org_id, :project_id, :item_order, :name, :unit, :location, :lot, :supplier, :category, :status_tag, :parent_item_id, :metadata_json, " +
          ":expires_on, :minimum, :on_hand, :revision, :created_at, :updated_at)",
        itemRow,
      );
      before = 0n;
      itemReservations = [];
    } else if (action === "update_lot") {
      const rows = await tx.queryRows(
        "SELECT * FROM {{table:stock_items}} " +
          "WHERE org_id = :org_id AND project_id = :project_id AND item_id = :item_id",
        { ...scope, item_id: String(args.item_id) },
      );
      requireCondition(rows.length > 0, "Unknown inventory item.");
      itemRow = { ...rows[0]! };
      const resRows = await tx.queryRows(
        "SELECT * FROM {{table:stock_reservations}} " +
          "WHERE org_id = :org_id AND project_id = :project_id AND item_id = :item_id ORDER BY created_at ASC",
        { ...scope, item_id: String(itemRow.item_id) },
      );
      itemReservations = resRows.map(rowToReservation);
      before = parseQuantity(itemRow.on_hand);
      qty = 0n;

      const nextSupplier =
        typeof args.supplier === "string" ? args.supplier.trim() : String(itemRow.supplier ?? "");
      const nextCategory =
        args.category !== undefined && args.category !== itemRow.category
          ? normalizeCategory(ctx, args.category)
          : String(itemRow.category ?? "general");
      const prevStatusTag = String(itemRow.status_tag ?? "active");
      const nextStatusTag =
        args.status_tag !== undefined ? normalizeStatusTag(args.status_tag) : prevStatusTag;
      if (prevStatusTag === "identity_compromised" && PROTECTED_FROM_COMPROMISED.has(nextStatusTag)) {
        throw new OperationError(
          "invalid_input",
          "An identity_compromised lot cannot be restored to active, trial, or verified_pure status.",
          { statusCode: 422 },
        );
      }
      const nextLocation =
        typeof args.location === "string" && args.location.trim()
          ? args.location.trim()
          : String(itemRow.location);
      const nextMinimum =
        args.minimum !== undefined ? formatQuantity(parseQuantity(args.minimum)) : String(itemRow.minimum);
      const nextExpires =
        args.expires_on !== undefined
          ? (typeof args.expires_on === "string" && args.expires_on.trim() ? args.expires_on.trim() : null)
          : (itemRow.expires_on ?? null);
      let nextParent = itemRow.parent_item_id ? String(itemRow.parent_item_id) : null;
      if (args.parent_item_id !== undefined) {
        nextParent =
          typeof args.parent_item_id === "string" && args.parent_item_id.trim()
            ? args.parent_item_id.trim()
            : null;
        if (nextParent) {
          requireCondition(nextParent !== String(itemRow.item_id), "A lot cannot be its own parent.");
          const pRows = await tx.queryRows(
            "SELECT item_id FROM {{table:stock_items}} " +
              "WHERE org_id = :org_id AND project_id = :project_id AND item_id = :pid",
            { ...scope, pid: nextParent },
          );
          requireCondition(pRows.length > 0, `Unknown parent inventory lot '${nextParent}'.`);
        }
      }
      const prevMeta = formatItem(itemRow, [], atMs).metadata as Record<string, unknown>;
      const mergedBase =
        args.metadata !== undefined ? { ...prevMeta, ...normalizeMetadata(args.metadata) } : prevMeta;
      const nextMeta = mergeProvenanceMetadata(mergedBase, args);

      const updatedMeta = await tx.executeSql(
        "UPDATE {{table:stock_items}} SET supplier = :supplier, category = :category, status_tag = :status_tag, " +
          "location = :location, minimum = :minimum, expires_on = :expires_on, parent_item_id = :parent_item_id, " +
          "metadata_json = :metadata_json, revision = revision + 1, updated_at = :ts " +
          "WHERE item_id = :item_id AND project_id = :project_id AND revision = :expected_rev",
        {
          supplier: nextSupplier,
          category: nextCategory,
          status_tag: nextStatusTag,
          location: nextLocation,
          minimum: nextMinimum,
          expires_on: nextExpires,
          parent_item_id: nextParent,
          metadata_json: JSON.stringify(nextMeta),
          ts,
          item_id: String(itemRow.item_id),
          project_id: ctx.projectId,
          expected_rev: Number(itemRow.revision),
        },
      );
      if (updatedMeta !== 1) throw conflict;
      itemRow.supplier = nextSupplier;
      itemRow.category = nextCategory;
      itemRow.status_tag = nextStatusTag;
      itemRow.location = nextLocation;
      itemRow.minimum = nextMinimum;
      itemRow.expires_on = nextExpires;
      itemRow.parent_item_id = nextParent;
      itemRow.metadata_json = JSON.stringify(nextMeta);
      event.status_tag = nextStatusTag;
      event.supplier = nextSupplier;
    } else {
      const rows = await tx.queryRows(
        "SELECT * FROM {{table:stock_items}} " +
          "WHERE org_id = :org_id AND project_id = :project_id AND item_id = :item_id",
        { ...scope, item_id: String(args.item_id) },
      );
      requireCondition(rows.length > 0, "Unknown inventory item.");
      itemRow = { ...rows[0]! };

      const resRows = await tx.queryRows(
        "SELECT * FROM {{table:stock_reservations}} " +
          "WHERE org_id = :org_id AND project_id = :project_id AND item_id = :item_id ORDER BY created_at ASC",
        { ...scope, item_id: String(itemRow.item_id) },
      );
      itemReservations = resRows.map(rowToReservation);
      before = parseQuantity(itemRow.on_hand);
      if (["reserve", "consume"].includes(action)) {
        requireCondition(
          !["quarantined", "retired", "archived", "identity_compromised"].includes(
            String(itemRow.status_tag),
          ),
          "This lot is on hold or retired.",
        );
      }
      const available = parseQuantity(formatItem(itemRow, itemReservations, atMs).available);
      let after = before;

      if (action === "receive") {
        after += qty;
      } else if (action === "adjust") {
        after = qty;
        requireCondition(
          after >= before - available,
          "Release reservations before reducing the balance.",
        );
      } else if (action === "reserve") {
        requireCondition(qty <= available, "Insufficient unreserved stock.");
        const expiry = typeof args.expires_at === "string" ? args.expires_at : null;
        requireCondition(!expiry || parseIsoMs(expiry) > atMs, "Expiry must be in the future.");
        const resId = newUlidId("hold");
        const qtyStr = formatQuantity(qty);
        const resObj: StockReservation = {
          id: resId,
          quantity: qtyStr,
          actor: ctx.actorId,
          expires_at: expiry,
          note: String(event.note),
          status: "reserved",
        };
        await tx.executeSql(
          "INSERT INTO {{table:stock_reservations}} " +
            "(reservation_id, item_id, org_id, project_id, quantity, actor, expires_at, note, status, created_at) " +
            "VALUES (:reservation_id, :item_id, :org_id, :project_id, :quantity, :actor, :expires_at, :note, :status, :created_at)",
          {
            reservation_id: resId,
            item_id: String(itemRow.item_id),
            org_id: ctx.orgId,
            project_id: ctx.projectId,
            quantity: qtyStr,
            actor: ctx.actorId,
            expires_at: expiry,
            note: String(event.note),
            status: "reserved",
            created_at: ts,
          },
        );
        itemReservations.push(resObj);
        event.reservation_id = resId;
      } else if (
        (action === "release" || action === "consume") &&
        typeof args.reservation_id === "string" &&
        args.reservation_id.length > 0
      ) {
        const hold = itemReservations.find((r) => r.id === args.reservation_id);
        requireCondition(hold && isReservationActive(hold, atMs), "Reservation is no longer active.");
        qty = parseQuantity(hold.quantity);
        const nextStatus = action === "release" ? "released" : "consumed";
        const updatedRes = await tx.executeSql(
          "UPDATE {{table:stock_reservations}} SET status = :next_status " +
            "WHERE reservation_id = :res_id AND item_id = :item_id AND status = 'reserved'",
          {
            next_status: nextStatus,
            res_id: hold.id,
            item_id: String(itemRow.item_id),
          },
        );
        if (updatedRes !== 1) {
          throw conflict;
        }
        hold.status = nextStatus;
        event.reservation_id = hold.id;
        if (action === "consume") {
          after -= qty;
        }
      } else if (action === "consume" || action === "transfer") {
        requireCondition(qty > 0n && qty <= available, "Check the available stock and quantity.");
        after -= qty;
        if (action === "transfer") {
          const dest = String(args.destination).trim();
          requireCondition(dest !== String(itemRow.location), "Choose a different location.");
          const targetRows = await tx.queryRows(
            "SELECT * FROM {{table:stock_items}} " +
              "WHERE org_id = :org_id AND project_id = :project_id " +
              "AND location = :location AND name = :name AND lot = :lot",
            {
              ...scope,
              location: dest,
              name: String(itemRow.name),
              lot: String(itemRow.lot),
            },
          );
          let destId: string;
          let destBalance: string;
          if (targetRows.length === 0) {
            const ordRows = await tx.queryRows(
              "SELECT COALESCE(MAX(item_order), 0) AS max_ord FROM {{table:stock_items}} " +
                "WHERE org_id = :org_id AND project_id = :project_id",
              scope,
            );
            destId = newUlidId("stock");
            destBalance = formatQuantity(qty);
            await tx.executeSql(
              "INSERT INTO {{table:stock_items}} " +
                "(item_id, org_id, project_id, item_order, name, unit, location, lot, expires_on, " +
                "minimum, on_hand, revision, created_at, updated_at) " +
                "VALUES (:item_id, :org_id, :project_id, :item_order, :name, :unit, :location, :lot, " +
                ":expires_on, :minimum, :on_hand, 1, :ts, :ts)",
              {
                ...scope,
                item_id: destId,
                item_order: Number(ordRows[0]?.max_ord ?? 0) + 1,
                name: String(itemRow.name),
                unit: String(itemRow.unit),
                location: dest,
                lot: String(itemRow.lot),
                expires_on: itemRow.expires_on ?? null,
                minimum: String(itemRow.minimum),
                on_hand: destBalance,
                ts,
              },
            );
          } else {
            const target = targetRows[0]!;
            requireCondition(
              String(target.unit) === String(itemRow.unit) &&
                (target.expires_on ?? null) === (itemRow.expires_on ?? null),
              "Destination lot has a different unit or expiry date.",
            );
            destId = String(target.item_id);
            const nextDestQty = parseQuantity(target.on_hand) + qty;
            requireCondition(
              nextDestQty <= MAX_QTY_SCALED,
              "Use up to six decimal places and at most 1 billion units.",
            );
            destBalance = formatQuantity(nextDestQty);
            const updatedDest = await tx.executeSql(
              "UPDATE {{table:stock_items}} " +
                "SET on_hand = :on_hand, revision = revision + 1, updated_at = :ts " +
                "WHERE item_id = :item_id AND revision = :expected_rev",
              {
                on_hand: destBalance,
                ts,
                item_id: destId,
                expected_rev: Number(target.revision),
              },
            );
            if (updatedDest !== 1) {
              throw conflict;
            }
          }
          event.destination = dest;
          event.destination_id = destId;
          event.destination_balance = destBalance;
        }
      }

      requireCondition(
        after >= 0n && after <= MAX_QTY_SCALED,
        "Use up to six decimal places and at most 1 billion units.",
      );
      const afterStr = formatQuantity(after);
      const updatedSrc = await tx.executeSql(
        "UPDATE {{table:stock_items}} " +
          "SET on_hand = :on_hand, revision = revision + 1, updated_at = :ts " +
          "WHERE item_id = :item_id AND project_id = :project_id AND revision = :expected_rev",
        {
          on_hand: afterStr,
          ts,
          item_id: String(itemRow.item_id),
          project_id: ctx.projectId,
          expected_rev: Number(itemRow.revision),
        },
      );
      if (updatedSrc !== 1) {
        throw conflict;
      }
      itemRow.on_hand = afterStr;
    }

    event.descriptor = stockDescriptor(itemRow);
    event.lot = String(itemRow.lot);
    event.status_tag = String(itemRow.status_tag);
    event.item_id = String(itemRow.item_id);
    event.name = String(itemRow.name);
    event.location = String(itemRow.location);
    event.unit = String(itemRow.unit);
    event.quantity = formatQuantity(qty);
    event.before = formatQuantity(before);
    event.after = String(itemRow.on_hand);

    const evOrdRows = await tx.queryRows(
      "SELECT COALESCE(MAX(event_order), 0) AS max_ev FROM {{table:stock_events}} " +
        "WHERE org_id = :org_id AND project_id = :project_id",
      scope,
    );
    await tx.executeSql(
      "INSERT INTO {{table:stock_events}} " +
        "(event_id, org_id, project_id, item_id, event_order, action, at, actor, note, event_json) " +
        "VALUES (:event_id, :org_id, :project_id, :item_id, :event_order, :action, :at, :actor, :note, :event_json)",
      {
        event_id: String(event.id),
        org_id: ctx.orgId,
        project_id: ctx.projectId,
        item_id: String(itemRow.item_id),
        event_order: Number(evOrdRows[0]?.max_ev ?? 0) + 1,
        action,
        at: String(event.at),
        actor: ctx.actorId,
        note: String(event.note),
        event_json: JSON.stringify(event),
      },
    );
  });

  return { item: formatItem(itemRow, itemReservations, atMs), event };
}

async function importLotsBatch(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const rawItems = Array.isArray(args.items) ? (args.items as Array<Record<string, unknown>>) : [];
  requireCondition(rawItems.length >= 1 && rawItems.length <= 200, "Provide between 1 and 200 lots to import.");
  const onDuplicate = args.on_duplicate === "skip" ? "skip" : "reject";
  const scope = { org_id: ctx.orgId, project_id: ctx.projectId };
  const ts = utcNowIso();
  const atMs = Date.now();

  if (ctx.dryRun) {
    return { dry_run: true, count: rawItems.length };
  }

  const created: Array<Record<string, unknown>> = [];
  const skipped: string[] = [];

  await ctx.host.storage.transaction(async (tx) => {
    const ordRows = await tx.queryRows(
      "SELECT COALESCE(MAX(item_order), 0) AS max_ord FROM {{table:stock_items}} WHERE org_id = :org_id AND project_id = :project_id",
      scope,
    );
    let nextOrder = Number(ordRows[0]?.max_ord ?? 0);
    const evOrdRows = await tx.queryRows(
      "SELECT COALESCE(MAX(event_order), 0) AS max_ev FROM {{table:stock_events}} WHERE org_id = :org_id AND project_id = :project_id",
      scope,
    );
    let nextEvOrder = Number(evOrdRows[0]?.max_ev ?? 0);

    for (const raw of rawItems) {
      const name = String(raw.name ?? "").trim();
      const unit = String(raw.unit ?? "").trim() || "units";
      const location = String(raw.location ?? "").trim() || "Unassigned";
      const lot = typeof raw.lot === "string" ? raw.lot.trim() : "";
      requireCondition(Boolean(name), "Each imported row requires a non-empty name.");

      const dup = await tx.queryRows(
        "SELECT item_id FROM {{table:stock_items}} " +
          "WHERE org_id = :org_id AND project_id = :project_id " +
          "AND name = :name AND location = :location AND lot = :lot",
        { ...scope, name, location, lot },
      );
      if (dup.length > 0) {
        if (onDuplicate === "skip") {
          skipped.push(`${name} (${lot || location})`);
          continue;
        }
        throw new OperationError(
          "invalid_input",
          `Duplicate stock lot in batch: '${name}' at '${location}' (${lot || "default"}).`,
          { statusCode: 422 },
        );
      }

      const qtyScaled = parseQuantity(raw.quantity ?? 0);
      const minScaled = parseQuantity(raw.minimum ?? 0);
      const supplier = typeof raw.supplier === "string" ? raw.supplier.trim() : "";
      const category = normalizeCategory(ctx, raw.category);
      const statusTag = normalizeStatusTag(raw.status_tag);
      const parentItemId =
        typeof raw.parent_item_id === "string" && raw.parent_item_id.trim()
          ? raw.parent_item_id.trim()
          : null;
      const metadata = mergeProvenanceMetadata(normalizeMetadata(raw.metadata), raw);
      const itemId = newUlidId("stock");
      nextOrder += 1;
      const rowObj: Record<string, unknown> = {
        item_id: itemId,
        org_id: ctx.orgId,
        project_id: ctx.projectId,
        item_order: nextOrder,
        name,
        unit,
        location,
        lot,
        supplier,
        category,
        status_tag: statusTag,
        parent_item_id: parentItemId,
        metadata_json: JSON.stringify(metadata),
        expires_on: typeof raw.expires_on === "string" && raw.expires_on.trim() ? raw.expires_on.trim() : null,
        minimum: formatQuantity(minScaled),
        on_hand: formatQuantity(qtyScaled),
        revision: 1,
        created_at: ts,
        updated_at: ts,
      };
      await tx.executeSql(
        "INSERT INTO {{table:stock_items}} " +
          "(item_id, org_id, project_id, item_order, name, unit, location, lot, supplier, category, status_tag, parent_item_id, metadata_json, expires_on, " +
          "minimum, on_hand, revision, created_at, updated_at) " +
          "VALUES (:item_id, :org_id, :project_id, :item_order, :name, :unit, :location, :lot, :supplier, :category, :status_tag, :parent_item_id, :metadata_json, " +
          ":expires_on, :minimum, :on_hand, :revision, :created_at, :updated_at)",
        rowObj,
      );

      nextEvOrder += 1;
      const evId = newUlidId("move");
      const evNote = typeof raw.note === "string" ? raw.note.trim() : "Batch imported";
      const evAt = normalizeOccurredAt(raw.occurred_at ?? args.occurred_at) ?? ts;
      const ev = {
        id: evId,
        action: "import",
        descriptor: stockDescriptor(rowObj),
        at: evAt,
        logged_at: ts,
        lot,
        status_tag: statusTag,
        actor: ctx.actorId,
        note: evNote,
        item_id: itemId,
        name,
        location,
        unit,
        quantity: formatQuantity(qtyScaled),
        before: "0",
        after: formatQuantity(qtyScaled),
      };
      await tx.executeSql(
        "INSERT INTO {{table:stock_events}} " +
          "(event_id, org_id, project_id, item_id, event_order, action, at, actor, note, event_json) " +
          "VALUES (:event_id, :org_id, :project_id, :item_id, :event_order, :action, :at, :actor, :note, :event_json)",
        {
          event_id: evId,
          org_id: ctx.orgId,
          project_id: ctx.projectId,
          item_id: itemId,
          event_order: nextEvOrder,
          action: "import",
          at: evAt,
          actor: ctx.actorId,
          note: evNote,
          event_json: JSON.stringify(ev),
        },
      );
      created.push(formatItem(rowObj, [], atMs));
    }
  });

  return {
    imported_count: created.length,
    skipped_count: skipped.length,
    skipped,
    items: created,
  };
}

async function batchUpdateStatus(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const rawIds = Array.isArray(args.item_ids)
    ? [...new Set(args.item_ids.map((id) => String(id).trim()).filter(Boolean))]
    : [];
  requireCondition(rawIds.length >= 1 && rawIds.length <= 200, "Select between 1 and 200 lots to update.");
  const statusTag = normalizeStatusTag(args.status_tag);
  const nextLocation =
    typeof args.location === "string" && args.location.trim() ? args.location.trim() : null;
  const note = typeof args.note === "string" ? args.note.trim() : "";
  const scope = { org_id: ctx.orgId, project_id: ctx.projectId };
  const ts = utcNowIso();
  const atMs = Date.now();

  if (ctx.dryRun) {
    return { dry_run: true, count: rawIds.length, status_tag: statusTag };
  }

  const updatedItems: Array<Record<string, unknown>> = [];
  await ctx.host.storage.transaction(async (tx) => {
    const evOrdRows = await tx.queryRows(
      "SELECT COALESCE(MAX(event_order), 0) AS max_ev FROM {{table:stock_events}} WHERE org_id = :org_id AND project_id = :project_id",
      scope,
    );
    let nextEvOrder = Number(evOrdRows[0]?.max_ev ?? 0);

    for (const itemId of rawIds) {
      const rows = await tx.queryRows(
        "SELECT * FROM {{table:stock_items}} WHERE org_id = :org_id AND project_id = :project_id AND item_id = :item_id",
        { ...scope, item_id: itemId },
      );
      requireCondition(rows.length > 0, `Unknown inventory lot '${itemId}'.`);
      const row = rows[0]!;
      if (String(row.status_tag ?? "active") === "identity_compromised" && PROTECTED_FROM_COMPROMISED.has(statusTag)) {
        throw new OperationError(
          "invalid_input",
          `Lot '${String(row.lot || row.name)}' is identity_compromised and cannot be restored to '${statusTag}'.`,
          { statusCode: 422 },
        );
      }
      const finalLoc = nextLocation ?? String(row.location);
      const prevMeta = formatItem(row, [], atMs).metadata as Record<string, unknown>;
      const nextMeta =
        args.retirement_reason !== undefined || args.annual_living_control !== undefined
          ? mergeProvenanceMetadata(prevMeta, args)
          : prevMeta;
      const updated = await tx.executeSql(
        "UPDATE {{table:stock_items}} SET status_tag = :status_tag, location = :location, metadata_json = :metadata_json, revision = revision + 1, updated_at = :ts " +
          "WHERE item_id = :item_id AND project_id = :project_id AND revision = :expected_rev",
        {
          status_tag: statusTag,
          location: finalLoc,
          metadata_json: JSON.stringify(nextMeta),
          ts,
          item_id: itemId,
          project_id: ctx.projectId,
          expected_rev: Number(row.revision),
        },
      );
      if (updated !== 1) {
        throw new OperationError("revision_conflict", "Changes detected. Refresh and retry.", {
          statusCode: 409,
        });
      }
      row.status_tag = statusTag;
      row.location = finalLoc;
      row.metadata_json = JSON.stringify(nextMeta);
      row.revision = Number(row.revision) + 1;

      nextEvOrder += 1;
      const evId = newUlidId("move");
      const evAt = normalizeOccurredAt(args.occurred_at) ?? ts;
      const ev = {
        id: evId,
        action: "batch_update_status",
        descriptor: stockDescriptor(row),
        at: evAt,
        logged_at: ts,
        lot: String(row.lot),
        status_tag: statusTag,
        actor: ctx.actorId,
        note: note || `Status updated to ${statusTag}`,
        item_id: itemId,
        name: String(row.name),
        location: finalLoc,
        unit: String(row.unit),
        quantity: "0",
        before: String(row.on_hand),
        after: String(row.on_hand),
      };
      await tx.executeSql(
        "INSERT INTO {{table:stock_events}} " +
          "(event_id, org_id, project_id, item_id, event_order, action, at, actor, note, event_json) " +
          "VALUES (:event_id, :org_id, :project_id, :item_id, :event_order, :action, :at, :actor, :note, :event_json)",
        {
          event_id: evId,
          org_id: ctx.orgId,
          project_id: ctx.projectId,
          item_id: itemId,
          event_order: nextEvOrder,
          action: "batch_update_status",
          at: evAt,
          actor: ctx.actorId,
          note: ev.note,
          event_json: JSON.stringify(ev),
        },
      );
      updatedItems.push(formatItem(row, [], atMs));
    }
  });

  return {
    updated_count: updatedItems.length,
    status_tag: statusTag,
    items: updatedItems,
  };
}

async function verifyPurityGate(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const stepParams = (args.step_params as Record<string, unknown> | undefined) ?? {};
  const itemId = stepParams.item_id;
  requireCondition(typeof itemId === "string" && itemId.trim().length > 0, "Select a stock lot to verify purity gate.");
  const rows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:stock_items}} WHERE org_id = :org_id AND project_id = :project_id AND item_id = :item_id",
    { org_id: ctx.orgId, project_id: ctx.projectId, item_id: itemId.trim() },
  );
  requireCondition(rows.length > 0, `Unknown inventory lot '${itemId}'.`);
  const formatted = formatItem(rows[0]!, [], Date.now());
  requireCondition(
    formatted.status_tag === "verified_pure",
    `Purity gate failed: lot '${String(formatted.lot || formatted.name)}' has status '${String(formatted.status_tag)}' (must be 'verified_pure').`,
  );
  return {
    item_id: formatted.item_id,
    status_tag: formatted.status_tag,
    receipt: {
      purity_gate: {
        item_id: formatted.item_id,
        name: formatted.name,
        lot: formatted.lot,
        status_tag: formatted.status_tag,
        annual_living_control: formatted.annual_living_control,
      },
    },
  };
}

async function recordHarvest(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const parentId = String(args.parent_item_id).trim();
  const childName = String(args.child_name).trim();
  const childLot = String(args.child_lot ?? "").trim();
  const location = String(args.location).trim();
  const viableQty = parseQuantity(args.viable_qty ?? 0);
  const ambiguousQty = Number(args.ambiguous_qty ?? 0);
  const rejectedQty = Number(args.rejected_qty ?? 0);
  const sownQty = args.sown_qty !== undefined && args.sown_qty !== null ? Number(args.sown_qty) : null;
  const emergedQty = args.emerged_qty !== undefined && args.emerged_qty !== null ? Number(args.emerged_qty) : null;
  const fruitingQty = args.fruiting_qty !== undefined && args.fruiting_qty !== null ? Number(args.fruiting_qty) : null;
  const viableNum = Number(formatQuantity(viableQty));
  const totalHarvested = viableNum + ambiguousQty + rejectedQty;
  const germinationPct =
    sownQty !== null && sownQty > 0 && emergedQty !== null
      ? Math.round((emergedQty / sownQty) * 1000) / 10
      : null;
  const season = typeof args.season === "string" ? args.season.trim() : "";
  const rejectionBreakdown = typeof args.rejection_breakdown === "string" ? args.rejection_breakdown.trim() : "";
  const derivationKind = normalizeDerivationKind(args.derivation_kind) ?? "selfed_harvest";
  const statusTag = normalizeStatusTag(args.status_tag ?? "trial");
  const createHoldLot = ambiguousQty > 0 && args.create_ambiguous_lot !== false;
  const note = typeof args.note === "string" ? args.note.trim() : "";
  const ts = utcNowIso();
  const eventAt = normalizeOccurredAt(args.occurred_at) ?? ts;
  const atMs = Date.now();
  const scope = { org_id: ctx.orgId, project_id: ctx.projectId };

  const yieldSummary: Record<string, unknown> = {
    season: season || null,
    sown_qty: sownQty,
    emerged_qty: emergedQty,
    fruiting_qty: fruitingQty,
    germination_pct: germinationPct,
    viable_qty: viableNum,
    ambiguous_qty: ambiguousQty,
    rejected_qty: rejectedQty,
    total_harvested: totalHarvested,
    rejection_breakdown: rejectionBreakdown || null,
  };

  if (ctx.dryRun) {
    return { dry_run: true, parent_item_id: parentId, child_lot: childLot, yield_summary: yieldSummary };
  }

  let childFormatted!: Record<string, unknown>;
  let holdFormatted: Record<string, unknown> | null = null;

  await ctx.host.storage.transaction(async (tx) => {
    const pRows = await tx.queryRows(
      "SELECT * FROM {{table:stock_items}} WHERE org_id = :org_id AND project_id = :project_id AND item_id = :pid",
      { ...scope, pid: parentId },
    );
    requireCondition(pRows.length > 0, `Unknown parent lot '${parentId}'.`);
    const parentRow = pRows[0]!;
    const unit = typeof args.unit === "string" && args.unit.trim() ? args.unit.trim() : String(parentRow.unit);

    const ordRows = await tx.queryRows(
      "SELECT COALESCE(MAX(item_order), 0) AS max_ord FROM {{table:stock_items}} WHERE org_id = :org_id AND project_id = :project_id",
      scope,
    );
    let nextOrder = Number(ordRows[0]?.max_ord ?? 0);
    const evOrdRows = await tx.queryRows(
      "SELECT COALESCE(MAX(event_order), 0) AS max_ev FROM {{table:stock_events}} WHERE org_id = :org_id AND project_id = :project_id",
      scope,
    );
    let nextEvOrder = Number(evOrdRows[0]?.max_ev ?? 0);

    const childMeta: Record<string, unknown> = mergeProvenanceMetadata(
      { yield_summary: yieldSummary },
      {
        derivation_kind: derivationKind,
        ordered_qty: totalHarvested,
        rejected_qty: rejectedQty,
        rejection_reason: rejectionBreakdown || (rejectedQty > 0 ? "harvest_cull" : null),
        ...(args.traits !== undefined ? { traits: args.traits } : {}),
      },
    );
    const childId = newUlidId("stock");
    nextOrder += 1;
    const childRow: Record<string, unknown> = {
      item_id: childId,
      org_id: ctx.orgId,
      project_id: ctx.projectId,
      item_order: nextOrder,
      name: childName,
      unit,
      location,
      lot: childLot,
      supplier: String(parentRow.supplier ?? ""),
      category: String(parentRow.category ?? "seed_lot"),
      status_tag: statusTag,
      parent_item_id: parentId,
      metadata_json: JSON.stringify(childMeta),
      expires_on: null,
      minimum: "0",
      on_hand: formatQuantity(viableQty),
      revision: 1,
      created_at: ts,
      updated_at: ts,
    };
    await tx.executeSql(
      "INSERT INTO {{table:stock_items}} " +
        "(item_id, org_id, project_id, item_order, name, unit, location, lot, supplier, category, status_tag, parent_item_id, metadata_json, expires_on, minimum, on_hand, revision, created_at, updated_at) " +
        "VALUES (:item_id, :org_id, :project_id, :item_order, :name, :unit, :location, :lot, :supplier, :category, :status_tag, :parent_item_id, :metadata_json, :expires_on, :minimum, :on_hand, :revision, :created_at, :updated_at)",
      childRow,
    );
    childFormatted = formatItem(childRow, [], atMs);

    const pushEvent = async (ev: Record<string, unknown>) => {
      nextEvOrder += 1;
      await tx.executeSql(
        "INSERT INTO {{table:stock_events}} (event_id, org_id, project_id, item_id, event_order, action, at, actor, note, event_json) " +
          "VALUES (:event_id, :org_id, :project_id, :item_id, :event_order, :action, :at, :actor, :note, :event_json)",
        {
          event_id: String(ev.id),
          org_id: ctx.orgId,
          project_id: ctx.projectId,
          item_id: String(ev.item_id),
          event_order: nextEvOrder,
          action: String(ev.action),
          at: String(ev.at),
          actor: ctx.actorId,
          note: String(ev.note ?? ""),
          event_json: JSON.stringify(ev),
        },
      );
    };

    const summaryNote = [
      note,
      `Harvest ${totalHarvested} ${unit} (${viableNum} viable, ${ambiguousQty} ambiguous hold, ${rejectedQty} rejected${rejectionBreakdown ? `: ${rejectionBreakdown}` : ""})`,
      sownQty !== null ? `sown ${sownQty} / emerged ${emergedQty ?? "—"} / fruiting ${fruitingQty ?? "—"}` : "",
    ]
      .filter(Boolean)
      .join(" · ");

    await pushEvent({
      id: newUlidId("move"),
      action: "harvest",
      at: eventAt,
      actor: ctx.actorId,
      item_id: parentId,
      name: String(parentRow.name),
      location: String(parentRow.location),
      destination: childLot || childName,
      unit,
      quantity: formatQuantity(viableQty),
      before: String(parentRow.on_hand),
      after: String(parentRow.on_hand),
      note: summaryNote,
      child_item_id: childId,
      yield_summary: yieldSummary,
    });
    await pushEvent({
      id: newUlidId("move"),
      action: "harvest_output",
      at: eventAt,
      actor: ctx.actorId,
      item_id: childId,
      name: childName,
      location,
      unit,
      quantity: formatQuantity(viableQty),
      before: "0",
      after: formatQuantity(viableQty),
      note: summaryNote,
      parent_item_id: parentId,
      yield_summary: yieldSummary,
    });

    if (createHoldLot) {
      const holdId = newUlidId("stock");
      nextOrder += 1;
      const holdLotCode = childLot ? `${childLot}-AMB` : `${String(parentRow.lot || "LOT")}-AMB`;
      const holdName = `${childName} · Ambiguous Hold`;
      const holdScaled = parseQuantity(ambiguousQty);
      const holdRow: Record<string, unknown> = {
        item_id: holdId,
        org_id: ctx.orgId,
        project_id: ctx.projectId,
        item_order: nextOrder,
        name: holdName,
        unit,
        location: `${location} (Blind Hold)`,
        lot: holdLotCode,
        supplier: String(parentRow.supplier ?? ""),
        category: String(parentRow.category ?? "seed_lot"),
        status_tag: "quarantined",
        parent_item_id: parentId,
        metadata_json: JSON.stringify({ derivation_kind: "split", hold_reason: "ambiguous_pending_blind_review" }),
        expires_on: null,
        minimum: "0",
        on_hand: formatQuantity(holdScaled),
        revision: 1,
        created_at: ts,
        updated_at: ts,
      };
      await tx.executeSql(
        "INSERT INTO {{table:stock_items}} " +
          "(item_id, org_id, project_id, item_order, name, unit, location, lot, supplier, category, status_tag, parent_item_id, metadata_json, expires_on, minimum, on_hand, revision, created_at, updated_at) " +
          "VALUES (:item_id, :org_id, :project_id, :item_order, :name, :unit, :location, :lot, :supplier, :category, :status_tag, :parent_item_id, :metadata_json, :expires_on, :minimum, :on_hand, :revision, :created_at, :updated_at)",
        holdRow,
      );
      holdFormatted = formatItem(holdRow, [], atMs);
      await pushEvent({
        id: newUlidId("move"),
        action: "harvest_hold",
        at: eventAt,
        actor: ctx.actorId,
        item_id: holdId,
        name: holdName,
        location: String(holdRow.location),
        unit,
        quantity: formatQuantity(holdScaled),
        before: "0",
        after: formatQuantity(holdScaled),
        note: `Isolated ${ambiguousQty} ambiguous ${unit} for blinded dual-rater review.`,
      });
    }
  });

  return { item: childFormatted, ambiguous_hold_item: holdFormatted, yield_summary: yieldSummary };
}

async function recordCustody(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const itemId = String(args.item_id).trim();
  const fromActor = typeof args.from_actor === "string" && args.from_actor.trim() ? args.from_actor.trim() : ctx.actorId;
  const toActor = String(args.to_actor).trim();
  const scopeText = typeof args.scope === "string" ? args.scope.trim() : "";
  const note = typeof args.note === "string" ? args.note.trim() : "";
  const ts = utcNowIso();
  const eventAt = normalizeOccurredAt(args.occurred_at) ?? ts;
  const atMs = Date.now();
  const scope = { org_id: ctx.orgId, project_id: ctx.projectId };

  if (ctx.dryRun) {
    return { dry_run: true, item_id: itemId, from_actor: fromActor, to_actor: toActor };
  }

  let updatedItem!: Record<string, unknown>;
  let custodyEvent!: Record<string, unknown>;
  await ctx.host.storage.transaction(async (tx) => {
    const rows = await tx.queryRows(
      "SELECT * FROM {{table:stock_items}} WHERE org_id = :org_id AND project_id = :project_id AND item_id = :item_id",
      { ...scope, item_id: itemId },
    );
    requireCondition(rows.length > 0, "Unknown inventory item.");
    const row = { ...rows[0]! };
    const prevMeta = formatItem(row, [], atMs).metadata as Record<string, unknown>;
    const nextMeta = { ...prevMeta, custody_holder: toActor };
    await tx.executeSql(
      "UPDATE {{table:stock_items}} SET metadata_json = :metadata_json, revision = revision + 1, updated_at = :ts WHERE item_id = :item_id AND project_id = :project_id",
      { metadata_json: JSON.stringify(nextMeta), ts, item_id: itemId, project_id: ctx.projectId },
    );
    row.metadata_json = JSON.stringify(nextMeta);
    updatedItem = formatItem(row, [], atMs);

    const evOrdRows = await tx.queryRows(
      "SELECT COALESCE(MAX(event_order), 0) AS max_ev FROM {{table:stock_events}} WHERE org_id = :org_id AND project_id = :project_id",
      scope,
    );
    const evId = newUlidId("move");
    custodyEvent = {
      id: evId,
      action: "custody_handoff",
      at: eventAt,
      logged_at: ts,
      lot: String(row.lot),
      status_tag: String(row.status_tag),
      actor: ctx.actorId,
      from_actor: fromActor,
      to_actor: toActor,
      scope: scopeText,
      item_id: itemId,
      name: String(row.name),
      location: String(row.location),
      destination: toActor,
      unit: String(row.unit),
      quantity: "0",
      before: String(row.on_hand),
      after: String(row.on_hand),
      note: [`${fromActor} → ${toActor}`, scopeText, note].filter(Boolean).join(" · "),
    };
    await tx.executeSql(
      "INSERT INTO {{table:stock_events}} (event_id, org_id, project_id, item_id, event_order, action, at, actor, note, event_json) " +
        "VALUES (:event_id, :org_id, :project_id, :item_id, :event_order, 'custody_handoff', :at, :actor, :note, :event_json)",
      {
        event_id: evId,
        org_id: ctx.orgId,
        project_id: ctx.projectId,
        item_id: itemId,
        event_order: Number(evOrdRows[0]?.max_ev ?? 0) + 1,
        at: eventAt,
        actor: ctx.actorId,
        note: String(custodyEvent.note),
        event_json: JSON.stringify(custodyEvent),
      },
    );
  });

  return { item: updatedItem, event: custodyEvent };
}

async function compareTraits(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const sourceId = String(args.source_item_id).trim();
  const sameSupplier = Boolean(args.same_supplier);
  const excludeArchived = args.exclude_archived !== false;
  const rows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:stock_items}} WHERE org_id = :org_id AND project_id = :project_id ORDER BY item_order ASC",
    { org_id: ctx.orgId, project_id: ctx.projectId },
  );
  const atMs = Date.now();
  const items = rows.map((r) => formatItem(r, [], atMs));
  const source = items.find((i) => i.item_id === sourceId);
  requireCondition(source !== undefined, `Unknown source lot '${sourceId}'.`);
  const srcTraits = (source.traits as Record<string, string>) ?? {};
  const traitKeys = Object.keys(srcTraits).sort();

  const matches = items
    .filter((it) => {
      if (it.item_id === sourceId) return false;
      if (excludeArchived && it.status_tag === "archived") return false;
      if (sameSupplier && String(it.supplier ?? "") !== String(source.supplier ?? "")) return false;
      const t = (it.traits as Record<string, string>) ?? {};
      return Object.keys(t).length > 0;
    })
    .map((it) => {
      const t = (it.traits as Record<string, string>) ?? {};
      const matchingKeys: string[] = [];
      const differing: Array<{ key: string; source_val: string; target_val: string }> = [];
      for (const k of traitKeys) {
        if (!(k in t)) continue;
        if (t[k]!.toLowerCase() === srcTraits[k]!.toLowerCase()) {
          matchingKeys.push(k);
        } else {
          differing.push({ key: k, source_val: srcTraits[k]!, target_val: t[k]! });
        }
      }
      const compared = matchingKeys.length + differing.length;
      const scorePct = compared > 0 ? Math.round((matchingKeys.length / compared) * 1000) / 10 : 0;
      return {
        item_id: it.item_id,
        name: it.name,
        lot: it.lot,
        supplier: it.supplier,
        status_tag: it.status_tag,
        compared,
        matched: matchingKeys.length,
        score_pct: scorePct,
        matching_keys: matchingKeys,
        differing,
      };
    })
    .filter((m) => m.compared > 0)
    .sort((a, b) => b.score_pct - a.score_pct || b.matched - a.matched);

  return {
    source: {
      item_id: source.item_id,
      name: source.name,
      lot: source.lot,
      supplier: source.supplier,
      traits: srcTraits,
    },
    trait_keys: traitKeys,
    same_supplier: sameSupplier,
    matches,
  };
}

function buildInventoryOp(
  action: string,
  title: string,
  properties: Record<string, unknown>,
  required: string[],
  query = false,
): Record<string, unknown> {
  const baseFields: Record<string, unknown> = { project_id: nonBlankStr() };
  if (!query) {
    baseFields.request_key = nonBlankStr(128, 4);
  }
  const allProps: Record<string, unknown> = {
    ...baseFields,
    ...properties,
    ...(query ? {} : { dry_run: { type: "boolean" } }),
  };
  return operationSpec({
    id: `inventory.${action}`,
    kind: query ? "query" : "command",
    title,
    description: title,
    domain: RESOURCE_DOMAIN,
    targetLevel: "project",
    minimumAccess: query ? "read" : "write_review",
    inputSchema: objSchema(allProps, [...Object.keys(baseFields), ...required]),
    outputSchema: { type: "object" },
    riskLevel: "low",
    directExecutionAllowed: true,
    previewSupported: true,
    producesDiff: false,
    bindDigestKind: "payload_jcs_digest",
    eventType: `inventory.${action}`,
    recordPayloadDigest: !query,
    errorCodes: ["insufficient_scope", "invalid_input", "revision_conflict"],
  });
}

async function lots(ctx: OperationContext, args: Record<string, unknown>) {
  const limits = ctx.resourceConstraints;
  requireCondition(
    ctx.projectId === args.project_id &&
      ctx.actorKind !== "handoff_guest" &&
      !limits?.protocol_ids?.length &&
      !limits?.pinned_batch_id &&
      limits?.isolation_mode !== "self_submitted_only" &&
      ctx.readableDomains.has("records"),
    "Project and record access required.",
    true,
  );
  if (args.category !== undefined) normalizeCategory(ctx, args.category);
  const stock = await overview(ctx, args);
  const items = (stock.items as Record<string, unknown>[]).filter(
    (item) => !args.category || item.category === args.category,
  );
  const views = ctx.host.extensions.list(lotViews).map((e) => e.data as unknown as LotView);
  const headers = new Map(
    items.map((i) => {
      const view = views.find((v) => v.category === i.category);
      return [
        i.item_id,
        view ? { id: view.slug, title: view.label, title_zh: view.label_zh } : undefined,
      ] as const;
    }),
  );
  // Preserve append order for movements sharing a timestamp. A snapshot never
  // takes a label or a balance from the current lot in place of its event.
  const events = (stock.events as Record<string, unknown>[])
    .filter((event) => headers.has(event.item_id))
    .reverse()
    .map((event) => ({
      ...event,
      section: headers.get(event.item_id),
      label: [event.name, event.lot].filter(Boolean).join(" · "),
      context: [event.location, event.status_tag !== "active" ? event.status_tag : ""]
        .filter(Boolean)
        .join(" · "),
    }));

  const refs = new Map<unknown, Set<string>>();
  for (const e of events as Record<string, unknown>[]) {
    if (!e.digest) continue;
    const keys = refs.get(e.item_id) ?? new Set<string>();
    keys.add("record:" + String(e.digest));
    refs.set(e.item_id, keys);
  }
  const resources = items.map((i) => {
    const meta = i.metadata as Record<string, unknown> | undefined;
    const page = views.find((v) => v.category === i.category);
    const parent = meta?.location_key ?? (meta?.room_id ? "room:" + String(meta.room_id) : undefined);
    return {
      id: String(i.item_id),
      title: String(i.name),
      category: page?.label ?? "Inventory",
      label_zh: page?.label_zh ?? "库存",
      detail: [i.lot, i.location].filter(Boolean).join(" · ").slice(0, 1024),
      state: [i.available, i.unit].join(" "),
      menu_id: page ? "project_" + page.slug : "project_inventory",
      simulation: !!meta?.simulation,
      anchors: [...(refs.get(i.item_id) ?? [])],
      links: typeof parent === "string" && parent.length <= 512 ? [{ rel: "parent", target: parent }] : [],
    };
  });
  return { items, events, revision: events.length, resources };
}
const lotViews = "airalogy.inventory/lot-views";
type LotView = {
  slug: string;
  label: string;
  label_zh?: string;
  icon: string;
  order: number;
  category: string;
};
const lotViewSchema = objSchema(
  {
    version: { const: 1 },
    slug: { type: "string", pattern: "^[a-z][a-z0-9_]{1,47}$" },
    location_anchor: { type: "string", pattern: "^[a-z][a-z0-9_]{0,47}$" },
    label: nonBlankStr(100),
    label_zh: nonBlankStr(100),
    icon: { type: "string", pattern: "^[a-z][a-z0-9-]{0,47}$" },
    order: { type: "integer", minimum: 1, maximum: 9999 },
    category: categorySchema,
  },
  ["version", "slug", "label", "icon", "order", "category"],
);

export function createPlugin(): PluginDefinition {
  const ops: Array<[Record<string, unknown>, OperationHandler]> = [
    [buildInventoryOp("list", "Stock, active reservations and movement history", {}, [], true), overview],
    [
      buildInventoryOp(
        "lots",
        "Stock lots and movements by category",
        { category: categorySchema },
        [],
        true,
      ),
      lots,
    ],
    [
      buildInventoryOp("reagents", "Reagent lot compatibility view", {}, [], true),
      (ctx, args) => lots(ctx, { ...args, category: "reagent" }),
    ],
    [
      buildInventoryOp(
        "verify_lot_step",
        "Verify an available stock lot for a workflow step",
        {
          note: { type: "string", maxLength: 4000 },
          source_records: { type: "array" },
          step_params: { type: "object" },
        },
        ["step_params"],
        true,
      ),
      verifyLotStep,
    ],
    [
      buildInventoryOp(
        "verify_purity_gate",
        "Verify a stock lot has passed purity screening (verified_pure) for a workflow gate",
        {
          note: { type: "string", maxLength: 4000 },
          source_records: { type: "array" },
          step_params: { type: "object" },
        },
        ["step_params"],
        true,
      ),
      verifyPurityGate,
    ],
    [
      buildInventoryOp(
        "compare_traits",
        "Compare structured trait fingerprint of a lot against other lots (optionally same supplier)",
        {
          source_item_id: nonBlankStr(64),
          same_supplier: { type: "boolean" },
          exclude_archived: { type: "boolean" },
        },
        ["source_item_id"],
        true,
      ),
      compareTraits,
    ],
    [
      buildInventoryOp(
        "record_harvest",
        "Record harvest / yield conversion from a parent lot into progeny child lot(s)",
        {
          parent_item_id: nonBlankStr(64),
          child_name: nonBlankStr(200),
          child_lot: { type: "string", maxLength: 128 },
          location: nonBlankStr(255),
          unit: { type: "string", maxLength: 32 },
          derivation_kind: { enum: [...DERIVATION_KINDS] },
          status_tag: { enum: [...VALID_STATUS_TAGS] },
          season: { type: "string", maxLength: 64 },
          sown_qty: { anyOf: [QTY, { type: "null" }] },
          emerged_qty: { anyOf: [QTY, { type: "null" }] },
          fruiting_qty: { anyOf: [QTY, { type: "null" }] },
          viable_qty: QTY,
          ambiguous_qty: QTY,
          rejected_qty: QTY,
          rejection_breakdown: { type: "string", maxLength: 400 },
          create_ambiguous_lot: { type: "boolean" },
          traits: { type: "object" },
          occurred_at: { type: ["string", "null"], maxLength: 64 },
          note: { type: "string", maxLength: 500 },
        },
        ["parent_item_id", "child_name", "location", "viable_qty"],
        false,
      ),
      recordHarvest,
    ],
    [
      buildInventoryOp(
        "record_custody",
        "Record a custody / handoff transfer event for a stock lot",
        {
          item_id: nonBlankStr(64),
          from_actor: { type: "string", maxLength: 160 },
          to_actor: nonBlankStr(160),
          scope: { type: "string", maxLength: 400 },
          occurred_at: { type: ["string", "null"], maxLength: 64 },
          note: { type: "string", maxLength: 500 },
        },
        ["item_id", "to_actor"],
        false,
      ),
      recordCustody,
    ],
  ];

  const addCommand = (
    action: InventoryAction,
    title: string,
    fields: Record<string, unknown>,
    required: string[],
  ): void => {
    const props: Record<string, unknown> = {
      note: nonBlankStr(500),
      occurred_at: { type: ["string", "null"], maxLength: 64 },
      ...fields,
    };
    const req = action === "create" ? [...required] : ["item_id", ...required];
    if (action !== "create") {
      props.item_id = nonBlankStr();
    }
    ops.push([
      buildInventoryOp(action, title, props, req, false),
      (ctx, args) => applyAction(ctx, args, action),
    ]);
  };

  addCommand(
    "create",
    "Register a lot",
    {
      name: nonBlankStr(),
      location: nonBlankStr(),
      lot: nonBlankStr(),
      unit: nonBlankStr(32),
      quantity: QTY,
      minimum: QTY,
      supplier: { type: "string", maxLength: 255 },
      category: categorySchema,
      status_tag: { enum: [...VALID_STATUS_TAGS] },
      parent_item_id: nonBlankStr(64),
      metadata: { type: "object" },
      aliases: { type: "array", maxItems: 30, items: { type: "string", maxLength: 160 } },
      derivation_kind: { anyOf: [{ enum: [...DERIVATION_KINDS] }, { type: "null" }] },
      ordered_qty: { anyOf: [QTY, { type: "null" }] },
      rejected_qty: { anyOf: [QTY, { type: "null" }] },
      rejection_reason: { anyOf: [{ type: "string", maxLength: 500 }, { type: "null" }] },
      invoice_ref: { anyOf: [{ type: "string", maxLength: 160 }, { type: "null" }] },
      traits: { type: "object" },
      annual_living_control: { type: "boolean" },
      retirement_reason: { anyOf: [{ type: "string", maxLength: 300 }, { type: "null" }] },
      expires_on: { type: "string", format: "date" },
    },
    ["name", "unit", "location"],
  );
  addCommand(
    "update_lot",
    "Update lot metadata, supplier, lineage, or status",
    {
      supplier: { type: "string", maxLength: 255 },
      category: categorySchema,
      status_tag: { enum: [...VALID_STATUS_TAGS] },
      location: nonBlankStr(),
      minimum: QTY,
      parent_item_id: { type: "string", maxLength: 64 },
      metadata: { type: "object" },
      aliases: { type: "array", maxItems: 30, items: { type: "string", maxLength: 160 } },
      derivation_kind: { anyOf: [{ enum: [...DERIVATION_KINDS] }, { type: "null" }] },
      ordered_qty: { anyOf: [QTY, { type: "null" }] },
      rejected_qty: { anyOf: [QTY, { type: "null" }] },
      rejection_reason: { anyOf: [{ type: "string", maxLength: 500 }, { type: "null" }] },
      invoice_ref: { anyOf: [{ type: "string", maxLength: 160 }, { type: "null" }] },
      traits: { type: "object" },
      annual_living_control: { type: "boolean" },
      retirement_reason: { anyOf: [{ type: "string", maxLength: 300 }, { type: "null" }] },
      expires_on: { type: "string", maxLength: 32 },
    },
    [],
  );
  ops.push([
    buildInventoryOp(
      "import_lots",
      "Batch import inventory lots atomically",
      {
        on_duplicate: { enum: ["reject", "skip"] },
        occurred_at: { type: ["string", "null"], maxLength: 64 },
        items: {
          type: "array",
          minItems: 1,
          maxItems: 200,
          items: objSchema(
            {
              name: nonBlankStr(),
              unit: { type: "string", maxLength: 32 },
              location: { type: "string", maxLength: 255 },
              lot: { type: "string", maxLength: 255 },
              quantity: QTY,
              minimum: QTY,
              supplier: { type: "string", maxLength: 255 },
              category: categorySchema,
              status_tag: { enum: [...VALID_STATUS_TAGS] },
              parent_item_id: { type: "string", maxLength: 64 },
              expires_on: { type: "string", maxLength: 32 },
              occurred_at: { type: ["string", "null"], maxLength: 64 },
              note: { type: "string", maxLength: 500 },
              aliases: { type: "array", maxItems: 30, items: { type: "string", maxLength: 160 } },
              derivation_kind: { anyOf: [{ enum: [...DERIVATION_KINDS] }, { type: "null" }] },
              ordered_qty: { anyOf: [QTY, { type: "null" }] },
              rejected_qty: { anyOf: [QTY, { type: "null" }] },
              rejection_reason: { anyOf: [{ type: "string", maxLength: 500 }, { type: "null" }] },
              invoice_ref: { anyOf: [{ type: "string", maxLength: 160 }, { type: "null" }] },
              traits: { type: "object" },
              annual_living_control: { type: "boolean" },
              retirement_reason: { anyOf: [{ type: "string", maxLength: 300 }, { type: "null" }] },
              metadata: { type: "object" },
            },
            ["name"],
          ),
        },
      },
      ["items"],
      false,
    ),
    importLotsBatch,
  ]);
  ops.push([
    buildInventoryOp(
      "batch_update_status",
      "Batch update status or location for multiple lots atomically",
      {
        item_ids: {
          type: "array",
          minItems: 1,
          maxItems: 200,
          items: nonBlankStr(64),
        },
        status_tag: { enum: [...VALID_STATUS_TAGS] },
        location: { type: "string", maxLength: 255 },
        annual_living_control: { type: "boolean" },
        retirement_reason: { anyOf: [{ type: "string", maxLength: 300 }, { type: "null" }] },
        occurred_at: { type: ["string", "null"], maxLength: 64 },
        note: { type: "string", maxLength: 500 },
      },
      ["item_ids", "status_tag"],
      false,
    ),
    batchUpdateStatus,
  ]);
  addCommand("receive", "Receive stock", { quantity: POSITIVE }, ["quantity"]);
  addCommand("adjust", "Set counted balance", { quantity: QTY }, ["quantity", "note"]);
  addCommand(
    "reserve",
    "Reserve stock",
    { quantity: POSITIVE, expires_at: { type: "string", format: "date-time" } },
    ["quantity"],
  );
  addCommand("release", "Release hold", { reservation_id: nonBlankStr() }, ["reservation_id"]);
  addCommand(
    "consume",
    "Record usage",
    {
      reservation_id: nonBlankStr(),
      quantity: POSITIVE,
      record_id: nonBlankStr(),
      revision: { type: "integer", minimum: 1 },
    },
    [],
  );
  addCommand(
    "transfer",
    "Transfer stock",
    { quantity: POSITIVE, destination: nonBlankStr() },
    ["quantity", "destination"],
  );

  const description =
    "L1 resource foundation for stock levels, reservations, protocol lot-ref fields, and extensible domain item profiles.";

  const lotRef = derivedType({
    pluginSlug: "inventory",
    name: "lot-ref",
    title: "Inventory Lot Reference",
    extendsUri: "airalogy.core/entity-ref",
    presetParams: { entity_type: "inventory.lot" },
    description:
      "Zero-JS searchable reagent or stock lot reference extending airalogy.core/entity-ref.",
    density: "compact",
  });

  const manifest = officialManifest({
    slug: "inventory",
    name: "Inventory",
    description,
    version: "1.2.0",
    kind: "hybrid",
    layer: "foundation",
    trustTier: "official_isolated",
    deps: [
      pluginDep("airalogy.core"),
      pluginDep("airalogy.workflows", { versionRange: "^1.0.0", optional: true }),
      pluginDep("airalogy.timeline", { versionRange: "^2.0.0", optional: true }),
    ],
    hostCaps: ["storage:plugin:read", "storage:plugin:write", "org:read", "records:read"],
    domains: [
      {
        domain_id: RESOURCE_DOMAIN,
        title: "Inventory",
        description,
      },
    ],
    postgresSchema: "plugin_inventory",
    migrationsDir: "migrations",
    extensionPoints: [
      extensionPoint(
        lotViews,
        "Stock category pages",
        lotViewSchema,
        "Specialized lot views with shared inventory operations.",
      ),
      extensionPoint(
        "airalogy.inventory/item-profiles",
        "Inventory Item Category Profiles",
        ITEM_PROFILE_EXT_SCHEMA,
        "Register domain stock categories (e.g. plasmids, cell lines, hazardous reagents).",
      ),
    ],
    types: [lotRef],
    extensions: [
      ...evidence.extensions,
      extension("airalogy.core/resource-providers", "lots", { list_operation: "inventory.lots" }),
      extension("airalogy.core/history-sources", "stock_history", {
        title: "Inventory",
        title_zh: "库存",
        list_operation: "inventory.lots",
        items_path: "events",
        entity_field: "item_id",
        time_field: "at",
        logged_field: "logged_at",
        title_field: "label",
        group_field: "section",
        state_field: "after",
        unit_field: "unit",
        detail_field: "context",
      }),
      extension("airalogy.core/entity-providers", "inventory_lot", {
        entity_type: "inventory.lot",
        title: "Inventory Lots",
        list_operation: "inventory.list",
        items_path: "items",
        id_field: "item_id",
        label_field: "name",
        meta_field: "location",
        org_scoped: false,
      }),
      extension("airalogy.core/project-pulse", "inventory_pulse", {
        pulse_id: "inventory",
        title: "Inventory",
        unit_label: "lots",
        list_operation: "inventory.list",
        items_path: "items",
        title_field: "name",
        meta_field: "location",
        menu_id: "project_inventory",
        org_scoped: false,
        order: 30,
      }),
      extension("airalogy.workflows/node-kinds", "inventory_check", {
        kind: "inventory_check",
        title: "Inventory lot check",
        description: "Verify an active inventory lot has sufficient stock available.",
        verify_operation: "inventory.verify_lot_step",
        requires_note: false,
        selector: {
          field: "item_id",
          label: "Inventory lot",
          list_operation: "inventory.list",
          items_path: "items",
          id_field: "item_id",
          label_field: "name",
          meta_field: "available",
        },
      }),
      extension("airalogy.workflows/node-kinds", "inventory_purity_gate", {
        kind: "inventory_purity_gate",
        title: "Purity gate (verified_pure)",
        description: "Require a stock lot to hold verified_pure status before proceeding.",
        verify_operation: "inventory.verify_purity_gate",
        requires_note: false,
        selector: {
          field: "item_id",
          label: "Parent / pure stock lot",
          list_operation: "inventory.list",
          items_path: "items",
          id_field: "item_id",
          label_field: "name",
          meta_field: "status_tag",
        },
      }),
      extension("airalogy.timeline/sources", "inventory_expiry", {
        source_id: "inventory_expiry",
        title: "Reagent Expiry",
        kind: "expiry",
        list_operation: "inventory.list",
        items_path: "items",
        id_field: "item_id",
        title_field: "name",
        date_field: "expires_on",
        meta_field: "location",
        target_menu_id: "project_inventory",
      }),
    ],
    menus: [
      {
        id: "project_inventory",
        slot: "project.sidebar",
        group: "collaboration",
        label: "Inventory",
        icon: "boxes",
        route_path: "/projects/:projectId/inventory",
        order: 310,
      },
    ],
    webRoutes: [
      {
        path: "/projects/:projectId/inventory",
        entry_esm: "@airalogy/plugin-inventory",
        contract: "dom-mount-v1",
        required_domain: RESOURCE_DOMAIN,
      },
    ],
    hasCommands: true,
    agentSkills: [
      agentSkillSpec({
        id: "lab_inventory_lots",
        title: "Reagent & Sample Inventory Lots",
        summary:
          "Track project-scoped stock lots, locations, expirations, reservations, and link reagent lots directly in protocols via airalogy.inventory/lot-ref.",
        whenToUse:
          "Use when checking reagent availability, reserving stock before an experiment, recording consumption, or referencing chemical/plasmid lots in AIMD protocols.",
        recommendedOperations: ["inventory.list", "inventory.create_item", "inventory.adjust_stock"],
        aimdSnippets: [
          {
            title: "Reagent Lot Reference Field (AIMD 2.0)",
            aimd: "- Master Mix Lot: {{master_mix_lot}}",
            toml: '[protocol]\naimd_version = "2.0"\n\n[fields.master_mix_lot]\ntype = "airalogy.inventory/lot-ref"',
          },
        ],
        guidanceMarkdown:
          "Always query `inventory.list` first to verify exact `item_id` and `on_hand` quantities before invoking `inventory.adjust_stock` or `inventory.reserve`. High-risk stock mutations route through the Global Approval Inbox when caller tokens use `write_review`.",
      }),
    ],
  });

  const handlers: Record<string, OperationHandler> = { ...evidence.handlers };
  for (const [spec, handler] of ops) {
    handlers[String(spec.id)] = handler;
  }

  return definePlugin({
    occurrence: {stock_events:["at"],stock_items:"derived",stock_reservations:"derived"},
    projectPageFactories: {
      [lotViews]: {
        domain: RESOURCE_DOMAIN,
        entry: "@airalogy/plugin-inventory",
        pages(entries) {
          const views = entries.map((e) => e.data as unknown as LotView);
          requireCondition(
            new Set(views.map((v) => v.category)).size === views.length,
            "Only one default page per inventory category is allowed.",
          );
          return views;
        },
      },
    },
    manifest,
    commandManifest: commandsManifest(
      PLUGIN_ID,
      [...ops.map(([spec]) => spec), evidence.spec],
    ),
    handlers,
    sqlMigrations: INVENTORY_MIGRATIONS,
  });
}

export default createPlugin;
