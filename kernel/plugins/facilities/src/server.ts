import {
  commandsManifest,
  definePlugin,
  extension,
  extensionPoint,
  newUlidId,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  strSchema,
  type OperationContext,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";
import { legacyOwner } from "./legacy.js";
import { point, type EventRow, type Template } from "./model.js";
import { common, definitions, mutable, pages, projectNode, schema } from "./registers.js";

const domain = "plugin:airalogy.facilities";
export const PLUGIN_MANIFEST = officialManifest({
  slug: "facilities",
  name: "Resource Registers",
  version: "1.0.0",
  kind: "domain",
  layer: "foundation",
  trustTier: "official_isolated",
  description: "Append-only project registers, evidence and opt-in lab templates for declarative packs.",
  deps: [pluginDep("airalogy.core")],
  hostCaps: ["org:read", "records:read", "artifacts:read", "storage:plugin:read", "storage:plugin:write"],
  domains: [
    { domain_id: domain, title: "Resource Registers", description: "Read and maintain project registers." },
  ],
  postgresSchema: "plugin_facilities",
  migrationsDir: "migrations",
  hasCommands: true,
  extensionPoints: [
    extensionPoint(point, "Resource registers", schema, "Define forms, relationships and allowed state changes."),
  ],
  extensions: [
    extension("airalogy.core/resource-providers", "registers", { list_operation: "facilities.list" }),
    extension("airalogy.core/history-sources", "facilities_history", {
      title: "Resource Registers",
      title_zh: "资源台账",
      list_operation: "facilities.list",
      items_path: "events",
      entity_field: "entity_id",
      time_field: "occurred_at",
      logged_field: "logged_at",
      title_field: "name",
      state_field: "state",
      group_field: "section",
      state_zh_field: "state_zh",
      detail_field: "note",
    }),
  ],
});
export const SQL_MIGRATIONS: PluginSqlMigration[] = [
  {
    id: "0001_facilities_events",
    statements: [
      'CREATE SCHEMA IF NOT EXISTS "plugin_facilities"',
      `CREATE TABLE IF NOT EXISTS "plugin_facilities"."events" (
 entry_id VARCHAR(64) PRIMARY KEY,org_id VARCHAR(128) NOT NULL,project_id VARCHAR(128) NOT NULL,
 entity_id VARCHAR(64) NOT NULL,previous_id VARCHAR(64) UNIQUE,registered_key VARCHAR(256),
 occurred_at VARCHAR(40) NOT NULL,document_json TEXT NOT NULL,
 UNIQUE(org_id,project_id,registered_key))`,
      'CREATE INDEX IF NOT EXISTS "ix_facilities_project" ON "plugin_facilities"."events" (org_id,project_id,occurred_at)',
    ],
  },
  {
    id: "0002_shared_templates",
    statements: [
      `CREATE TABLE IF NOT EXISTS "plugin_facilities"."catalog" (
      template_id VARCHAR(64) PRIMARY KEY, org_id VARCHAR(128) NOT NULL, origin VARCHAR(64) UNIQUE NOT NULL,
      owner VARCHAR(128) NOT NULL, document_json TEXT NOT NULL)`,
    ],
  },
];
const id = strSchema(64),
  project_id = strSchema(128),
  short = strSchema(160);
const shared = { domain, requiredDomainReads: ["records"] };
export const COMMAND_MANIFEST = commandsManifest("airalogy.facilities", [
  operationSpec({
    ...shared,
    id: "facilities.list",
    kind: "query",
    minimumAccess: "read",
    title: "Read project registers",
    description: "Discover field schemas and state transitions, project histories and reusable lab templates.",
    inputSchema: objSchema({ project_id }, ["project_id"]),
    outputSchema: { type: "object", required: ["items", "events", "resources", "registers"] },
  }),
  operationSpec({
    ...shared,
    id: "facilities.publish",
    kind: "command",
    minimumAccess: "write_direct",
    riskLevel: "low",
    title: "Publish a template to this lab",
    description: "Share only the name and the fields permitted by the active register.",
    inputSchema: objSchema(
      { project_id, request_key: strSchema(128, 4), dry_run: { type: "boolean" }, entry_id: id },
      ["project_id", "request_key", "entry_id"],
    ),
    outputSchema: { type: "object", required: ["template_id"] },
    eventType: "facilities.published",
  }),
  operationSpec({
    ...shared,
    id: "facilities.append",
    kind: "command",
    minimumAccess: "write_review",
    riskLevel: "low",
    title: "Register a resource or append an event",
    description: "Use fields from the active register. Changes must follow its declared state transitions.",
    inputSchema: {
      ...objSchema(
        {
          project_id,
          request_key: strSchema(128, 4),
          dry_run: { type: "boolean" },
          previous_id: id,
          kind: id,
          name: short,
          state: id,
          note: strSchema(1000),
          simulation: { type: "boolean" },
          occurred_at: strSchema(40),
          template_id: id,
          record_id: id,
          revision: { type: "integer", minimum: 1 },
          source: short,
          artifact_id: id,
        },
        ["project_id", "request_key", "note"],
      ),
      additionalProperties: { anyOf: [short, { type: "number" }] },
    },
    outputSchema: { type: "object", required: ["entry_id", "entity_id", "state"] },
    eventType: "facilities.registered",
  }),
]);
function fail(message: string, statusCode = 422): never {
  throw new OperationError("invalid_facility_event", message, { statusCode });
}
async function list(ctx: OperationContext, args: Record<string, unknown>) {
  const project = String(args.project_id),
    org = ctx.orgId,
    limits = ctx.resourceConstraints;
  if (
    ctx.actorKind === "handoff_guest" ||
    limits?.isolation_mode === "self_submitted_only" ||
    limits?.protocol_ids?.length ||
    limits?.pinned_batch_id ||
    ctx.projectId !== project ||
    (await ctx.host.coreRead.getProject(project))?.org_id !== org
  )
    fail("Select a project with unrestricted access.", 403);
  const rows = await ctx.host.storage.queryRows(
    "SELECT document_json FROM {{table:events}} WHERE org_id=:org AND project_id=:project ORDER BY occurred_at,entry_id",
    { org, project },
  );
  const registers = ctx.host.extensions.list(point);
  const bindings = definitions(registers);
  const events: EventRow[] = [],
    revisions = new Map<string, Set<string>>();
  for (const stored of rows) {
    const row = JSON.parse(String(stored.document_json)) as EventRow;
    const binding = bindings.get(row.kind);
    if (!binding || binding.owner !== (row.provider ?? legacyOwner(row.kind))) continue;
    events.push(row);
    if (row.ref?.digest) {
      const set = revisions.get(row.entity_id) ?? new Set<string>();
      set.add("record:" + row.ref.digest);
      revisions.set(row.entity_id, set);
    }
  }
  const items = [...new Map(events.map((e) => [e.entity_id, e])).values()];
  const resources = items.map((i) => projectNode(i, bindings.get(i.kind)!, revisions.get(i.entity_id)));
  const catalog: Template[] = [];
  const templates = await ctx.host.storage.queryRows(
    "SELECT document_json,owner,origin FROM {{table:catalog}} WHERE org_id=:org ORDER BY template_id",
    { org },
  );
  for (const stored of templates) {
    const template = JSON.parse(String(stored.document_json)) as Template;
    const binding = bindings.get(template.kind);
    if (
      binding?.owner === stored.owner &&
      binding?.type.share &&
      Object.keys(template.fields).every((k) => binding.type.share!.includes(k))
    )
      catalog.push(template);
  }
  const can_publish = !ctx.asOf && !!ctx.sessionUserId && (await ctx.host.coreRead.getRole(org, ctx.actorId)) === "admin";
  const origins = new Set(templates.map((t) => t.origin));
  const published = items.filter((i) => origins.has(i.entity_id)).map((i) => i.entity_id);
  const groups = Object.fromEntries(
    [...bindings.keys()].map((kind) => [kind, items.filter((i) => i.kind === kind)]),
  );
  const history = events.map((e) => {
    const { sheet, type } = bindings.get(e.kind)!;
    return {
      ...e,
      section: { id: sheet.slug, title: sheet.label, title_zh: sheet.label_zh },
      state_zh: type.states.find((s) => s.id === e.state)?.zh,
    };
  });
  return { ...groups, registers, items, events: history, resources, catalog, can_publish, published };
}
async function publish(ctx: OperationContext, args: Record<string, unknown>) {
  const { items, can_publish } = await list(ctx, args);
  if (!can_publish) fail("A lab administrator must publish this template.", 403);
  const row = items.find((i) => i.entry_id === args.entry_id);
  if (!row || row.template_id) fail("Select a current original entry.", 409);
  const binding = definitions(ctx.host.extensions.list(point)).get(row.kind)!;
  if (!binding.type.share) fail("This register does not allow sharing.", 403);
  const fields = Object.fromEntries(
    binding.type.share.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]),
  );
  const template = {
    template_id: newUlidId("tpl"),
    name: row.name,
    kind: row.kind,
    simulation: row.simulation,
    fields,
  };
  const origin = row.entity_id;
  if (
    (
      await ctx.host.storage.queryRows(
        "SELECT template_id FROM {{table:catalog}} WHERE org_id=:org AND origin=:origin",
        { org: ctx.orgId, origin },
      )
    ).length
  )
    fail("Already published.", 409);
  if (!ctx.dryRun)
    await ctx.host.storage.executeSql(
      "INSERT INTO {{table:catalog}} (template_id,org_id,origin,owner,document_json) VALUES (:id,:org,:origin,:owner,:doc)",
      { id: template.template_id, org: ctx.orgId, origin, owner: binding.owner, doc: JSON.stringify(template) },
    );
  return template;
}
async function append(ctx: OperationContext, args: Record<string, unknown>) {
  const { items, catalog, events } = await list(ctx, args);
  const parent = items.find((i) => i.entry_id === args.previous_id);
  if (args.previous_id && !parent) fail("This entry is no longer current. Refresh and retry.", 409);
  const template = catalog.find((i) => i.template_id === args.template_id);
  if (args.template_id && (!template || parent)) fail("Select a lab template.");
  if (template) {
    if (["name", "kind", "simulation", ...Object.keys(template.fields)].some((k) => Object.hasOwn(args, k)))
      fail("Shared fields are read-only.");
    if (items.some((i) => i.template_id === template.template_id)) fail("Already in this project.", 409);
    args = {
      ...args,
      ...template.fields,
      name: template.name,
      kind: template.kind,
      simulation: template.simulation,
    };
  }
  const val = (field: string) => String(args[field] ?? "").trim();
  const required = (field: string) => val(field) || fail("Missing " + field.replaceAll("_", " ") + ".");
  const kind = parent?.kind ?? required("kind");
  const bindings = definitions(ctx.host.extensions.list(point));
  const binding = bindings.get(kind);
  if (!binding) fail("Unknown or disabled register.");
  const { type, owner } = binding;
  const allowed = new Set(parent ? mutable : [...common, ...type.fields.flatMap((f) => [f.key, f.fallback])]);
  if (Object.keys(args).some((k) => !allowed.has(k))) fail("Unexpected field for this register.");
  const entry_id = newUlidId("fce"),
    logged_at = new Date().toISOString();
  const raw = val("occurred_at") || logged_at;
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(raw) ||
    !Number.isFinite(Date.parse(raw)) ||
    new Date(raw).toISOString().slice(0, 10) !== raw.slice(0, 10)
  )
    fail("Use a valid UTC timestamp.");
  const occurred_at = new Date(raw).toISOString();
  if (occurred_at > logged_at) fail("A handoff cannot be in the future.");
  if (parent && occurred_at <= parent.occurred_at) fail("A handoff must follow the previous entry.");
  const state = val("state") || type.states[0]!.id;
  if (
    parent ? !type.states.find((s) => s.id === parent.state)?.next.includes(state) : state !== type.states[0]!.id
  )
    fail("Invalid state transition.", 409);
  const row: EventRow = {
    ...parent,
    entry_id,
    entity_id: parent?.entity_id ?? entry_id,
    previous_id: parent?.entry_id ?? null,
    kind,
    provider: owner,
    ...(template ? { template_id: template.template_id } : {}),
    name: parent?.name ?? required("name"),
    state,
    occurred_at,
    logged_at,
    simulation: parent?.simulation ?? args.simulation === true,
    author: ctx.actorId,
    note: required("note"),
  };
  delete row.ref;
  if (!parent) {
    for (const field of type.fields) {
      const { key, type: format, fallback } = field;
      const input = args[key];
      if (fallback && val(fallback)) {
        if (input !== undefined || typeof args[fallback] !== "string")
          fail("Choose either a reference or a label.");
        row[fallback] = required(fallback);
        continue;
      }
      if (field.optional && input === undefined) continue;
      if (format === "number") {
        if (
          typeof input !== "number" ||
          !Number.isFinite(input) ||
          input < (field.min ?? -Infinity) ||
          input > (field.max ?? Infinity)
        )
          fail("Invalid " + field.label + ".");
        row[key] = input;
        continue;
      }
      if (typeof input !== "string") fail("Missing " + field.label + ".");
      const value = required(key);
      if (
        format === "ref" &&
        !events.some(
          (r) =>
            r.entity_id === value &&
            r.previous_id === null &&
            r.occurred_at <= occurred_at &&
            bindings.get(r.kind)?.type.provides === field.accept,
        )
      )
        fail("Choose an existing " + field.label + " in this project.");
      if (format === "choice" && !field.options!.some((o) => o.id === value)) fail("Invalid " + field.label + ".");
      if (format === "timezone") {
        try {
          new Intl.DateTimeFormat("en", { timeZone: value });
        } catch {
          fail("Use an IANA time zone.");
        }
      }
      row[key] = value;
    }
    const pointFields = type.point;
    if (
      pointFields &&
      (Math.abs(Number(row[pointFields.latitude])) > 90 || Math.abs(Number(row[pointFields.longitude])) > 180)
    )
      fail("Invalid position.");
    if (type.distinct) {
      const keys = type.distinct
        .map((k) => val(k) || val(type.fields.find((f) => f.key === k)?.fallback ?? ""))
        .filter(Boolean)
        .map((v) => v.toLowerCase());
      if (new Set(keys).size !== keys.length) fail("Choose distinct values.");
    }
    if (val("source")) row.source = val("source");
    if (args.artifact_id) {
      const file = await ctx.host.artifacts.getMeta(String(args.artifact_id));
      if (file?.org_id !== ctx.orgId || file.project_id !== ctx.projectId)
        fail("Choose a source in this project.");
      row.artifact_id = String(args.artifact_id);
    }
  }
  if (args.record_id || args.revision) {
    if (!args.record_id || !args.revision) fail("Select an exact record revision.");
    const rec = await ctx.host.coreRead.getRecord(
      String(args.project_id),
      String(args.record_id),
      Number(args.revision),
    );
    if (!rec || rec.state !== "committed" || rec.revision !== args.revision)
      fail("Select a committed record revision in this project.");
    row.ref = {
      record_id: String(args.record_id),
      revision: Number(args.revision),
      protocol_id: String(rec.protocol_id),
      title: String((rec.data as Record<string, unknown>)?.title ?? rec.protocol_id).slice(0, 160),
      digest: String(rec.digest),
    };
  }
  const key = type.identity ? String(row[type.identity]) : template?.template_id;
  if (
    !parent &&
    key &&
    type.identity &&
    items.some((i) => i.kind === kind && String(i[type.identity!]).toLowerCase() === key.toLowerCase())
  )
    fail("Identifier already registered.", 409);
  if (!ctx.dryRun)
    await ctx.host.storage.executeSql(
      `INSERT INTO {{table:events}} (entry_id,org_id,project_id,entity_id,previous_id,registered_key,occurred_at,document_json)
 VALUES (:id,:org,:project,:entity,:parent,:key,:at,:doc)`,
      {
        id: entry_id,
        org: ctx.orgId,
        project: ctx.projectId,
        entity: row.entity_id,
        parent: row.previous_id,
        key: !parent && key ? kind + ":" + key.toLowerCase() : null,
        at: occurred_at,
        doc: JSON.stringify(row),
      },
    );
  return { ...row };
}
export function createPlugin() {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    sqlMigrations: SQL_MIGRATIONS,
    projectPageFactories: { [point]: { domain, entry: "@airalogy/plugin-facilities", pages } },
    handlers: { "facilities.list": list, "facilities.append": append, "facilities.publish": publish },
  });
}
export default createPlugin;
