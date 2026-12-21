import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { createApp } from "../src/index.js";
import type { PluginDefinition } from "@airalogy/plugin-sdk";
import { seedLab, adminPassword, viewerPassword } from "./labFixture.js";

type Row = Record<string, unknown>;
export type Snapshot = {
  modules: string[];
  items: Row[];
  summary: Row;
  details: Row[];
  frames: Row[];
  lab_projects: Row[];
  streams: { title: string; items: Row[]; changes: Row[] }[];
};
export async function fixture(plugins: PluginDefinition[] = []) {
  const root = mkdtempSync(join(tmpdir(), "lab-history-"));
  const h = createApp(
    { databaseUrl: join(root, "db.sqlite"), storageDir: root, authRequired: true },
    { autoDiscoverPlugins: true, plugins },
  );
  await h.startup();
  await seedLab(h, true);
  const post = (path: string, body: object, cookie = "") =>
    h.app.request("/api/" + path, {
      method: "POST",
      headers: { "content-type": "application/json", Cookie: cookie },
      body: JSON.stringify(body),
    });
  async function login(email: string, password: string) {
    const r = await post("auth/login", { email, password });
    expect(r.status).toBe(200);
    return r.headers.get("set-cookie")!.split(";")[0]!;
  }
  const admin = await login("admin@demo.lab", adminPassword),
    viewer = await login("viewer@demo.lab", viewerPassword);
  async function call<T = Row>(op: string, payload: Row, expected = 200, user = admin) {
    const res = await post("commands/" + op, payload, user),
      out = (await res.json()) as { result: T; error?: unknown };
    expect(res.status, op + " " + JSON.stringify(out.error)).toBe(expected);
    return out.result;
  }
  const create = async (slug: string) =>
    (await call("org.create_project", { slug, name: slug, request_key: randomUUID() })).project_id;
  const project_id = await create("travel_alpha"),
    other = await create("travel_beta");
  const write = (op: string, params: Row, status = 200, user = admin) =>
    call(op, { request_key: randomUUID(), project_id, ...params }, status, user);
  const history = (params: Row = {}, status = 200, user = admin) =>
    call<Snapshot>("history.inspect", { project_id, ...params }, status, user);
  const close = async () => {
    await h.shutdown();
    rmSync(root, { force: true, recursive: true });
  };
  async function replay(until: string, path: string, body?: Row, clock = "effective", status = 200, user = admin) {
    const res = await h.app.request("/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        Cookie: user,
        "X-Airalogy-As-Of": until,
        "X-Airalogy-Clock": clock,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify({ project_id, ...body }) } : {}),
    });
    const data = (await res.json()) as Row;
    expect(res.status, path + " " + JSON.stringify(data.error)).toBe(status);
    return (data.result ?? data) as Row;
  }
  return {
    replay,
    app: h.app,
    runtime: h.runtime,
    post,
    admin,
    host: h.runtime.host,
    db: h.runtime.db,
    write,
    call,
    history,
    project_id,
    other,
    viewer,
    close,
  };
}
