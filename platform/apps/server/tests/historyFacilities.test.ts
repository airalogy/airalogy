import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { test, expect } from "vitest";
import { fixture, type Snapshot } from "./historyFixture.js";
import { Database } from "../src/db.js";

type Row = Record<string, unknown>;
test("historical lab selection checks membership without switching the live session or plugin host", async () => {
  const { app, runtime, post, admin, project_id, viewer, close } = await fixture();
  try {
    const current = async () => {
      const response = await app.request("/api/auth/me", { headers: { Cookie: admin } });
      return ((await response.json()) as { user: { org_id: string } }).user.org_id;
    };
    const prior = await current();
    const create = await post("orgs", { name: "Another workspace" }, admin);
    expect(create.status).toBe(201);
    const next = await current();
    expect(next).not.toBe(prior);
    await runtime.setPluginEnabled("airalogy.meetings", { orgId: prior, enabled: false, cascade: true });
    const when = new Date().toISOString();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await runtime.setPluginEnabled("airalogy.meetings", { orgId: prior, enabled: true });
    const visit = (lab: string, cookie: string) =>
      app.request("/api/ui/bootstrap", {
        headers: {
          Cookie: cookie,
          "X-Airalogy-As-Of": when,
          "X-Airalogy-Clock": "recorded",
          "X-Airalogy-Org": lab,
        },
      });
    const response = await visit(prior, admin);
    expect(response.status).toBe(200);
    const past = (await response.json()) as { world: { projects: Row[]; pages: string[] }; organization: Row };
    expect(past.organization.id).toBe(prior);
    expect(past.world.projects).toContainEqual(expect.objectContaining({ project_id }));
    expect(past.world.pages).not.toContain("project_meetings");
    expect(runtime.forOrg(prior).host.isEnabled("airalogy.meetings")).toBe(true);
    expect((await visit(next, viewer)).status).toBe(403);
    expect(await current()).toBe(next);
  } finally {
    await close();
  }
}, 20000);

test("historical downloads need dated evidence for the same artifact and clock", async () => {
  const { app, runtime, write, admin, project_id, close } = await fixture();
  try {
    const { artifact_id } = await runtime.artifacts.putBytes(new TextEncoder().encode("agenda"), {
      filename: "notes.txt",
      mediaType: "text/plain",
      orgId: runtime.config.defaultOrgId,
      projectId: String(project_id),
      uploadedBy: "admin@demo.lab",
    });
    const when = "2021-06-10T15:00:00Z";
    const read = (clock: string, until = when) =>
      app.request("/api/artifacts/" + artifact_id + "/content?" + new URLSearchParams({ asOf: until, clock }), {
        headers: { Cookie: admin },
      });
    expect((await read("effective")).status).toBe(404);
    await write("meetings.create", { title: "Review", held_at: when, artifact_ids: [artifact_id] });
    expect((await read("effective", "2021-06-10T14:59:59.999Z")).status).toBe(404);
    expect((await read("recorded")).status).toBe(404);
    const found = await read("effective");
    expect(found.status).toBe(200);
    expect(await found.text()).toBe("agenda");
  } finally {
    await close();
  }
}, 20000);

