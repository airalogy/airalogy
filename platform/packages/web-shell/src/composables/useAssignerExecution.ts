import { onBeforeUnmount, ref } from "vue";
import { invokeCommand } from "../api.js";
import type { RecordEvaluationState } from "./useRecordEvaluation.js";
import type { RecordSubmissionState } from "./useRecordSubmission.js";
import type { EditingRevisionRef, RunSessionState } from "./useRunSession.js";

export interface ActiveRemoteJobState {
  job_id: string;
  assigner_id: string;
  queue: string;
  status: string;
  progress_pct: number;
  status_message: string;
  error_message?: string | null;
}

export function useAssignerExecution(
  session: RunSessionState,
  evaluation: RecordEvaluationState,
  submission: RecordSubmissionState,
  options: {
    editingRevision: () => EditingRevisionRef | null | undefined;
    notify: (level: "info" | "success" | "error", msg: string) => void;
  },
) {
  const {
    runContext,
    formData,
    reportEditMode,
    userOverridden,
    overrideProvenance,
    workerDerived,
    workerProvenance,
    workerArtifacts,
    computedInputSnapshots,
    onSessionReset,
  } = session;

  const runningWorker = ref(false);
  const activeRemoteJob = ref<ActiveRemoteJobState | null>(null);
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let sessionEpoch = 0;

  function stopJobPolling() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  onSessionReset(() => {
    sessionEpoch += 1;
    stopJobPolling();
    runningWorker.value = false;
    activeRemoteJob.value = null;
  });

  onBeforeUnmount(() => {
    sessionEpoch += 1;
    stopJobPolling();
  });

  async function runPythonWorkers() {
    const ctx = runContext.value;
    if (!ctx.projectId || !ctx.protocolId) {
      options.notify("error", "Switch to Run mode in an active project to execute isolated Python workers.");
      return;
    }
    const callEpoch = sessionEpoch;
    runningWorker.value = true;
    try {
      const cleanData = submission.buildCleanData();
      const res = await invokeCommand<{
        derived: Record<string, any>;
        provenance: Record<string, any>;
        artifacts: Array<Record<string, any>>;
        executed_assigners: string[];
      }>("records.evaluate", {
        request_key: `web_eval_${Date.now()}`,
        project_id: ctx.projectId,
        protocol_id: ctx.protocolId,
        protocol_version: ctx.protocolVersion || undefined,
        expected_ir_digest: ctx.irDigest.startsWith("sha256:") ? ctx.irDigest : undefined,
        data: cleanData,
        derived: workerDerived.value,
        provenance: submission.buildMergedProvenance(cleanData),
        include_manual: true,
      });
      if (callEpoch !== sessionEpoch) return;
      if (res.result) {
        workerDerived.value = { ...workerDerived.value, ...res.result.derived };
        workerProvenance.value = { ...workerProvenance.value, ...res.result.provenance };
        workerArtifacts.value = res.result.artifacts ?? [];
        for (const n of evaluation.pythonWorkerNodes.value) {
          if (res.result.executed_assigners?.includes(n.id)) {
            computedInputSnapshots.value[n.id] = evaluation.snapshotInputsForNode(n);
          }
        }
        const ran = res.result.executed_assigners?.join(", ") || "none (missing required inputs)";
        const outCount = Object.keys(res.result.derived ?? {}).length;
        options.notify(
          res.result.executed_assigners?.length ? "success" : "info",
          res.result.executed_assigners?.length
            ? `Isolated uv worker executed [${ran}] — computed ${outCount} outputs (${workerArtifacts.value.length} verified artifacts).`
            : "No worker assigner executed yet — make sure all required inputs & CSV files are uploaded.",
        );
      }
    } catch (err) {
      if (callEpoch === sessionEpoch) {
        options.notify("error", err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (callEpoch === sessionEpoch) {
        runningWorker.value = false;
      }
    }
  }

  async function submitRemoteJob(node: Record<string, any>) {
    const ctx = runContext.value;
    if (!ctx.projectId || !ctx.protocolId) {
      options.notify("error", "Switch to Run mode in an active project to run async remote jobs.");
      return;
    }
    const callEpoch = sessionEpoch;
    stopJobPolling();
    try {
      const cleanData = submission.buildCleanData();
      const res = await invokeCommand<Record<string, any>>("jobs.submit", {
        request_key: `web_job_${Date.now()}`,
        project_id: ctx.projectId,
        protocol_id: ctx.protocolId,
        protocol_version: ctx.protocolVersion || undefined,
        expected_ir_digest: ctx.irDigest.startsWith("sha256:") ? ctx.irDigest : undefined,
        assigner_id: node.id,
        record_id: options.editingRevision()?.record_id ?? null,
        data: cleanData,
        derived: { ...evaluation.liveDerived.value, ...workerDerived.value },
      });
      if (callEpoch !== sessionEpoch) return;
      const job = res.result;
      if (!job) return;
      activeRemoteJob.value = {
        job_id: job.job_id,
        assigner_id: job.assigner_id,
        queue: job.queue,
        status: job.status,
        progress_pct: Number(job.progress_pct ?? 0),
        status_message: String(job.status_message ?? "Queued..."),
      };
      options.notify("info", `Queued async remote job ${job.job_id} (${node.id} on '${job.queue}').`);
      void pollRemoteJob(job.job_id, node, callEpoch);
    } catch (err) {
      if (callEpoch === sessionEpoch) {
        options.notify("error", err instanceof Error ? err.message : String(err));
      }
    }
  }

  async function pollRemoteJob(jobId: string, node: Record<string, any>, callEpoch: number) {
    const ctx = runContext.value;
    if (!ctx.projectId || callEpoch !== sessionEpoch) return;
    try {
      const res = await invokeCommand<Record<string, any>>("jobs.get", {
        project_id: ctx.projectId,
        job_id: jobId,
      });
      if (callEpoch !== sessionEpoch) return;
      const job = res.result;
      if (!job) return;
      activeRemoteJob.value = {
        job_id: job.job_id,
        assigner_id: job.assigner_id,
        queue: job.queue,
        status: job.status,
        progress_pct: Number(job.progress_pct ?? 0),
        status_message: String(job.status_message ?? ""),
        error_message: job.error_message,
      };

      if (job.status === "succeeded") {
        stopJobPolling();
        const outputs = (job.outputs ?? {}) as Record<string, any>;
        for (const [outKey, outVal] of Object.entries(outputs)) {
          if (node.allow_override) {
            // Explicit manual remote-job run resets prior override on that output to the newly generated result
            delete userOverridden[outKey];
            delete overrideProvenance[outKey];
            formData[outKey] = outVal;
            reportEditMode[outKey] = false;
          } else {
            workerDerived.value = { ...workerDerived.value, [outKey]: outVal };
          }
          workerProvenance.value = {
            ...workerProvenance.value,
            [outKey]: {
              source: "assigner",
              assigner_id: node.id,
              execution_id: job.job_id,
              input_digest: job.input_digest,
              stale: false,
            },
          };
        }
        computedInputSnapshots.value[node.id] = evaluation.snapshotInputsForNode(node);
        options.notify(
          "success",
          `Remote job ${job.job_id} (${node.id}) succeeded and populated ${Object.keys(outputs).join(", ")}.`,
        );
        return;
      }
      if (job.status === "failed" || job.status === "cancelled") {
        stopJobPolling();
        options.notify(job.status === "cancelled" ? "info" : "error", job.error_message || `Remote job ${job.status}.`);
        return;
      }
      pollTimer = setTimeout(() => void pollRemoteJob(jobId, node, callEpoch), 350);
    } catch (err) {
      if (callEpoch === sessionEpoch) {
        stopJobPolling();
        options.notify("error", err instanceof Error ? err.message : String(err));
      }
    }
  }

  async function cancelActiveRemoteJob() {
    const ctx = runContext.value;
    if (!activeRemoteJob.value || !ctx.projectId) return;
    try {
      const res = await invokeCommand<Record<string, any>>("jobs.cancel", {
        request_key: `web_cancel_${Date.now()}`,
        project_id: ctx.projectId,
        job_id: activeRemoteJob.value.job_id,
      });
      stopJobPolling();
      if (res.result) {
        activeRemoteJob.value = {
          ...activeRemoteJob.value,
          status: res.result.status,
          status_message: res.result.status_message ?? "Cancelled by user.",
        };
      }
      options.notify("info", `Cancelled remote job ${activeRemoteJob.value.job_id}.`);
    } catch (err) {
      options.notify("error", err instanceof Error ? err.message : String(err));
    }
  }

  function isComputing(): boolean {
    return (
      runningWorker.value ||
      activeRemoteJob.value?.status === "queued" ||
      activeRemoteJob.value?.status === "running"
    );
  }

  return {
    runningWorker,
    activeRemoteJob,
    stopJobPolling,
    runPythonWorkers,
    submitRemoteJob,
    cancelActiveRemoteJob,
    isComputing,
  };
}

export type AssignerExecutionState = ReturnType<typeof useAssignerExecution>;
