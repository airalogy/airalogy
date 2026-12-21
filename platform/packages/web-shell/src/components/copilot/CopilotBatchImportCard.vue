<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AlertTriangle, ArrowUpRight, CheckCircle2, FileSpreadsheet, ShieldAlert } from "@lucide/vue";
import { invokeCommand, type BatchPreviewResult } from "../../api.js";
import type { CopilotStageTarget } from "./types.js";

const props = defineProps<{
  projectId: string;
  payload: Record<string, unknown>;
}>();

const emit = defineEmits<{
  (e: "workspaceMutated"): void;
  (e: "stageTarget", target: CopilotStageTarget): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const effectiveProjectId = computed(
  () => String(props.payload.project_id ?? props.projectId ?? "").trim(),
);
const preview = computed<BatchPreviewResult | null>(() => {
  const raw = props.payload.preview;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as BatchPreviewResult) : null;
});
const rawPayload = computed(() =>
  typeof props.payload.raw_payload === "string" ? props.payload.raw_payload : "",
);
const payloadOmitted = computed(() => Boolean(props.payload.payload_omitted) || !rawPayload.value);
const format = computed<"csv" | "jsonl">(() =>
  props.payload.format === "jsonl" || preview.value?.format === "jsonl" ? "jsonl" : "csv",
);

const committing = ref(false);
const commitStatus = ref<"idle" | "imported" | "pending_approval">("idle");
const importedCount = ref(0);
const errorMsg = ref("");

watch(
  () => props.payload,
  () => {
    commitStatus.value = "idle";
    importedCount.value = 0;
    errorMsg.value = "";
  },
);

const visibleRows = computed(() => (preview.value?.rows ?? []).slice(0, 5));
const canCommit = computed(
  () =>
    commitStatus.value === "idle" &&
    !committing.value &&
    !payloadOmitted.value &&
    Boolean(effectiveProjectId.value) &&
    Boolean(preview.value) &&
    !preview.value?.parse_error &&
    (preview.value?.valid_count ?? 0) > 0 &&
    (preview.value?.error_count ?? 0) === 0,
);

const statusTone = computed(() => {
  if (commitStatus.value === "imported") return "is-ok";
  if (commitStatus.value === "pending_approval") return "is-warn";
  if (preview.value?.parse_error || (preview.value?.error_count ?? 0) > 0) return "is-err";
  if ((preview.value?.warning_count ?? 0) > 0) return "is-warn";
  return "is-ok";
});

const statusLabel = computed(() => {
  if (commitStatus.value === "imported") return `Imported ${importedCount.value}`;
  if (commitStatus.value === "pending_approval") return "Queued for approval";
  if (preview.value?.parse_error || (preview.value?.error_count ?? 0) > 0) return "Needs fixes";
  if ((preview.value?.warning_count ?? 0) > 0) return "Ready with warnings";
  return "Validated";
});

function summarizeData(data: Record<string, string | number | boolean | null>): string {
  return Object.entries(data)
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${v === null ? "—" : String(v)}`)
    .join(" · ");
}

async function onCommit() {
  if (!canCommit.value || !preview.value) return;
  committing.value = true;
  errorMsg.value = "";
  try {
    const lifecycleRaw = String(props.payload.lifecycle_state ?? "committed");
    const lifecycleState =
      lifecycleRaw === "draft" || lifecycleRaw === "in_progress" ? lifecycleRaw : "committed";
    const res = await invokeCommand<{ imported_count?: number }>("records.import_batch", {
      request_key: `copilot_batch_${Date.now()}`,
      project_id: effectiveProjectId.value,
      protocol_id: preview.value.protocol_id,
      protocol_version: preview.value.protocol_version,
      format: format.value,
      payload: rawPayload.value,
      lifecycle_state: lifecycleState,
      ...(typeof props.payload.performed_at === "string" && props.payload.performed_at
        ? { performed_at: props.payload.performed_at }
        : {}),
    });
    if (res.status === "pending_approval") {
      commitStatus.value = "pending_approval";
      emit("notify", "info", "Batch import queued in Approval Inbox.");
    } else {
      commitStatus.value = "imported";
      importedCount.value = Number(res.result?.imported_count ?? preview.value.valid_count);
      emit("notify", "success", `Imported ${importedCount.value} verified record(s).`);
    }
    emit("workspaceMutated");
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
    emit("notify", "error", errorMsg.value);
  } finally {
    committing.value = false;
  }
}

function onOpenRecords() {
  if (!preview.value || !effectiveProjectId.value) return;
  const sp = new URLSearchParams({
    project: effectiveProjectId.value,
    protocol: preview.value.protocol_id,
    version: preview.value.protocol_version,
  });
  emit("stageTarget", {
    view_id: "project_records",
    project_id: effectiveProjectId.value,
    protocol_id: preview.value.protocol_id,
    protocol_version: preview.value.protocol_version,
    deep_link: `#records?${sp.toString()}`,
    label: `Records · ${preview.value.protocol_title}`,
  });
}
</script>

