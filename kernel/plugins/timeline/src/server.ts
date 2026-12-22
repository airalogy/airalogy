/**
 * Official L1 `airalogy.timeline` Foundation Plugin — Temporal Axis & Living Scientific Calendar.
 *
 * Projects live multi-stage record checkpoints (`records.list_checkpoints`), planned protocol runs
 * (`plugin_timeline.scheduled_runs`), and federated domain temporal sources (`airalogy.timeline/sources`
 * extension point: lab meetings, inventory lot expirations, instrument calibrations) into a single
 * actionable scientific calendar & longitudinal cohort workbench.
 */

import {
  agentSkillSpec,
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
  utcNowIso,
  type OperationContext,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";

const PLUGIN_ID = "airalogy.timeline";
const RESOURCE_DOMAIN = `plugin:${PLUGIN_ID}`;
export const TIMELINE_SOURCES_POINT = "airalogy.timeline/sources";

export const TIMELINE_SOURCE_EXT_SCHEMA: Record<string, unknown> = objSchema(
  {
    source_id: { type: "string", pattern: "^[a-z][a-z0-9_-]{0,63}$" },
    title: strSchema(120),
    kind: { enum: ["meeting", "expiry", "calibration", "workflow", "milestone"] },
    list_operation: strSchema(128),
    items_path: strSchema(64),
    id_field: strSchema(64),
    title_field: strSchema(64),
    date_field: strSchema(64),
    meta_field: strSchema(64),
    status_field: strSchema(64),
    target_menu_id: strSchema(64),
  },
  ["source_id", "title", "kind", "list_operation", "id_field", "title_field", "date_field"],
);

interface TimelineSourceSpec {
  source_id: string;
  title: string;
  kind: "meeting" | "expiry" | "calibration" | "workflow" | "milestone";
  list_operation: string;
  items_path?: string;
  id_field: string;
  title_field: string;
  date_field: string;
  meta_field?: string;
  status_field?: string;
  target_menu_id?: string;
}

export const SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_timeline_scheduled_runs",
    statements: [
      'CREATE SCHEMA IF NOT EXISTS "plugin_timeline"',
      `CREATE TABLE IF NOT EXISTS "plugin_timeline"."scheduled_runs" (
        schedule_id VARCHAR(64) PRIMARY KEY,
        org_id VARCHAR(128) NOT NULL,
        project_id VARCHAR(128) NOT NULL,
        protocol_id VARCHAR(128) NOT NULL,
        protocol_version VARCHAR(64) NOT NULL DEFAULT '',
        title VARCHAR(200) NOT NULL,
        scheduled_for VARCHAR(64) NOT NULL,
        sample_count INTEGER NOT NULL DEFAULT 1,
        status VARCHAR(32) NOT NULL DEFAULT 'planned',
        notes TEXT NOT NULL DEFAULT '',
        linked_record_id VARCHAR(64),
        created_by VARCHAR(160) NOT NULL,
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_timeline_sched_proj"
        ON "plugin_timeline"."scheduled_runs" (org_id, project_id, scheduled_for)`,
    ],
  },
];

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "timeline",
  name: "Lab Timeline & Calendar",
  description:
    "Organic scientific calendar and longitudinal cohort timeline projecting multi-stage record checkpoints, scheduled runs, reagent expirations, calibrations, and lab meetings.",
  version: "2.1.0",
  kind: "domain",
  layer: "foundation",
  trustTier: "official_isolated",
  deps: [pluginDep("airalogy.core")],
  hostCaps: [
    "org:read",
    "records:read",
    "protocols:read",
    "plugins:invoke",
    "storage:plugin:read",
    "storage:plugin:write",
    "events:publish",
  ],
  domains: [
    {
      domain_id: RESOURCE_DOMAIN,
      title: "Lab Timeline & Calendar",
      description: "Inspect temporal experiment checkpoints, cohort schedules, and plan upcoming protocol runs.",
    },
  ],
  postgresSchema: "plugin_timeline",
  migrationsDir: "migrations",
  extensionPoints: [
    extensionPoint(
      TIMELINE_SOURCES_POINT,
      "Timeline Temporal Event Sources",
      TIMELINE_SOURCE_EXT_SCHEMA,
      "Register domain plugin queries (meetings, lot expirations, instrument calibrations) projected onto the Lab Calendar.",
    ),
  ],
  extensions: [
    extension("airalogy.core/project-pulse", "timeline_pulse", {
      pulse_id: "timeline",
      title: "Calendar",
      unit_label: "scheduled",
      list_operation: "timeline.get_agenda",
      items_path: "scheduled_runs",
      title_field: "title",
      meta_field: "scheduled_for",
      menu_id: "project_timeline",
      org_scoped: false,
      order: 35,
    }),
  ],
  menus: [
    {
      id: "project_timeline",
      slot: "project.sidebar",
      group: "research",
      label: "Calendar",
      icon: "calendar",
      route_path: "/projects/:projectId/timeline",
      order: 115,
    },
  ],
  webRoutes: [
    {
      path: "/projects/:projectId/timeline",
      entry_esm: "@airalogy/plugin-timeline",
      contract: "dom-mount-v1",
      required_domain: RESOURCE_DOMAIN,
    },
  ],
  agentSkills: [
    agentSkillSpec({
      id: "lab_timeline_planning",
      title: "Temporal Experiment Planning & Stage Checkpoints",
      summary:
        "Inspect overdue/due protocol stage checkpoints, cohort timelines, and schedule upcoming benchtop runs on the Living Lab Calendar.",
      whenToUse:
        "When the researcher asks what is due today/this week, wants to check multi-day cohort progress, or wants to schedule future runs.",
      recommendedOperations: ["timeline.get_agenda", "timeline.schedule_run", "timeline.update_run"],
      guidanceMarkdown:
        "Call `timeline.get_agenda` to inspect overdue & upcoming multi-stage protocol checkpoints, planned runs, lab meetings, and instrument/reagent events on the shared temporal axis. Call `timeline.schedule_run` to place planned future protocol runs onto the project calendar.",
    }),
  ],
  hasCommands: true,
});

