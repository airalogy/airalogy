<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  FileSearch,
  FolderOpen,
  Play,
  X,
} from "@lucide/vue";
import { invokeCommand } from "../../api.js";
import type { CopilotStageTarget } from "./types.js";

interface ExtractionFinding {
  statement: string;
  confidence: "high" | "medium" | "low" | string;
  evidence_ref?: string;
  evidence_quote?: string;
  region?: string;
  ambiguity_flag?: string;
  field_hint?: string;
}

interface ProposedActionItem {
  action_id: string;
  label: string;
  operation_spec_id: string;
  payload: Record<string, unknown>;
  rationale?: string;
  status?: "pending" | "executed" | "pending_approval" | "dismissed" | string;
  operation_id?: string | null;
  result_id?: string | null;
}

interface LocalActionState {
  status: string;
  busy: boolean;
  operation_id?: string | null;
  error?: string;
}

const props = defineProps<{
  projectId: string;
  payload: Record<string, unknown>;
}>();

const emit = defineEmits<{
  (e: "workspaceMutated"): void;
  (e: "stageTarget", target: CopilotStageTarget): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const extractionObj = computed<Record<string, unknown>>(() => {
  const inner = props.payload.extraction;
  if (inner && typeof inner === "object" && !Array.isArray(inner)) {
    return inner as Record<string, unknown>;
  }
  return props.payload;
});

const effectiveProjectId = computed(() =>
  String(extractionObj.value.project_id ?? props.payload.project_id ?? props.projectId ?? "").trim(),
);
const extractionId = computed(() =>
  String(extractionObj.value.extraction_id ?? props.payload.extraction_id ?? "").trim(),
);
const title = computed(() =>
  String(extractionObj.value.title ?? props.payload.title ?? "Extraction Proposal").trim(),
);
const summary = computed(() =>
  String(extractionObj.value.summary ?? props.payload.summary ?? "").trim(),
);
const sourceRefs = computed<string[]>(() => {
  const raw = extractionObj.value.source_refs ?? props.payload.source_refs;
  return Array.isArray(raw) ? raw.map(String).filter(Boolean) : [];
});
const findings = computed<ExtractionFinding[]>(() => {
  const raw = extractionObj.value.findings ?? props.payload.findings;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === "object"))
    .map((f) => ({
      statement: String(f.statement ?? "").trim(),
      confidence: String(f.confidence ?? "medium"),
      evidence_ref: typeof f.evidence_ref === "string" ? f.evidence_ref.trim() : undefined,
      evidence_quote: typeof f.evidence_quote === "string" ? f.evidence_quote.trim() : undefined,
      region: typeof f.region === "string" ? f.region.trim() : undefined,
      ambiguity_flag: typeof f.ambiguity_flag === "string" ? f.ambiguity_flag.trim() : undefined,
      field_hint: typeof f.field_hint === "string" ? f.field_hint.trim() : undefined,
    }))
    .filter((f) => f.statement.length > 0);
});
const proposedActions = computed<ProposedActionItem[]>(() => {
  const raw = extractionObj.value.proposed_actions ?? props.payload.proposed_actions;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object"))
    .map((a, idx) => ({
      action_id:
        typeof a.action_id === "string" && a.action_id.trim() ? a.action_id.trim() : `act_${idx + 1}`,
      label: String(a.label ?? a.operation_spec_id ?? `Action ${idx + 1}`).trim(),
      operation_spec_id: String(a.operation_spec_id ?? "").trim(),
      payload:
        a.payload && typeof a.payload === "object" && !Array.isArray(a.payload)
          ? (a.payload as Record<string, unknown>)
          : {},
      rationale: typeof a.rationale === "string" ? a.rationale.trim() : undefined,
      status: typeof a.status === "string" ? a.status : "pending",
      operation_id: typeof a.operation_id === "string" ? a.operation_id : null,
      result_id: typeof a.result_id === "string" ? a.result_id : null,
    }))
    .filter((a) => a.operation_spec_id.length > 0);
});

