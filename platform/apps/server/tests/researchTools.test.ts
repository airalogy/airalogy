import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { resolveAiGatewayRuntime } from "@airalogy/plugin-sdk";
import { createApp } from "../src/index.js";
import { adminPassword, seedLab, viewerPassword } from "./labFixture.js";

it("limits paid previews to signed-in researchers in the configured lab and protects inputs", async () => {
  const root = mkdtempSync(join(tmpdir(), "airalogy-preview-"));
  const handle = createApp({
    databaseUrl: "sqlite:///" + join(root, "test.db"), storageDir: root, authRequired: true,
  }, { autoDiscoverPlugins: true });
  const post = async (cookie: string, path: string, body: object) => handle.app.request("/api/" + path, {
    method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const login = async (email: string, password: string) =>
    (await post("", "auth/login", { email, password })).headers.get("set-cookie")!.split(";")[0]!;
  const upstream = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  try {
    vi.stubEnv("AIRALOGY_DEEPSEEK_API_BASE", "https://api.deepseek.com");
    vi.stubEnv("DEEPSEEK_API_KEY", "sk-host-only");
    vi.stubGlobal("fetch", upstream);
    await handle.startup();
    await seedLab(handle, true);
    const password = randomUUID();
    await handle.runtime.auth.createUserByAdmin({ role: "researcher", email: "member@example.org", displayName: "Tester", password });
    const admin = await login("admin@demo.lab", adminPassword);
    const member = await login("member@example.org", password);
    const viewer = await login("viewer@demo.lab", viewerPassword);
    const lab = handle.runtime.config.defaultOrgId;
    const key = "sk-research-synthetic-test";
    const configure = async (args: object) => {
      const res = await post(admin, "commands/deepseek_api.configure", { request_key: randomUUID(), ...args });
      expect(res.status, await res.clone().text()).toBe(200);
    };
    const tools = async () => (await resolveAiGatewayRuntime({
      extensions: handle.runtime.forOrg(lab).host.extensionRegistryView(),
      secrets: await handle.runtime.secrets.resolveOrgSecrets({ orgId: lab }),
    })).candidates.find((c) => c.backendId === "deepseek")?.researchTools;
    const call = (args: object, cookie = member) =>
      post(cookie, "commands/deepseek_api.research", { lab_id: lab, action: "search", text: "question", ...args });
    const result = async (args: object) => {
      const res = await call(args);
      const raw = await res.text();
      expect(raw).not.toContain(key);
      expect(res.status, raw).toBe(200);
      return JSON.parse(raw).result;
    };
    expect((await call({})).status).toBe(403); // no use of host credentials
    await configure({ api_key: key, verify: false, enabled_models: ["deepseek-flash"] });
    expect(await tools()).toMatchObject({ operation: "deepseek_api.research" });
    expect((await call({}, viewer)).status).toBe(403);
    expect((await call({}, "")).status).toBe(401);
    expect((await call({ lab_id: "different-lab" })).status).toBe(403);
    const other = await login("admin@demo.lab", adminPassword);
    expect((await post(other, "orgs", { name: "No connection" })).status).toBe(201);
    const { organization } = await (await handle.app.request("/api/ui/bootstrap", { headers: { Cookie: other } })).json() as { organization: { id: string } };
    expect((await call({ lab_id: organization.id }, other)).status).toBe(403);
    await configure({ research_enabled: false });
    expect(await tools()).toBeNull();
    expect((await call({})).status).toBe(403);
    await configure({ research_enabled: true });
    expect((await call({ action: "web", model: "deepseek-v4-pro" })).status).toBe(400);
    for (const text of ["file:///tmp/example", "https://user:pass@example.org", "http://127.0.0.1:8000"]) {
      expect((await call({ action: "fetch", text })).status).toBe(400);
    }
    expect((await call({ action: "ocr", file_base64: "!!!!", extension: "pdf" })).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();

    const page = { url: "https://example.org/paper", title: "Example", snippet: "Findings" };
    upstream.mockResolvedValueOnce(Response.json({ results: [page, page, { url: "javascript:alert(1)" }] }));
    expect((await result({})).sources).toEqual([page]);
    const last = () => upstream.mock.calls.at(-1)!;
    expect(last()[0]).toBe("https://api.deepseek.com/v1/tools/search");
    expect((last()[1].headers as Headers).get("authorization")).toBe("Bearer " + key);
    upstream.mockResolvedValueOnce(Response.json({ content: "Page text" }));
    expect(await result({ action: "fetch", text: page.url })).toMatchObject({ text: "Page text" });
    expect(last()[0]).toContain("/v1/tools/fetch");

    upstream.mockResolvedValueOnce(Response.json({ content: [
      { type: "thinking", text: "private" },
      { type: "text", text: "Answer", citations: [{ ...page, encrypted_index: "private" }] },
    ] }));
    expect(await result({ action: "web" })).toMatchObject({ text: "Answer", sources: [page] });
    expect(JSON.parse(String(last()[1].body)).tools.map((t: {type: string}) => t.type)).toEqual(["deepseek_web_search", "deepseek_read_url"]);
    const upload = { file_base64: "YWJj", extension: "pdf" };
    upstream.mockResolvedValueOnce(Response.json({ page_count: 2, pages: [
      { index: 1, text: "two", finish_reason: "length" }, { index: 0, text: "one", finish_reason: "stop" },
    ] }));
    expect(await result({ ...upload, action: "ocr" })).toMatchObject({ text: "one\n\ntwo", incomplete: true, pages: 2 });
    expect(last()[0]).toContain("/v1/tools/ocr");
    expect((last()[1].body as FormData).get("purpose")).toBe("text_recognition");

    upstream.mockResolvedValueOnce(Response.json({ id: "file-test" }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "Summary" } }] }))
      .mockResolvedValueOnce(Response.json({ deleted: true }));
    expect(await result({ ...upload, action: "document", include_figures: true })).toMatchObject({ text: "Summary" });
    expect((upstream.mock.calls.at(-3)![1].body as FormData).get("purpose")).toBe("rich_layout_recognition");
    expect(String(upstream.mock.calls.at(-2)![1].body)).toContain("file-test");
    expect(last()[1].method).toBe("DELETE");
    upstream.mockResolvedValueOnce(Response.json({ id: "file-test" }))
      .mockResolvedValueOnce(new Response(key, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ deleted: true }));
    const error = await call({ action: "document", ...upload });
    expect(error.status).toBe(502);
    expect(await error.text()).not.toContain(key);
    expect(last()[1].method).toBe("DELETE");

    upstream.mockResolvedValueOnce(Response.json({ text: "Transcript", duration_ms: 3200 }));
    expect(await result({ action: "asr", ...upload, extension: "wav" })).toMatchObject({ text: "Transcript" });
    expect(last()[0]).toContain("/v1/tools/asr");
    expect((last()[1].body as FormData).has("purpose")).toBe(false);
    const audio = Buffer.from("RIFF....WAVE" + "x".repeat(40));
    upstream.mockResolvedValueOnce(new Response(audio));
    expect(await result({ action: "tts", voice: "male" })).toMatchObject({ audio_base64: audio.toString("base64") });
    expect(last()[0]).toContain("/v1/tools/tts");
    expect(JSON.parse(String(last()[1].body))).toMatchObject({ voice_id: "tide", format: "wav" });
    await configure({ enabled: false });
    expect((await call({})).status).toBe(403);
    expect(upstream.mock.calls.every(([url, init]) => url.startsWith("https://api.deepseek.com/") && init.redirect === "error")).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await handle.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

it("routes a natural-language Co-Pilot task through live skills, bound to this turn and its attachments", async () => {
  const { serve } = await import("@hono/node-server");
  const { writeFileSync } = await import("node:fs");
  const { clearProviderDetectionCache } = await import("../../../../kernel/plugins/agent-runtime/src/server.js");
  const root = mkdtempSync(join(tmpdir(), "airalogy-skills-"));
  const driver = join(root, "dsh");
  // The driver only models the agent's decisions. Auth, attachments, routing,
  // provider requests, the activity stream and the final reply use real code.
  writeFileSync(driver, `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("0.3.0-test"); process.exit(); }
const prompt = args.at(-1);
const patch = fs.readFileSync(args[args.indexOf("--patch")+1], "utf8");
const endpoint = /url: "([^"]+)"/.exec(patch)[1];
async function rpc(method, params) {
  const r = await fetch(endpoint, {
    method:"POST", headers:{"Content-Type":"application/json",Authorization:"Bearer "+process.env.AIRALOGY_MCP_TOKEN},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method,params}),
  });
  return (await r.json()).result;
}
(async () => {
  const name = "deepseek_api__consult";
  const listed = (await rpc("tools/list", {})).tools.some(t => t.name === name);
  const project_id = /project_id="([^"]+)"/.exec(prompt)[1];
  const call = (input) => rpc("tools/call", {name, arguments: {project_id, ...input}});
  if (!listed) {
    const catalog = await rpc("tools/call", {name:"get_container_context",arguments:{format:"json"}});
    if (JSON.stringify(catalog).includes("web_evidence") || prompt.includes("Research public sources")) throw Error("Disabled skill advertised");
    const denied = await call({action:"search",text:"example"});
    console.log(denied.isError ? "Skills unavailable" : "Unexpected access");
    return;
  }
  if (!prompt.includes("Research public sources") || !prompt.includes("Read and use attachments")) throw Error("Missing guidance");
  const artifact_id = JSON.parse(fs.readFileSync("inputs/artifacts/MANIFEST.json", "utf8")).artifacts[0].artifact_id;
  const denied = await call({action:"ocr", artifact_id:"art_unattached"});
  if (!denied.isError) throw Error("Wrong file");
  const ocr = await call({action:"ocr", artifact_id});
  const web = await call({action:"search", text:"public reference"});
  if (ocr.isError || web.isError) throw Error(JSON.stringify([ocr.structuredContent,web.structuredContent]));
  const url = web.structuredContent.result.sources[0].url;
  const body = ocr.structuredContent.result.text + " [Source](" + url + ")";
  const draft = await rpc("tools/call", {name:"call_tool", arguments:{
    name:"workspace__stage_research_draft",
    arguments:{project_id, target_kind:"knowledge", title:"Evidence", body_markdown:body,
      evidence_refs:[{kind:"artifact",id:artifact_id},{kind:"external_ref",id:url}]}
  }});
  if (draft.isError) throw Error(JSON.stringify(draft.structuredContent));
  console.log(body);
})().catch(e => { console.error(e.message); process.exitCode=1; });
`, { mode: 0o755 });
  vi.stubEnv("AIRALOGY_DSH_BIN", driver);
  vi.stubEnv("AIRALOGY_DEEPSEEK_API_BASE", "https://api.deepseek.com");
  clearProviderDetectionCache();
  let handle: ReturnType<typeof createApp>;
  const server = serve({ hostname: "127.0.0.1", port: 0, fetch: req => handle.app.fetch(req) });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("Expected a local port");
  handle = createApp({
    host: "127.0.0.1", port: addr.port, databaseUrl: "sqlite:///" + join(root, "lab.db"),
    storageDir: root, authRequired: true,
  }, { autoDiscoverPlugins: true });
  const upstream = vi.fn(async (url: string) => {
    if (url.endsWith("/tools/ocr")) return Response.json({ page_count: 1, pages: [{ index: 0, text: "Sample 42", finish_reason: "stop" }] });
    if (url.endsWith("/tools/search")) return Response.json({ results: [{ url: "https://example.org/paper", title: "Source" }] });
    throw Error("Unexpected call");
  });
  try {
    vi.stubGlobal("fetch", upstream);
    await handle.startup();
    await seedLab(handle);
    const post = (path: string, body: object, cookie = "") => handle.app.request("/api/" + path, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body),
    });
    const login = await post("auth/login", { email: "admin@demo.lab", password: adminPassword });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    async function command(op: string, args: object) {
      const res = await post("commands/" + op, { request_key: randomUUID(), ...args }, cookie);
      const payload = await res.text();
      expect(res.status, payload).toBe(200);
      return JSON.parse(payload).result;
    }
    const { project_id } = await command("org.create_project", { name: "Skill test", slug: "skill-test" });
    const { artifact_id } = await handle.runtime.artifacts.putBytes(new Uint8Array([1,2,3]), {
      filename: "table.pdf", mediaType: "application/pdf", orgId: handle.runtime.config.defaultOrgId, projectId: project_id, uploadedBy: "admin@demo.lab",
    });
    await command("deepseek_api.configure", { api_key: "sk-synthetic-skill-example", verify: false });
    const catalog = await handle.app.request("/api/container/context", { headers: { Cookie: cookie } });
    const { skills } = await catalog.json() as { skills: { id: string; turn_operation?: string }[] };
    expect(skills.filter(s => s.turn_operation === "deepseek_api.consult").map(s => s.id).sort())
      .toEqual(["attachment_evidence", "web_evidence"]);
    const direct = await post("commands/deepseek_api.consult", { project_id, action: "search", text: "source" }, cookie);
    expect(direct.status).toBe(403);
    const args = { project_id, prompt: "提取这份附件的内容，并查找公开文献，整理成带引用的知识笔记草稿。", artifact_ids: [artifact_id],
      driver_id: "deepseek-harness", wait_for_completion: true, permission_mode: "read-only" };
    const task = await command("agents.send_message", args);
    expect(task.status, task.error_message).toBe("succeeded");
    expect(task.output_markdown).toContain("Sample 42 [Source](https://example.org/paper)");
    expect(task.activities.map((a: { status: string }) => a.status)).toEqual(["error", "executed", "executed", "executed"]);
    const reads = task.activities.slice(0, 3);
    expect(JSON.stringify(reads)).not.toContain("Sample 42");
    expect(reads.every((a: { stage_target: unknown }) => !a.stage_target)).toBe(true);
    expect(reads[1].source_kind).toBe("attachment");
    expect(reads[2].source_kind).toBe("web");
    expect(task.activities[3].action_card).toMatchObject({
      kind: "research_draft", payload: { target_kind: "knowledge", body_markdown: task.output_markdown },
    });
    await command("deepseek_api.configure", { research_enabled: false });
    const disabled = await command("agents.send_message", args);
    expect(disabled.output_markdown, disabled.error_message).toContain("Skills unavailable");
    expect(upstream).toHaveBeenCalledTimes(2);
  } finally {
    server.close();
    await handle.shutdown();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    clearProviderDetectionCache();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
