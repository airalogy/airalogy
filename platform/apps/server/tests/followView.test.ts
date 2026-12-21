import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../src/index.js";
import { adminPassword, seedLab, viewerPassword } from "./labFixture.js";

const root = mkdtempSync(join(tmpdir(), "airalogy-follow-"));
const handle = createApp({
  databaseUrl: "sqlite:///" + join(root, "test.db"), storageDir: root, authRequired: true,
}, { autoDiscoverPlugins: true });
const email = "admin@demo.lab";
const tab = randomUUID();
let admin: string, viewer: string, project: string, other: string;

function post(path: string, cookie: string, body: object, token?: string) {
  return handle.app.request("/api/" + path, {
    method: "POST", headers: { "Content-Type": "application/json", ...(token ? {Authorization: "Bearer " + token} : {Cookie: cookie}) },
    body: JSON.stringify(body),
  });
}
async function json(response: Promise<Response>) {
  const res = await response;
  expect(res.ok, res.statusText).toBe(true);
  return await res.json() as Record<string, any>;
}
async function login(email: string, password: string) {
  return (await post("auth/login", "", {email, password})).headers.get("set-cookie")!.split(";")[0]!;
}
async function createKey() {
  return json(post("tokens", admin, {
    name: "Codex", organization_access: "read", project_scope: { mode: "selected", project_ids: [project] },
    domain_grants: { org: "read", protocols: "read" }, direct_risk_ceiling: "none", expires_in_days: 1,
  }));
}
async function mcp(key: string, name: string, args: object) {
  const res = await json(post("mcp?mode=on-demand", "", {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { project_id: project, ...args } },
  }, key));
  return res.result.structuredContent;
}
const follow = (key: string, args: object = {}) => mcp(key, "ui__follow_view", { action: "status", ...args });
const browser = (args: object = {}, user = admin) => json(post("visual/follow", user, {
  tab, project_id: project, action: "sync", view_id: "project_protocols", ...args,
}));
const point = { kind: "highlight", target_ref: "field:vol", message: "Check this measurement" };

beforeAll(async () => {
  await handle.startup();
  await seedLab(handle, true);
  admin = await login(email, adminPassword);
  viewer = await login("viewer@demo.lab", viewerPassword);
  for (const slug of ["first", "second"]) {
    const res = await json(post("commands/org.create_project", admin, { request_key: randomUUID(), name: slug, slug }));
    if (slug === "first") project = res.result.project_id;
    else other = res.result.project_id;
  }
});
afterAll(async () => {
  await handle.shutdown();
  rmSync(root, { recursive: true, force: true });
});

it("pairs only the key owner's chosen session, tab and project, and reports actual display separately", async () => {
  const { bearer_token: key } = await createKey();
  expect((await follow(key, { action: "connect", project_id: other })).error).toBeDefined();
  expect((await follow(key, { action: "connect" })).result).toEqual({ state: "pending", revision: 1 });
  expect((await mcp(key, "ui__send_cue", point)).error.code).toBe("insufficient_scope");
  expect((await post("visual/follow", "", { tab, project_id: project }, key)).status).toBe(403);
  const { id, name } = await browser();
  expect(name).toBe("Codex");
  const accept = { id, action: "accept" };
  expect((await browser(accept, viewer)).state).toBe("disconnected");
  expect((await browser({ ...accept, project_id: other })).state).toBe("disconnected");
  expect((await browser(accept)).state).toBe("following");
  expect((await browser({ ...accept, tab: randomUUID() })).state).toBe("disconnected");
  expect((await browser(accept, await login(email, adminPassword))).state).toBe("disconnected");
  const waiting = follow(key, { since: 2, wait_ms: 1200 });
  await browser({ id, action: "focus", target_ref: point.target_ref, protocol_id: "sample", protocol_version: "2.0.0",
    value: "secret data", selection: "private notes", label: "Volume" });
  const { result } = await waiting;
  expect(result.focus).toMatchObject({ target_ref: point.target_ref, label: "Volume", protocol_version: "2.0.0" });
  expect(result.focus).not.toHaveProperty("value");
  expect(result.focus).not.toHaveProperty("selection");
  await mcp(key, "protocols__list", {});
  const nav = await browser({ id });
  expect(nav.target).toMatchObject({ view_id: "project_protocols", project_id: project });
  const cue = (await mcp(key, "ui__send_cue", point)).result;
  expect(cue.queued_for_follow).toBe(true);
  expect((await browser({ id, action: "ack", seq: nav.seq, outcome: "shown" })).seq).toBe(cue.sequence);
  expect((await follow(key)).result.shown).toBeNull();
  await browser({ id, action: "ack", seq: cue.sequence, outcome: "shown" });
  expect((await follow(key)).result.shown).toMatchObject({ seq: cue.sequence, outcome: "shown" });
  for (const deep_link of ["#admin", "#records", "#protocols?mode=author", "#overview?project=" + other]) {
    expect((await mcp(key, "ui__send_cue", { ...point, kind: "navigate", deep_link })).error.code).toBe("insufficient_scope");
  }
  await browser({ id, action: "focus", view_id: "project_records", target_ref: "record:r" });
  expect((await follow(key)).result.focus).toBeNull();
  expect((await mcp(key, "ui__send_cue", point)).error.code).toBe("insufficient_scope");
  await browser({ id, action: "focus", target_ref: "field:api_key" });
  expect((await follow(key)).result.focus).toBeNull();
  await mcp(key, "ui__send_cue", point);
  await browser({ id, action: "pause" });
  expect((await follow(key)).result).toMatchObject({ state: "paused" });
  expect((await follow(key)).result).not.toHaveProperty("focus");
  expect((await mcp(key, "ui__send_cue", point)).error.code).toBe("insufficient_scope");
  expect(await browser({ id, action: "resume" })).not.toHaveProperty("target");
  expect((await follow(key)).result.shown).toBeNull();
  await browser({ id, action: "stop" });
  expect((await follow(key)).result.state).toBe("disconnected");
});

