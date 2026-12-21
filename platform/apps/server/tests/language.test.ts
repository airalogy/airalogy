import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LANGUAGE } from "@airalogy/spec/language";
import { createApp } from "../src/index.js";
import { seedLab, adminPassword, viewerPassword } from "./labFixture.js";

describe("Account language", () => {
  it("keeps the project model off until explicitly enabled and rejects changed scientific values", async () => {
    const root = mkdtempSync(join(tmpdir(), "airalogy-translation-"));
    const handle = createApp({ databaseUrl: "sqlite:///" + join(root, "lab.db"), storageDir: root, authRequired: true },
      { autoDiscoverPlugins: true });
    try {
      await handle.startup();
      await seedLab(handle);
      const login = await handle.app.request("/api/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@demo.lab", password: adminPassword }),
      });
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
      const run = async (operation: string, args: object) => {
        const res = await handle.app.request("/api/commands/" + operation, {
          method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(args),
        });
        const data = await res.json() as { result: Record<string, unknown> };
        expect(res.status, JSON.stringify(data)).toBe(200);
        return data.result;
      };
      const project = await run("org.create_project", { request_key: "rk_language_test", slug: "translation", name: "Translation" });
      const projectId = String(project.project_id);
      const translate = () => run("llm.translate_text", { project_id: projectId, text: "JI2822 有 32 株，1 mm", target: "en" });
      const set = (secretKey: string, value: string) => handle.runtime.secrets.setSecret({
        orgId: handle.runtime.config.defaultOrgId, projectId, secretKey, value, updatedBy: "admin@demo.lab",
      });
      await set("LLM_API_KEY", "offline-test");
      await set("LLM_MODEL", "translation-test");
      await set("LLM_BASE_URL", "https://translator.example.invalid/v1");
      const output = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }));
      const model = vi.fn().mockResolvedValueOnce(output("JI2822 has 32 plants, 1 mm"))
        .mockResolvedValueOnce(output("JI2822 has 33 plants, 1 mm"))
        .mockResolvedValueOnce(output("JI2822 has 32 plants, 1 cm"))
        .mockRejectedValueOnce(new Error("offline"));
      vi.stubGlobal("fetch", model);
      expect(await translate()).toEqual({ status: "unavailable" });
      await set("LLM_TRANSLATION_PROJECT_ID", "different");
      expect(await translate()).toEqual({ status: "unavailable" });
      expect(model).not.toHaveBeenCalled();
      await set("LLM_TRANSLATION_PROJECT_ID", projectId);
      expect(await translate()).toEqual({ status: "machine", text: "JI2822 has 32 plants, 1 mm" });
      for (let i = 0; i < 3; i++) expect(await translate()).toEqual({ status: "unavailable" });
      expect(model).toHaveBeenCalledTimes(4);
    } finally {
      vi.unstubAllGlobals();
      await handle.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("follows the same person across sessions and labs without changing names or granting access", async () => {
    const root = mkdtempSync(join(tmpdir(), "airalogy-languages-"));
    const handle = createApp({ databaseUrl: "sqlite:///" + join(root, "lab.db"), storageDir: root, authRequired: true });
    const request = (cookie: string, path: string, body?: object, method = body ? "POST" : "GET", extra = {}) =>
      handle.app.request("/api/" + path, {
        method, headers: { Cookie: cookie, "Content-Type": "application/json", ...extra },
        body: body && JSON.stringify(body),
      });
    const login = async (email: string, password: string) =>
      (await request("", "auth/login", { email, password })).headers.get("set-cookie")!.split(";")[0]!;
    const boot = async (cookie: string) => (await request(cookie, "ui/bootstrap")).json() as Promise<{
      language: unknown; organization: { id: string }; auth: { user: { display_name: string } };
    }>;
    const prefs = { ...DEFAULT_LANGUAGE, ui: "zh-CN", mode: "bilingual", familiar: ["en"] };
    const save = (cookie: string, value: object, extra = {}) => request(cookie, "auth/language", value, "PUT", extra);
    try {
      await handle.startup();
      await seedLab(handle, true);
      const first = await login("admin@demo.lab", adminPassword);
      const second = await login("admin@demo.lab", adminPassword);
      const viewer = await login("viewer@demo.lab", viewerPassword);
      const initial = await boot(first);
      expect(initial.language).toEqual(DEFAULT_LANGUAGE);
      expect((await save("", prefs)).status).toBe(401);
      expect((await save(first, prefs, { "X-Airalogy-Pass": "another" })).status).toBe(403);
      expect((await save(first, prefs, { "X-Airalogy-User": "someone-else" })).status).toBe(409);
      expect((await save(first, prefs)).status).toBe(200);
      for (const bad of [{ ui: "unknown" }, { familiar: ["en", "en"] }, { mode: true }, { user_id: "someone" }, { offerMachineTranslation: 1 }]) {
        expect((await save(first, { ...prefs, ...bad })).status).toBe(422);
      }
      expect((await boot(second)).language).toEqual(prefs);
      expect((await boot(viewer)).language).toEqual(DEFAULT_LANGUAGE);
      expect((await request(first, "orgs", { name: "Second lab" })).status).toBe(201);
      const other = await boot(first);
      expect(other.organization.id).not.toBe(initial.organization.id);
      expect(other.language).toEqual(prefs);
      expect(other.auth.user.display_name).toBe(initial.auth.user.display_name);
      expect((await boot(second)).organization.id).toBe(initial.organization.id);
      expect((await save(viewer, { ...prefs, content: "zh-CN" })).status).toBe(200);
      expect((await boot(first)).language).toEqual(prefs);
    } finally {
      await handle.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
