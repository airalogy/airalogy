import {
  commandsManifest,
  definePlugin,
  extension,
  newUlidId,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  strSchema,
  utcNowIso,
  type OperationContext,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";
import type { Entry, Reference } from "./model.js";

const domain = "plugin:airalogy.journal";
const path = "/projects/:projectId/journal";
const menu = "project_journal";
export const PLUGIN_MANIFEST = officialManifest({
  slug: "journal",
  name: "Team Journal",
  version: "1.0.0",
  kind: "domain",
  layer: "domain",
  trustTier: "official_isolated",
  description: "Project handoffs and independent review with permanent links to specific record revisions.",
  deps: [pluginDep("airalogy.core"), pluginDep("airalogy.timeline", { versionRange: "^2.0.0", optional: true })],
  hostCaps: [
    "org:read",
    "records:read",
    "artifacts:read",
    "plugins:invoke",
    "storage:plugin:read",
    "storage:plugin:write",
  ],
  domains: [
    {
      domain_id: domain,
      title: "Team Journal",
      description: "Read and add research handoffs and evidence-backed decisions.",
    },
  ],
  postgresSchema: "plugin_journal",
  migrationsDir: "migrations",
  hasCommands: true,
  menus: [
    {
      id: menu,
      slot: "project.sidebar",
      group: "collaboration",
      label: "Team Journal",
      icon: "book-open",
      route_path: path,
      order: 108,
    },
  ],
  webRoutes: [{ path, entry_esm: "@airalogy/plugin-journal", contract: "dom-mount-v1", required_domain: domain }],
  extensions: [
    {point:"airalogy.core/artifact-witnesses", id:"journal_materials",data:{list_operation:"journal.list",material_field:"materials",time_field:"occurred_at"}},
    extension("airalogy.core/history-sources", "journal_history", {
      title: "Team Journal",
      title_zh: "团队日志",
      states_zh: { closed: "已复核", open: "待处理" },
      list_operation: "journal.list",
      items_path: "items",
      entity_field: "thread_id",
      time_field: "occurred_at",
      logged_field: "logged_at",
      title_field: "title",
      state_field: "state",
      detail_field: "author",
    }),
    extension("airalogy.timeline/sources", "journal_events", {
      source_id: "journal",
      title: "Team Journal",
      kind: "milestone",
      list_operation: "journal.list",
      items_path: "items",
      id_field: "entry_id",
      title_field: "title",
      date_field: "occurred_at",
      meta_field: "author",
      status_field: "state",
      target_menu_id: menu,
    }),
    extension("airalogy.core/project-pulse", "journal_pulse", {
      pulse_id: "journal",
      title: "Team Journal",
      unit_label: "entries",
      list_operation: "journal.list",
      items_path: "items",
      title_field: "title",
      meta_field: "occurred_at",
      menu_id: menu,
      org_scoped: false,
      order: 16,
    }),
  ],
});
export const SQL_MIGRATIONS: PluginSqlMigration[] = [
  {
    id: "0001_journal_entries",
    statements: [
      'CREATE SCHEMA IF NOT EXISTS "plugin_journal"',
      `CREATE TABLE IF NOT EXISTS "plugin_journal"."entries" (
    entry_id VARCHAR(64) PRIMARY KEY, org_id VARCHAR(128) NOT NULL, project_id VARCHAR(128) NOT NULL,
    thread_id VARCHAR(64) NOT NULL, previous_id VARCHAR(64) UNIQUE,
    occurred_at VARCHAR(40) NOT NULL, lineage_root VARCHAR(256) NOT NULL, document_json TEXT NOT NULL
  )`,
      'CREATE INDEX IF NOT EXISTS "ix_journal_project" ON "plugin_journal"."entries" (org_id,project_id,occurred_at)',
    ],
  },
];
const project_id = strSchema(128);
const ops = { domain, requiredDomainReads: ["records"] };
export const COMMAND_MANIFEST = commandsManifest("airalogy.journal", [
  operationSpec({
    ...ops,
    id: "journal.list",
    kind: "query",
    title: "Read team journal",
    description: "Read this project's handoffs in order, optionally restricted to one thread.",
    minimumAccess: "read",
    inputSchema: objSchema({ project_id, thread_id: strSchema(64) }, ["project_id"]),
    outputSchema: { type: "object", required: ["items"] },
  }),
  operationSpec({
    ...ops,
    id: "journal.append",
    kind: "command",
    minimumAccess: "write_review",
    riskLevel: "low",
    title: "Record a handoff or review",
    description:
      "Start a thread or respond to its latest entry. A different reviewer must close it with committed evidence.",
    inputSchema: objSchema(
      {
        project_id,
        request_key: strSchema(128, 4),
        dry_run: { type: "boolean" },
        title: strSchema(160),
        section: strSchema(100),
        site: strSchema(100),
        simulation: { type: "boolean" },
        previous_id: strSchema(64),
        occurred_at: strSchema(40),
        body: strSchema(4000),
        next_step: strSchema(600),
        state: { enum: ["open", "returned", "closed"] },
        records: {
          type: "array",
          maxItems: 12,
          uniqueItems: true,
          items: objSchema({ record_id: strSchema(64), revision: { type: "integer", minimum: 1 } }, [
            "record_id",
            "revision",
          ]),
        },
        artifact_ids: { type: "array", maxItems: 12, uniqueItems: true, items: strSchema(64) },
      },
      ["request_key", "project_id", "body", "state"],
    ),
    outputSchema: { type: "object", required: ["entry_id", "thread_id", "state"] },
    eventType: "journal.entry_added",
  }),
]);
const fail = (message: string, statusCode = 422): never => {
  throw new OperationError("invalid_journal_entry", message, { statusCode });
};
async function scope(ctx: OperationContext, args: Record<string, unknown>) {
  const project = String(args.project_id);
  const limits = ctx.resourceConstraints;
  if (limits?.isolation_mode === "self_submitted_only" || limits?.protocol_ids?.length || limits?.pinned_batch_id)
    fail("This journal requires access to the full project.", 403);
  if (ctx.projectId !== project || (await ctx.host.coreRead.getProject(project))?.org_id !== ctx.orgId)
    fail("Choose a project in the active lab.", 403);
  return { org: ctx.orgId, project };
}
const read = (row: Record<string, unknown>) => JSON.parse(String(row.document_json)) as Entry;
async function list(ctx: OperationContext, args: Record<string, unknown>) {
  const params = await scope(ctx, args);
  const filter = args.thread_id ? " AND thread_id=:thread" : "";
  const rows = await ctx.host.storage.queryRows(
    "SELECT document_json FROM {{table:entries}} WHERE org_id=:org AND project_id=:project" +
      filter +
      " ORDER BY occurred_at,entry_id",
    args.thread_id ? { ...params, thread: args.thread_id } : params,
  );
  return { items: rows.map(read) };
}
async function append(ctx: OperationContext, args: Record<string, unknown>) {
  const params = await scope(ctx, args);
  const previous_id = String(args.previous_id ?? "").trim() || null;
  const db = ctx.host.storage;
  const previous = previous_id
    ? (
        await db.queryRows(
          "SELECT document_json,lineage_root FROM {{table:entries}} WHERE org_id=:org AND project_id=:project AND entry_id=:previous",
          { ...params, previous: previous_id },
        )
      )[0]
    : null;
  if (previous_id && !previous) fail("Select an entry in this project.", 404);
  const parent = previous ? read(previous) : null;
  const state = args.state as Entry["state"];
  const title = parent?.title ?? String(args.title ?? "").trim(),
    body = String(args.body).trim(),
    next_step = String(args.next_step ?? "").trim();
  if (!parent && state !== "open") fail("Start an open thread before reviewing it.");
  if (!title || !body || (!next_step && state !== "closed")) fail("Add a title, observation and the next action.");
  if (parent?.state === "closed") fail("This review is closed. Start a new thread.", 409);
  if (
    parent &&
    (
      await db.queryRows(
        "SELECT entry_id FROM {{table:entries}} WHERE org_id=:org AND project_id=:project AND previous_id=:previous",
        { ...params, previous: previous_id },
      )
    ).length
  )
    fail("Another entry was added. Refresh the thread before responding.", 409);
  const now = utcNowIso();
  const raw = String(args.occurred_at ?? now);
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(raw) ||
    !Number.isFinite(Date.parse(raw)) ||
    new Date(raw.slice(0, 10) + "T00:00:00Z").toISOString().slice(0, 10) !== raw.slice(0, 10)
  )
    fail("Use a valid dated observation with a time zone.");
  const occurred_at = new Date(raw).toISOString();
  if (parent && occurred_at < parent.occurred_at) fail("The response cannot predate the original entry.");
  const lineage = ctx.lineageRoot || ctx.sessionUserId || ctx.actorId;
  if (state === "closed" && (previous?.lineage_root === lineage || parent?.actor_id === ctx.actorId))
    fail("A different colleague must review this handoff.", 403);
  if (parent?.state === "returned" && state === "closed")
    fail("Add a new observation with evidence before closing a returned handoff.");
  const history =
    parent && (state === "closed" || parent.state === "returned")
      ? await db.queryRows(
          "SELECT lineage_root,document_json FROM {{table:entries}} WHERE org_id=:org AND project_id=:project AND thread_id=:thread",
          { ...params, thread: parent.thread_id },
        )
      : [];
  if (
    state === "closed" &&
    history.some(
      (r) => read(r).previous_id === null && (r.lineage_root === lineage || read(r).actor_id === ctx.actorId),
    )
  )
    fail("The person who opened this thread cannot close their own review.", 403);
  const references: Reference[] = [];
  for (const item of (args.records ?? []) as Reference[]) {
    const r = await ctx.host.coreRead.getRecord(params.project, item.record_id, item.revision);
    if (!r || r.state !== "committed") return fail("Choose a committed record revision from this project.");
    const title = (r.data as Record<string, unknown>)?.title;
    references.push({
      ...(typeof title === "string" ? { title: title.slice(0, 140) } : {}),
      record_id: item.record_id,
      revision: item.revision,
      protocol_id: String(r.protocol_id),
      version: String(r.version),
      digest: String(r.digest),
      ir_digest: String(r.ir_digest),
    });
  }
  if ((state === "closed" || parent?.state === "returned") && !references.length)
    fail("Link a committed record to document the decision.");
  if (
    parent?.state === "returned" &&
    !references.some((next) => history.every((r) => !read(r).references.some((old) => old.digest === next.digest)))
  )
    fail("Include a new record or revision that addresses the return.");
  const materials: Entry["materials"] = [];
  for (const id of (args.artifact_ids ?? []) as string[]) {
    const f = await ctx.host.artifacts.getMeta(id);
    if (!f || f.org_id !== ctx.orgId || f.project_id !== params.project)
      return fail("Choose a file in this project.");
    materials.push({ artifact_id: id, filename: String(f.filename), sha256: String(f.sha256) });
  }
  const entry_id = newUlidId("jrn");
  let author = ctx.actorId;
  if (ctx.sessionUserId && ctx.readableDomains.has("org")) {
    const principals = await ctx.host.plugins.query("projects.list_principals", { project_id: params.project });
    const actor = (principals.items as Record<string, unknown>[]).find(
      (p) => p.principal_id === ctx.sessionUserId,
    );
    if (actor?.display_name) author = String(actor.display_name);
  }
  const entry: Entry = {
    entry_id,
    thread_id: parent?.thread_id ?? entry_id,
    previous_id,
    title,
    section: parent?.section ?? String(args.section ?? "").trim(),
    site: String(args.site ?? parent?.site ?? "").trim(),
    simulation: parent?.simulation ?? args.simulation === true,
    author,
    actor_id: ctx.actorId,
    body,
    next_step,
    state,
    occurred_at,
    logged_at: now,
    references,
    materials,
  };
  if (!ctx.dryRun)
    await db.executeSql(
      `INSERT INTO {{table:entries}} (entry_id,org_id,project_id,thread_id,previous_id,occurred_at,lineage_root,document_json)
     VALUES (:id,:org,:project,:thread,:previous,:at,:lineage,:doc)`,
      {
        ...params,
        id: entry_id,
        thread: entry.thread_id,
        previous: previous_id,
        at: occurred_at,
        lineage,
        doc: JSON.stringify(entry),
      },
    );
  return { ...entry };
}
export function createPlugin() {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    sqlMigrations: SQL_MIGRATIONS,
    handlers: { "journal.list": list, "journal.append": append },
  });
}
export default createPlugin;
