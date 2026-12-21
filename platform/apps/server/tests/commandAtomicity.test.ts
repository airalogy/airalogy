import { noteSources, sources } from "./observationFixture.js";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyPluginMigrations, createApp, exportProtocolAira, importProtocolAira, ScopedPluginStorage } from "../src/index.js";
import { historyPage, workspaceActivity } from "../src/core/revisionIndex.js";
import { eventCursor, publishWorkspaceEvent } from "../src/events.js";

type Row = Record<string, unknown>;
type Reply = {
  status: string; operation_id: string; idempotent_replay?: boolean;
  result: Row; error?: { code: string };
};

// Opt in only with a dedicated test database. Never inherit the server URL.
const pg = process.env.AIRALOGY_TEST_PG_URL;
describe.each(pg ? ["sqlite", "postgresql"] : ["sqlite"])("command transactions on %s", (dialect) => {
  const storageDir = mkdtempSync(join(tmpdir(), "airalogy-command-"));
  const config = { storageDir, databaseUrl: dialect === "sqlite" ? join(storageDir, "db") : pg! };
  const first = createApp(config);
  const second = createApp(config);
  const { db, artifacts, events, opStore } = first.runtime;
  let cookie: string;
  let orgId: string;
  let project_id: string;
  const email = randomUUID() + "@example.invalid";
  const password = randomUUID();
  const protocol_id = "test.observations";
  const snapshot = "records.create_snapshot";
  const command = (name: string) => "commands/" + name;
  const snapshotArgs = () => ({ request_key: randomUUID(), project_id, protocol_id });

  async function send(path: string, args: Row, server = first) {
    const res = await server.app.request("/api/" + path, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(args),
    });
    return { code: res.status, body: await res.json() as Reply };
  }

  async function ok(path: string, args: Row, server = first) {
    const { code, body } = await send(path, args, server);
    expect(code, JSON.stringify(body.error)).toBe(200);
    return body;
  }

  async function counts() {
    const row = await db.queryOne(
      `SELECT
        (SELECT COUNT(*) FROM core_snapshots WHERE project_id=:id) AS snapshots,
        (SELECT COUNT(*) FROM core_operations WHERE project_id=:id) AS tickets,
        (SELECT COUNT(*) FROM core_audit_events WHERE project_id=:id) AS audit,
        (SELECT COUNT(*) FROM core_record_revisions WHERE project_id=:id) AS records,
        (SELECT COUNT(*) FROM core_artifacts WHERE project_id=:id) AS artifacts`,
      { id: project_id },
    );
    return Object.fromEntries(Object.entries(row!).map(([key, count]) => [key, Number(count)]));
  }

  // Fail after the indicated SQL write, including inside a nested handler.
  async function failWrite(pattern: RegExp, run: () => Promise<unknown>) {
    const execute = db.execute.bind(db);
    let injected = false;
    const spy = vi.spyOn(db, "execute").mockImplementation(async (sql, params) => {
      const changed = await execute(sql, params);
      if (!injected && pattern.test(sql)) {
        injected = true;
        throw new Error("injected transaction failure");
      }
      return changed;
    });
    try {
      const result = await run();
      expect(injected).toBe(true);
      return result;
    } finally {
      spy.mockRestore();
    }
  }

  beforeAll(async () => {
    if (dialect === "postgresql") await Promise.all([first.startup(), second.startup()]);
    else {
      await first.startup();
      await second.startup();
    }
    const { user, token } = await first.runtime.auth.register({ email, password, displayName: "Tester" });
    orgId = user.org_id;
    cookie = first.runtime.config.sessionCookieName + "=" + token;
    const project = await ok(command("org.create_project"), { request_key: randomUUID(), slug: "test", name: "Test" });
    project_id = String(project.result.project_id);
    await ok(command("protocols.publish"), { project_id, request_key: randomUUID(), files: sources(protocol_id) });
    await ok(command("records.import_batch"), {
      project_id, request_key: randomUUID(), protocol_id, format: "jsonl",
      payload: JSON.stringify({ data: { title: "One" } }), lifecycle_state: "committed",
    });
  }, 30000);

  afterAll(async () => {
    await second.shutdown();
    await first.shutdown();
    rmSync(storageDir, { recursive: true, force: true });
  });

  it("replays committed changes across servers without duplicates, private messages or phantom events", async () => {
    const connect = async (server: typeof first, last?: string) => {
      const response = await server.app.request("/api/events?project_id=" + project_id, {
        headers: { Cookie: cookie, ...(last ? { "Last-Event-ID": last } : {}) },
      });
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const frame = async () => new TextDecoder().decode((await reader.read()).value);
      expect(await frame()).toContain("event: connected");
      return { frame, close: () => reader.cancel() };
    };
    const prior = await eventCursor(db, orgId);
    const stream = await connect(second);
    try {
      await publishWorkspaceEvent(db, { orgId, projectId: "elsewhere", type: "record.mutated" });
      await publishWorkspaceEvent(db, { orgId, recipient: "someone-else", type: "follow.changed" });
      const args = snapshotArgs();
      await ok(command(snapshot), args);
      expect(await stream.frame()).toContain("id: we_" + (prior + 3n) + "\nevent: record.mutated");
      expect((await ok(command(snapshot), args, second)).idempotent_replay).toBe(true);
      await failWrite(/INSERT INTO core_workspace_events/, () => send(command(snapshot), snapshotArgs()));
      expect(await eventCursor(db, orgId)).toBe(prior + 3n);
    } finally { await stream.close(); }
    await ok(command(snapshot), snapshotArgs(), second);
    const resumed = await connect(first, "we_" + (prior + 3n));
    try {
      expect(await resumed.frame()).toContain("id: we_" + (prior + 4n) + "\nevent: record.mutated");
    } finally { await resumed.close(); }
    await db.execute("DELETE FROM core_workspace_events WHERE org_id=:org AND seq<:head",
      { org: orgId, head: String(prior + 4n) });
    const stale = await connect(second, "we_0");
    try {
      expect(await stale.frame()).toContain('"resync":true');
      expect(await stale.frame()).toContain("event: record.mutated");
    } finally { await stale.close(); }
  });

  it("closes a live stream when another instance revokes the session", async () => {
    const { token } = await first.runtime.auth.login({ email, password });
    const response = await second.app.request("/api/events?project_id=" + project_id, {
      headers: { Cookie: first.runtime.config.sessionCookieName + "=" + token },
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    try {
      expect((await reader.read()).done).toBe(false);
      await first.runtime.auth.revokeSession(token);
      await publishWorkspaceEvent(db, { orgId, projectId: project_id, type: "record.mutated" });
      expect((await reader.read()).done).toBe(true);
    } finally { await reader.cancel(); }
  });

  it("keeps one version at each cutoff even when another PostgreSQL writer commits after BEGIN", async () => {
    const schema = "plugin_history_" + randomUUID().replaceAll("-", "");
    await applyPluginMigrations(db, schema, [["001", 'CREATE TABLE {{schema}}."scores"(id TEXT PRIMARY KEY,points INTEGER)']]);
    const writer = new ScopedPluginStorage(db, schema);
    const other = new ScopedPluginStorage(second.runtime.db, schema);
    const read = (until: string) => new ScopedPluginStorage(db, schema, {
      orgId, projectId: project_id, time: { clock: "recorded", until },
    }).queryRows("SELECT points FROM {{table:scores}}");
    await writer.executeSql("INSERT INTO {{table:scores}} VALUES ('a',1)");
    let cutoff = "", during = "";
    await db.transaction(async () => {
      await delay(25);
      cutoff = new Date().toISOString();
      expect(await read(cutoff)).toEqual([{ points: 1 }]);
      await delay(25);
      if (dialect === "postgresql") await other.executeSql("UPDATE {{table:scores}} SET points=2");
      else await writer.executeSql("UPDATE {{table:scores}} SET points=2");
      await delay(25);
      await writer.executeSql("UPDATE {{table:scores}} SET points=3");
      during = new Date().toISOString();
      await delay(25);
      await writer.executeSql("UPDATE {{table:scores}} SET points=4");
    });
    await delay(25);
    expect(await read(cutoff)).toEqual([{ points: 1 }]);
    expect(await read(during)).toEqual([{ points: dialect === "postgresql" ? 2 : 1 }]);
    expect(await read(new Date().toISOString())).toEqual([{ points: 4 }]);
  });

  it("publishes core and plugin changes together and rolls back both histories", async () => {
    const schema = "plugin_pair_" + randomUUID().replaceAll("-", "");
    await applyPluginMigrations(db, schema, [["001", 'CREATE TABLE {{schema}}."notes"(id TEXT PRIMARY KEY)']]);
    const writer = new ScopedPluginStorage(db, schema);
    const name = "core_pit_" + createHash("sha256").update(schema + ".notes").digest("hex").slice(0, 32);
    const read = async () => ({
      frames: await db.queryAll(`SELECT seq,logged_at FROM core_history_frames
        WHERE kind='project' AND entity_id=:id ORDER BY seq`, { id: project_id }),
      notes: await db.queryAll(`SELECT id,__airalogy_from AS stamp FROM ${name}`),
    });
    const write = (id: string) => db.transaction(async tx => {
      await tx.execute("UPDATE core_projects SET description=:id WHERE id=:project", { id, project: project_id });
      await delay(20);
      await writer.executeSql("INSERT INTO {{table:notes}} (id) VALUES (:id)", { id });
      if (id === "rollback") throw Error("rollback");
    });
    const before = await read();
    await write("published");
    const published = await read();
    expect(published.frames.length).toBe(before.frames.length + 1);
    const instant = published.frames.at(-1)!.logged_at;
    expect(Number.isFinite(Date.parse(String(instant)))).toBe(true);
    expect(published.notes).toEqual([{ id: "published", stamp: instant }]);
    await expect(write("rollback")).rejects.toThrow("rollback");
    expect(await read()).toEqual(published);
  });

  it("quarantines overlapping legacy intervals without rewriting their evidence", async () => {
    const schema = "plugin_old_" + randomUUID().replaceAll("-", "");
    await applyPluginMigrations(db, schema, [["001", 'CREATE TABLE {{schema}}."scores"(id TEXT PRIMARY KEY,points INTEGER)']]);
    const name = "core_pit_" + createHash("sha256").update(schema + ".scores").digest("hex").slice(0, 32);
    await db.execute(`ALTER TABLE ${name} RENAME COLUMN __airalogy_seq TO legacy_order`);
    await db.execute(`INSERT INTO ${name} (id,points,__airalogy_from,__airalogy_until,__airalogy_first)
      VALUES ('a',1,'2025-01-01T00:00:00.000Z','2025-01-03T00:00:00.000Z',1),
      ('a',2,'2025-01-03T00:00:00.000Z','2025-01-02T00:00:00.000Z',0),
      ('a',3,'2025-01-02T00:00:00.000Z',NULL,0)`);
    await applyPluginMigrations(db, schema, []);
    const read = (until: string) => new ScopedPluginStorage(db, schema, {
      orgId, projectId: project_id, time: { clock: "recorded", until },
    }).queryRows("SELECT points FROM {{table:scores}}");
    expect(await read("2025-01-01T12:00:00.000Z")).toEqual([{ points: 1 }]);
    await expect(read("2025-01-02T12:00:00.000Z")).rejects.toMatchObject({ code: "history_uncertain" });
    expect(await read("2025-01-03T00:00:00.000Z")).toEqual([{ points: 3 }]);
    expect(await db.queryAll(`SELECT points FROM ${name} ORDER BY points`)).toHaveLength(3);
  });

  it("labels a legacy second without inventing a sequence or changing the sealed envelope", async () => {
    const scope = { org: orgId, pid: project_id };
    const envelope = () => db.queryOne("SELECT id,envelope_json FROM core_record_revisions WHERE project_id=:pid", scope);
    const original = await envelope();
    await expect(db.transaction(async tx => {
      const meta = { id: original!.id, time: "2025-01-02T03:04:05Z" };
      await tx.execute("DELETE FROM core_revision_order WHERE revision_id=:id", meta);
      await tx.execute("UPDATE core_record_revisions SET created_at=:time WHERE id=:id", meta);
      const page = await historyPage(tx, scope, new Set(), { clock: "recorded" }, Date.parse(meta.time), null);
      expect(page.items).toMatchObject([{
        created_at: meta.time, recorded_seq: null, recorded_precision: "second",
      }]);
      expect(await envelope()).toEqual(original);
      throw Error("discard legacy fixture");
    })).rejects.toThrow("discard legacy fixture");
  });

  it("uses the ingestion clock for same-second writes and paginates equal instants deterministically", async () => {
    const now = Date.now() % 1000;
    if (now > 450) await delay(1020 - now);
    const until = new Date().toISOString();
    await delay(30);
    const label = "observed-" + randomUUID();
    await ok(command("records.import_batch"), {
      ...snapshotArgs(), format: "jsonl", lifecycle_state: "committed",
      payload: Array.from({ length: 52 }, (_, i) => JSON.stringify({ data: { title: label + i } })).join("\n"),
    });
    const history = async (extra: Row) => (await ok(command("history.inspect"),
      { project_id, clock: "recorded", search: label, ...extra })).result;
    expect((await history({ until })).items).toEqual([]);
    await delay(25);
    const read = vi.spyOn(db, "queryAll");
    const page1 = await history({}), page2 = await history({ offset: 50 });
    const pages = read.mock.calls.flatMap(([sql], i) => sql.includes("WITH eligible AS") ? [read.mock.results[i]!.value] : []);
    read.mockRestore();
    expect((await Promise.all(pages)).map(rows => rows.length)).toEqual([50, 2]);
    expect(page1.matched).toBe(52);
    expect(page2.items).toHaveLength(2);
    const all = [...page1.items as Row[], ...page2.items as Row[]];
    expect(new Set(all.map(r => r.record_id)).size).toBe(52);
    expect(new Set(all.map(r => r.recorded_seq)).size).toBe(52);
    expect(new Set(all.map(r => r.created_at)).size).toBe(1);
    expect(all[0]!.recorded_precision).toBe("millisecond");
    expect(Date.parse(String(all[0]!.created_at))).toBeGreaterThan(Date.parse(until));
    expect((await history({ until: all[0]!.created_at })).matched).toBe(52);
    expect((await history({ offset: 50 })).items).toEqual(page2.items);
  });

  it("applies visibility, effective time, revision choice, search and counts in that order", async () => {
    const scope = { org: orgId, pid: project_id };
    const hidden = new Set(["test.hidden"]);
    const until = "2022-01-01T00:00:00.000Z";
    await expect(db.transaction(async tx => {
      const add = async (record: string, rev: number, at: string, title: string, protocol = protocol_id) => {
        const id = randomUUID();
        await tx.execute(
          `INSERT INTO core_record_revisions
            (id,org_id,project_id,protocol_id,protocol_version,record_id,revision,lifecycle_state,
             content_digest,revision_digest,envelope_json,created_at)
           VALUES (:id,:org,:pid,:protocol,'1.0.0',:record,:rev,'committed',:id,:id,:envelope,:created)`,
          { ...scope, id, record, rev, protocol, created: "2023-01-01T00:00:00Z",
            envelope: JSON.stringify({ performed_at: at, data: { title } }) },
        );
      };
      await add("backfilled", 1, "2020-01-01", "initial");
      await add("backfilled", 2, "2021-12-31T23:50:00Z", "obsolete");
      await add("backfilled", 3, "2021-10", "revised");
      await add("backfilled", 4, "2022-01-01T00:30:00-03:00", "future");
      await add("new", 1, "2022-01-01T01:30:00+02:00", "visible");
      await add("hidden", 1, "2020", "secret", "test.hidden");
      await add("invalid", 1, "not a date", "invalid");
      const read = (args: Row) => historyPage(tx, scope, hidden, { clock: "effective", ...args },
        Date.parse(until), Date.parse("2021-01-01"));
      const { items, summary } = await read({});
      expect(items).toMatchObject([
        { record_id: "new", change: "added" },
        { record_id: "backfilled", revision: 3, previous_revision: 1, title: "revised", change: "updated" },
      ]);
      expect(summary).toMatchObject({ total: 2, previous: 1, updated: 1, added: 1, edits: 3 });
      expect(await read({ search: "obsolete" })).toEqual({ summary, items: [], matched: 0 });
      expect(await read({ search: "REVISED", offset: 50 })).toEqual({ summary, items: [], matched: 1 });
      const access = new Map([[project_id, hidden], ["other", new Set<string>()]]);
      const activity = await workspaceActivity(tx, orgId, { clock: "effective", until }, access);
      expect(activity.size).toBe(1);
      expect(activity.get(project_id)).toMatchObject({
        counts: { [protocol_id]: 2 }, total: 2, recent: [{ record_id: "new" }, { revision: 3 }],
      });
      expect(activity.get(project_id)!.days.get("2021-12-31")).toBe(2);
      expect((await workspaceActivity(tx, orgId, { clock: "recorded", until }, access)).size).toBe(0);
      throw Error("discard activity fixture");
    })).rejects.toThrow("discard activity fixture");
  });

  it("rolls back an invalid commit result and rejects changed approval items", async () => {
    const host = first.runtime.forOrg(orgId).host;
    const resolve = host.resolveOperationEntry.bind(host);
    const args = snapshotArgs();
    const before = await counts();
    const spy = vi.spyOn(host, "resolveOperationEntry").mockImplementation(id => {
      const entry = resolve(id);
      if (id !== snapshot) return entry;
      return { ...entry, commitHandler: async (...params) => ({
        ...await entry.commitHandler!(...params), record_count: "invalid private field",
      }) };
    });
    try {
      const result = await send(command(snapshot), args);
      expect(result).toMatchObject({ code: 500, body: { error: { code: "invalid_operation_output" } } });
      expect(JSON.stringify(result)).not.toContain("invalid private field");
      expect(await counts()).toEqual(before);
    } finally {
      spy.mockRestore();
    }
    const pending = await ok(command(snapshot), { ...args, dry_run: true });
    const ticket = await opStore.getOperation(pending.operation_id);
    if (!ticket?.prepared_payload || typeof ticket.prepared_payload !== "object") throw Error("missing snapshot");
    await db.execute("UPDATE core_operations SET prepared_payload_json=:body WHERE operation_id=:id", {
      body: JSON.stringify({ ...ticket.prepared_payload, items: [] }), id: pending.operation_id,
    });
    const approval = await send("approvals/" + pending.operation_id + "/approve-and-execute", {});
    expect(approval).toMatchObject({ code: 409, body: { error: { code: "preview_digest_mismatch" } } });
    expect((await counts()).snapshots).toBe(before.snapshots);
  });

  it("enforces nested output contracts for HTTP and MCP without rejecting additive fields", async () => {
    const host = first.runtime.forOrg(orgId).host;
    const resolve = host.resolveOperationEntry.bind(host);
    const draft = "workspace.stage_research_draft";
    const args = { project_id, target_kind: "knowledge", title: "Test", body_markdown: "Draft" };
    const issued = await first.app.request("/api/tokens", {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "Reader", organization_access: "read", domain_grants: { org: "read" } }),
    });
    expect(issued.status).toBe(201);
    const token = await issued.json() as { bearer_token: string };
    let malformed = false;
    const spy = vi.spyOn(host, "resolveOperationEntry").mockImplementation(id => {
      const entry = resolve(id);
      if (id !== draft && id !== "history.inspect") return entry;
      return { ...entry, handler: async (...params) => {
        const result = await entry.handler!(...params);
        if (!malformed) return { ...result, extra: true };
        return id === draft ? { ...result, verified_refs: [{ id: "private-value" }] } : { ...result, summary: {} };
      } };
    });
    try {
      expect((await ok(command(draft), args)).result.extra).toBe(true);
      malformed = true;
      for (const [id, input] of [[draft, args], ["history.inspect", { project_id }]] as const) {
        expect(await send(command(id), input)).toMatchObject({ code: 500, body: { error: { code: "invalid_operation_output" } } });
      }
      const mcp = await first.app.request("/api/mcp?mode=on-demand", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token.bearer_token },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
          name: "workspace__stage_research_draft", arguments: args,
        } }),
      });
      const reply = await mcp.text();
      expect(reply).toContain("invalid_operation_output");
      expect(reply).not.toContain("private-value");
    } finally {
      spy.mockRestore();
    }
  });

  it("shares CSV binding, JSONL diagnostics and stage validation between preview and import", async () => {
    const preview = (input: Row) => ok(command("records.preview_batch"), { project_id, protocol_id, ...input });
    const commit = (input: Row) => send(command("records.import_batch"), { ...snapshotArgs(), ...input });
    const before = await counts();
    const csv = { format: "csv", payload: 'title,performed_at\r\n"one, ""two""",2021-01-02' };
    const displayed = (await preview(csv)).result;
    expect(displayed).toMatchObject({ valid_count: 1, rows: [
      { data_preview: { title: 'one, "two"' }, performed_at: "2021-01-02T09:00:00Z" },
    ] });
    for (const payload of ['title\n"unterminated', 'title,title\none,two', 'title\na,b']) {
      const input = { format: "csv", payload };
      const { parse_error } = (await preview(input)).result;
      expect(parse_error).toBeTruthy();
      expect(await commit(input)).toMatchObject({ code: 422, body: { error: { message: parse_error } } });
    }
    const firstRow = JSON.stringify({ data: { title: "safe" } });
    for (const line of ["{", "[]", JSON.stringify({ protocol_ref: { id: "different" } })]) {
      const input = { format: "jsonl", payload: firstRow + "\n\n" + line };
      const { rows, error_count } = (await preview(input)).result;
      expect(error_count).toBe(1);
      const error = (rows as { errors: string[] }[])[1]!.errors[0]!;
      expect(error).toContain("line 3");
      expect((await commit(input)).body.error).toMatchObject({ message: error });
    }
    const badStage = { ...csv, seal_stage_id: "absent" };
    expect((await preview(badStage)).result.error_count).toBe(1);
    expect((await commit(badStage)).code).toBe(422);
    expect(await counts()).toEqual(before);
    const committed = await commit(csv);
    expect(committed.body.result).toMatchObject({ imported_count: 1 });
    const saved = await db.queryOne("SELECT envelope_json FROM core_record_revisions WHERE project_id=:pid AND envelope_json LIKE :pattern",
      { pid: project_id, pattern: "%one, %" });
    expect(JSON.parse(String(saved!.envelope_json))).toMatchObject({
      data: { title: 'one, "two"' }, performed_at: "2021-01-02T09:00:00Z",
    });
  });

  it("protects a live remote job and fences late output after lease loss", async () => {
    const manager = first.runtime.remoteJobs;
    let release!: () => void;
    const done = new Promise<void>(r => { release = r; });
    let runs = 0;
    manager.registerHandler("test/hold", async ctx => {
      runs++;
      await done;
      await ctx.updateProgress(97, "late");
      return { out: "late" };
    });
    const job = await manager.submit({
      orgId, projectId: project_id, createdBy: email, recordId: null, inputs: { private: "do-not-replay" },
      extraContext: {}, protocolIr: { protocol: { id: protocol_id, version: "1.0.0" },
        fields: { vars: [{ id: "private", security: { redact_external: true } }] } },
      assignerNode: { id: "hold", outputs: ["out"], runtime: { job_type: "test/hold", timeout_ms: 60000, queue: "local" } },
    });
    const id = String(job.job_id);
    try {
      await vi.waitFor(() => expect(runs).toBe(1));
      await second.runtime.remoteJobs.recoverInterrupted();
      expect(await manager.getJob(orgId, id)).toMatchObject({ status: "running" });
      const saved = await db.queryOne("SELECT redacted_inputs_json FROM core_remote_jobs WHERE job_id=:id", { id });
      expect(JSON.stringify(saved)).not.toContain("do-not-replay");
      await db.execute("UPDATE core_remote_jobs SET lease_until_ms=0 WHERE job_id=:id", { id });
      await second.runtime.remoteJobs.recoverInterrupted();
    } finally { release(); }
    await delay(40);
    expect(await manager.getJob(orgId, id)).toMatchObject({
      status: "failed", error_code: "job_interrupted", recovery_owner: email, outputs: null, progress_pct: 5,
    });
    expect(runs).toBe(1);
  });

  it("publishes one immutable source tree and returns a typed conflict to the losing publisher", async () => {
    const id = "test.race";
    const before = readdirSync(join(storageDir, "protocols"));
    const attempts = await Promise.all([first, second].map((server, i) =>
      send(command("protocols.publish"), {
        project_id, request_key: randomUUID(), files: sources(id, ["First", "Second"][i]),
      }, server),
    ));
    expect(attempts.map((r) => r.code).sort()).toEqual([200, 409]);
    expect(attempts.find((r) => r.code === 409)?.body.error?.code).toBe("protocol_version_exists");
    const winner = attempts.find((r) => r.code === 200)!.body.result;
    const title = (winner.ir as { protocol: { title: string } }).protocol.title;
    const read = await ok(command("protocols.get"), { project_id, protocol_id: id });
    expect(read.result).toMatchObject({ ir: winner.ir, ir_digest: winner.ir_digest, files: sources(id, title) });
    expect(readdirSync(join(storageDir, "protocols"))).toHaveLength(before.length + 1);

    const other = await ok(command("org.create_project"), { request_key: randomUUID(), slug: "other", name: "Other" });
    const otherId = String(other.result.project_id);
    await ok(command("protocols.publish"), {
      project_id: otherId, request_key: randomUUID(), files: sources(id, "Archive"),
    });
    const archive = await exportProtocolAira({ db, artifacts, projectId: otherId, protocolId: id });
    await expect(importProtocolAira({
      db, artifacts, events, storageDir, orgId, projectId: project_id, actorId: email, archiveBytes: archive.data,
    })).rejects.toMatchObject({ code: "protocol_version_conflict" });
    expect((await ok(command("protocols.get"), { project_id, protocol_id: id })).result).toEqual(read.result);
  });

  it("removes only the unpublished bundle on rollback and permits a clean retry", async () => {
    const root = join(storageDir, "protocols");
    const before = readdirSync(root);
    const args = { project_id, request_key: randomUUID(), files: sources("test.retry") };
    expect(await failWrite(/INSERT INTO core_operations/, () => send(command("protocols.publish"), args)))
      .toMatchObject({ code: 500 });
    expect(readdirSync(root)).toEqual(before);
    await ok(command("protocols.publish"), args, second);
  });

  it("rejects changed source files even if the approved IR still has its original digest", async () => {
    const id = "test.approved";
    const files = sources(id);
    const pending = await ok(command("protocols.publish"), {
      project_id, request_key: randomUUID(), files, dry_run: true,
    });
    const path = "approvals/" + pending.operation_id + "/approve-and-execute";
    const prepared = (await opStore.getOperation(pending.operation_id))!.prepared_payload as Row;
    await opStore.updateOperation(pending.operation_id, {
      prepared_payload: { ...prepared, files: sources(id, "Changed") },
    });
    expect(await send(path, {})).toMatchObject({ code: 409, body: { error: { code: "preview_digest_mismatch" } } });
    expect((await opStore.getOperation(pending.operation_id))?.status).toBe("pending_approval");
    await opStore.updateOperation(pending.operation_id, { prepared_payload: prepared });
    await ok(path, {}, second);
    expect((await ok(command("protocols.get"), { project_id, protocol_id: id })).result.files).toEqual(files);
  });

  it("deduplicates eight requests across two routers, binds input and isolates callers", async () => {
    const args = snapshotArgs();
    const before = await counts();
    const replies = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      ok(command(snapshot), args, i % 2 ? first : second),
    ));
    expect(new Set(replies.map((r) => r.result.snapshot_id)).size).toBe(1);
    expect(new Set(replies.map((r) => r.operation_id)).size).toBe(1);
    expect(replies.filter((r) => !r.idempotent_replay)).toHaveLength(1);
    expect(await counts()).toEqual({
      ...before, tickets: before.tickets + 1, audit: before.audit + 1, snapshots: before.snapshots + 1,
    });
    expect(await ok(command(snapshot), { protocol_id, project_id, request_key: args.request_key }))
      .toMatchObject({ idempotent_replay: true, result: replies[0]!.result });
    expect(await send(command(snapshot), { ...args, dry_run: true }))
      .toMatchObject({ code: 409, body: { error: { code: "idempotency_conflict" } } });
    const other = await first.runtime.forOrg(orgId).router.invoke(snapshot, args, {
      orgId, projectId: project_id, actorId: "another", grant: first.runtime.buildRoleGrant(orgId, "admin"),
    });
    expect(other.operation_id).not.toBe(replies[0]!.operation_id);
  });

  it("replays tickets written before the claims table existed", async () => {
    const args = snapshotArgs();
    const original = await ok(command(snapshot), args);
    await db.execute("DELETE FROM core_operation_claims WHERE operation_id=:id", { id: original.operation_id });
    const before = await counts();
    expect(await ok(command(snapshot), args, second)).toMatchObject({
      idempotent_replay: true, operation_id: original.operation_id, result: original.result,
    });
    expect(await counts()).toEqual(before);
  });

  it("conflicts on simultaneous requests with different payloads for the same organization key", async () => {
    const request_key = randomUUID();
    const replies = await Promise.all([first, second].map((server, i) =>
      send(command("org.create_project"), { request_key, slug: "choice" + i, name: "Choice" }, server),
    ));
    expect(replies.map((r) => r.code).sort()).toEqual([200, 409]);
    expect(replies.find((r) => r.code === 409)?.body.error?.code).toBe("idempotency_conflict");
    expect(await db.queryAll("SELECT id FROM core_projects WHERE org_id=:org AND slug LIKE 'choice%'", { org: orgId }))
      .toEqual([{ id: replies.find((r) => r.code === 200)!.body.result.project_id }]);
  });

  it("rolls back an organization-level command and its nested writes, then deduplicates the retry", async () => {
    const args = { request_key: randomUUID(), slug: "nested", name: "Nested" };
    const path = command("org.create_project");
    expect(await failWrite(/INSERT INTO core_audit_events/, () => send(path, args))).toMatchObject({ code: 500 });
    expect(await db.queryOne("SELECT id FROM core_projects WHERE org_id=:org AND slug='nested'", { org: orgId }))
      .toBeNull();
    const [a, b] = await Promise.all([ok(path, args), ok(path, args, second)]);
    expect(a.result.project_id).toBe(b.result.project_id);
    expect(a.idempotent_replay).not.toBe(b.idempotent_replay);
  });

  it.each(["core_operations", "core_audit_events"])("rolls back the snapshot when %s fails", async (table) => {
    const args = snapshotArgs();
    const before = await counts();
    expect(await failWrite(new RegExp("INSERT INTO " + table), () => send(command(snapshot), args)))
      .toMatchObject({ code: 500 });
    expect(await counts()).toEqual(before);
    await ok(command(snapshot), args, second);
    expect(await counts()).toEqual({
      ...before, tickets: before.tickets + 1, audit: before.audit + 1, snapshots: before.snapshots + 1,
    });
  });

  it("keeps one pending ticket and serializes concurrent execution of an approved ticket", async () => {
    const args = { ...snapshotArgs(), dry_run: true };
    const before = await counts();
    const [a, b] = await Promise.all([ok(command(snapshot), args), ok(command(snapshot), args, second)]);
    expect(a.operation_id).toBe(b.operation_id);
    expect(a.status).toBe("pending_approval");
    expect(b.status).toBe("pending_approval");
    expect(await counts()).toEqual({ ...before, tickets: before.tickets + 1 });
    await ok("approvals/" + a.operation_id + "/approve", {});
    const execute = (server: typeof first) => server.runtime.forOrg(orgId).router.invoke(snapshot, {}, {
      actorId: email, orgId, projectId: project_id, grant: server.runtime.buildRoleGrant(orgId, "admin"),
      approvedOperationId: a.operation_id,
    });
    expect(await failWrite(/UPDATE core_operations/, () => execute(first).catch((e: Error) => e.message)))
      .toBe("injected transaction failure");
    expect((await opStore.getOperation(a.operation_id))?.status).toBe("approved");
    expect(await counts()).toEqual({ ...before, tickets: before.tickets + 1 });
    const results = await Promise.all([execute(first), execute(second)]);
    expect(results[0]!.result).toEqual(results[1]!.result);
    expect(results.filter((r) => r.idempotent_replay)).toHaveLength(1);
    expect(await counts()).toEqual({
      ...before, tickets: before.tickets + 1, audit: before.audit + 1, snapshots: before.snapshots + 1,
    });
  });

  it("rolls back voucher consumption on failure and allows only one last use", async () => {
    const issued = await first.app.request("/api/tokens", {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        name: "One use", organization_access: "write_direct", domain_grants: { records: "write_direct" },
        lifecycle: { max_commits: 1, auto_revoke_on_exhaustion: false },
      }),
    });
    expect(issued.status).toBe(201);
    const token = await issued.json() as { token_id: string; bearer_token: string };
    const run = async (args: Row, server = first) => server.app.request("/api/commands/" + snapshot, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token.bearer_token },
      body: JSON.stringify(args),
    });
    const before = await counts();
    const args = snapshotArgs();
    expect(await failWrite(/UPDATE core_scoped_tokens SET commits_used/, () => run(args))).toMatchObject({ status: 500 });
    expect(await first.runtime.getTokenCommitCount(token.token_id)).toBe(0);
    expect(await counts()).toEqual(before);
    const replies = await Promise.all([run(args), run(snapshotArgs(), second)]);
    expect(replies.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(await first.runtime.getTokenCommitCount(token.token_id)).toBe(1);
    expect(await counts()).toEqual({
      ...before, tickets: before.tickets + 1, audit: before.audit + 1, snapshots: before.snapshots + 1,
    });
  });

  it("preserves the approved artifact ID and staged bytes through an audit failure and retry", async () => {
    const id = "test.attachment";
    await ok(command("protocols.publish"), { project_id, request_key: randomUUID(), files: noteSources(id) });
    const pending = await ok(command("records.import_batch"), {
      request_key: randomUUID(), project_id, protocol_id: id, format: "jsonl",
      payload: JSON.stringify({ data: { title: "Review me" } }), dry_run: true,
    });
    const opId = pending.operation_id;
    const dir = join(storageDir, "staging", opId);
    const [artifactId] = readdirSync(dir);
    expect(artifactId).toMatch(/^art_/);
    const path = "approvals/" + opId + "/approve-and-execute";
    const before = await counts();
    expect(await failWrite(/INSERT INTO core_audit_events/, () => send(path, {}))).toMatchObject({ code: 500 });
    expect(await counts()).toEqual(before);
    expect((await opStore.getOperation(opId))?.status).toBe("pending_approval");
    expect(await artifacts.getMeta(artifactId!)).toBeNull();
    expect(readdirSync(dir)).toEqual([artifactId]);
    await ok(path, {}, second);
    expect(await counts()).toEqual({
      ...before, records: before.records + 1, audit: before.audit + 1, artifacts: before.artifacts + 1,
    });
    expect(new TextDecoder().decode(await artifacts.readBytes(artifactId!))).toBe("Review me");
    expect(existsSync(dir)).toBe(false);
    const published = await ok(command("protocols.get"), { project_id, protocol_id: id });
    expect(Object.keys(published.result.files as Row).sort()).toEqual(["protocol.aimd", "protocol.toml", "workers/note.py"]);
  }, 20000);
});
