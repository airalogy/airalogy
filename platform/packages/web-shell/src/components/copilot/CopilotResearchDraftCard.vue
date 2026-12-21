<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AlertTriangle, ArrowUpRight, BookOpen, Calendar, CheckCircle2, LineChart } from "@lucide/vue";
import { invokeCommand } from "../../api.js";
import type { CopilotStageTarget } from "./types.js";

interface VerifiedRefItem {
  kind: "record" | "snapshot" | "protocol" | "artifact" | "external_ref";
  id: string;
  protocol_id?: string;
  protocol_version?: string;
  version?: string;
  label: string;
  deep_link: string;
}

interface UnverifiedRefItem {
  raw: string;
  kind?: string | null;
  reason: string;
}

const props = withDefaults(
  defineProps<{
    projectId: string;
    payload: Record<string, unknown>;
    hasKnowledgePlugin?: boolean;
    hasMeetingsPlugin?: boolean;
    hasAnalysisPlugin?: boolean;
  }>(),
  {
    hasKnowledgePlugin: true,
    hasMeetingsPlugin: true,
    hasAnalysisPlugin: true,
  },
);

const emit = defineEmits<{
  (e: "workspaceMutated"): void;
  (e: "stageTarget", target: CopilotStageTarget): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const effectiveProjectId = computed(
  () => String(props.payload.project_id ?? props.projectId ?? "").trim(),
);
const targetKind = computed<"knowledge" | "meeting" | "analysis">(() => {
  const raw = String(props.payload.target_kind ?? "knowledge");
  if (raw === "meeting" || raw === "analysis") return raw;
  return "knowledge";
});
const title = computed(() => String(props.payload.title ?? "Research Draft").trim());
const summary = computed(() => String(props.payload.summary ?? "").trim());
const bodyMarkdown = computed(() => String(props.payload.body_markdown ?? "").trim());
const tags = computed<string[]>(() =>
  Array.isArray(props.payload.tags) ? (props.payload.tags as unknown[]).map(String).filter(Boolean) : [],
);
const heldAt = computed(() =>
  typeof props.payload.held_at === "string" && props.payload.held_at.trim()
    ? props.payload.held_at.trim()
    : null,
);
const suggestedSnapshotId = computed(() =>
  typeof props.payload.suggested_snapshot_id === "string" && props.payload.suggested_snapshot_id.trim()
    ? props.payload.suggested_snapshot_id.trim()
    : null,
);
const verifiedRefs = computed<VerifiedRefItem[]>(() =>
  Array.isArray(props.payload.verified_refs)
    ? (props.payload.verified_refs as VerifiedRefItem[]).filter((r) => r && typeof r.id === "string")
    : [],
);
const unverifiedRefs = computed<UnverifiedRefItem[]>(() =>
  Array.isArray(props.payload.unverified_refs)
    ? (props.payload.unverified_refs as UnverifiedRefItem[]).filter((r) => r && typeof r.raw === "string")
    : [],
);

const expanded = ref(false);
const saving = ref(false);
const savedState = ref<"idle" | "saved" | "pending_approval">("idle");
const savedTarget = ref<"knowledge" | "meeting" | "analysis" | null>(null);
const errorMsg = ref("");

watch(
  () => props.payload,
  () => {
    expanded.value = false;
    savedState.value = "idle";
    savedTarget.value = null;
    errorMsg.value = "";
  },
);

const targetLabel = computed(() => {
  if (targetKind.value === "meeting") return "Lab Meeting";
  if (targetKind.value === "analysis") return "Analysis Report";
  return "Knowledge Note";
});

const targetPluginEnabled = computed(() => {
  if (targetKind.value === "meeting") return props.hasMeetingsPlugin;
  if (targetKind.value === "analysis") return props.hasAnalysisPlugin;
  return props.hasKnowledgePlugin;
});

const needsSnapshotForAnalysis = computed(
  () => targetKind.value === "analysis" && !suggestedSnapshotId.value,
);

const excerpt = computed(() => {
  if (expanded.value || bodyMarkdown.value.length <= 280) return bodyMarkdown.value || summary.value;
  return `${bodyMarkdown.value.slice(0, 277).trimEnd()}…`;
});

function openRef(refItem: VerifiedRefItem) {
  if (
    refItem.kind === "artifact" ||
    refItem.id.startsWith("art_") ||
    refItem.id.startsWith("msg_") ||
    refItem.id.startsWith("thd_") ||
    refItem.id.startsWith("knw_") ||
    refItem.id.startsWith("ext_")
  ) {
    emit("stageTarget", {
      view_id: "current",
      project_id: effectiveProjectId.value,
      evidence_ref: refItem.id,
      deep_link: refItem.deep_link,
      label: refItem.label,
    });
    return;
  }
  const viewId = refItem.kind === "protocol" ? "project_protocols" : "project_records";
  emit("stageTarget", {
    view_id: viewId,
    project_id: effectiveProjectId.value,
    protocol_id: refItem.kind === "protocol" ? refItem.id : (refItem.protocol_id ?? null),
    protocol_version: refItem.kind === "protocol" ? (refItem.version ?? null) : (refItem.protocol_version ?? null),
    record_id: refItem.kind === "record" ? refItem.id : null,
    deep_link: refItem.deep_link,
    label: refItem.label,
  });
}

async function saveAs(kind: "knowledge" | "meeting" | "analysis") {
  if (!effectiveProjectId.value || saving.value || savedState.value !== "idle") return;
  saving.value = true;
  errorMsg.value = "";
  try {
    let res: { status?: string };
    if (kind === "knowledge") {
      res = await invokeCommand("knowledge.add_note", {
        request_key: `copilot_note_${Date.now()}`,
        project_id: effectiveProjectId.value,
        title: title.value,
        body: bodyMarkdown.value || summary.value || title.value,
        ...(tags.value.length > 0 ? { tags: tags.value } : {}),
        ...(verifiedRefs.value.length > 0
          ? { linked_refs: verifiedRefs.value.map((r) => `${r.kind}:${r.id}`) }
          : {}),
      });
    } else if (kind === "meeting") {
      res = await invokeCommand("meetings.create", {
        request_key: `copilot_mtg_${Date.now()}`,
        project_id: effectiveProjectId.value,
        title: title.value,
        summary: bodyMarkdown.value || summary.value || title.value,
        ...(heldAt.value ? { held_at: heldAt.value } : {}),
      });
    } else {
      if (!suggestedSnapshotId.value) {
        errorMsg.value = "Freeze a snapshot in Records before saving as an Analysis Report.";
        saving.value = false;
        return;
      }
      res = await invokeCommand("analysis.save_report", {
        request_key: `copilot_ana_${Date.now()}`,
        project_id: effectiveProjectId.value,
        snapshot_id: suggestedSnapshotId.value,
        title: title.value,
        markdown: bodyMarkdown.value || summary.value || title.value,
      });
    }
    savedTarget.value = kind;
    if (res.status === "pending_approval") {
      savedState.value = "pending_approval";
      emit("notify", "info", `${targetLabel.value} queued in Approval Inbox.`);
    } else {
      savedState.value = "saved";
      emit("notify", "success", `Saved to ${kind === "knowledge" ? "Knowledge" : kind === "meeting" ? "Meetings" : "Analysis"}.`);
    }
    emit("workspaceMutated");
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
    emit("notify", "error", errorMsg.value);
  } finally {
    saving.value = false;
  }
}

function openSavedModule() {
  const kind = savedTarget.value ?? targetKind.value;
  const viewId =
    kind === "meeting" ? "project_meetings" : kind === "analysis" ? "project_analysis" : "project_knowledge";
  const slug = viewId.replace(/^project_/, "");
  emit("stageTarget", {
    view_id: viewId,
    project_id: effectiveProjectId.value,
    deep_link: `#${slug}?project=${encodeURIComponent(effectiveProjectId.value)}`,
    label: kind === "meeting" ? "Meetings" : kind === "analysis" ? "Analysis" : "Knowledge",
  });
}
</script>

<template>
  <section
    class="dsh-action-card"
    :class="savedState === 'saved' ? 'is-ok' : unverifiedRefs.length > 0 ? 'is-warn' : ''"
    data-testid="copilot-research-draft-card"
  >
    <header class="dsh-action-card-head">
      <div class="dsh-action-card-title-row">
        <Calendar v-if="targetKind === 'meeting'" :size="14" class="dsh-action-card-icon" />
        <LineChart v-else-if="targetKind === 'analysis'" :size="14" class="dsh-action-card-icon" />
        <BookOpen v-else :size="14" class="dsh-action-card-icon" />
        <span class="dsh-action-card-kicker">{{ targetLabel }} Draft</span>
        <span v-if="savedState === 'saved'" class="dsh-action-card-badge is-ok">
          <CheckCircle2 :size="11" /> Saved
        </span>
        <span v-else-if="savedState === 'pending_approval'" class="dsh-action-card-badge is-warn">
          Queued for approval
        </span>
        <span v-else-if="verifiedRefs.length > 0" class="dsh-action-card-badge is-ok">
          <CheckCircle2 :size="11" /> {{ verifiedRefs.length }} verified link{{ verifiedRefs.length === 1 ? "" : "s" }}
        </span>
      </div>
      <div class="dsh-action-card-title">{{ title }}</div>
    </header>

    <div v-if="excerpt" class="dsh-action-draft-body">
      <p>{{ excerpt }}</p>
      <button
        v-if="bodyMarkdown.length > 280"
        type="button"
        class="dsh-action-link-btn"
        @click="expanded = !expanded"
      >
        {{ expanded ? "Show less" : "Show full draft" }}
      </button>
    </div>

    <div v-if="verifiedRefs.length > 0" class="dsh-action-refs">
      <span class="dsh-action-refs-label">Linked evidence</span>
      <button
        v-for="refItem in verifiedRefs"
        :key="`${refItem.kind}:${refItem.id}`"
        type="button"
        class="dsh-action-ref-pill"
        @click="openRef(refItem)"
      >
        <span>{{ refItem.label }}</span>
        <ArrowUpRight :size="11" />
      </button>
    </div>

    <div v-if="unverifiedRefs.length > 0" class="dsh-action-notes">
      <div class="dsh-action-note-row">
        <AlertTriangle :size="12" style="vertical-align: -2px; margin-right: 4px" />
        <strong>Unverified references skipped:</strong>
        {{ unverifiedRefs.map((u) => `${u.raw} (${u.reason})`).join("; ") }}
      </div>
    </div>

    <p v-if="!targetPluginEnabled" class="dsh-action-hint">
      The {{ targetLabel }} plugin is not enabled in this workspace.
    </p>
    <p v-else-if="needsSnapshotForAnalysis" class="dsh-action-hint">
      No frozen snapshot exists in this project yet. Freeze a snapshot in Records first, or save as a Knowledge Note.
    </p>
    <p v-if="errorMsg" class="dsh-action-error">{{ errorMsg }}</p>

    <footer class="dsh-action-card-foot">
      <button
        v-if="savedState === 'saved'"
        type="button"
        class="dsh-action-btn primary"
        @click="openSavedModule"
      >
        <span>Open {{ savedTarget === "meeting" ? "Meetings" : savedTarget === "analysis" ? "Analysis" : "Knowledge" }}</span>
        <ArrowUpRight :size="13" />
      </button>
      <template v-else-if="savedState === 'idle'">
        <button
          v-if="needsSnapshotForAnalysis && hasKnowledgePlugin"
          type="button"
          class="dsh-action-btn"
          :disabled="saving"
          @click="saveAs('knowledge')"
        >
          Save to Knowledge Instead
        </button>
        <button
          type="button"
          class="dsh-action-btn primary"
          :disabled="saving || !targetPluginEnabled || needsSnapshotForAnalysis"
          data-testid="copilot-save-draft-btn"
          @click="saveAs(targetKind)"
        >
          {{
            saving
              ? "Saving…"
              : targetKind === "meeting"
                ? "Save to Meetings"
                : targetKind === "analysis"
                  ? "Save to Analysis"
                  : "Save to Knowledge"
          }}
        </button>
      </template>
    </footer>
  </section>
</template>
