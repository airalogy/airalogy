import { OperationError, visibleAt, type OperationContext, type WorldTime } from "@airalogy/plugin-sdk";
import { localProvider } from "./pluginTime.js";
import type { CoreReadHostAPI } from "@airalogy/plugin-sdk";
import type { ExtensionHost, HistoricalRead } from "@airalogy/extension-host";
import type { SqlExecutor } from "../db.js";
import { instant } from "./history.js";
import { emptyActivity, revisionClock, versionUses, workspaceActivity, type Use } from "./revisionIndex.js";

type Scope = { org: string; pid: string };
type Row = Record<string, unknown>;
type Person = { name: string; role: string };
type Frame = {
  project_id: string | null;
  entity_id: string;
  kind: string;
  action: string;
  occurred_at: string;
  logged_at: string;
  document_json: string;
};

export function parseWorldTime(until?: string, clock?: string): WorldTime | undefined {
  if (until === undefined && clock === undefined) return;
  if ((clock !== "effective" && clock !== "recorded") || instant(until) > Date.now())
    throw new OperationError("invalid_input", "Choose a past timestamp and a clock.", { statusCode: 422 });
  return Object.freeze({ until: new Date(String(until)).toISOString(), clock });
}

function restricted(project: Row, admin: boolean) {
  return new Set<string>(
    admin || project.principal ? [] : JSON.parse(String(project.restricted_protocols_json ?? "[]")),
  );
}

export async function hiddenProtocols(
  db: SqlExecutor,
  ctx: Pick<OperationContext, "orgId" | "projectId" | "sessionUserId">,
) {
  const row = await db.queryOne(
    `SELECT p.restricted_protocols_json, m.role, pr.id AS principal FROM core_projects p
    JOIN core_org_memberships m ON m.org_id=p.org_id AND m.user_id=:uid AND m.disabled_at IS NULL
    LEFT JOIN core_project_principals pr ON pr.org_id=p.org_id AND pr.project_id=p.id AND pr.principal_id=m.user_id
    WHERE p.org_id=:org AND p.id=:pid`,
    { org: ctx.orgId, pid: ctx.projectId, uid: ctx.sessionUserId ?? "" },
  );
  if (!row || !ctx.sessionUserId)
    throw new OperationError("insufficient_scope", "Active membership required.", { statusCode: 403 });
  return restricted(row, row.role === "admin");
}

type Version = { protocol_id: string; version: string; created_at: string; reference_id: string | null };
function at(r: Use, time: WorldTime) {
  return time.clock === "effective" && r.performed_at ? r.performed_at : r.created_at;
}

// A dated use is evidence of that exact immutable version only. Never infer
// earlier releases, or attach today's latest version to an old record.
function versions<T extends Version>(rows: T[], evidence: Use[], hidden: Set<string>, time: WorldTime) {
  const firstUse = new Map<string, string>();
  for (const r of evidence) {
    const key = r.protocol_id + "@" + r.protocol_version,
      stamp = at(r, time);
    if (!firstUse.has(key) || Date.parse(stamp) < Date.parse(firstUse.get(key)!)) firstUse.set(key, stamp);
  }
  return rows
    .flatMap((r) => {
      if (hidden.has(r.protocol_id)) return [];
      const used = firstUse.get(r.protocol_id + "@" + r.version);
      if (used && Date.parse(used) < Date.parse(r.created_at)) return [{ ...r, created_at: used }];
      return visibleAt(time, null, r.created_at) ? [r] : [];
    })
    .sort(
      (a, b) =>
        Number(Boolean(a.reference_id)) - Number(Boolean(b.reference_id)) ||
        Date.parse(b.created_at) - Date.parse(a.created_at),
    );
}

export async function projectVersions<T extends Version>(db: SqlExecutor, ctx: OperationContext, rows: T[]) {
  const time = ctx.asOf;
  if (!time) return rows;
  const hidden = await hiddenProtocols(db, ctx);
  const index =
    time.clock === "effective" && ctx.readableDomains.has("records")
      ? await versionUses(db, { org: ctx.orgId, pid: ctx.projectId! }, time, hidden)
      : [];
  return versions(rows, index, hidden, time);
}

function latest(frames: Frame[], kind: string) {
  const map = new Map<string, Frame>();
  for (const f of frames)
    if (f.kind === kind) {
      if (f.action === "delete") map.delete(f.entity_id);
      else map.set(f.entity_id, f);
    }
  return [...map.values()].map((f) => JSON.parse(f.document_json) as Row);
}

