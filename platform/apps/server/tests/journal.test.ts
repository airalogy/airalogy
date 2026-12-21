import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { createApp } from "../src/index.js";
import { seedLab, adminPassword, viewerPassword } from "./labFixture.js";

it("pins evidence to one project and revision, blocks stale responses and keeps returned work open for independent review", async () => {
  const root = mkdtempSync(join(tmpdir(), "journal-test-"));
  const h = createApp(
    { databaseUrl: join(root, "journal.db"), storageDir: root, authRequired: true },
    { autoDiscoverPlugins: true },
  );
  const request = (path: string, cookie: string, body: object) =>
    h.app.request("/api/" + path, {
      method: "POST",
      headers: { Cookie: cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  async function login(email: string, password: string) {
    const r = await request("auth/login", "", { email, password });
    expect(r.status).toBe(200);
    return r.headers.get("set-cookie")!.split(";")[0]!;
  }
  try {
    await h.startup();
    await seedLab(h, true);
    const reviewerPass = randomUUID();
    await h.runtime.auth.createUserByAdmin({
      email: "review@journal.example",
      displayName: "Review",
      role: "admin",
      password: reviewerPass,
    });
    const admin = await login("admin@demo.lab", adminPassword),
      peer = await login("review@journal.example", reviewerPass),
      viewer = await login("viewer@demo.lab", viewerPassword);
    async function write(operation: string, args: object, cookie = admin, status = 200) {
      const res = await request("commands/" + operation, cookie, { request_key: randomUUID(), ...args });
      const payload = (await res.json()) as { result?: Record<string, unknown>; error?: unknown };
      expect(res.status, JSON.stringify(payload.error)).toBe(status);
      return payload.result ?? {};
    }
    const setup = async (slug: string) => {
      const { project_id } = await write("org.create_project", { name: slug, slug });
      const { ir_digest } = await write("protocols.publish", {
        project_id,
        files: {
          "protocol.aimd": "# Field note\n{{title}}\n",
          "protocol.toml":
            '[protocol]\nid = "field.observation"\nversion = "1.0.0"\naimd_version = "2.0"\ntitle = "Observation"\n[fields.title]\nlabel = "Observation"\n',
        },
      });
      const { record_ids } = await write("records.import_batch", {
        project_id,
        protocol_id: "field.observation",
        format: "csv",
        lifecycle_state: "committed",
        expected_ir_digest: ir_digest,
        payload: "title\nfirst\nsecond\n",
      });
      return { project_id, records: (record_ids as string[]).map((record_id) => ({ record_id, revision: 1 })) };
    };
    const { project_id, records } = await setup("journal_alpha"),
      other = await setup("journal_beta");
    const base = {
      project_id,
      title: "Check name",
      state: "open",
      body: "Ambiguous",
      next_step: "Check the original.",
    };
    const post = (args: object, user = admin, status = 200) =>
      write("journal.append", { ...base, ...args }, user, status);
    await post({}, viewer, 403);
    await post({ occurred_at: "2025-02-30T13:00:00Z" }, admin, 422);
    await post({ records: other.records }, admin, 422);
    await post({ records: [{ ...records[0], revision: 99 }] }, admin, 422);
    await post({ artifact_ids: ["art_missing"] }, admin, 422);
    const first = await post({ records: [records[0]] });
    expect(first.references).toMatchObject([
      { revision: 1, title: "first", digest: expect.stringMatching(/^sha256:/) },
    ]);
    const parent = { previous_id: first.entry_id };
    await post({ ...parent, project_id: other.project_id }, admin, 404);
    await post({ ...parent, state: "closed", records }, admin, 403);
    const returned = await post({ ...parent, state: "returned" }, peer);
    await post(parent, admin, 409);
    const response = { previous_id: returned.entry_id };
    await post({ ...response, state: "closed", records }, admin, 422);
    await post({ ...response, records: [records[0]] }, admin, 422);
    const revised = await post({ ...response, records: [records[1]] });
    const end = { previous_id: revised.entry_id, state: "closed", records };
    await post(end, admin, 403);
    await post({ ...end, records: [] }, peer, 422);
    const closed = await post(end, peer);
    expect(closed.state).toBe("closed");
    await post({ previous_id: closed.entry_id }, admin, 409);
    const read = async (pid: unknown) => {
      const response = await request("commands/journal.list", viewer, { project_id: pid });
      return ((await response.json()) as { result: { items: { state: string }[] } }).result.items;
    };
    expect((await read(project_id)).map((x) => x.state)).toEqual(["open", "returned", "open", "closed"]);
    expect(await read(other.project_id)).toEqual([]);
  } finally {
    await h.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