const localStates = ref<Record<string, LocalActionState>>({});
const showAllFindings = ref(false);

watch(
  () => props.payload,
  () => {
    const next: Record<string, LocalActionState> = {};
    for (const act of proposedActions.value) {
      next[act.action_id] = {
        status: act.status || "pending",
        busy: false,
        operation_id: act.operation_id ?? null,
      };
    }
    localStates.value = next;
    showAllFindings.value = false;
  },
  { immediate: true },
);

function stateFor(act: ProposedActionItem): LocalActionState {
  return localStates.value[act.action_id] ?? { status: act.status || "pending", busy: false };
}

const ambiguityCount = computed(() => findings.value.filter((f) => Boolean(f.ambiguity_flag)).length);

const visibleFindings = computed(() =>
  showAllFindings.value ? findings.value : findings.value.slice(0, 6),
);

const overallStatus = computed<"completed" | "partial" | "pending">(() => {
  if (proposedActions.value.length === 0) return "pending";
  const states = proposedActions.value.map((a) => stateFor(a).status);
  const doneCount = states.filter((s) => s === "executed" || s === "dismissed").length;
  const touchedCount = states.filter((s) => s !== "pending").length;
  if (doneCount === proposedActions.value.length) return "completed";
  if (touchedCount > 0) return "partial";
  return "pending";
});

function shortRefLabel(refId: string): string {
  if (refId.length <= 16) return refId;
  const idx = refId.indexOf("_");
  if (idx > 0 && idx < 8) {
    return `${refId.slice(0, idx + 1)}…${refId.slice(-6)}`;
  }
  return `${refId.slice(0, 10)}…`;
}

function openEvidenceRef(refId: string) {
  if (/^(?:art|msg|thd|knw|note|ext)_/.test(refId)) {
    emit("stageTarget", {
      view_id: "current",
      project_id: effectiveProjectId.value,
      evidence_ref: refId,
      deep_link: `#files?project=${encodeURIComponent(effectiveProjectId.value)}`,
      label: shortRefLabel(refId),
    });
    return;
  }
  emit("stageTarget", {
    view_id: refId.startsWith("rec_") || refId.startsWith("snp_") ? "project_records" : "project_files",
    project_id: effectiveProjectId.value,
    record_id: refId.startsWith("rec_") ? refId : null,
    deep_link: `#records?project=${encodeURIComponent(effectiveProjectId.value)}`,
    label: shortRefLabel(refId),
  });
}

function openInFiles() {
  emit("stageTarget", {
    view_id: "project_files",
    project_id: effectiveProjectId.value,
    deep_link: `#files?project=${encodeURIComponent(effectiveProjectId.value)}`,
    label: "Files & Evidence",
  });
}

function confidenceClass(conf: string): string {
  if (conf === "high") return "is-ok";
  if (conf === "low") return "is-err";
  return "is-warn";
}

