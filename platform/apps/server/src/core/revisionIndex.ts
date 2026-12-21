import type { SqlExecutor } from "../db.js";
import type { WorldTime } from "@airalogy/plugin-sdk";

type Row = Record<string, unknown>;
type Scope = { org: string; pid: string };
type IndexRow = {
  record_id: string;
  revision: number;
  protocol_id: string;
  protocol_version: string;
  lifecycle_state: string;
  created_at: string;
  recorded_seq: string | null;
  recorded_precision: "millisecond" | "second";
  performed_at: string | null;
  title: string | null;
};

const labels = ["title", "sample_name", "sample_id", "name", "subject_id", "lot_id", "locator", "label", "kind"];

function attributes(db: SqlExecutor) {
  const pg = db.dialect === "postgresql";
  const fields = labels.map(k => pg
    ? `r.envelope_json::json->'data'->>'${k}'`
    : `json_extract(r.envelope_json,'$.data.${k}')`);
  return {
    title: "coalesce(" + fields.join(",") + ")",
    performed: pg ? "r.envelope_json::json->>'performed_at'" : "json_extract(r.envelope_json,'$.performed_at')",
  };
}

// The recorded clock is stored as UTC. Legacy seconds and new milliseconds
// must sort together. Experiment times may be dates or have a UTC offset.
export function revisionClock(db: SqlExecutor, clock: WorldTime["clock"]) {
  const logged = "CASE WHEN length(r.created_at)=20 THEN substr(r.created_at,1,19)||'.000Z' ELSE r.created_at END";
  if (clock === "recorded") return logged;
  const field = attributes(db).performed;
  const date = `CASE length(${field}) WHEN 4 THEN ${field}||'-01-01T00:00:00Z' WHEN 7 THEN ${field}||'-01T00:00:00Z' WHEN 10 THEN ${field}||'T00:00:00Z' ELSE ${field} END`;
  const normalized = db.dialect === "postgresql"
    ? `CASE WHEN pg_input_is_valid(${date},'timestamp with time zone') THEN
        to_char((${date})::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END`
    : `strftime('%Y-%m-%dT%H:%M:%fZ',${date})`;
  return `CASE WHEN nullif(${field},'') IS NULL THEN ${logged} ELSE ${normalized} END`;
}

function columns(db: SqlExecutor) {
  const { title, performed } = attributes(db);
  return `r.record_id,r.revision,r.protocol_id,r.protocol_version,r.lifecycle_state,r.created_at,
    ${performed} AS performed_at,${title} AS title,CAST(o.seq AS TEXT) AS recorded_seq,
    CASE WHEN r.created_at LIKE '%.%Z' THEN 'millisecond' ELSE 'second' END AS recorded_precision`;
}

/** The protocol catalogue needs one first-use timestamp per version. */
export async function versionUses(db: SqlExecutor, scope: Scope, time: WorldTime, hidden: Set<string>) {
  const stamp = revisionClock(db, time.clock);
  const denied = db.dialect === "postgresql"
    ? "SELECT jsonb_array_elements_text(CAST(:hidden AS jsonb))"
    : "SELECT value FROM json_each(:hidden)";
  return db.queryAll<Use>(
    `SELECT protocol_id,protocol_version,min(${stamp}) AS created_at,NULL AS performed_at
       FROM core_record_revisions r
      WHERE org_id=:org AND project_id=:pid AND protocol_id NOT IN (${denied})
      GROUP BY protocol_id,protocol_version HAVING min(${stamp})<=:until`,
    { ...scope, until: time.until, hidden: JSON.stringify([...hidden]) },
  );
}

type PageRow = IndexRow & { at: string; previous_revision: number | null; change: string };
type Totals = { state: string; n: number; old: number; added: number; updated: number };

/** Only latest eligible revisions may participate in search or pagination.
 * Counts describe the whole visible project, even on an empty filtered page.
 * Both aggregations and the page use a single database statement/snapshot. */