<template>
  <section
    v-if="preview"
    class="dsh-action-card"
    :class="statusTone"
    data-testid="copilot-batch-import-card"
  >
    <header class="dsh-action-card-head">
      <div class="dsh-action-card-title-row">
        <FileSpreadsheet :size="14" class="dsh-action-card-icon" />
        <span class="dsh-action-card-kicker">
          Batch Preview · {{ format.toUpperCase() }} · v{{ preview.protocol_version }}
        </span>
        <span class="dsh-action-card-badge" :class="statusTone">
          <CheckCircle2 v-if="statusTone === 'is-ok'" :size="11" />
          <AlertTriangle v-else-if="statusTone === 'is-warn'" :size="11" />
          <ShieldAlert v-else :size="11" />
          {{ statusLabel }}
        </span>
      </div>
      <div class="dsh-action-card-title">{{ preview.protocol_title }}</div>
    </header>

    <div class="dsh-action-metrics">
      <div class="dsh-action-metric">
        <span class="dsh-action-metric-label">Valid</span>
        <span class="dsh-action-metric-val">{{ preview.valid_count }}</span>
      </div>
      <div class="dsh-action-metric">
        <span class="dsh-action-metric-label">Warnings</span>
        <span class="dsh-action-metric-val">{{ preview.warning_count }}</span>
      </div>
      <div class="dsh-action-metric">
        <span class="dsh-action-metric-label">Errors</span>
        <span class="dsh-action-metric-val">{{ preview.error_count }}</span>
      </div>
    </div>

    <p v-if="preview.parse_error" class="dsh-action-error">{{ preview.parse_error }}</p>

    <div v-else-if="visibleRows.length > 0" class="dsh-action-row-list">
      <div
        v-for="row in visibleRows"
        :key="row.row_index"
        class="dsh-action-data-row"
        :class="{ 'is-invalid': !row.valid }"
      >
        <div class="dsh-action-data-row-top">
          <span class="dsh-action-row-idx">#{{ row.row_index }}</span>
          <strong class="dsh-action-row-label">{{ row.label }}</strong>
          <span v-if="row.performed_at" class="dsh-action-row-date">
            {{ row.performed_at.slice(0, 10) }}
          </span>
          <span class="dsh-action-row-state" :class="row.valid ? 'is-ok' : 'is-err'">
            {{ row.valid ? (row.warnings.length > 0 ? "Warn" : "OK") : "Error" }}
          </span>
        </div>
        <div v-if="Object.keys(row.data_preview).length > 0" class="dsh-action-row-meta">
          {{ summarizeData(row.data_preview) }}
        </div>
        <div v-for="(err, ei) in row.errors.slice(0, 2)" :key="`e-${ei}`" class="dsh-action-row-issue is-err">
          {{ err }}
        </div>
        <div v-for="(warn, wi) in row.warnings.slice(0, 2)" :key="`w-${wi}`" class="dsh-action-row-issue is-warn">
          {{ warn }}
        </div>
      </div>
      <div v-if="preview.total_rows > visibleRows.length" class="dsh-action-row-more">
        Showing {{ visibleRows.length }} of {{ preview.total_rows }} rows{{ preview.truncated ? " (first 200 validated)" : "" }}.
      </div>
    </div>

    <p v-if="payloadOmitted && preview.error_count === 0 && preview.valid_count > 0" class="dsh-action-hint">
      Payload exceeded inline card size; upload and import it directly in Records.
    </p>
    <p v-if="errorMsg" class="dsh-action-error">{{ errorMsg }}</p>

    <footer class="dsh-action-card-foot">
      <button type="button" class="dsh-action-btn" @click="onOpenRecords">
        <span>Open in Records</span>
        <ArrowUpRight :size="13" />
      </button>
      <button
        v-if="commitStatus === 'idle'"
        type="button"
        class="dsh-action-btn primary"
        :disabled="!canCommit"
        data-testid="copilot-commit-batch-btn"
        @click="onCommit"
      >
        {{ committing ? "Importing…" : `Commit ${preview.valid_count} Verified Row${preview.valid_count === 1 ? "" : "s"}` }}
      </button>
    </footer>
  </section>
</template>
