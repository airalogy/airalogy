import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { chromium } from "playwright-core";
import { expect, it } from "vitest";
import { createApp, detectLocalBrowserBinary } from "../src/index.js";

const executablePath = detectLocalBrowserBinary();

// Exercise the actual shipped modules. Vue unit tests and an HTTP 200 both
// missed a circular chunk that threw before the account gate could mount.
it.skipIf(!executablePath && !process.env.CI)("boots the production login and signed-in workspace in Chrome", async () => {
  if (!executablePath) throw new Error("Set AIRALOGY_BROWSER_BIN to Chrome or Chromium.");
  const storageDir = mkdtempSync(join(tmpdir(), "airalogy-web-"));
  const handle = createApp({
    databaseUrl: ":memory:", storageDir, authRequired: true,
    webDistDir: fileURLToPath(new URL("../../../packages/web-shell/dist/", import.meta.url)),
  });
  const browser = await chromium.launch({ executablePath });
  const server = serve({ fetch: handle.app.fetch, hostname: "127.0.0.1", port: 0 });
  try {
    await handle.startup();
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local HTTP port.");
    const url = `http://127.0.0.1:${address.port}`;
    for (const [width, height] of [[1440, 900], [1024, 820], [390, 844]]) {
      const page = await browser.newPage({ viewport: { width, height } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
      page.setDefaultTimeout(8000);
      expect((await page.goto(url))?.status()).toBe(200);
      expect(errors).toEqual([]);
      await page.locator("#account-password").waitFor();
      const cold = await page.evaluate(() => {
        const scripts = (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
          .filter(entry => new URL(entry.name).pathname.endsWith(".js"));
        return {
          files: scripts.map(entry => new URL(entry.name).pathname.split("/").at(-1)),
          bytes: scripts.reduce((total, entry) => total + entry.decodedBodySize, 0),
          readyMs: Math.round(performance.now()),
        };
      });
      console.log("Cold login", width, JSON.stringify(cold));
      expect(cold.bytes).toBeGreaterThan(0);
      expect(cold.bytes).toBeLessThan(512 * 1024);
      expect(cold.files.join(" ")).not.toMatch(/page-author|page-agent-copilot|vendor-(kernel|ag-grid|rive)|App-/);
      const registration = await page.request.post(url + "/api/auth/register", {
        data: { email: randomUUID() + "@example.invalid", password: randomUUID(), display_name: "Test", lab_name: "Test Lab" },
      });
      expect(registration.ok()).toBe(true);
      const project = await page.request.post(url + "/api/commands/org.create_project", {
        data: { request_key: randomUUID(), name: "Browser test", slug: "browser_test" },
      });
      expect(project.ok()).toBe(true);
      const { result: { project_id } } = await project.json();
      await page.reload();
      await page.locator(".primary-stage-col main.page-container").waitFor();
      await page.goto(url + "/#overview?project=" + project_id);
      await page.locator(".overview-briefing").waitFor();
      if (width === 1440) {
        await page.locator(".topbar-more-trigger").click();
        await page.getByTestId("toggle-agent-lens-btn").click();
        await page.getByTestId("agent-lens-popover").waitFor();
        await page.getByTestId("agent-lens-popover").locator("button.icon-btn").first().click();
        await page.locator(".topbar-right .topbar-action[aria-expanded]:not([aria-haspopup])").first().click();
        await page.getByTestId("world-bar").getByTestId("close-time").click();
        await page.getByTestId("world-bar").waitFor({ state: "detached" });
      }
      await page.goto(url + "/#protocols?project=" + project_id + "&mode=author");
      await page.getByTestId("protocol-author-panel").waitFor();
      expect(errors).toEqual([]);
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
    await handle.shutdown();
    rmSync(storageDir, { recursive: true, force: true });
  }
}, 45000);