export const COMMAND_MANIFEST: Record<string, unknown> = commandsManifest(PLUGIN_ID, [
  operationSpec({
    id: "timeline.get_agenda",
    kind: "query",
    title: "Get Living Lab Timeline & Calendar Agenda",
    description:
      "Aggregate active multi-stage record checkpoints, cohort progress rails, planned protocol runs, and federated lab calendar events for a project.",
    domain: RESOURCE_DOMAIN,
    minimumAccess: "read",
    requiredDomainReads: ["records"],
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        protocol_id: strSchema(128),
        include_sealed: { type: "boolean" },
      },
      ["project_id"],
    ),
    outputSchema: {
      type: "object",
      required: ["checkpoints", "cohorts", "scheduled_runs", "federated_events", "summary"],
    },
    eventType: "timeline.agenda_queried",
    recordPayloadDigest: false,
  }),
  operationSpec({
    id: "timeline.schedule_run",
    kind: "command",
    title: "Schedule Calendar Event or Protocol Run",
    description:
      "Add a planned protocol run or standalone general lab event/reminder onto the project Lab Calendar (protocol_id is optional).",
    domain: RESOURCE_DOMAIN,
    minimumAccess: "write_review",
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        protocol_id: strSchema(128, 0),
        protocol_version: strSchema(64, 0),
        title: strSchema(200),
        scheduled_for: strSchema(64),
        sample_count: { type: "integer", minimum: 1, maximum: 10000 },
        notes: strSchema(2000, 0),
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "title", "scheduled_for"],
    ),
    outputSchema: { type: "object", required: ["schedule_id", "status"] },
    eventType: "timeline.run_scheduled",
  }),
  operationSpec({
    id: "timeline.update_run",
    kind: "command",
    title: "Update Scheduled Event or Protocol Run",
    description: "Edit title/protocol/date/samples/notes, reschedule, complete, restore, or cancel a calendar event or planned protocol run.",
    domain: RESOURCE_DOMAIN,
    minimumAccess: "write_review",
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        schedule_id: strSchema(64),
        title: strSchema(200),
        protocol_id: strSchema(128, 0),
        protocol_version: strSchema(64, 0),
        sample_count: { type: "integer", minimum: 1, maximum: 10000 },
        status: { enum: ["planned", "launched", "completed", "cancelled"] },
        scheduled_for: strSchema(64),
        linked_record_id: strSchema(64),
        notes: strSchema(2000, 0),
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "schedule_id"],
    ),
    outputSchema: { type: "object", required: ["schedule_id", "status"] },
    eventType: "timeline.run_updated",
  }),
  operationSpec({
    id: "timeline.delete_run",
    kind: "command",
    title: "Delete Scheduled Protocol Run",
    description: "Permanently remove a scheduled protocol run from the project Lab Calendar.",
    domain: RESOURCE_DOMAIN,
    minimumAccess: "write_review",
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        schedule_id: strSchema(64),
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "schedule_id"],
    ),
    outputSchema: { type: "object", required: ["schedule_id", "deleted"] },
    eventType: "timeline.run_deleted",
  }),
]);

