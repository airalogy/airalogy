import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createApp, Database } from "../src/index.js";
import { createLabBackup, restoreLabBackup, verifyLabBackup } from "../src/labBackup.js";
import { noteSources } from "./observationFixture.js";

const pg = process.env.AIRALOGY_TEST_PG_URL;
const engines = pg && process.env.AIRALOGY_TEST_PG_BACKUP === "1" ? ["sqlite","postgresql"] : ["sqlite"];
it.each(engines)("restores %s from a sealed offline copy into an independent lab", async engine => {
  vi.stubEnv("AIRALOGY_SECRET_KEY", "");
  const tmp = mkdtempSync(join(tmpdir(), "lab-restore-"));
  const admin = engine === "postgresql" ? new Database(pg!) : undefined;
  const owned: string[] = [];
  async function empty() {
    const name = "backup_" + randomUUID().replaceAll("-", "");
    if (!admin) return join(tmp, name + ".sqlite");
    await admin.execute("CREATE DATABASE " + name);
    owned.push(name);
    const url = new URL(pg!);
    url.pathname = "/" + name;
    return url.toString();
  }
  let server: ReturnType<typeof createApp> | undefined;
  try {
    const directory = join(tmp, "copy"), keyFile = join(tmp, "separate.key");
    const original = { databaseUrl: await empty(), storageDir: join(tmp, "source"), directory, keyFile };
    const target = { ...original, storageDir: join(tmp, "restored"), databaseUrl: await empty() };
    server = createApp(original);
    await server.startup();
    const { user, token } = await server.runtime.auth.register({
      email: randomUUID() + "@example.invalid", password: randomUUID(), displayName: "Backup",
    });
    const send = async (path: string, args: Record<string,unknown>) => {
      const response = await server!.app.request("/api/" + path, {
        method: "POST", headers: { "Content-Type": "application/json", Cookie: server!.runtime.config.sessionCookieName + "=" + token },
        body: JSON.stringify(args),
      });
      const data = await response.json() as { result: Record<string,unknown>; status: string; operation_id: string };
      expect(response.status, JSON.stringify(data)).toBe(200);
      return data;
    };
    const cmd = (op: string, args: object) => send("commands/" + op, { request_key: randomUUID(), ...args });
    const project_id = String((await cmd("org.create_project", { name: "Independent", slug: "independent" })).result.project_id);
    const scope = { orgId: user.org_id, projectId: project_id };
    const base = { project_id, protocol_id: "backup.study" };
    const files = noteSources(base.protocol_id);
    await cmd("protocols.publish", { project_id, files });
    await server.runtime.secrets.setSecret({ ...scope, secretKey: "STUDY_KEY", value: "unique", updatedBy: user.email });
    const saved = await server.runtime.secrets.saveAccountKey(user.user_id, "airalogy.llm", "demo", "saved-personal-key");
    const batch = { ...base, format: "jsonl", lifecycle_state: "committed" };
    await cmd("records.import_batch", { ...batch, payload: JSON.stringify({ data: { title: "One" } }) });
    const snapshot = await cmd("records.create_snapshot", base);
    const second = await server.runtime.artifacts.putBytes(new TextEncoder().encode("Two"),
      { ...scope, uploadedBy: user.email, filename: "two.txt", mediaType: "text/plain" });
    const pending = await cmd("records.import_batch", {
      ...batch, payload: JSON.stringify({ data: { title: "Three" } }), dry_run: true,
    });
    await server.shutdown();
    server = undefined;
    vi.stubEnv("AIRALOGY_SECRET_KEY", randomUUID());
    await expect(createLabBackup(original)).rejects.toMatchObject({ code: "secret_corrupted" });
    expect(existsSync(directory)).toBe(false);
    expect(existsSync(keyFile)).toBe(false);
    vi.stubEnv("AIRALOGY_SECRET_KEY", "");
    const manifest = await createLabBackup(original);
    expect(manifest.counts).toEqual({ protocols: 1, artifacts: 2, snapshots: 1, pending: 1, staged: 1, revisions: 1 });
    expect(existsSync(join(directory, ".secret_master.key"))).toBe(false);
    await expect(restoreLabBackup(original)).rejects.toThrow(/new storage/);
    const wrong = join(tmp, "wrong.key");
    writeFileSync(wrong, randomUUID());
    await expect(restoreLabBackup({ ...target, keyFile: wrong })).rejects.toThrow(/Wrong recovery/);
    const staged = join(directory, manifest.files.find(f => f.path.startsWith("staging/"))!.path);
    const bytes = readFileSync(staged);
    writeFileSync(staged, "tampered");
    await expect(restoreLabBackup(target)).rejects.toThrow(/corrupt/);
    expect(existsSync(target.storageDir)).toBe(false);
    writeFileSync(staged, bytes);
    expect(verifyLabBackup(directory).counts).toEqual(manifest.counts);
    renameSync(original.storageDir, join(tmp, "offline"));
    const restored = await restoreLabBackup(target);
    console.log(engine, "independent restore", JSON.stringify(restored));
    expect(restored.counts).toEqual(manifest.counts);
    server = createApp(target);
    await server.startup();
    expect((await send("commands/protocols.get", base)).result.files).toEqual(files);
    expect((await server.runtime.secrets.resolveSecrets(scope)).STUDY_KEY).toBe("unique");
    expect(await server.runtime.secrets.readAccountKey(user.user_id, saved.id, "airalogy.llm")).toBe("saved-personal-key");
    expect(await server.runtime.coreRead.getSnapshot(project_id, String(snapshot.result.snapshot_id)))
      .toMatchObject({ snapshot_digest: snapshot.result.snapshot_digest });
    expect(new TextDecoder().decode(await server.runtime.artifacts.readBytes(String(second.artifact_id)))).toBe("Two");
    const before = await server.runtime.artifacts.list(scope);
    expect(before).toHaveLength(2);
    const read = (id: unknown) => server!.runtime.artifacts.readBytes(String(id)).then(b => new TextDecoder().decode(b));
    expect(await Promise.all(before.map(a => read(a.artifact_id)))).toContain("One");
    expect((await send("approvals/" + pending.operation_id + "/approve-and-execute", {})).status).toBe("executed");
    expect(await Promise.all((await server.runtime.artifacts.list(scope)).map(a => read(a.artifact_id)))).toContain("Three");
    await expect(restoreLabBackup({ ...target, storageDir: join(tmp,"another") })).rejects.toThrow(/empty database|target exists/);
  } finally {
    await server?.shutdown();
    for (const name of owned) await admin!.execute("DROP DATABASE " + name);
    await admin?.close();
    rmSync(tmp, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}, 40000);
