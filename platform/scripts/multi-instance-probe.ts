/** Bun HTTP probes for the disposable stack in smoke-multi-instance.sh. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { sources } from "../apps/server/tests/observationFixture.js";

const [phase, state, a, b, proxy] = process.argv.slice(2);
assert(state && a && b && proxy && a !== b);
type Session = { cookie: string; project_id: string; job_id: string; artifact: string; content: string };
let cookie = "";
async function request(base: string, path: string, data?: object, additional?: Record<string, string>) {
  const headers = new Headers(additional);
  if (cookie) headers.set("cookie", cookie);
  const form = data instanceof FormData;
  if (data && !form) headers.set("content-type", "application/json");
  try {
    return await fetch(base + path, {
      headers, method: data ? "POST" : "GET",
      body: form ? data : JSON.stringify(data), signal: AbortSignal.timeout(15000),
    });
  } catch (cause) {
    throw Error(phase + " request failed at " + path.split("/").slice(0, 3).join("/"), { cause });
  }
}
async function api(base: string, path: string, data?: object) {
  const r = await request(base, "/api/" + path, data);
  if (!r.ok) {
    const json = await r.json() as { error?: { code?: string; message?: string } };
    throw Error(path + " failed with HTTP " + r.status + " " + json.error?.code + " " + json.error?.message);
  }
  return await r.json() as Record<string, unknown>;
}
const command = (base: string, name: string, args: object) =>
  api(base, "commands/" + name, name.endsWith(".get") ? args : { request_key: randomUUID(), ...args });

async function subscribe(base: string, project: string, previous?: string) {
  const r = await request(base, "/api/events?project_id=" + project, undefined,
    previous ? { "Last-Event-ID": previous } : {});
  assert(r.ok && r.body);
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  async function next(type: string) {
    while (!pending.includes("\n\n")) {
      const { value, done } = await reader.read();
      assert(!done, "Stream closed before " + type);
      pending += decoder.decode(value, { stream: true });
    }
    const end = pending.indexOf("\n\n");
    const frame = pending.slice(0, end);
    pending = pending.slice(end + 2);
    assert(frame.includes("event: " + type + "\n"), "Expected " + type);
    const id = /^id: (we_\d+)$/m.exec(frame)?.[1];
    assert(id);
    return id;
  }
  const connected = await next("connected");
  if (previous) assert.equal(connected, previous);
  return { next, close: () => reader.cancel() };
}

if (phase === "seed") {
  const signup = await request(a, "/api/auth/register", {
    email: randomUUID() + "@example.invalid", password: randomUUID(), display_name: "Tester", lab_name: "Replica test",
  });
  assert.equal(signup.status, 201);
  cookie = signup.headers.get("set-cookie")!.split(";")[0]!;
  const project = await command(b, "org.create_project", { slug: "shared", name: "Shared" });
  const project_id = String((project.result as { project_id: string }).project_id);
  const protocol_id = "test.observations";
  const ids = { project_id, protocol_id };
  const stream = await subscribe(b, project_id);
  const files = sources(protocol_id);
  await command(a, "protocols.publish", { project_id, files });
  const last = await stream.next("protocol.published");
  await stream.close();
  const protocol = await command(b, "protocols.get", ids);
  assert.deepEqual((protocol.result as { files: object }).files, files);
  const args = { ...ids, request_key: randomUUID(), format: "jsonl",
    payload: JSON.stringify({ data: { title: "One" } }), lifecycle_state: "committed" };
  const replies = await Promise.all([a, b].map(url => command(url, "records.import_batch", args)));
  assert.equal(new Set(replies.map(r => r.operation_id)).size, 1);
  assert.equal(replies.filter(r => r.idempotent_replay === true).length, 1);
  const resumed = await subscribe(a, project_id, last);
  await resumed.next("record.mutated");
  const preview = await command(a, "records.create_snapshot", { ...ids, dry_run: true });
  await resumed.next("approval.refreshed");
  const approval = await api(b, "approvals/" + preview.operation_id + "/approve-and-execute", {});
  assert.equal(approval.status, "executed");
  await resumed.next("approval.decided");
  await resumed.close();
  console.log("PASS shared login, protocol files, concurrent idempotency, SSE replay, cross-replica approval");

  const upload = new FormData();
  const content = randomUUID();
  upload.set("project_id", project_id);
  upload.set("file", new Blob([content], { type: "text/plain" }), "probe.txt");
  const artifact = "/api/artifacts/" + (await api(a, "artifacts", upload)).artifact_id + "/content";
  assert.equal(await (await request(b, artifact)).text(), content);
  const plugin_id = "acme.example";
  const token = await api(a, "sandbox/token", { project_id, plugin_id, route_id: "acme_ph_calibrations" });
  const page = String(token.iframe_url);
  assert.equal((await request(b, page)).status, 200);
  const viaProxy = await subscribe(proxy, project_id);
  await api(a, "plugins/" + plugin_id + "/disable?cascade=true", {});
  await viaProxy.next("workspace.mutated");
  await viaProxy.close();
  assert.equal((await request(b, page)).status, 403);
  await api(b, "plugins/" + plugin_id + "/enable", {});
  assert.equal((await request(a, page)).status, 200);
  console.log("PASS shared attachments, sandbox signatures, plugin disable/enable and proxied SSE");

  const email = randomUUID() + "@example.invalid";
  for (let i = 0; i < 9; i++) {
    const r = await request(i % 2 ? b : a, "/api/auth/login", { email, password: randomUUID() });
    assert.equal(r.status, i < 8 ? 401 : 429);
  }
  console.log("PASS login limits shared across alternating replicas");

  const jobProtocol = "test.delay";
  await command(b, "protocols.publish", { project_id, files: {
    "protocol.aimd": "# Echo\n{{var|text}}\n{{var|reply}}",
    "protocol.toml": `[protocol]
id = "test.delay"
version = "1.0.0"
title = "Long running echo"
[vars.text]
type = "airalogy.core/string"
[vars.reply]
type = "airalogy.core/string"
[[assigners]]
id = "echo"
scope = "record"
trigger_mode = "manual"
runtime = "remote-job"
queue = "demo"
job_type = "airalogy.core/echo-delay"
params = { steps = 120, step_delay_seconds = 0.5 }
timeout_ms = 90000
inputs = ["text"]
outputs = ["reply"]`,
  } });
  const job = { request_key: randomUUID(), project_id, protocol_id: jobProtocol,
    assigner_id: "echo", data: { text: "once" }, derived: {} };
  const { job_id } = (await command(a, "jobs.submit", job)).result as { job_id: string };
  const replay = await command(b, "jobs.submit", job);
  assert.equal(replay.idempotent_replay, true);
  assert.equal((replay.result as { job_id: string }).job_id, job_id);
  const saved = { cookie, project_id, job_id, artifact, content } satisfies Session;
  const running = await command(b, "jobs.get", { project_id, job_id: saved.job_id });
  assert.equal((running.result as { status: string }).status, "running");
  writeFileSync(state, JSON.stringify(saved), { flag: "wx", mode: 0o600 });
  console.log("PASS one job owner and one job ID across both servers");
} else {
  assert.equal(phase, "failover");
  const saved = JSON.parse(readFileSync(state, "utf8")) as Session;
  cookie = saved.cookie;
  assert.equal(await (await request(proxy, saved.artifact)).text(), saved.content);
  console.log("PASS existing session and attachment via surviving replica");
  for (let i = 0; ; i++) {
    const job = await command(proxy, "jobs.get", { project_id: saved.project_id, job_id: saved.job_id });
    const result = job.result as Record<string, unknown>;
    if (result.status === "failed") {
      assert.equal(result.error_code, "job_interrupted");
      assert.equal(result.outputs, null);
      break;
    }
    assert(i < 35 && result.status === "running", "Expected interrupted job after owner loss");
    await delay(1000);
  }
  console.log("PASS surviving instance served existing session and file, expired job fenced without replay");
}