async function runAction(act: ProposedActionItem) {
  const cur = stateFor(act);
  if (!effectiveProjectId.value || cur.busy || cur.status === "executed" || cur.status === "dismissed") {
    return;
  }
  localStates.value = {
    ...localStates.value,
    [act.action_id]: { ...cur, busy: true, error: "" },
  };
  try {
    const cleanPayload = { ...act.payload };
    delete cleanPayload.project_id;
    delete cleanPayload.request_key;
    const reqKey = `ext_${extractionId.value || "draft"}_${act.action_id}_${Date.now()}`;
    const res = await invokeCommand<Record<string, unknown>>(act.operation_spec_id, {
      request_key: reqKey,
      project_id: effectiveProjectId.value,
      ...cleanPayload,
    });
    const outcome: "executed" | "pending_approval" =
      res.status === "pending_approval" ? "pending_approval" : "executed";
    const resultId =
      typeof res.result?.record_id === "string"
        ? res.result.record_id
        : typeof res.result?.note_id === "string"
          ? res.result.note_id
          : typeof res.result?.message_id === "string"
            ? res.result.message_id
            : typeof res.result?.id === "string"
              ? res.result.id
              : null;

    if (extractionId.value) {
      await invokeCommand("files.record_action_outcome", {
        request_key: `ext_out_${extractionId.value}_${act.action_id}_${Date.now()}`,
        project_id: effectiveProjectId.value,
        extraction_id: extractionId.value,
        action_id: act.action_id,
        outcome,
        operation_id: res.operation_id ?? null,
        result_id: resultId,
      }).catch(() => {});
    }

    localStates.value = {
      ...localStates.value,
      [act.action_id]: {
        status: outcome,
        busy: false,
        operation_id: res.operation_id ?? null,
      },
    };
    emit(
      "notify",
      outcome === "executed" ? "success" : "info",
      outcome === "executed"
        ? `Executed "${act.label}".`
        : `"${act.label}" queued in Approval Inbox.`,
    );
    emit("workspaceMutated");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    localStates.value = {
      ...localStates.value,
      [act.action_id]: { ...cur, busy: false, error: msg },
    };
    emit("notify", "error", msg);
  }
}

async function dismissAction(act: ProposedActionItem) {
  const cur = stateFor(act);
  if (!effectiveProjectId.value || cur.busy || cur.status === "executed" || cur.status === "dismissed") {
    return;
  }
  localStates.value = {
    ...localStates.value,
    [act.action_id]: { ...cur, busy: true, error: "" },
  };
  try {
    if (extractionId.value) {
      await invokeCommand("files.record_action_outcome", {
        request_key: `ext_dis_${extractionId.value}_${act.action_id}_${Date.now()}`,
        project_id: effectiveProjectId.value,
        extraction_id: extractionId.value,
        action_id: act.action_id,
        outcome: "dismissed",
      });
    }
    localStates.value = {
      ...localStates.value,
      [act.action_id]: { status: "dismissed", busy: false },
    };
    emit("workspaceMutated");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    localStates.value = {
      ...localStates.value,
      [act.action_id]: { ...cur, busy: false, error: msg },
    };
    emit("notify", "error", msg);
  }
}
</script>

