import { seedLab, adminPassword, viewerPassword } from "./labFixture.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAiGatewayRuntime } from "@airalogy/plugin-sdk";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/index.js";

it("keeps activation, model selection and credentials local to each lab across a restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "airalogy-lab-plugins-"));
  const start = () => createApp({
    databaseUrl: `sqlite:///${join(root, "labs.db")}`, storageDir: root, authRequired: true,
  }, { autoDiscoverPlugins: true });
  let handle = start();
  const request = (cookie: string, path: string, body?: object) =>
    handle.app.request("/api/" + path, {
      method: body ? "POST" : "GET", headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
  const login = async (email = "admin@demo.lab", password = adminPassword) => {
    const res = await request("", "auth/login", { email, password });
    return res.headers.get("set-cookie")!.split(";")[0]!;
  };
  const command = async (cookie: string, op: string, body = {}) => {
    const res = await request(cookie, "commands/deepseek_api." + op, body);
    const json = await res.json() as { result: Record<string, unknown> };
    expect(res.status, JSON.stringify(json)).toBe(200);
    return json.result;
  };
  const enabled = async (cookie: string) => {
    const res = await request(cookie, "ui/bootstrap");
    const { plugins } = await res.json() as { plugins: { id: string; enabled: boolean }[] };
    return plugins.find((p) => p.id === "airalogy.deepseek-api")!.enabled;
  };
  const toggle = (cookie: string, action: string) => request(cookie, "plugins/airalogy.deepseek-api/" + action, {});
  try {
    vi.stubEnv("DEEPSEEK_API_KEY", "sk-host-default-test-only");
    vi.stubEnv("AIRALOGY_LLM_API_KEY", "sk-direct-default-test-only");
    vi.stubEnv("AIRALOGY_LLM_BASE_URL", "https://example.invalid");
    await handle.startup();
    await seedLab(handle, true);
    const a = await login();
    const b = await login();
    expect((await request(b, "orgs", { name: "Lab B" })).status).toBe(201);
    const { organization } = await (await request(b, "ui/bootstrap")).json() as { organization: { id: string } };
    const gateway = async () => resolveAiGatewayRuntime({
      extensions: handle.runtime.forOrg(organization.id).host.extensionRegistryView(),
      secrets: await handle.runtime.secrets.resolveOrgSecrets({ orgId: organization.id }),
    });
    expect((await gateway()).candidates.some((c) => c.ready)).toBe(false);
    expect(await command(a, "status")).toMatchObject({ env_key_detected: true });
    expect(await command(b, "status")).toMatchObject({ ready: false, keys: [], env_key_detected: false });
    expect((await toggle(await login("viewer@demo.lab", viewerPassword), "disable")).status).toBe(403);
    const configure = (cookie: string, label: string, default_model: string) =>
      command(cookie, "configure", { request_key: "rk_test_" + label, label, default_model,
        api_key: "sk-test-key-" + label + "-fixture", verify: false });
    await Promise.all([configure(a, "alpha", "deepseek-v4-pro"), configure(b, "beta", "deepseek-flash")]);
    expect(await command(a, "status")).toMatchObject({ default_model: "deepseek-v4-pro", keys: [{ label: "alpha" }] });
    expect(await gateway()).toMatchObject({ ready: true, model: "deepseek-flash", apiKey: "sk-test-key-beta-fixture" });
    expect((await toggle(b, "disable")).status).toBe(200);
    expect((await gateway()).candidates.some((c) => c.backendId === "deepseek")).toBe(false);
    expect((await gateway()).ready).toBe(false);
    expect(await enabled(a)).toBe(true);
    expect(await enabled(b)).toBe(false);
    expect((await request(b, "commands/deepseek_api.status", {})).ok).toBe(false);
    expect((await command(a, "status")).ready).toBe(true);

    await handle.shutdown();
    handle = start();
    await handle.startup();
    expect(await enabled(b)).toBe(false);
    expect(await enabled(a)).toBe(true);
    expect((await toggle(b, "enable")).status).toBe(200);
    expect(await command(b, "status")).toMatchObject({
      ready: true, default_model: "deepseek-flash", keys: [{ label: "beta" }], env_key_detected: false,
    });
    expect((await toggle(a, "disable")).status).toBe(200);
    expect(await gateway()).toMatchObject({ ready: true, model: "deepseek-flash", apiKey: "sk-test-key-beta-fixture" });
    const c = await login();
    expect((await request(c, "orgs", { name: "Lab C" })).status).toBe(201);
    expect(await enabled(c)).toBe(true);
    expect(await command(c, "status")).toMatchObject({ ready: false, keys: [] });
  } finally {
    vi.unstubAllEnvs();
    await handle.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