function projectAt(
  scope: Scope, frames: Frame[], time: WorldTime, hidden: Set<string>,
  activity: ReturnType<typeof emptyActivity>, protocols: Version[],
) {
  const project = latest(frames, "project").at(-1);
  const study = latest(frames, "study").at(-1);
  const published = versions(protocols, activity.uses, hidden, time);
  if (!activity.total && !published.length && !frames.length) return null;
  const team: Person[] = latest(frames, "principal").map((p) => ({
    name: String(p.display_name ?? ""),
    role: String(p.stewardship),
  }));
  if (!project && Array.isArray(study?.team))
    for (const person of study.team) team.push({ name: String(person), role: "" });
  const stamps = [
    ...frames.map((f) => (time.clock === "effective" ? f.occurred_at : f.logged_at)),
    ...activity.stamps,
    ...published.map((v) => v.created_at),
  ].sort((a, b) => Date.parse(a) - Date.parse(b));
  const days = activity.days;
  return {
    days: [...days]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([date, count]) => ({
        date,
        count,
        until: date === time.until.slice(0, 10) ? time.until : date + "T23:59:59.999Z",
      })),
    project_id: scope.pid,
    org_id: scope.org,
    slug: project?.slug ?? scope.pid,
    name: project?.name ?? study?.name ?? "· " + scope.pid.slice(-8),
    description: project?.description ?? "",
    metadata: project?.metadata_json ? JSON.parse(String(project.metadata_json)) : { location: study?.location },
    visibility: project?.visibility,
    direct_risk_ceiling: "none",
    created_at: stamps[0],
    last_activity_at: stamps.at(-1),
    protocol_count: new Set(published.filter((v) => !v.reference_id).map((v) => v.protocol_id)).size,
    record_count: activity.total,
    principal_count: team.length,
    team,
    simulation: !project && !!study,
    protocol_counts: activity.counts,
    recent: activity.recent.map((r) => ({
      record_id: r.record_id,
      protocol_id: r.protocol_id,
      protocol_version: r.protocol_version,
      revision: r.revision,
      title: r.title || r.record_id,
      at: at(r, time),
      state: r.lifecycle_state,
    })),
  };
}

// Access is always evaluated now. A historical role is descriptive only.
export async function projectWorld(
  db: SqlExecutor,
  org: string,
  user: { user_id: string; role: string },
  time: WorldTime,
  grant: Row,
  domainsFor: (pid: string) => Row,
) {
  const scope = grant.project_scope as { mode: string; project_ids?: string[] };
  const admin = user.role === "admin";
  const projects = await db.queryAll(
    `SELECT p.id,p.restricted_protocols_json,pr.id AS principal
    FROM core_projects p LEFT JOIN core_project_principals pr ON pr.project_id=p.id AND pr.org_id=p.org_id AND pr.principal_id=:uid
    WHERE p.org_id=:org ORDER BY p.id`,
    { org, uid: user.user_id },
  );
  const frames = (
    await db.queryAll<Frame>(
      `SELECT * FROM core_history_frames WHERE org_id=:org ORDER BY ${time.clock === "effective" ? "occurred_at" : "logged_at"},seq`,
      { org },
    )
  ).filter(
    (f) => (time.clock !== "recorded" || f.action !== "simulation") && visibleAt(time, f.occurred_at, f.logged_at),
  );
  const lab = latest(frames, "lab").at(-1);
  const members = admin
    ? latest(frames, "member")
        .filter((p) => !p.disabled_at)
        .map((p) => ({ name: p.member_name, role: p.role }))
    : [];
  const visible = new Map<string, Set<string>>();
  const readable = new Map<string, Set<string>>();
  const protocolProjects: string[] = [];
  const selected = new Set(scope?.project_ids);
  for (const p of projects) {
    const pid = String(p.id);
    if (scope?.mode !== "all_in_org" && !(scope?.mode === "selected" && selected.has(pid))) continue;
    const hidden = restricted(p, admin);
    visible.set(pid,hidden);
    const grants = domainsFor(pid).domain_grants as Record<string,string>;
    if (grants.records && grants.records !== "none") readable.set(pid,hidden);
    if (grants.protocols && grants.protocols !== "none") protocolProjects.push(pid);
  }
  const activity = await workspaceActivity(db,org,time,readable);
  const versionsByProject = new Map<string,Version[]>();
  const allowed = db.dialect === "postgresql"
    ? "SELECT jsonb_array_elements_text(CAST(:projects AS jsonb))"
    : "SELECT value FROM json_each(:projects)";
  if (protocolProjects.length) {
    const rows = await db.queryAll<Version & { project_id: string }>(
      `SELECT v.project_id,v.protocol_id,v.version,v.created_at,d.protocol_id AS reference_id FROM core_protocol_versions v
        LEFT JOIN core_reference_datasets d USING(org_id,project_id,protocol_id)
        WHERE v.org_id=:org AND v.project_id IN (${allowed})`,
      { org, projects: JSON.stringify(protocolProjects) },
    );
    for (const row of rows) {
      const list = versionsByProject.get(row.project_id) ?? [];
      list.push(row);
      versionsByProject.set(row.project_id,list);
    }
  }
  const framesByProject = new Map<string,Frame[]>();
  for (const frame of frames) {
    if (frame.project_id === null || !visible.has(frame.project_id)) continue;
    const list = framesByProject.get(frame.project_id) ?? [];
    list.push(frame);
    framesByProject.set(frame.project_id,list);
  }
  const items = [];
  for (const [pid,hidden] of visible) {
    const item = projectAt({ org,pid }, framesByProject.get(pid) ?? [], time, hidden,
      activity.get(pid) ?? emptyActivity(), versionsByProject.get(pid) ?? []);
    if (item) items.push(item);
  }
  return {
    ...time,
    lab,
    members,
    projects: items.sort((a, b) => Date.parse(b.last_activity_at!) - Date.parse(a.last_activity_at!)),
  };
}

