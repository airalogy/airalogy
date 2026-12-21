import { invokeCommand } from "../api.js";
import { PROTOCOL_TEMPLATES } from "../templates.js";

/**
 * Lazy-loaded interactive demo workspace seeder.
 * Kept strictly outside `App.vue` so the main shell contains zero hardcoded experiment protocols or CSV rows.
 */
export async function seedLiveDemoWorkspace(): Promise<{ projectId: string; summaryMessage: string }> {
  const projRes = await invokeCommand<{ project_id: string }>("org.create_project", {
    request_key: `ui_seed_proj_${Date.now()}`,
    slug: `pcr_lab_${Date.now().toString(36).slice(-4)}`,
    name: "PCR QC Live Sandbox",
    description: "Live Airalogy 2.0 modular monolith demo workspace",
  });
  const projectId = projRes.result!.project_id;

  const pcrTpl = PROTOCOL_TEMPLATES[0]!;
  await invokeCommand("protocols.publish", {
    request_key: `ui_seed_proto_${Date.now()}`,
    project_id: projectId,
    files: pcrTpl.files,
  });

  const showcaseTpl = PROTOCOL_TEMPLATES.find((t) => t.key === "all_plugin_showcase");
  if (showcaseTpl) {
    await invokeCommand("protocols.publish", {
      request_key: `ui_seed_showcase_${Date.now()}`,
      project_id: projectId,
      files: showcaseTpl.files,
    }).catch(() => undefined);
  }

  await invokeCommand("records.import_batch", {
    request_key: `ui_seed_rec_${Date.now()}`,
    project_id: projectId,
    protocol_id: "demo.pcr-sample-qc",
    format: "csv",
    payload:
      "sample_id,batch_id,conc_ng_ul,a260_a280_ratio,check.blank_calibrated.checked\n" +
      "QC-2026-001,BATCH-04,48.5,1.88,true\n" +
      "QC-2026-002,BATCH-04,12.0,1.72,true\n",
  });

  await invokeCommand("records.create_snapshot", {
    request_key: `ui_seed_snap_${Date.now()}`,
    project_id: projectId,
    protocol_id: "demo.pcr-sample-qc",
  });

  await invokeCommand("records.import_batch", {
    request_key: `ui_seed_review_${Date.now()}`,
    project_id: projectId,
    protocol_id: "demo.pcr-sample-qc",
    format: "csv",
    payload:
      "sample_id,batch_id,conc_ng_ul,a260_a280_ratio,check.blank_calibrated.checked\n" +
      "QC-2026-003,BATCH-04,36.2,1.91,true\n",
    dry_run: true,
  });

  return {
    projectId,
    summaryMessage:
      "Seeded live workspace, compiled Protocol IR, imported 2 records, froze snapshot, and queued 1 approval ticket.",
  };
}