<template>
  <section
    class="dsh-action-card"
    :class="overallStatus === 'completed' ? 'is-ok' : ambiguityCount > 0 ? 'is-warn' : ''"
    data-testid="copilot-extraction-card"
  >
    <header class="dsh-action-card-head">
      <div class="dsh-action-card-title-row">
        <FileSearch :size="14" class="dsh-action-card-icon" />
        <span class="dsh-action-card-kicker">Extraction Proposal</span>
        <span v-if="overallStatus === 'completed'" class="dsh-action-card-badge is-ok">
          <CheckCircle2 :size="11" /> Completed
        </span>
        <span v-else-if="overallStatus === 'partial'" class="dsh-action-card-badge is-warn">
          In progress
        </span>
        <span v-else-if="ambiguityCount > 0" class="dsh-action-card-badge is-warn">
          <AlertTriangle :size="11" /> {{ ambiguityCount }} ambiguous
        </span>
        <span v-else class="dsh-action-card-badge">
          {{ findings.length }} finding{{ findings.length === 1 ? "" : "s" }}
        </span>
      </div>
      <div class="dsh-action-card-title">{{ title }}</div>
    </header>

    <div v-if="summary" class="dsh-action-draft-body">
      <p>{{ summary }}</p>
    </div>

    <div v-if="sourceRefs.length > 0" class="dsh-action-refs">
      <span class="dsh-action-refs-label">Sources</span>
      <button
        v-for="refId in sourceRefs"
        :key="refId"
        type="button"
        class="dsh-action-ref-pill"
        @click="openEvidenceRef(refId)"
      >
        <span>{{ shortRefLabel(refId) }}</span>
        <ArrowUpRight :size="11" />
      </button>
    </div>

    <div v-if="findings.length > 0" class="dsh-action-row-list">
      <div
        v-for="(f, idx) in visibleFindings"
        :key="idx"
        class="dsh-action-data-row"
      >
        <div class="dsh-action-data-row-top">
          <span class="dsh-action-row-idx">{{ idx + 1 }}.</span>
          <span class="dsh-action-row-label" style="white-space: normal">{{ f.statement }}</span>
          <span class="dsh-action-row-state" :class="confidenceClass(f.confidence)">
            {{ f.confidence }}
          </span>
        </div>
        <div v-if="f.evidence_quote || f.region || f.evidence_ref" class="dsh-action-row-meta" style="white-space: normal">
          <span v-if="f.evidence_quote">"{{ f.evidence_quote }}"</span>
          <span v-if="f.region"> · {{ f.region }}</span>
          <button
            v-if="f.evidence_ref"
            type="button"
            class="dsh-action-link-btn"
            style="margin: 0 0 0 6px"
            @click="openEvidenceRef(f.evidence_ref)"
          >
            {{ shortRefLabel(f.evidence_ref) }}
          </button>
        </div>
        <div v-if="f.ambiguity_flag" class="dsh-action-row-issue is-warn">
          <AlertTriangle :size="11" style="vertical-align: -1px; margin-right: 4px" />
          {{ f.ambiguity_flag }}
        </div>
      </div>
      <div v-if="findings.length > 6" class="dsh-action-row-more">
        <button
          type="button"
          class="dsh-action-link-btn"
          style="margin: 0"
          @click="showAllFindings = !showAllFindings"
        >
          {{ showAllFindings ? "Show fewer findings" : `Show all ${findings.length} findings` }}
        </button>
      </div>
    </div>

    <div v-if="proposedActions.length > 0" class="dsh-action-row-list">
      <div
        v-for="act in proposedActions"
        :key="act.action_id"
        class="dsh-action-data-row"
      >
        <div class="dsh-action-data-row-top" style="gap: 6px; flex-wrap: wrap">
          <span class="dsh-action-row-label">{{ act.label }}</span>
          <span class="dsh-action-row-date">{{ act.operation_spec_id }}</span>
          <div style="margin-left: auto; display: inline-flex; align-items: center; gap: 6px">
            <span v-if="stateFor(act).status === 'executed'" class="dsh-action-row-state is-ok">
              Executed
            </span>
            <span v-else-if="stateFor(act).status === 'pending_approval'" class="dsh-action-row-issue is-warn" style="margin: 0; font-weight: 600">
              Queued for approval
            </span>
            <span v-else-if="stateFor(act).status === 'dismissed'" class="dsh-action-row-meta" style="margin: 0">
              Dismissed
            </span>
            <template v-else>
              <button
                type="button"
                class="dsh-action-btn primary"
                :disabled="stateFor(act).busy"
                :data-testid="`extraction-run-${act.action_id}`"
                @click="runAction(act)"
              >
                <Play :size="11" />
                <span>{{ stateFor(act).busy ? "Running…" : "Preview & Commit" }}</span>
              </button>
              <button
                type="button"
                class="dsh-action-btn"
                title="Dismiss proposed action"
                :disabled="stateFor(act).busy"
                @click="dismissAction(act)"
              >
                <X :size="11" />
              </button>
            </template>
          </div>
        </div>
        <div v-if="act.rationale" class="dsh-action-row-meta" style="white-space: normal">
          {{ act.rationale }}
        </div>
        <div v-if="stateFor(act).error" class="dsh-action-row-issue is-err">
          {{ stateFor(act).error }}
        </div>
      </div>
    </div>

    <footer class="dsh-action-card-foot">
      <button
        type="button"
        class="dsh-action-btn"
        data-testid="extraction-open-files-btn"
        @click="openInFiles"
      >
        <FolderOpen :size="12" />
        <span>Open in Files</span>
      </button>
    </footer>
  </section>
</template>
