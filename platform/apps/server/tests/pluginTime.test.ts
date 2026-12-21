import { expect, test } from "vitest";
import {
  commandsManifest,
  definePlugin,
  objSchema,
  officialManifest,
  operationSpec,
  projectEvidenceProvider,
  strSchema,
} from "@airalogy/plugin-sdk";
import { fixture } from "./historyFixture.js";
import { historicalPages } from "../src/core/world.js";
import { applyPluginMigrations } from "../src/migrations.js";
import { ScopedPluginStorage } from "../src/storage.js";

// A normal plugin. No temporal metadata, timestamp column, filters or alternate handlers.
const domain = "plugin:airalogy.scores";
const evidence = projectEvidenceProvider("scores", {
  score: { title: "Score", table: "scores", column: "code" },
});
const scores = definePlugin({
  manifest: officialManifest({
    slug: "scores",
    name: "Scores",
    description: "Compare results",
    layer: "domain",
    postgresSchema: "plugin_scores",
    hostCaps: ["storage:plugin:read", "storage:plugin:write", "projects:read"],
    domains: [{ domain_id: domain, title: "Scores", description: "Test scores" }],
    hasCommands: true,
    extensions: evidence.extensions,
    menus: [
      {
        id: "project_scores",
        slot: "project.sidebar",
        group: "collaboration",
        label: "Scores",
        icon: "presentation",
        route_path: "/projects/:projectId/scores",
        order: 310,
      },
    ],
    webRoutes: [
      {
        path: "/projects/:projectId/scores",
        entry_esm: "@airalogy/plugin-scores",
        contract: "dom-mount-v1",
        required_domain: domain,
      },
    ],
  }),
  sqlMigrations: [
    {
      id: "0001_tables",
      statements: [
        'CREATE TABLE "plugin_scores"."scores" (org_id TEXT, project_id TEXT, code TEXT, points INTEGER, PRIMARY KEY (project_id,code))',
        'CREATE TABLE "plugin_scores"."labels" (project_id TEXT, code TEXT, label TEXT)',
      ],
    },
  ],
  commandManifest: commandsManifest(
    "airalogy.scores",
    [evidence.spec, ...["scores.best", "scores.unsafe"].map((id) =>
      operationSpec({
        id,
        kind: "query",
        title: id,
        description: "Get the highest score",
        domain,
        inputSchema: objSchema({ project_id: strSchema(128) }, ["project_id"]),
      }),
    )],
  ),
  handlers: {
    ...evidence.handlers,
    "scores.best": async (ctx, args) => {
      const project = await ctx.host.coreRead.getProject(String(args.project_id));
      const items = await ctx.host.storage.transaction((tx) =>
        tx.queryRows(
          `SELECT l.label, SUM(s.points) AS total FROM {{table:scores}} s
 JOIN {{table:labels}} l ON l.project_id=s.project_id AND l.code=s.code
 WHERE s.project_id=:p GROUP BY l.label ORDER BY total DESC LIMIT 1`,
          { p: args.project_id },
        ),
      );
      return { items, name: project?.name };
    },
    "scores.unsafe": async (ctx) => ({
      deleted: await ctx.host.storage.executeSql("DELETE FROM {{table:scores}}"),
    }),
  },
});

test("a new plugin verifies project evidence through its own read-only query", async () => {
  const { runtime, project_id, other, call, close } = await fixture([scores]);
  try {
    const storage = runtime.buildHostAdapter("airalogy.scores").storage;
    await storage.executeSql(
      `INSERT INTO {{table:scores}} (org_id,project_id,code,points)
        VALUES (:org,:project,'score_demo1',1),(:org,:other,'score_demo2',2)`,
      { org: runtime.config.defaultOrgId, project: project_id, other },
    );
    const draft = await call("workspace.stage_research_draft", {
      project_id, target_kind: "knowledge", title: "Test", body_markdown: "Compare scores",
      evidence_refs: ["score_demo2", "score_demo1", "score_demo3"],
    });
    expect(draft).toMatchObject({
      verified_refs: [{
        id: "score_demo1", plugin_id: "airalogy.scores",
        deep_link: "#scores?project=" + project_id + "&ref=score_demo1",
      }],
      unverified_refs: [{ raw: "score_demo2" }, { raw: "score_demo3" }],
    });
  } finally { await close(); }
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 8));
async function mark() {
  await tick();
  const s = new Date().toISOString();
  await tick();
  return s;
}