export async function historyPage(
  db: SqlExecutor, scope: Scope, hidden: Set<string>, args: Row, end: number, start: number | null,
) {
  const pg = db.dialect === "postgresql";
  const recorded = args.clock === "recorded";
  const clock = revisionClock(db, recorded ? "recorded" : "effective");
  const params: Row = {
    ...scope, until: new Date(end).toISOString(), offset: Number(args.offset ?? 0),
    start: start === null ? null : new Date(start).toISOString(), rid: args.record_id,
    term: String(args.search ?? "").trim().toLowerCase(),
  };
  const deny = [...hidden].map((id,i) => {
    params["hidden"+i] = id;
    return ":hidden"+i;
  });
  const filters = [args.record_id ? "h.record_id=:rid" : "",
    args.changes_only && start !== null ? "(h.previous_revision IS NULL OR h.previous_revision<>h.revision)" : ""];
  if (params.term) {
    const haystack = `lower(r.record_id||' '||r.protocol_id||' '||substr(coalesce(CAST(${attributes(db).title} AS TEXT),''),1,180)||' '||r.lifecycle_state)`;
    filters.push(pg ? `strpos(${haystack},:term)>0` : `instr(${haystack},:term)>0`);
  }
  const where = filters.filter(Boolean).join(" AND ");
  const ordering = "h.stamp DESC," + (recorded ? "coalesce(o.seq,0) DESC," : "") + "h.record_id";
  const change = start === null ? "'snapshot'" :
    "CASE WHEN h.previous_revision IS NULL THEN 'added' WHEN h.previous_revision<>h.revision THEN 'updated' ELSE 'unchanged' END";
  const totals = pg ? "(SELECT json_agg(t) FROM totals t)::text" :
    "(SELECT json_group_array(json_object('state',state,'n',n,'old',old,'added',added,'updated',updated)) FROM totals)";
  // Only records with several eligible revisions need a reduction. Use a
  // group, not a time sort: a correction may backdate an experiment.
  const versions = start === null
    ? "SELECT record_id,max(revision) AS last FROM eligible WHERE revision>1 GROUP BY record_id"
    : "SELECT record_id,max(revision) AS last,max(CASE WHEN stamp<:start THEN revision END) AS old FROM eligible GROUP BY record_id";
  const rows = await db.queryAll<PageRow & { stats: string | null; matched: number; lo: string | null; hi: string | null; edits: number | null }>(
    `WITH eligible AS (
      SELECT r.id,r.record_id,r.revision,r.lifecycle_state,${clock} AS stamp
      FROM core_record_revisions r
      WHERE r.org_id=:org AND r.project_id=:pid ${deny.length ? "AND r.protocol_id NOT IN ("+deny.join(",")+")" : ""}
        AND ${clock}<=:until
    ), versions AS (${versions}), heads AS (
      SELECT e.*,${start === null ? "CAST(NULL AS INTEGER)" : "v.old"} AS previous_revision
      FROM eligible e LEFT JOIN versions v ON v.record_id=e.record_id
      WHERE v.last IS NULL OR v.last=e.revision
    ), totals AS (
      SELECT lifecycle_state AS state,count(*) AS n,count(previous_revision) AS old,
        sum(CASE WHEN previous_revision IS NULL THEN 1 ELSE 0 END) AS added,
        sum(CASE WHEN previous_revision<>revision THEN 1 ELSE 0 END) AS updated
      FROM heads GROUP BY lifecycle_state
    ), filtered AS NOT MATERIALIZED (
      SELECT h.* FROM heads h ${params.term ? "JOIN core_record_revisions r ON r.id=h.id" : ""} ${where ? "WHERE "+where : ""}
    ), page AS (
      SELECT h.id,h.record_id,h.previous_revision,${change} AS change,h.stamp
      FROM filtered h
      ${recorded ? "LEFT JOIN core_revision_order o ON o.revision_id=h.id" : ""}
      ORDER BY ${ordering} LIMIT 50 OFFSET :offset
    ), meta AS (
      SELECT ${totals} AS stats, (SELECT count(*) FROM filtered) AS matched,
        min(stamp) AS lo,max(stamp) AS hi,${start === null ? "count(*)" : "sum(CASE WHEN stamp>=:start THEN 1 ELSE 0 END)"} AS edits
      FROM eligible
    )
    SELECT ${columns(db)},h.change,h.previous_revision,meta.* FROM meta LEFT JOIN page h ON true
      LEFT JOIN core_record_revisions r ON r.id=h.id LEFT JOIN core_revision_order o ON o.revision_id=r.id
    ORDER BY ${ordering}`, params,
  );
  const meta = rows[0]!;
  const summary = {
    total: 0, previous: 0, added: 0, updated: 0, edits: Number(meta.edits),
    earliest: meta.lo, latest: meta.hi, states: Object.create(null) as Record<string,number>,
  };
  for (const t of JSON.parse(meta.stats ?? "[]") as Totals[]) {
    summary.total += t.n;
    summary.previous += t.old;
    if (start !== null) summary.added += t.added;
    summary.updated += t.updated;
    summary.states[t.state] = t.n;
  }
  const items = rows.filter(row => row.record_id).map(({ stats, matched, lo, hi, edits, ...row }) => ({
    ...row, title: String(row.title || "").slice(0,180), at: recorded ? row.created_at : row.performed_at || row.created_at,
  }));
  return { summary, items, matched: Number(meta.matched) };
}

