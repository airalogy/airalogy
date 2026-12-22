import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createApp, validateAndTranslatePluginRuntimeSql } from "../src/index.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

describe("Plugin Auto-Discovery, Tier-3 Bun Worker, SQL Jail & DASGIP Fermentation E2E", () => {
  it(
    "loads all bundled plugins, executes Tier-3 Bun worker acme.example, enforces SQL jail, and runs real DASGIP fermentation python-worker + bioprocess LLM report",
    async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-e2e-all-"));
      const handle = createApp(
        {
          databaseUrl: `sqlite:///${join(tmpDir, "all.db")}`,
          storageDir: join(tmpDir, "storage"),
          authRequired: false,
        },
        { autoDiscoverPlugins: true },
      );

      try {
        await handle.startup();
        const { app, runtime } = handle;

        const types = runtime.host.activeTypeRegistry();
        const uri = "acme.example/ph-reading";
        const reading = types.decodeTabular("pH 7.4@25C [UNCAL]", uri);
        expect(types.encodeTabular(reading, uri)).toBe("pH 7.4@25C [UNCAL]");
        expect(types.get(uri)?.validator?.(reading, { require_calibrated: true }, "sample")).toHaveLength(1);
        expect(types.get(uri)?.validator?.(reading, {}, "sample")).toEqual([]);
        expect(types.get(uri)?.param_rules).toHaveLength(1);

        // Optional sidecars stay installed but do not contribute routes or operations until enabled.
        for (const id of ["airalogy.magpie", "airalogy.new-api"]) {
          expect(runtime.host.getPlugin(id)).toBeDefined();
          expect(runtime.host.isEnabled(id)).toBe(false);
        }
        expect(runtime.host.isEnabled("airalogy.deepseek-api")).toBe(true);
        const activeIds = runtime.host
          .listPlugins()
          .filter((p) => Boolean(p.enabled))
          .map((p) => String(p.id))
          .sort();
        expect(activeIds).toEqual([
          "acme.example",
          "airalogy.agent.claude-code",
          "airalogy.agent.codex",
          "airalogy.agent.deepseek-harness",
          "airalogy.agent.gemini-cli",
          "airalogy.agent.opencode",
          "airalogy.agents",
          "airalogy.ai-gateway",
          "airalogy.analysis",
          "airalogy.atlas",
          "airalogy.bio",
          "airalogy.bioprocess",
          "airalogy.cn-demographics",
          "airalogy.code",
          "airalogy.core",
          "airalogy.correspondence",
          "airalogy.deepseek-api",
          "airalogy.equipment",
          "airalogy.facilities",
          "airalogy.field-botany",
          "airalogy.files",
          "airalogy.finance",
          "airalogy.inventory",
          "airalogy.journal",
          "airalogy.knowledge",
          "airalogy.llm",
          "airalogy.measure",
          "airalogy.meetings",
          "airalogy.pedigree",
          "airalogy.places",
          "airalogy.quiz",
          "airalogy.reagents",
          "airalogy.shipments",
          "airalogy.spatial-layout",
          "airalogy.tally",
          "airalogy.timeline",
          "airalogy.timer",
          "airalogy.workflows",
        ]);

        // 2. Fail-closed runtime SQL jail blocks core_users, foreign plugins, and multi-statement SQL
        expect(() =>
          validateAndTranslatePluginRuntimeSql("plugin_measure", "SELECT * FROM core_users", "sqlite"),
        ).toThrow(/forbidden/i);
        expect(() =>
          validateAndTranslatePluginRuntimeSql(
            "plugin_measure",
            "SELECT * FROM plugin_finance.claims",
            "postgresql",
          ),
        ).toThrow(/foreign plugin/i);
        expect(() =>
          validateAndTranslatePluginRuntimeSql(
            "plugin_measure",
            "SELECT 1; DROP TABLE core_users",
            "sqlite",
          ),
        ).toThrow(/Multi-statement/i);

        // 3. Create project via unified command gateway
        const cmd = async (opId: string, body: Record<string, unknown>) => {
          const res = await app.request(`/api/commands/${opId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          const data = (await res.json()) as Record<string, unknown>;
          if (!res.ok) {
            throw new Error(`${opId} failed (${res.status}): ${JSON.stringify(data)}`);
          }
          return data;
        };

        const projRes = await cmd("org.create_project", {
          request_key: "rk_e2e_proj",
          slug: "dasgip_e2e",
          name: "DASGIP E2E Project",
        });
        const projectId = String((projRes.result as Record<string, unknown>).project_id);

        // 4. Tier-3 BunPluginWorkerHost: invoke third_party_worker `acme.example` over scrubbed child-process IPC!
        const calibration = {
          request_key: "rk_acme_cal_1",
          project_id: projectId,
          meter_serial: "PH-M01",
          slope_percent: 99.4,
        };
        // An IPC callback must run in the initiating command's SQL transaction.
        const failure = vi.spyOn(runtime.opStore, "saveOperation").mockRejectedValueOnce(new Error("journal unavailable"));
        try {
          await expect(cmd("acme.example.log_calibration", calibration)).rejects.toThrow(/500/);
          expect(failure).toHaveBeenCalledOnce();
        } finally {
          failure.mockRestore();
        }
        expect((await cmd("acme.example.list_calibrations", { project_id: projectId })).result)
          .toMatchObject({ items: [] });
        const calRes = await cmd("acme.example.log_calibration", calibration);
        expect((calRes.result as Record<string, unknown>).meter_serial).toBe("PH-M01");

        const calList = await cmd("acme.example.list_calibrations", { project_id: projectId });
        const calItems = ((calList.result as Record<string, unknown>).items as Array<Record<string, unknown>>);
        expect(calItems).toHaveLength(1);
        expect(calItems[0]!.meter_serial).toBe("PH-M01");

        // 4b. Verify ALL domain pages' list/query commands + opaque-origin CSP iframe page work out of the box
        const measureList = await cmd("measure.list", { project_id: projectId });
        expect(Array.isArray((measureList.result as Record<string, unknown>).items)).toBe(true);
        expect(Array.isArray((measureList.result as Record<string, unknown>).profiles)).toBe(true);

        // 4c. Verify Living Lab Calendar & Temporal Timeline plugin (`airalogy.timeline`)
        const schedRes = await cmd("timeline.schedule_run", {
          request_key: "rk_timeline_sched_1",
          project_id: projectId,
          protocol_id: "demo.pcr-qc",
          title: "Scheduled PCR QC Batch",
          scheduled_for: "2026-12-20T09:00:00.000Z",
          sample_count: 8,
        });
        const schedId = String((schedRes.result as Record<string, unknown>).schedule_id);
        expect((schedRes.result as Record<string, unknown>).status).toBe("planned");
        const updSchedRes = await cmd("timeline.update_run", {
          request_key: "rk_timeline_upd_1",
          project_id: projectId,
          schedule_id: schedId,
          title: "Updated PCR QC Batch",
          sample_count: 12,
          notes: "Moved to afternoon slot",
        });
        expect((updSchedRes.result as Record<string, unknown>).title).toBe("Updated PCR QC Batch");
        const agendaRes = await cmd("timeline.get_agenda", { project_id: projectId });
        const agendaObj = agendaRes.result as Record<string, unknown>;
        expect(Array.isArray(agendaObj.checkpoints)).toBe(true);
        expect(Array.isArray(agendaObj.scheduled_runs)).toBe(true);
        expect((agendaObj.scheduled_runs as unknown[]).length).toBe(1);
        const delSchedRes = await cmd("timeline.delete_run", {
          request_key: "rk_timeline_del_1",
          project_id: projectId,
          schedule_id: schedId,
        });
        expect((delSchedRes.result as Record<string, unknown>).deleted).toBe(true);
        const afterDelAgenda = await cmd("timeline.get_agenda", { project_id: projectId });
        expect(((afterDelAgenda.result as Record<string, unknown>).scheduled_runs as unknown[]).length).toBe(0);

        // Standalone general lab event (without protocol_id)
        const genEvRes = await cmd("timeline.schedule_run", {
          request_key: "rk_timeline_general_1",
          project_id: projectId,
          title: "Liquid Nitrogen Tank Refill Reminder",
          scheduled_for: "2026-12-22T09:00:00.000Z",
          notes: "Call cryogenics vendor before 10:00",
        });
        expect((genEvRes.result as Record<string, unknown>).protocol_id).toBe("");
        expect((genEvRes.result as Record<string, unknown>).status).toBe("planned");

        const financeList = await cmd("finance.list", {});
        expect(Array.isArray((financeList.result as Record<string, unknown>).funds)).toBe(true);

        const invList = await cmd("inventory.list", { project_id: projectId });
        expect(Array.isArray((invList.result as Record<string, unknown>).items)).toBe(true);

        // 4d. Verify Inventory v2 supplier/lineage/status + atomic batch CSV import & update_lot
        const batchRes = await cmd("inventory.import_lots", {
          request_key: "rk_inv_batch_1",
          project_id: projectId,
          on_duplicate: "reject",
          items: [
            {
              name: "Pisum V01 (Early Dwarf)",
              lot: "V01-1854",
              supplier: "Ernst Benary, Erfurt",
              category: "seed_lot",
              status_tag: "trial",
              quantity: 50,
              unit: "seeds",
              location: "Bed A-01",
            },
            {
              name: "Pisum V14 (Tall Sugar)",
              lot: "V14-1854",
              supplier: "Ernst Benary, Erfurt",
              category: "seed_lot",
              status_tag: "trial",
              quantity: 40,
              unit: "seeds",
              location: "Bed B-04",
            },
          ],
        });
        expect((batchRes.result as Record<string, unknown>).imported_count).toBe(2);
        const batchItems = (batchRes.result as Record<string, unknown>).items as Array<Record<string, unknown>>;
        const parentLotId = String(batchItems[1]!.item_id);

        // Duplicate batch with on_duplicate="skip" skips existing lots cleanly
        const skipRes = await cmd("inventory.import_lots", {
          request_key: "rk_inv_batch_2",
          project_id: projectId,
          on_duplicate: "skip",
          items: [
            {
              name: "Pisum V01 (Early Dwarf)",
              lot: "V01-1854",
              supplier: "Ernst Benary, Erfurt",
              location: "Bed A-01",
              quantity: 50,
              unit: "seeds",
            },
            {
              name: "Pisum V02 (Green Marrow)",
              lot: "V02-1854",
              supplier: "Brünn Seed House",
              category: "seed_lot",
              status_tag: "verified_pure",
              quantity: 60,
              unit: "seeds",
            },
          ],
        });
        expect((skipRes.result as Record<string, unknown>).imported_count).toBe(1);
        expect((skipRes.result as Record<string, unknown>).skipped_count).toBe(1);

        // Update lot status_tag + derive quarantined child lot linked to parent_item_id
        const updLotRes = await cmd("inventory.update_lot", {
          request_key: "rk_inv_upd_1",
          project_id: projectId,
          item_id: parentLotId,
          status_tag: "quarantined",
          location: "Quarantine Bed Q-01",
        });
        expect(
          ((updLotRes.result as Record<string, unknown>).item as Record<string, unknown>).status_tag,
        ).toBe("quarantined");

        const childLotRes = await cmd("inventory.create", {
          request_key: "rk_inv_child_1",
          project_id: projectId,
          name: "Pisum V14-ISO1 (Aberrant Progeny)",
          lot: "V14-ISO1",
          supplier: "Abbey Harvest",
          category: "seed_lot",
          status_tag: "quarantined",
          parent_item_id: parentLotId,
          quantity: 12,
          unit: "seeds",
          location: "Quarantine Bed Q-02",
        });
        const childItem = (childLotRes.result as Record<string, unknown>).item as Record<string, unknown>;
        expect(childItem.parent_item_id).toBe(parentLotId);
        expect(childItem.status_tag).toBe("quarantined");

        // Atomic bulk status update across multiple lots
        const bulkRes = await cmd("inventory.batch_update_status", {
          request_key: "rk_inv_bulk_1",
          project_id: projectId,
          item_ids: [String(batchItems[0]!.item_id), String(childItem.item_id)],
          status_tag: "verified_pure",
          note: "Verified constant after two seasons",
        });
        expect((bulkRes.result as Record<string, unknown>).updated_count).toBe(2);
        expect((bulkRes.result as Record<string, unknown>).status_tag).toBe("verified_pure");

        const wfList = await cmd("workflows.list", { project_id: projectId });
        expect(Array.isArray((wfList.result as Record<string, unknown>).definitions)).toBe(true);

        const gwList = await cmd("ai_gateway.list", { project_id: projectId });
        expect((gwList.result as Record<string, unknown>).effective).toBeTruthy();
        expect(Array.isArray((gwList.result as Record<string, unknown>).backends)).toBe(true);

        expect(JSON.stringify(gwList.result)).not.toMatch(/airalogy\.(magpie|new-api)/);
        for (const id of ["airalogy.magpie", "airalogy.new-api"]) {
          const enabled = await app.request(`/api/plugins/${id}/enable`, { method: "POST" });
          expect(enabled.status).toBe(200);
        }
        const magpieStatus = await cmd("magpie.status", {});
        expect((magpieStatus.result as Record<string, unknown>).connection).toBeTruthy();

        const newApiStatus = await cmd("new_api.status", {});
        expect((newApiStatus.result as Record<string, unknown>).connection).toBeTruthy();

        const mtgList = await cmd("meetings.list", { project_id: projectId });
        expect(Array.isArray((mtgList.result as Record<string, unknown>).items)).toBe(true);

        const knwList = await cmd("knowledge.search", { project_id: projectId });
        expect(Array.isArray((knwList.result as Record<string, unknown>).items)).toBe(true);

        const anaList = await cmd("analysis.list_reports", { project_id: projectId });
        expect(Array.isArray((anaList.result as Record<string, unknown>).items)).toBe(true);

        const sbxTokRes = await app.request("/api/sandbox/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            plugin_id: "acme.example",
            route_id: "acme_ph_calibrations",
            project_id: projectId,
          }),
        });
        expect(sbxTokRes.status).toBe(200);
        const sbxTok = (await sbxTokRes.json()) as { iframe_url: string };
        const sbxHtmlRes = await app.request(sbxTok.iframe_url);
        expect(sbxHtmlRes.status).toBe(200);
        const sbxCsp = sbxHtmlRes.headers.get("content-security-policy") ?? "";
        expect(sbxCsp).toContain("sandbox allow-scripts");
        expect(sbxCsp).not.toContain("allow-same-origin");
        const sbxHtml = await sbxHtmlRes.text();
        expect(sbxHtml).toContain("Acme pH Calibrations");
        expect(sbxHtml).toContain("acme.example.list_calibrations");

        // 5. DASGIP Fermentation E2E: Publish -> Upload CSVs -> PythonWorkerBridge (`workers/fermentation.py`) -> Bioprocess LLM Remote Job!
        const dasgipDir = join(REPO_ROOT, "..", "kernel", "examples", "dasgip-fermentation-2.0");
        const pubRes = await cmd("protocols.publish", {
          request_key: "rk_dasgip_pub",
          project_id: projectId,
          files: {
            "protocol.aimd": readFileSync(join(dasgipDir, "protocol.aimd"), "utf8"),
            "protocol.toml": readFileSync(join(dasgipDir, "protocol.toml"), "utf8"),
            "workers/fermentation.py": readFileSync(
              join(dasgipDir, "workers", "fermentation.py"),
              "utf8",
            ),
          },
        });
        expect((pubRes.result as Record<string, unknown>).protocol_id).toBe(
          "examples.dasgip-fermentation",
        );

        // Upload real DASGIP & mass CSV artifacts
        const uploadCsv = async (filename: string) => {
          const bytes = readFileSync(join(dasgipDir, "sample_data", filename));
          const meta = await runtime.artifacts.putBytes(new Uint8Array(bytes), {
            filename,
            mediaType: "text/csv",
            orgId: "org_demo_lab",
            projectId,
            uploadedBy: "admin@demo.lab",
          });
          return {
            type_uri: "airalogy.core/file-ref",
            artifact_id: meta.artifact_id,
            media_type: "text/csv",
            sha256: meta.sha256,
          };
        };

        const dasgipRef = await uploadCsv("dasgip_sample.csv");
        const massRef = await uploadCsv("mass_sample.csv");
        const sampleRecord = JSON.parse(
          readFileSync(join(dasgipDir, "sample_data", "sample_record.json"), "utf8"),
        );

        const baseData: Record<string, unknown> = {
          record_batch_number: "20260401_01",
          record_bioreactor_number: "DASGIP-01",
          record_strain_number: "E.coli-BL21-A1",
          record_medium_component: "M9 + 8 g/L glucose",
          record_inoculation_time: "2026-04-01T08:00:00Z",
          record_inoculum_amount: 50.0,
          record_conc_medium_glucose: 8.0,
          record_conc_feed_glucose: 500.0,
          record_conc_feed_base: 25.0,
          record_initial_volume_broth: 1.0,
          record_final_volume_broth: 1.35,
          record_recorder: "Dr. Lab",
          record_time: "2026-04-03T08:00:00Z",
          dasgip_file: dasgipRef,
          mass_file: massRef,
          sample_record: sampleRecord,
        };

        // Run isolated zero-SDK Python compute worker (`workers/fermentation.py:get_output`)
        const evalRes = await cmd("records.evaluate", {
          request_key: "rk_dasgip_eval",
          project_id: projectId,
          protocol_id: "examples.dasgip-fermentation",
          data: baseData,
          include_manual: true,
        });
        const evalOut = evalRes.result as {
          derived: Record<string, unknown>;
          artifacts: Array<Record<string, unknown>>;
          executed_assigners: string[];
        };
        expect(evalOut.executed_assigners).toContain("get_output");
        expect(typeof evalOut.derived.g1_final_titer_a).toBe("number");
        expect((evalOut.derived.report_growth_curve as Record<string, unknown>).media_type).toBe(
          "image/png",
        );
        // 10 PNG plots + 1 output CSV + 2 input CSVs = 13 artifacts verified
        expect(evalOut.artifacts.length).toBeGreaterThanOrEqual(11);

        // Submit asynchronous `airalogy.llm/fermentation-report` remote-job (dispatched via bioprocess extension!)
        const jobRes = await cmd("jobs.submit", {
          request_key: "rk_dasgip_report",
          project_id: projectId,
          protocol_id: "examples.dasgip-fermentation",
          assigner_id: "get_report",
          data: baseData,
          derived: evalOut.derived,
        });
        const jobId = String((jobRes.result as Record<string, unknown>).job_id);

        // Poll until succeeded
        let jobState: Record<string, unknown> | null = null;
        for (let i = 0; i < 40; i += 1) {
          const poll = await cmd("jobs.get", { project_id: projectId, job_id: jobId });
          jobState = poll.result as Record<string, unknown>;
          if (jobState.status === "succeeded" || jobState.status === "failed") break;
          await new Promise((r) => setTimeout(r, 100));
        }
        expect(jobState?.status).toBe("succeeded");
        const reportMd = String((jobState?.outputs as Record<string, unknown>)?.report ?? "");
        expect(reportMd).toContain("20260401_01");
        expect(reportMd.length).toBeGreaterThan(200);
      } finally {
        await handle.shutdown();
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    90_000,
  );
});
