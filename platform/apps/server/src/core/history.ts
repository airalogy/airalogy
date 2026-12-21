import { OperationError, type OperationContext, type OperationHandler } from "@airalogy/plugin-sdk";
import { historyPage } from "./revisionIndex.js";
import { historicalPages } from "./pluginTime.js";
import { readContribution } from "./resources.js";
import type { CommandRouter } from "@airalogy/extension-host";
import type { SqlExecutor } from "../db.js";

type Activity = { id: string; at: string; name: string; state: string; state_zh?: string; detail: string };
async function sources(
  router: CommandRouter,
  ctx: OperationContext,
  project_id: string,
  end: number,
  start: number | null,
  time: NonNullable<OperationContext["asOf"]>,
) {
  const recorded = time.clock === "recorded";
  const results = await Promise.all(
    router.host
      .extensionRegistryView()
      .list("airalogy.core/history-sources")
      .map(async (entry) => {
        const d = entry.data,
          heading = {
            id: entry.plugin_id + "/" + entry.id,
            title: String(d.title),
            title_zh: String(d.title_zh ?? d.title),
          };
        try {
          // Only project-scoped queries pass this bridge. Each plugin retains its own access checks.
          const out = await readContribution(ctx, () => router, entry, project_id, time);
          const data = out[String(d.items_path)];
          if (!Array.isArray(data)) throw Error("Missing event collection");
          const events: Activity[] = [];
          const headings = new Map<string, typeof heading>();
          let undated = 0;
          for (const row of data) {
            const get = (key: string) => String(row[String(d[key])] ?? "");
            const at = get(recorded ? "logged_field" : "time_field"),
              id = get("entity_field");
            if (!id || !Number.isFinite(Date.parse(at))) {
              undated++;
              continue;
            }
            if (Date.parse(at) > end) continue;
            // A group is presentation metadata. All revisions of one entity remain
            // in its last eligible group so a move cannot duplicate the entity.
            const group = d.group_field ? row[String(d.group_field)] : undefined;
            if (group && typeof group.id === "string" && typeof group.title === "string") {
              const label = typeof group.title_zh === "string" ? group.title_zh : group.title;
              headings.set(id, { id: heading.id + "/" + group.id, title: group.title, title_zh: label });
            }
            events.push({
              at,
              id,
              name: get("title_field"),
              state: [get("state_field"), get("unit_field")].filter(Boolean).join(" "),
              state_zh: d.state_zh_field
                ? get("state_zh_field")
                : (d.states_zh as Record<string, string> | undefined)?.[get("state_field")],
              detail: get("detail_field"),
            });
          }
          events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
          const latest = new Map<string, Activity>(),
            previous = new Map<string, Activity>();
          for (const event of events) {
            latest.set(event.id, event);
            if (start !== null && Date.parse(event.at) < start) previous.set(event.id, event);
          }
          const items = [...latest.values()]
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
            .map((e) => ({
              ...e,
              previous: previous.get(e.id)?.state ?? null,
              previous_zh: previous.get(e.id)?.state_zh,
              changed: start !== null && Date.parse(e.at) >= start,
            }));
          const sections = new Map<
            string,
            typeof heading & { items: typeof items; undated: number; available: boolean; changes: Activity[] }
          >();
          const section = (h: typeof heading) => {
            if (!sections.has(h.id))
              sections.set(h.id, { ...h, items: [], undated: 0, available: true, changes: [] });
            return sections.get(h.id)!;
          };
          for (const item of items) section(headings.get(item.id) ?? heading).items.push(item);
          if (start !== null)
            for (const e of events)
              if (Date.parse(e.at) >= start) section(headings.get(e.id) ?? heading).changes.push(e);
          if (undated || (!sections.size && !d.group_field)) section(heading).undated = undated;
          return [...sections.values()];
        } catch {
          return [{ ...heading, items: [], changes: [], available: false, undated: 0 }];
        }
      }),
  );
  return results.flat();
}
export function instant(input: unknown) {
  const value = String(input);
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value.slice(0, 10)
  )
    throw new OperationError("invalid_input", "Use a valid UTC timestamp.", { statusCode: 422 });
  return Date.parse(value);
}
export function inspectHistory(
  db: SqlExecutor,
  getRouterAt?: (time: NonNullable<OperationContext["asOf"]>) => Promise<CommandRouter>,
): OperationHandler {
  return async (ctx, args) => {
    const scope = { org: ctx.orgId, pid: String(args.project_id) };
    const deny = (): never => {
      throw new OperationError("insufficient_scope", "History requires an active, unrestricted project session.", {
        statusCode: 403,
      });
    };
    const limits = ctx.resourceConstraints;
    if (
      !ctx.sessionUserId ||
      ctx.actorKind === "handoff_guest" ||
      ctx.projectId !== scope.pid ||
      limits?.protocol_ids?.length ||
      limits?.pinned_batch_id ||
      limits?.isolation_mode === "self_submitted_only"
    )
      return deny();
    const member = await db.queryOne(
      `SELECT m.role,p.restricted_protocols_json,pr.id AS principal FROM core_projects p
 JOIN core_org_memberships m ON m.org_id=p.org_id AND m.disabled_at IS NULL AND m.user_id=:uid
 LEFT JOIN core_project_principals pr ON pr.project_id=p.id AND pr.org_id=p.org_id AND pr.principal_id=m.user_id
 WHERE p.id=:pid AND p.org_id=:org`,
      { ...scope, uid: ctx.sessionUserId },
    );
    if (!member) return deny();
    const admin =
      member.role === "admin" &&
      (ctx.grant?.project_scope as { mode?: string } | undefined)?.mode === "all_in_org";
    const restricted = new Set<string>(
      admin || member.principal ? [] : JSON.parse(String(member.restricted_protocols_json)),
    );
    const now = Date.now(),
      end = args.until ? instant(args.until) : now,
      start = args.from ? instant(args.from) : null;
    if (start !== null && start > end)
      throw new OperationError("invalid_input", "The period ends before it starts.", { statusCode: 422 });
    const recorded = args.clock === "recorded";
    const { summary, items, matched } = await historyPage(db, scope, restricted, args, end, start);
    const details = [];
    if (args.record_id && items.length) {
      const item = items[0]!;
      const docs = await db.queryAll(
        `SELECT revision,envelope_json,revision_digest FROM core_record_revisions WHERE org_id=:org AND project_id=:pid AND record_id=:rid AND revision IN (:v,:old) ORDER BY revision`,
        { ...scope, rid: item.record_id, v: item.revision, old: item.previous_revision ?? item.revision },
      );
      for (const d of docs)
        details.push({
          revision: d.revision,
          digest: d.revision_digest,
          data: JSON.parse(String(d.envelope_json)).data,
        });
    }
    const time = { until: new Date(end).toISOString(), clock: recorded ? "recorded" : "effective" } as const;
    const router = args.include_sources ? await getRouterAt?.(time) : undefined;
    // Every local page can open at the cutoff. Optional event summaries below
    // enrich the comparison without controlling access to the historical page.
    const modules = router ? historicalPages(router.host, ctx.readableDomains) : [];
    const streams = router ? await sources(router, ctx, scope.pid, end, start, time) : [];
    const frames = await db.queryAll(
      `SELECT kind,entity_id,action,occurred_at,logged_at,document_json FROM core_history_frames
 WHERE org_id=:org AND (project_id=:pid ${admin ? "OR kind='project'" : ""} OR (project_id IS NULL AND kind IN (${admin ? "'lab','member'" : "'lab'"}))) ORDER BY occurred_at,seq`,
      scope,
    );
    const visible = frames.filter(
      (f) =>
        !(recorded && f.action === "simulation") &&
        Date.parse(String(recorded ? f.logged_at : f.occurred_at)) <= end,
    );
    const otherProjects = visible.filter((f) => f.kind === "project" && f.entity_id !== scope.pid);
    return {
      modules,
      streams,
      lab_projects: otherProjects.map((f) => ({
        entity_id: f.entity_id,
        action: f.action,
        occurred_at: f.occurred_at,
        name: JSON.parse(String(f.document_json)).name,
      })),
      until: new Date(end).toISOString(),
      summary,
      items,
      matched,
      details,
      admin,
      frames: visible
        .filter((f) => f.kind !== "project" || f.entity_id === scope.pid)
        .map(({ document_json, ...f }) => ({ ...f, document: JSON.parse(String(document_json)) })),
    };
  };
}