test("history compares immutable revisions on either clock, rolls back with metadata and filters lab membership", async () => {
  const { db, write, history, replay, project_id, viewer, close } = await fixture();
  try {
    const { ir_digest } = await write("protocols.publish", {
      files: {
        "protocol.aimd": "# Observation\n{{title}}\n",
        "protocol.toml":
          '[protocol]\nid = "study.notes"\nversion = "1.0.0"\naimd_version = "2.0"\ntitle = "Observation"\n[fields.title]\nlabel = "Observation"\n',
      },
    });
    const first = "2020-02-01T00:00:00Z",
      last = "2022-04-12T06:00:00Z";
    const batch = await write("records.import_batch", {
      protocol_id: "study.notes",
      format: "jsonl",
      payload: JSON.stringify({ data: { title: "early" }, performed_at: first }),
      expected_ir_digest: ir_digest,
      lifecycle_state: "committed",
      capture_mode: "retrospective",
      performed_at: first,
    });
    const record_id = (batch.record_ids as string[])[0]!;
    const digest = await db.queryOne(
      "SELECT revision_digest FROM core_record_revisions WHERE project_id=:project_id AND record_id=:record_id",
      { project_id, record_id },
    );
    await write("records.revise", {
      record_id,
      expected_parent_revision_digest: digest?.revision_digest,
      expected_ir_digest: ir_digest,
      lifecycle_state: "committed",
      capture_mode: "retrospective",
      performed_at: last,
      data: { title: "revised" },
      comment: "Second observation.",
    });
    const boot = await replay(first, "ui/bootstrap");
    expect(boot.capabilities).toMatchObject({ role: "viewer", can_manage_project: false, can_manage_org: false });
    expect((boot.world as Row).projects).toMatchObject([
      { project_id, record_count: 1, protocol_count: 1, recent: [{ title: "early" }] },
    ]);
    expect(JSON.stringify(boot.world)).not.toContain("travel_beta");
    expect(((await replay(first, "ui/bootstrap", undefined, "recorded")).world as Row).projects).toEqual([]);
    const protocol_id = "study.notes";
    expect((await replay(first, "commands/protocols.list", {})).items).toMatchObject([
      { protocol_id, version: "1.0.0" },
    ]);
    expect((await replay(first, "commands/protocols.get", { protocol_id })).version).toBe("1.0.0");
    await replay(first, "commands/protocols.get", { protocol_id }, "recorded", 404);
    expect((await replay(first, "commands/records.list", { protocol_id })).items).toMatchObject([
      { revision: 1, data: { title: "early" } },
    ]);
    expect((await replay(first, "commands/records.list_revisions", { record_id })).revisions).toMatchObject([
      { revision: 1 },
    ]);
    await replay(first, "commands/records.list_revisions", { record_id }, "recorded", 404);
    await replay(first, "commands/records.revise", { record_id }, "effective", 403);
    await replay(first, "commands/history.inspect", { until: last }, "effective", 403);
    await replay(first, "auth/logout", {}, "effective", 403);
    await replay(first, "approvals", undefined, "effective", 403);
    await replay(first, "ui/bootstrap", undefined, "wrong", 422);
    await replay("2021-02-29T00:00:00Z", "ui/bootstrap", undefined, "effective", 422);
    const earlier = await history({ until: first, record_id });
    expect(earlier.items).toMatchObject([{ title: "early", revision: 1 }]);
    expect(earlier.frames).toEqual([]);
    expect(earlier.details).toMatchObject([{ data: { title: "early" } }]);
    expect((await history({ clock: "recorded", until: last })).items).toEqual([]);
    const compared = await history({ from: last, until: last, record_id, changes_only: true });
    expect(compared.summary).toMatchObject({ total: 1, previous: 1, added: 0, updated: 1, edits: 1 });
    expect(compared.details).toMatchObject([
      { revision: 1, data: { title: "early" } },
      { revision: 2, data: { title: "revised" } },
    ]);
    await history({ from: last, until: first }, 422);
    await history({ until: "2021-02-29T00:00:00Z" }, 422);
    await expect(
      db.transaction(async (tx) => {
        await tx.execute("UPDATE core_projects SET name='discard' WHERE id=:project_id", { project_id });
        throw Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    await db.execute("UPDATE core_projects SET name='retitled' WHERE id=:project_id", { project_id });
    const now = await history();
    expect(now.frames.filter((r) => r.kind === "project")).toMatchObject([
      { action: "insert", document: { name: "travel_alpha" } },
      { action: "update", document: { name: "retitled" } },
    ]);
    expect(now.frames.some((r) => r.kind === "member")).toBe(true);
    expect(now.lab_projects.some((r) => r.name === "travel_beta")).toBe(true);
    const reader = await history({}, 200, viewer);
    expect(reader.frames.some((r) => r.kind === "member")).toBe(false);
    expect(reader.lab_projects).toEqual([]);
    expect(JSON.stringify(now)).not.toContain("password_hash");
  } finally {
    await close();
  }
}, 20000);

test("project equipment, delivery holds, reagent quarantine and as-of state are isolated and append only", async () => {
  const { project_id, other, write, call, history, replay, viewer, close } = await fixture();
  try {
    const start = "2020-03-10T00:00:00Z",
      dispatch = "2020-03-11T01:00:00Z",
      held = "2020-03-11T02:00:00Z",
      release = "2020-03-12T03:00:00Z";
    const form = {
      kind: "site",
      name: "Hill",
      city: "Green",
      latitude: 44,
      longitude: -45,
      timezone: "UTC",
      note: "Shared campus",
      occurred_at: start,
    };
    const append = (args: Row, status = 200) =>
      write("facilities.append", { note: "handoff", occurred_at: start, ...args }, status);
    await write("facilities.append", form, 403, viewer);
    await append({ ...form, timezone: "bad zone" }, 422);
    const site = await append(form);
    const room = { kind: "room", site_id: site.entity_id, building: "A", name: "Rack" };
    await append({ ...room, project_id: other }, 422);
    const a = await append(room),
      b = await append({ ...room, name: "Intake" });
    const equipment = {
      kind: "equipment",
      room_id: a.entity_id,
      mode: "service",
      serial: "SER-1",
      contact: "Desk",
      name: "Camera",
    };
    const instrument = await append(equipment);
    await append(equipment, 409);
    await append({ previous_id: instrument.entry_id, occurred_at: dispatch, state: "received" }, 409);
    const ship = {
      kind: "shipment",
      name: "Prints",
      origin_id: a.entity_id,
      destination_id: b.entity_id,
      tracking: "CPY-01",
      carrier: "Mail",
    };
    await append({ ...ship, destination_id: a.entity_id }, 422);
    const pack = await append(ship);
    await append({ previous_id: pack.entry_id, state: "in_transit", occurred_at: "2020-03-09T00:00:00Z" }, 422);
    const sent = await append({ previous_id: pack.entry_id, state: "in_transit", occurred_at: dispatch });
    await append({ previous_id: pack.entry_id, state: "in_transit", occurred_at: held }, 409);
    const stop = await append({ previous_id: sent.entry_id, state: "held", occurred_at: held });
    await append({ previous_id: stop.entry_id, state: "received", occurred_at: release }, 409);
    await append({ previous_id: stop.entry_id, state: "in_transit", occurred_at: release });
    const lot = await write("inventory.create", {
      category: "reagent",
      name: "Example",
      unit: "box",
      lot: "L1",
      location: "Rack",
      quantity: 3,
      occurred_at: start,
    });
    const id = (lot.item as Row).item_id;
    await write("inventory.consume", { item_id: id, quantity: 1, occurred_at: dispatch });
    await write("inventory.update_lot", { item_id: id, status_tag: "quarantined", occurred_at: release });
    await write("inventory.consume", { item_id: id, quantity: 1 }, 422);
    const resources = await replay(held, "commands/resources.index", {});
    expect(resources.unavailable).toEqual([]);
    expect((resources.items as Row[]).find((i) => i.id === pack.entity_id)).toMatchObject({ state: "On hold" });
    expect((await replay(held, "commands/inventory.reagents", {})).items).toMatchObject([
      { available: "2", status_tag: "active" },
    ]);
    expect((await replay(start, "commands/inventory.reagents", {})).items).toMatchObject([{ available: "3" }]);
    expect((await replay(held, "commands/resources.index", {}, "recorded")).items).toEqual([]);
    await replay(held, "commands/facilities.append", form, "effective", 403);
    const old = await history({ include_sources: true, from: dispatch, until: held });
    const facility = old.streams.find((s) => s.title === "Shipments")!;
    expect(facility.items.find((i) => i.id === pack.entity_id)).toMatchObject({
      state: "held",
      previous: "prepared",
    });
    expect(facility.changes.map((e) => e.state)).toEqual(["in_transit", "held"]);
    expect(old.streams.find((s) => s.title === "Reagents")?.items).toMatchObject([
      { name: "Example · L1", state: "2 box", previous: "3 box" },
    ]);
    expect((await call("facilities.list", { project_id: other })).events).toEqual([]);
    expect((await call("inventory.reagents", { project_id })).items).toMatchObject([
      { available: "2", status_tag: "quarantined" },
    ]);
  } finally {
    await close();
  }
}, 20000);

test("replay reconstructs document images and mail threads before subsequent edits", async () => {
  const { replay, write, call, project_id, close } = await fixture();
  try {
    const early = "2020-02-01T00:00:00Z",
      later = "2021-02-01T00:00:00Z";
    const { note_id } = await write("knowledge.add_note", { title: "First", body: "Morning", recorded_at: early });
    await write("knowledge.update_note", { note_id, title: "Second", body: "Afternoon" });
    const note = await replay(early, "commands/knowledge.get_note", { note_id });
    expect(note.note).toMatchObject({ title: "First", body: "Morning", revision: 1 });
    expect((await replay(early, "commands/knowledge.search", {})).items).toMatchObject([{ title: "First" }]);
    expect((await call("knowledge.get_note", { project_id, note_id })).note).toMatchObject({
      title: "Second",
      revision: 2,
    });
    const { thread_id } = await write("correspondence.record_inbound", {
      from_addr: "one@example.org",
      subject: "First",
      sent_at: early,
      received_at: early,
    });
    await write("correspondence.record_inbound", {
      thread_id,
      from_addr: "later@example.org",
      subject: "Later",
      sent_at: later,
      received_at: later,
    });
    const thread = await replay(early, "commands/correspondence.get_thread", { thread_id });
    expect(thread.messages).toHaveLength(1);
    expect(thread.thread).toMatchObject({ subject: "First", message_count: 1 });
    expect(JSON.stringify(thread)).not.toContain("later@example.org");
    expect((await replay(early, "commands/correspondence.list_threads", {})).items).toMatchObject([
      { subject: "First", message_count: 1 },
    ]);
    expect((await replay(early, "commands/correspondence.list_threads", {}, "recorded")).items).toEqual([]);
  } finally {
    await close();
  }
}, 20000);

test("migrated labs get a single honest baseline instead of invented earlier events", async () => {
  const root = mkdtempSync(join(tmpdir(), "history-upgrade-")),
    file = join(root, "upgrade.db");
  const old = new Database(file),
    db = new Database(file),
    again = new Database(file);
  try {
    await old.execute("CREATE TABLE core_organizations (id TEXT PRIMARY KEY,slug TEXT,name TEXT,created_at TEXT)");
    await old.execute("INSERT INTO core_organizations VALUES ('lab','one','Before','2001-01-01T00:00:00Z')");
    await old.close();
    await db.init();
    await db.close();
    await again.init();
    const rows = await again.queryAll("SELECT action,occurred_at FROM core_history_frames");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.action).toBe("baseline");
    expect(rows[0]?.occurred_at).not.toBe("2001-01-01T00:00:00Z");
  } finally {
    await again.close();
    await db.close();
    await old.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("independent packs, private projects and explicit reuse of a lab template", async () => {
  const { host, db, call, write, history, project_id, other, viewer, close } = await fixture();
  try {
    const menus = () => host.activeMenus("project.sidebar").map((m) => m.id);
    const index = () => call<{ items: Row[]; unavailable: string[] }>("resources.index", { project_id });
    expect(menus()).toEqual(
      expect.arrayContaining([
        "project_places",
        "project_shipments",
        "project_equipment",
        "project_atlas",
        "project_reagents",
      ]),
    );
    expect(await index()).toEqual({ items: [], unavailable: [] });
    host.disablePlugin("airalogy.places");
    host.disablePlugin("airalogy.atlas");
    host.disablePlugin("airalogy.reagents");
    expect(menus()).not.toContain("project_places");
    expect(menus()).not.toContain("project_atlas");
    expect(menus()).not.toContain("project_reagents");
    expect(menus()).toContain("project_inventory");
    const args = {
      kind: "equipment",
      name: "Studio camera",
      serial: "K21",
      mode: "partner",
      contact: "Private contact",
      room_text: "Studio A",
      note: "Private note",
    };
    await write("facilities.append", { ...args, undeclared: "fail" }, 422);
    await write("facilities.append", { ...args, mode: "invalid" }, 422);
    const camera = await write("facilities.append", args);
    await write("facilities.append", {
      kind: "shipment",
      name: "Canvas",
      tracking: "T",
      carrier: "Local",
      origin_text: "Studio A",
      destination_text: "Gallery",
      note: "Signed",
    });
    expect((await index()).items.map((i) => i.title)).toEqual(["Studio camera", "Canvas"]);
    expect((await call("facilities.list", { project_id: other })).catalog).toEqual([]);
    await write("facilities.publish", { entry_id: camera.entry_id }, 403, viewer);
    const { template_id } = await write("facilities.publish", { entry_id: camera.entry_id });
    const project = await call("facilities.list", { project_id: other });
    expect(project.items).toEqual([]);
    expect(project.catalog).toEqual([
      {
        template_id,
        kind: "equipment",
        name: args.name,
        fields: { serial: args.serial, mode: args.mode },
        simulation: false,
      },
    ]);
    const borrow = {
      project_id: other,
      template_id,
      room_text: "Gallery",
      contact: "New contact",
      note: "Borrowed",
    };
    await write("facilities.append", { ...borrow, serial: "Other" }, 422);
    const copy = await write("facilities.append", borrow);
    expect(copy.serial).toBe("K21");
    expect(copy.entity_id).not.toBe(camera.entity_id);
    await write("facilities.append", {
      project_id: other,
      previous_id: copy.entry_id,
      state: "booked",
      note: "Tour",
    });
    expect((await index()).items.find((i) => i.title === args.name)?.state).toBe("Available");
    await write("measure.log_calibration", { instrument_serial: "k21", instrument_kind: "generic", passed: true });
    const nodes = (await index()).items;
    expect(nodes.find((i) => i.title === args.name)?.anchors).toContain("serial:k21");
    expect(nodes.find((i) => i.category === "Calibration")?.links).toEqual([
      { rel: "related", target: "serial:k21" },
    ]);
    host.disablePlugin("airalogy.measure", { cascade: true });
    expect((await index()).unavailable).toEqual([]);
    // A pre-upgrade entry cannot be claimed by a different pack using the same kind.
    await db.execute(
      "UPDATE plugin_facilities__events SET document_json=json_remove(document_json,'$.provider') WHERE entity_id=:id",
      { id: camera.entity_id },
    );
    host.disablePlugin("airalogy.equipment");
    expect((await index()).items.map((i) => i.title)).toEqual(["Canvas"]);
    expect(
      (await history({ include_sources: true })).streams.flatMap((s) => s.items.map((i) => i.name)),
    ).not.toContain(args.name);
    expect((await call("facilities.list", { project_id: other })).catalog).toEqual([]);
    await write("facilities.append", args, 422);
    const replacement = structuredClone(host.getPlugin("airalogy.equipment")!.definition.manifest);
    replacement.id = "example.replacement";
    host.registerDeclarativePack(replacement);
    expect((await index()).items.map((i) => i.title)).toEqual(["Canvas"]);
    host.disablePlugin("example.replacement");
    host.enablePlugin("airalogy.equipment");
    expect((await index()).items.find((i) => i.title === args.name)?.id).toBe(camera.entity_id);
    host.disablePlugin("airalogy.facilities", { cascade: true });
    host.enablePlugin("airalogy.atlas");
    host.enablePlugin("airalogy.reagents");
    expect(menus()).toContain("project_atlas");
    expect(menus()).toContain("project_reagents");
    expect(menus()).not.toContain("project_shipments");
    expect(await index()).toEqual({ items: [], unavailable: [] });
  } finally {
    await close();
  }
}, 20000);

test("a new non-lab register contributes an addressable page, positions and history with no platform changes", async () => {
  const { host, write, call, history, project_id, close } = await fixture();
  try {
    for (const id of ["places", "equipment", "shipments", "reagents"]) host.disablePlugin("airalogy." + id);
    const pack = (slug: string, kind = "gallery") => {
      const manifest = JSON.parse(
        readFileSync(
          new URL("../../../../kernel/examples/resource-registers/gallery/plugin.manifest.json", import.meta.url),
          "utf8",
        ),
      );
      manifest.id = "example." + slug;
      const data = manifest.contributes.extensions[0].data;
      data.slug = slug;
      data.types[0].kind = kind;
      return manifest;
    };
    expect(() => host.registerDeclarativePack(pack("records", "collision"))).toThrow(/duplicate project page/);
    expect(host.getPlugin("example.records")).toBeUndefined();
    host.registerDeclarativePack(pack("collection"));
    expect(() => host.registerDeclarativePack(pack("duplicate"))).toThrow(/duplicate register/);
    expect(host.activeWebRoutes().find((r) => r.menu_id === "project_collection")).toMatchObject({
      plugin_id: "airalogy.facilities",
      entry_esm: "@airalogy/plugin-facilities",
      path: "/projects/:projectId/collection",
    });
    const form = {
      kind: "gallery",
      name: "West wing",
      x: 22,
      y: 33,
      note: "Install",
      occurred_at: "2022-05-01T00:00:00Z",
    };
    await write("facilities.append", { ...form, y: 92 }, 422);
    const row = await write("facilities.append", form);
    await write("facilities.append", {
      previous_id: row.entry_id,
      state: "exhibiting",
      note: "Open",
      occurred_at: "2022-06-01T00:00:00Z",
    });
    const result = await call("resources.index", { project_id });
    expect(result.unavailable).toEqual([]);
    expect(result.items).toMatchObject([
      {
        title: "West wing",
        menu_id: "project_collection",
        point: { latitude: 33, longitude: 22 },
        state: "Exhibiting",
      },
    ]);
    const snap = await history({
      include_sources: true,
      from: "2022-05-10T00:00:00Z",
      until: "2022-06-02T00:00:00Z",
    });
    expect(snap.streams.find((s) => s.title === "Galleries")?.items).toMatchObject([
      { state: "exhibiting", state_zh: "展出中", previous: "hanging" },
    ]);
    await write("facilities.append", {
      kind: "artwork",
      accession: "A-01",
      name: "Seascape",
      display_space: row.entity_id,
      note: "Signed",
    });
    const projected = await call<{ items: Row[] }>("resources.index", { project_id });
    expect(projected.items.find((i) => i.title === "Seascape")?.links).toEqual([
      { rel: "parent", target: "exhibition_space:" + String(row.entity_id) },
    ]);
    host.disablePlugin("example.collection");
    expect((await call("resources.index", { project_id })).items).toEqual([]);
    expect(host.activeWebRoutes().some((r) => r.menu_id === "project_collection")).toBe(false);
  } finally {
    await close();
  }
}, 20000);

test("an external lot category controls its page and availability while the project keeps all stock", async () => {
  const { host, write, call, project_id, close } = await fixture();
  try {
    const category = "example.prints",
      input = { category, name: "Limited edition", unit: "copies", lot: "A", location: "Depot", quantity: 5 };
    await write("inventory.create", input, 422);
    host.registerDeclarativePack({
      manifest_version: 1,
      id: "example.prints",
      version: "1.0.0",
      name: "Print editions",
      kind: "domain",
      layer: "pack",
      trust_tier: "official_isolated",
      engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
      dependencies: {
        plugins: [{ id: "airalogy.inventory", version_range: "^1.0.0" }],
        ts_runtime: { execution_mode: "in_process_pure" },
      },
      permissions: { host_adapter: [] },
      contributes: {
        extensions: [
          {
            point: "airalogy.inventory/lot-views",
            id: "prints",
            data: {
              version: 1,
              slug: "prints",
              label: "Prints",
              icon: "boxes",
              order: 451,
              category,
            },
          },
        ],
      },
    });
    const result = await write("inventory.create", input);
    expect(result.item).toMatchObject({ category });
    expect((await call("inventory.lots", { project_id, category })).items).toMatchObject([{ name: input.name }]);
    expect((await call("resources.index", { project_id })).items).toMatchObject([{ menu_id: "project_prints" }]);
    host.disablePlugin("example.prints");
    expect((await call("resources.index", { project_id })).items).toMatchObject([
      { menu_id: "project_inventory" },
    ]);
    await write("inventory.create", { ...input, lot: "B" }, 422);
    expect((await call("inventory.list", { project_id })).items).toMatchObject([{ name: input.name, category }]);
  } finally {
    await close();
  }
}, 20000);