it("closes on key revocation, including a pending read", async () => {
  const { bearer_token: key, token_id } = await createKey();
  await follow(key, { action: "connect" });
  const { id } = await browser();
  await browser({ id, action: "accept" });
  await browser({ id, action: "focus", target_ref: "step:s1" });
  const waiting = follow(key, { since: 3, wait_ms: 600 });
  await new Promise(resolve => setTimeout(resolve, 80));
  expect((await post("tokens/" + token_id + "/revoke", admin, {})).ok).toBe(true);
  expect((await waiting).result).toEqual({ state: "disconnected" });
  expect((await browser({ id })).state).toBe("disconnected");
});

it("uses the same focus, cue and acknowledgment contract for a private Co-Pilot run", async () => {
  const orgId = handle.runtime.config.defaultOrgId;
  const run_id = "agrun_follow_test";
  const task = await handle.runtime.loopbackTokens.issue({
    orgId, runId: run_id, projectId: project, actorId: email, permissionMode: "read-only", ttlMs: 30000,
    callerGrant: handle.runtime.buildRoleGrant(orgId, "admin", "usr_admin"), followView: true,
  });
  try {
    expect((await browser()).state).toBe("disconnected");
    await browser({ run_id, action: "focus", target_ref: point.target_ref, targets: ["field:vol", "step:check"] });
    const status = (await follow(task.bearerToken)).result;
    expect(status.focus.target_ref).toBe(point.target_ref);
    expect(status.page.targets).toEqual(["field:vol","step:check"]);
    const { result } = await mcp(task.bearerToken, "ui__send_cue", point);
    // A delayed first heartbeat must not drop a cue that arrived before the UI saw the run.
    await browser({ run_id, action: "resume" });
    const activity = task.getActivities().at(-1)!;
    expect(activity.stage_target?.follow).toEqual({ run_id, seq: result.sequence });
    await browser({ run_id, action: "ack", seq: result.sequence, outcome: "busy" });
    expect((await follow(task.bearerToken)).result.shown.outcome).toBe("busy");
    const nav = (await mcp(task.bearerToken, "ui__send_cue", {
      kind: "navigate", message: "Check this step", deep_link:"#protocols?protocol=demo.meters&step=check",
    })).result;
    expect(task.getActivities().at(-1)!.stage_target).toMatchObject({
      view_id:"project_protocols", protocol_id:"demo.meters", cue:{target_ref:"step:check"}, follow:{run_id, seq:nav.sequence},
    });
  } finally {
    await task.revoke();
  }
  expect((await browser({ run_id })).state).toBe("disconnected");
});

it("offers only scoped structural references and delivers navigation plus an exact element in order", async () => {
  const {bearer_token: key} = await createKey();
  await follow(key, {action:"connect"});
  const {id} = await browser();
  const targets = ["step:a","field:b","field:api_key","record:private","cell:r:name","action:edit","field:b", {value:42}];
  await browser({id, action:"accept",targets});
  expect((await follow(key)).result.page).toEqual({view_id:"project_protocols", targets:["step:a","field:b","action:edit"]});
  await browser({id,view_id:"project_records",targets});
  expect((await follow(key)).result.page).toBeUndefined();
  await browser({id,view_id:"project_overview",targets:[]});
  const navigate = {...point,kind:"navigate",target_ref:null,deep_link:"#protocols?protocol=demo.example&step=a"};
  expect((await mcp(key,"ui__send_cue",navigate)).result.cue.target_ref).toBe("step:a");
  const next = (await mcp(key,"ui__send_cue",point)).result;
  await mcp(key,"protocols__list",{});
  expect((await browser({id})).target).toMatchObject({view_id:"project_protocols", protocol_id:"demo.example", cue:point});
  await browser({id,action:"ack",seq:next.sequence,outcome:"shown",targets});
  expect((await follow(key)).result.shown).toMatchObject({target_ref:"field:vol",outcome:"shown",seq:next.sequence});
  expect((await mcp(key,"ui__send_cue",{...navigate,deep_link:"#protocols?field=api_key"})).error).toBeDefined();
  await browser({id, action:"pause"});
  expect((await follow(key)).result).not.toHaveProperty("page");
  await browser({id,action:"stop"});
});