test("new plugin reuses its unmodified routes, JOIN, GROUP, ordering, LIMIT and transactional reads at different instants", async () => {
  const { runtime, host, project_id, other, call, replay, close, db, history } = await fixture([scores]);
  try {
    expect(historicalPages(host)).toContain("project_scores");
    expect((await history({ include_sources: true })).modules).toContain("project_scores");
    const storage = runtime.buildHostAdapter("airalogy.scores").storage;
    const orgId = runtime.config.defaultOrgId;
    const p = { o: orgId, p: project_id };
    const initial = await mark();
    let during = "";
    await storage.transaction(async (tx) => {
      await tx.executeSql("INSERT INTO {{table:scores}} VALUES (:o,:p,'a',5),(:o,:p,'b',3),(:o,:other,'x',99)", {
        ...p,
        other,
      });
      during = await mark();
      await tx.executeSql("INSERT INTO {{table:labels}} VALUES (:p,'a','green'),(:p,'b','blue')", p);
    });
    const first = await mark();
    // A simultaneous tab may not see the intermediate, uncommitted state.
    let started!: () => void;
    const pending = new Promise<void>((resolve) => {
      started = resolve;
    });
    const rollback = storage.transaction(async (tx) => {
      await tx.executeSql("UPDATE {{table:scores}} SET points=300");
      started();
      await tick();
      throw Error("aborted");
    });
    const failed = expect(rollback).rejects.toThrow("aborted");
    await pending;
    const concurrent = await storage.queryRows("SELECT points FROM {{table:scores}} WHERE code='a'");
    await failed;
    expect(concurrent).toEqual([{ points: 5 }]);
    const second = await mark();
    expect(await storage.executeSql("UPDATE {{table:scores}} SET points=10 WHERE code='b'")).toBe(1);
    expect(await storage.executeSql("UPDATE {{table:scores}} SET points=10 WHERE code='q'")).toBe(0);
    await storage.executeSql("DELETE FROM {{table:labels}} WHERE code='a'");
    const third = await mark();
    await applyPluginMigrations(db, "plugin_scores", []);
    await storage.executeSql("UPDATE {{table:labels}} SET label='red'");
    await storage.executeSql("DELETE FROM {{table:scores}} WHERE code='a'");
    const read = (at: string, clock = "recorded") => replay(at, "commands/scores.best", {}, clock);
    const versions = await Promise.all([read(initial), read(first), read(second, "effective"), read(third)]);
    expect(versions.map((v) => v.items)).toEqual([
      [],
      [{ label: "green", total: 5 }],
      [{ label: "green", total: 5 }],
      [{ label: "blue", total: 10 }],
    ]);
    expect(versions[1]?.name).toBe("travel_alpha");
    // Neither side of the join was committed yet at this instant.
    expect((await read(during)).items).toEqual([]);
    await replay(first, "commands/scores.unsafe", {}, "recorded", 403);
    expect((await call("scores.best", { project_id })).items).toEqual([{ label: "red", total: 10 }]);
    const view = new ScopedPluginStorage(db, "plugin_scores", {
      orgId,
      projectId: String(project_id),
      time: { until: first, clock: "recorded" },
    });
    expect(await view.queryRows("SELECT code FROM {{table:scores}} ORDER BY code")).toEqual([
      { code: "a" },
      { code: "b" },
    ]);
    await expect(view.queryRows("SELECT * FROM 'plugin_scores__scores'")).rejects.toThrow();
    expect(
      await view.queryRows(`WITH RECURSIVE totals(n) AS (SELECT SUM(points) FROM {{table:scores}})
      SELECT n FROM totals`),
    ).toEqual([{ n: 8 }]);
    await applyPluginMigrations(db, "plugin_scores", [
      ["0002_add", 'ALTER TABLE "plugin_scores"."scores" ADD COLUMN unit TEXT DEFAULT \'points\''],
    ]);
    expect(await view.queryRows("SELECT DISTINCT unit FROM {{table:scores}}")).toEqual([{ unit: null }]);
    expect(await storage.queryRows("SELECT DISTINCT unit FROM {{table:scores}}")).toEqual([{ unit: "points" }]);
    await expect(view.transaction((tx) => tx.executeSql("DELETE FROM {{table:scores}}"))).rejects.toThrow();
  } finally {
    await close();
  }
});

