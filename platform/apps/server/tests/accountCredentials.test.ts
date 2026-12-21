import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createApp } from "../src/index.js";
import { seedLab, adminPassword, viewerPassword } from "./labFixture.js";

it("keeps personal keys private across sessions and only copies them to a confirmed lab", async () => {
  const root = mkdtempSync(join(tmpdir(), "airalogy-private-keys-"));
  const handle = createApp({
    databaseUrl: `sqlite:///${join(root, "labs.db")}`, storageDir: root, authRequired: true,
  }, { autoDiscoverPlugins: true });
  const request = (cookie: string, path: string, body?: object, method = body ? "POST" : "GET", extra = {}) =>
    handle.app.request("/api/" + path, {
      method, headers: { Cookie: cookie, "Content-Type": "application/json", ...extra },
      body: body && JSON.stringify(body),
    });
  const login = async (email = "admin@demo.lab", password = adminPassword) => {
    const res = await request("", "auth/login", { email, password });
    return res.headers.get("set-cookie")!.split(";")[0]!;
  };
  const plugin_id = "airalogy.deepseek-api";
  const api_key = "sk-test-service-private-1234";
  const list = "auth/credentials";
  try {
    await handle.startup();
    await seedLab(handle, true);
    const owner = await login();
    const viewer = await login("viewer@demo.lab", viewerPassword);
    const password = "sk-looks-like-a-provider-key";
    await handle.runtime.auth.createUserByAdmin({
      email: "other@demo.lab", displayName: "Another admin", password, role: "admin",
    });
    const other = await login("other@demo.lab", password);
    expect((await request("", list)).status).toBe(401);
    expect((await request(owner, list, undefined, "GET", { Authorization: "Bearer fixture" })).status).toBe(403);
    expect((await request(owner, list, undefined, "GET", { "X-Airalogy-Pass": "pass" })).status).toBe(403);
    expect((await request(other, list, { plugin_id, api_key: password })).status).toBe(422);
    expect((await request(other, "commands/deepseek_api.configure", {
      request_key: "autofill_guard", api_key: password, verify: false,
    })).status).toBe(422);
    expect((await request(owner, list, { plugin_id, api_key: "ordinary-password" })).status).toBe(422);
    expect((await request(owner, list, { plugin_id: "unknown", api_key })).status).toBe(403);
    const saved = await request(owner, list, { plugin_id, api_key });
    const savedBody = await saved.text();
    expect(saved.status, savedBody).toBe(201);
    expect(savedBody).not.toContain(api_key);
    const { item } = JSON.parse(savedBody);
    const path = list + "/" + item.id;
    expect(item.masked_preview).toBe("••••1234");
    expect((await request(owner, list, { plugin_id, api_key })).status).toBe(409);
    const stored = await handle.runtime.db.queryAll("SELECT * FROM core_account_credentials");
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(api_key);
    expect(await (await request(other, list)).json()).toMatchObject({ items: [] });
    expect((await request(other, path, undefined, "DELETE")).status).toBe(404);
    expect((await request(other, path + "/reveal", { plugin_id, password })).status).toBe(404);
    expect((await request(owner, path + "/reveal", { plugin_id, password: "wrong" })).status).toBe(403);
    const second = await login();
    const get = await request(second, list);
    expect(get.headers.get("cache-control")).toBe("no-store");
    expect(await get.json()).toMatchObject({ items: [item], providers: [{ plugin_id, provider: "DeepSeek" }] });
    const reveal = await request(second, path + "/reveal", { plugin_id, password: adminPassword });
    expect(reveal.headers.get("cache-control")).toBe("no-store");
    expect(await reveal.json()).toEqual({ api_key });
    const org_id = handle.runtime.config.defaultOrgId;
    const copy = { plugin_id, org_id, share_with_lab: true, verify: false, make_primary: true };
    expect((await request(viewer, path + "/connect", copy)).status).toBe(403);
    expect((await request(other, path + "/connect", copy)).status).toBe(404);
    expect((await request(owner, path + "/connect", { ...copy, share_with_lab: false })).status).toBe(409);
    await request(second, "orgs", { name: "Other lab" });
    const { organization } = await (await request(second, "ui/bootstrap")).json() as { organization: { id: string } };
    expect((await request(second, path + "/connect", copy)).status).toBe(409);
    const status = async (cookie: string) => (await request(cookie, "commands/deepseek_api.status", {})).json();
    expect(await status(owner)).toMatchObject({ result: { keys: [] } });
    expect(await status(second)).toMatchObject({ result: { keys: [] } });
    const explicit = { ...copy, org_id: organization.id };
    const connect = await request(second, path + "/connect", explicit);
    expect(await connect.json()).toEqual({ status: "executed" });
    expect((await request(owner, path, undefined, "DELETE")).status).toBe(200);
    expect((await request(second, path + "/connect", explicit)).status).toBe(404);
    expect(await status(owner)).toMatchObject({ result: { keys: [] } });
    const after = await status(second);
    expect(after).toMatchObject({ result: { keys: [{ enabled: true }] } });
    expect(JSON.stringify(after)).not.toContain(api_key);
  } finally {
    await handle.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