async function ensureProject(ctx: OperationContext, projectId: string): Promise<void> {
  const proj = await ctx.host.coreRead.getProject(projectId);
  if (!proj || proj.org_id !== ctx.orgId) {
    throw new OperationError("insufficient_scope", "Project not found in active organization.", {
      statusCode: 403,
    });
  }
}

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    sqlMigrations: SQL_MIGRATIONS,
    handlers: {
      "timeline.get_agenda": async (ctx, args) => {
        const projectId = String(args.project_id);
        await ensureProject(ctx, projectId);

        // 1. Core temporal stage checkpoints & longitudinal cohorts
        let checkpoints: Array<Record<string, unknown>> = [];
        let cohorts: Array<Record<string, unknown>> = [];
        try {
          const coreRes = (await ctx.host.plugins.query("records.list_checkpoints", {
            project_id: projectId,
            ...(typeof args.protocol_id === "string" && args.protocol_id
              ? { protocol_id: args.protocol_id }
              : {}),
            include_sealed: args.include_sealed !== false,
          })) as {
            checkpoints?: Array<Record<string, unknown>>;
            cohorts?: Array<Record<string, unknown>>;
          };
          checkpoints = coreRes.checkpoints ?? [];
          cohorts = coreRes.cohorts ?? [];
        } catch {
          // keep calendar resilient even if records query unavailable
        }

        // 2. Planned runs in isolated plugin_timeline storage
        const schedRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:scheduled_runs}}
           WHERE org_id = :org_id AND project_id = :pid
           ORDER BY scheduled_for ASC, created_at DESC`,
          { org_id: ctx.orgId, pid: projectId },
        );
        const scheduledRuns = schedRows.map((r: Record<string, unknown>) => ({
          schedule_id: String(r.schedule_id),
          protocol_id: String(r.protocol_id),
          protocol_version: String(r.protocol_version ?? ""),
          title: String(r.title),
          scheduled_for: String(r.scheduled_for),
          sample_count: Number(r.sample_count ?? 1),
          status: String(r.status ?? "planned"),
          notes: String(r.notes ?? ""),
          linked_record_id: r.linked_record_id ? String(r.linked_record_id) : null,
          created_by: String(r.created_by ?? ""),
          created_at: String(r.created_at ?? ""),
        }));

        // 3. Federated temporal sources from active plugins (meetings, inventory expiry, instrument calibrations)
        const sources = ctx.host.extensions.list(TIMELINE_SOURCES_POINT) as unknown as Array<{
          plugin_id: string;
          data: TimelineSourceSpec;
        }>;
        const federatedEvents: Array<Record<string, unknown>> = [];
        for (const ext of sources) {
          const src = ext.data;
          if (!src?.list_operation || !src.date_field) continue;
          try {
            const res = (await ctx.host.plugins.query(src.list_operation, {
              project_id: projectId,
            })) as Record<string, unknown>;
            const list = (res[src.items_path ?? "items"] as Array<Record<string, unknown>> | undefined) ?? [];
            for (const item of list) {
              const rawDate = item[src.date_field];
              if (typeof rawDate !== "string" || !rawDate.trim()) continue;
              federatedEvents.push({
                event_id: `${src.source_id}:${String(item[src.id_field] ?? "")}`,
                source_id: src.source_id,
                source_title: src.title,
                kind: src.kind,
                title: String(item[src.title_field] ?? item[src.id_field] ?? src.title),
                at: rawDate,
                meta: src.meta_field && item[src.meta_field] != null ? String(item[src.meta_field]) : "",
                status: src.status_field && item[src.status_field] != null ? String(item[src.status_field]) : "",
                target_menu_id: src.target_menu_id ?? null,
              });
            }
          } catch {
            // fail-open per federated source
          }
        }
        federatedEvents.sort((a, b) => String(a.at).localeCompare(String(b.at)));

        const nowMs = ctx.asOf ? Date.parse(ctx.asOf.until) : Date.now();
        const horizon14d = nowMs + 14 * 86_400_000;
        const overdueCount = checkpoints.filter((c) => c.status === "overdue").length;
        const dueTodayCount = checkpoints.filter((c) => c.status === "due_today").length;
        const upcoming14dCount = checkpoints.filter((c) => {
          if (c.status !== "upcoming" || typeof c.due_at !== "string") return false;
          const ms = Date.parse(c.due_at);
          return Number.isFinite(ms) && ms <= horizon14d;
        }).length;
        const plannedActiveCount = scheduledRuns.filter((r) => r.status === "planned").length;
        const activeCohortsCount = cohorts.filter((c) => c.lifecycle_state === "in_progress").length;

        return {
          checkpoints,
          cohorts,
          scheduled_runs: scheduledRuns,
          federated_events: federatedEvents,
          sources: sources.map((s) => ({
            source_id: s.data.source_id,
            title: s.data.title,
            kind: s.data.kind,
            plugin_id: s.plugin_id,
          })),
          summary: {
            overdue: overdueCount,
            due_today: dueTodayCount,
            upcoming_14d: upcoming14dCount,
            planned_runs: plannedActiveCount,
            active_cohorts: activeCohortsCount,
            federated_count: federatedEvents.length,
          },
        };
      },

      "timeline.schedule_run": async (ctx, args) => {
        const projectId = String(args.project_id);
        await ensureProject(ctx, projectId);
        const scheduleId = newUlidId("sch");
        const now = utcNowIso();
        const title = String(args.title).trim();
        const protocolId = typeof args.protocol_id === "string" ? args.protocol_id.trim() : "";
        const protocolVersion =
          protocolId && typeof args.protocol_version === "string" ? args.protocol_version.trim() : "";
        const scheduledFor = String(args.scheduled_for).trim();
        const sampleCount = Math.max(1, Math.floor(Number(args.sample_count ?? 1)));
        const notes = String(args.notes ?? "");

        if (!ctx.dryRun) {
          await ctx.host.storage.executeSql(
            `INSERT INTO {{table:scheduled_runs}}
              (schedule_id, org_id, project_id, protocol_id, protocol_version, title, scheduled_for, sample_count, status, notes, linked_record_id, created_by, created_at, updated_at)
             VALUES
              (:id, :org_id, :pid, :proto_id, :proto_ver, :title, :sched_for, :samples, 'planned', :notes, NULL, :actor, :now, :now)`,
            {
              id: scheduleId,
              org_id: ctx.orgId,
              pid: projectId,
              proto_id: protocolId,
              proto_ver: protocolVersion,
              title,
              sched_for: scheduledFor,
              samples: sampleCount,
              notes,
              actor: ctx.actorId,
              now,
            },
          );
        }

        return {
          schedule_id: scheduleId,
          protocol_id: protocolId,
          title,
          scheduled_for: scheduledFor,
          sample_count: sampleCount,
          status: "planned",
          dry_run: ctx.dryRun,
        };
      },

      "timeline.update_run": async (ctx, args) => {
        const projectId = String(args.project_id);
        const scheduleId = String(args.schedule_id);
        await ensureProject(ctx, projectId);
        const existingRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:scheduled_runs}}
           WHERE schedule_id = :id AND org_id = :org_id AND project_id = :pid`,
          { id: scheduleId, org_id: ctx.orgId, pid: projectId },
        );
        const existing = existingRows[0];
        if (!existing) {
          throw new OperationError("not_found", `Scheduled run '${scheduleId}' not found.`, {
            statusCode: 404,
          });
        }

        const nextTitle =
          typeof args.title === "string" && args.title.trim() ? args.title.trim() : String(existing.title);
        const nextProtoId =
          args.protocol_id !== undefined
            ? String(args.protocol_id ?? "").trim()
            : String(existing.protocol_id ?? "");
        const nextProtoVer =
          !nextProtoId
            ? ""
            : args.protocol_version !== undefined
              ? String(args.protocol_version ?? "")
              : String(existing.protocol_version ?? "");
        const nextSampleCount =
          args.sample_count !== undefined
            ? Math.max(1, Math.floor(Number(args.sample_count) || 1))
            : Number(existing.sample_count ?? 1);
        const nextStatus = String(args.status ?? existing.status);
        const nextDate = String(args.scheduled_for ?? existing.scheduled_for);
        const nextLinked =
          args.linked_record_id !== undefined ? String(args.linked_record_id) : existing.linked_record_id;
        const nextNotes = args.notes !== undefined ? String(args.notes) : String(existing.notes ?? "");

        if (!ctx.dryRun) {
          await ctx.host.storage.executeSql(
            `UPDATE {{table:scheduled_runs}}
             SET title = :title, protocol_id = :proto_id, protocol_version = :proto_ver, sample_count = :samples,
                 status = :status, scheduled_for = :sched_for, linked_record_id = :linked, notes = :notes, updated_at = :now
             WHERE schedule_id = :id AND org_id = :org_id AND project_id = :pid`,
            {
              title: nextTitle,
              proto_id: nextProtoId,
              proto_ver: nextProtoVer,
              samples: nextSampleCount,
              status: nextStatus,
              sched_for: nextDate,
              linked: nextLinked ?? null,
              notes: nextNotes,
              now: utcNowIso(),
              id: scheduleId,
              org_id: ctx.orgId,
              pid: projectId,
            },
          );
        }

        return {
          schedule_id: scheduleId,
          title: nextTitle,
          protocol_id: nextProtoId,
          protocol_version: nextProtoVer,
          sample_count: nextSampleCount,
          status: nextStatus,
          scheduled_for: nextDate,
          notes: nextNotes,
          dry_run: ctx.dryRun,
        };
      },

      "timeline.delete_run": async (ctx, args) => {
        const projectId = String(args.project_id);
        const scheduleId = String(args.schedule_id);
        await ensureProject(ctx, projectId);
        const existingRows = await ctx.host.storage.queryRows(
          `SELECT schedule_id FROM {{table:scheduled_runs}}
           WHERE schedule_id = :id AND org_id = :org_id AND project_id = :pid`,
          { id: scheduleId, org_id: ctx.orgId, pid: projectId },
        );
        if (!existingRows[0]) {
          throw new OperationError("not_found", `Scheduled run '${scheduleId}' not found.`, {
            statusCode: 404,
          });
        }
        if (!ctx.dryRun) {
          await ctx.host.storage.executeSql(
            `DELETE FROM {{table:scheduled_runs}}
             WHERE schedule_id = :id AND org_id = :org_id AND project_id = :pid`,
            { id: scheduleId, org_id: ctx.orgId, pid: projectId },
          );
        }
        return {
          schedule_id: scheduleId,
          deleted: true,
          dry_run: ctx.dryRun,
        };
      },
    },
  });
}

export default createPlugin;