test("a sandbox worker and document store see old values after replacement and deletion without plugin code changes", async () => {
  const { runtime, db, project_id, close, replay } = await fixture();
  try {
    const storage = runtime.buildHostAdapter("acme.example").storage;
    const scope = { orgId: runtime.config.defaultOrgId, projectId: String(project_id) };
    const doc = { calibration_id: "one", project_id, meter_serial: "old", revision: 1 };
    await storage.putDocument("calibrations", "one", doc, scope);
    const before = await mark();
    await storage.putDocument(
      "calibrations",
      "one",
      { ...doc, meter_serial: "edited", revision: 2 },
      { ...scope, expectedRevision: 1 },
    );
    const after = await mark();
    await storage.executeSql("DELETE FROM {{table:documents}}");
    const view = new ScopedPluginStorage(db, storage.pluginSchema, {
      ...scope,
      time: { until: before, clock: "recorded" },
    });
    expect(await view.getDocument("calibrations", "one")).toMatchObject({ meter_serial: "old" });
    const list = async (at: string) =>
      (await replay(at, "commands/acme.example.list_calibrations", {}, "recorded")).items;
    expect(await list(before)).toMatchObject([{ meter_serial: "old" }]);
    expect(await list(after)).toMatchObject([{ meter_serial: "edited" }]);
    expect(await list(await mark())).toEqual([]);
  } finally {
    await close();
  }
});

test("backfilled dates can establish the first image only and cannot revive a reused identifier", async () => {
  const { runtime, db, project_id, close, replay, app } = await fixture();
  try {
    const orgId = runtime.config.defaultOrgId,
      projectId = String(project_id);
    const schema = "plugin_archive_test";
    await applyPluginMigrations(db, schema, [
      [
        "0001_events",
        'CREATE TABLE "plugin_archive_test"."entries" (id TEXT PRIMARY KEY, org_id TEXT, project_id TEXT, occurred_at TEXT, label TEXT)',
      ],
    ]);
    const events = new ScopedPluginStorage(db, schema);
    const insert = (label: string) =>
      events.executeSql("INSERT INTO {{table:entries}} VALUES (1,:orgId,:projectId,:stamp,:label)", {
        orgId,
        projectId,
        stamp: "2022-01-01T00:00:00.000Z",
        label,
      });
    const read = (clock: "effective" | "recorded") =>
      new ScopedPluginStorage(db, schema, {
        orgId,
        projectId,
        time: { until: "2022-01-02T00:00:00.000Z", clock },
      }).queryRows("SELECT label FROM {{table:entries}}");
    await insert("Original");
    await events.executeSql("DELETE FROM {{table:entries}}");
    await insert("Reused");
    expect(await read("effective")).toEqual([{ label: "Original" }]);
    const past = new ScopedPluginStorage(db, schema, {
      orgId,
      projectId,
      time: { until: "2022-01-02T00:00:00.000Z", clock: "effective" },
    });
    expect(
      await past.queryRows(
        "SELECT CURRENT_DATE AS today, date('now','+1 day') AS tomorrow, 'CURRENT_DATE' AS literal FROM {{table:entries}}",
      ),
    ).toEqual([{ today: "2022-01-02", tomorrow: "2022-01-03", literal: "CURRENT_DATE" }]);
    expect(await read("recorded")).toEqual([]);
    const documents = runtime.buildHostAdapter("airalogy.meetings").storage;
    await documents.putDocument(
      "meetings",
      "edited",
      { held_at: "2021-02-03T04:05:06.000Z", revision: 3, title: "Edited" },
      { orgId, projectId },
    );
    const first = new ScopedPluginStorage(db, documents.pluginSchema, {
      orgId,
      projectId,
      time: { clock: "effective", until: "2022-01-01T00:00:00.000Z" },
      occurrence: { documents: ["document_json.held_at"] },
    });
    expect(await first.getDocument("meetings", "edited")).toBeNull();
    const when = await mark();
    const ticket = await replay(
      when,
      "sandbox/token",
      { plugin_id: "acme.example", route_id: "acme_ph_calibrations" },
      "recorded",
    );
    const page = await app.request(String(ticket.iframe_url));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("readOnly: true");
    const finance = await replay(when, "commands/finance.list", { project_id: undefined }, "recorded");
    expect(finance.claims).toEqual([]);
  } finally {
    await close();
  }
});