// Core operations query platform tables directly, so their projected reads
// are confined here. Plugin queries always go through the versioned adapter.
const coreReads = new Set([
  "protocols.list",
  "protocols.get",
  "records.list",
  "records.list_revisions",
  "records.list_checkpoints",
  "resources.index",
  "artifacts.list",
  "artifacts.get_meta",
]);

export function allowHistoricalOperation(host: ExtensionHost, pluginId: string, read: HistoricalRead) {
  if (!read.sessionUserId) return false;
  if (pluginId === "airalogy.core") return !!read.projectId && coreReads.has(read.operation);
  const op = host.resolveOperationEntry(read.operation).spec;
  return (
    localProvider(host.getPlugin(pluginId)?.definition) && (op.target_level === "organization" || !!read.projectId)
  );
}

export { historicalPages } from "./pluginTime.js";

// A plugin may use host lookups in addition to its own tables. Scope checks
// still run against today's grants. All mutable descriptors come from frames.
export function historicalCoreRead(db: SqlExecutor, live: CoreReadHostAPI, read: HistoricalRead): CoreReadHostAPI {
  const { time, projectId: pid, orgId: org } = read;
  const domains = read.grant.domain_grants as Record<string, string> | undefined;
  const records = domains?.records && domains.records !== "none";
  let index: Promise<Use[]> | undefined;
  const evidence = () =>
    (index ??=
      pid && records
        ? hidden().then(denied => versionUses(db, { org, pid }, time, denied))
        : Promise.resolve([]));
  let blocked: Promise<Set<string>> | undefined;
  const hidden = () => (blocked ??= hiddenProtocols(db, read));
  let descriptor: Promise<Row | null> | undefined;
  async function project() {
    if (!pid || (await live.getProject(pid))?.org_id !== org) return null;
    const frames = (
      await db.queryAll<Frame>(
        `SELECT * FROM core_history_frames WHERE org_id=:org AND project_id=:pid AND kind IN ('project','study')
        ORDER BY ${time.clock === "effective" ? "occurred_at" : "logged_at"},seq`,
        { org, pid },
      )
    ).filter(
      (f) =>
        (time.clock !== "recorded" || f.action !== "simulation") && visibleAt(time, f.occurred_at, f.logged_at),
    );
    const frame = latest(frames, "project").at(-1);
    const study = latest(frames, "study").at(-1);
    // Some imports predate core history. Keep the scoped id for validation.
    return { id: pid, org_id: org, ...(frame ?? (study ? { name: study.name } : {})) };
  }
  return {
    getRole: async (lab, actor) => (lab === org && actor === read.actorId ? live.getRole(org, actor) : null),
    getProject: async (id) => (id === pid ? (descriptor ??= project()) : null),
    async getProtocol(id, protocol, version) {
      if (id !== pid || (await hidden()).has(protocol)) return null;
      const row = await db.queryOne<Version>(
        "SELECT protocol_id,version,created_at,NULL AS reference_id FROM core_protocol_versions WHERE org_id=:org AND project_id=:pid AND protocol_id=:protocol AND version=:version",
        { org, pid, protocol, version },
      );
      if (
        !row ||
        !versions([row], time.clock === "effective" ? await evidence() : [], await hidden(), time).length
      )
        return null;
      return live.getProtocol(id, protocol, version);
    },
    async getRecord(id, record, revision) {
      if (id !== pid || !records) return null;
      const row = await db.queryOne<{ protocol_id: string; revision: number }>(
        `SELECT protocol_id,revision FROM core_record_revisions r
          WHERE org_id=:org AND project_id=:pid AND record_id=:record
            ${revision == null ? "" : "AND revision=:revision"} AND ${revisionClock(db,time.clock)}<=:until
          ORDER BY revision DESC LIMIT 1`,
        { org, pid, record, revision, until: time.until },
      );
      if (!row || (await hidden()).has(row.protocol_id)) return null;
      return live.getRecord(id, record, row.revision);
    },
    async getSnapshot(id, snapshot) {
      if (id !== pid) return null;
      const row = await live.getSnapshot(id, snapshot);
      if (
        !row ||
        row.org_id !== org ||
        !visibleAt(time, null, row.created_at) ||
        (await hidden()).has(String(row.protocol_id))
      )
        return null;
      return row;
    },
  };
}
