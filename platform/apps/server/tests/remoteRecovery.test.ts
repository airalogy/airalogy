import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/index.js";

it("reconciles an interrupted process once and distinguishes shutdown from cancellation", async () => {
  const storageDir = mkdtempSync(join(tmpdir(), "airalogy-job-"));
  const config = { storageDir, databaseUrl: join(storageDir, "lab.db") };
  const options = { autoDiscoverPlugins: false };
  const server = createApp(config, options);
  const orgId = server.runtime.config.defaultOrgId;
  const job = {
    orgId, projectId: "project_test", createdBy: "submitter", recordId: null, extraContext: {},
    inputs: { text: "hello" }, protocolIr: { protocol: { id: "test.delay", version: "1.0.0" }, fields: { vars: [] } },
    assignerNode: { id: "echo", outputs: ["reply"], runtime: {
      kind: "remote-job", job_type: "airalogy.core/echo-delay", queue: "demo",
      timeout_ms: 1500, params: { steps: 4, step_delay_seconds: 0.25 },
    } },
  };
  try {
    // Exit without running shutdown hooks, just after the first progress event.
    const output = execFileSync("bun", ["-e", `
      import { createApp } from ${JSON.stringify(new URL("../src/index.ts", import.meta.url).href)};
      const server = createApp(${JSON.stringify(config)}, ${JSON.stringify(options)});
      await server.startup();
      const manager = server.runtime.remoteJobs;
      const job = ${JSON.stringify(job)};
      const { job_id } = await manager.submit(job);
      await Bun.sleep(100);
      const row = await manager.getJob(job.orgId, job_id);
      if (row.status !== "running" || row.progress_pct <= 5) process.exit(1);
      console.log(job_id);
      process.exit(0);
    `], { encoding: "utf8", timeout: 10000 });
    const id = output.trim().split("\n").at(-1)!;
    await server.startup();
    const manager = server.runtime.remoteJobs;
    const interrupted = { status: "failed", error_code: "job_interrupted", recovery_owner: job.createdBy };
    await vi.waitFor(async () => {
      expect(await manager.getJob(orgId, id)).toMatchObject(interrupted);
    }, { timeout: 6000 });
    expect(await manager.recoverInterrupted()).toBe(0);
    expect(await manager.listJobs(job)).toHaveLength(1);
    const cancelled = await manager.submit(job);
    await manager.cancelJob(orgId, String(cancelled.job_id));
    const active = await manager.submit(job);
    await manager.shutdown();
    expect(await manager.getJob(orgId, String(active.job_id))).toMatchObject(interrupted);
    expect(await manager.getJob(orgId, String(cancelled.job_id))).toMatchObject({ status: "cancelled" });
  } finally {
    await server.shutdown();
    rmSync(storageDir, { recursive: true, force: true });
  }
}, 20000);