export type Use = Pick<IndexRow, "protocol_id" | "protocol_version" | "created_at" | "performed_at">;

export function emptyActivity() {
  return {
    days: new Map<string,number>(), stamps: [] as string[], uses: [] as Use[],
    counts: Object.create(null) as Record<string,number>, total: 0, recent: [] as IndexRow[],
  };
}

type Metric = IndexRow & {
  pid: string; metric: "date" | "protocol" | "version" | "recent"; key: string; version: string;
  n: number; lo: string; hi: string; position: number;
};

/** One scope-filtered read for the directory. Return daily totals, first use
 * per version, record counts, and at most eight recent records per project. */
export async function workspaceActivity(db: SqlExecutor, org: string, time: WorldTime, scopes: Map<string, Set<string>>) {
  const byProject = new Map<string, ReturnType<typeof emptyActivity>>();
  if (!scopes.size) return byProject;
  const params = { org, until: time.until, access: JSON.stringify(Object.fromEntries(
    [...scopes].map(([id,hidden]) => [id,[...hidden]]),
  )) };
  const pg = db.dialect === "postgresql";
  const access = pg ? "jsonb_each(CAST(:access AS jsonb))" : "json_each(:access)";
  const allowed = pg ? "NOT (a.value ? r.protocol_id)" :
    "NOT EXISTS(SELECT 1 FROM json_each(a.value) h WHERE h.value=r.protocol_id)";
  const clock = revisionClock(db,time.clock);
  const rows = await db.queryAll<Metric>(
    `WITH eligible AS (
      SELECT r.id,r.project_id,r.protocol_id,r.protocol_version,r.record_id,r.revision,${clock} AS stamp
      FROM ${access} a JOIN core_record_revisions r ON a.key=r.project_id
      WHERE r.org_id=:org AND ${allowed} AND ${clock}<=:until
    ), latest AS (
      SELECT project_id,record_id,max(revision) AS revision FROM eligible GROUP BY project_id,record_id
    ), heads AS (
      SELECT e.*,row_number() OVER(PARTITION BY e.project_id ORDER BY stamp DESC,e.record_id) AS position
      FROM eligible e JOIN latest USING(project_id,record_id,revision)
    ), metrics(pid,metric,key,version,n,lo,hi,position) AS (
      SELECT project_id,'date',substr(stamp,1,10),NULL,count(*),min(stamp),max(stamp),0
        FROM eligible GROUP BY project_id,substr(stamp,1,10)
      UNION ALL SELECT project_id,'version',protocol_id,protocol_version,0,min(stamp),NULL,0
        FROM eligible GROUP BY project_id,protocol_id,protocol_version
      UNION ALL SELECT project_id,'protocol',protocol_id,NULL,count(*),NULL,NULL,0
        FROM heads GROUP BY project_id,protocol_id
      UNION ALL SELECT project_id,'recent',id,NULL,0,NULL,NULL,position FROM heads WHERE position<=8
    )
    SELECT m.*,${columns(db)} FROM metrics m
    LEFT JOIN core_record_revisions r ON m.metric='recent' AND m.key=r.id
    LEFT JOIN core_revision_order o ON o.revision_id=r.id ORDER BY m.pid,m.position`, params,
  );
  for (const row of rows) {
    const activity = byProject.get(row.pid) ?? emptyActivity();
    byProject.set(row.pid,activity);
    switch (row.metric) {
      case "date":
        activity.days.set(row.key,Number(row.n));
        activity.stamps.push(row.lo,row.hi);
        break;
      case "protocol":
        activity.counts[row.key] = Number(row.n);
        activity.total += Number(row.n);
        break;
      case "version":
        activity.uses.push({ protocol_id: row.key, protocol_version: row.version, created_at: row.lo, performed_at: null });
        break;
      case "recent":
        activity.recent.push(row);
    }
  }
  return byProject;
}
