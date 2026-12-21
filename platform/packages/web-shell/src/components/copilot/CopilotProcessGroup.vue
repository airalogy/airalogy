<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Eye,
  FileCode2,
  Loader2,
  Search,
  ShieldAlert,
  Table2,
  Wrench,
  XCircle,
} from "@lucide/vue";
import {
  describeToolActivity,
  formatClockTime,
  formatDurationCompact,
  type CopilotActivityEvent,
  type CopilotStageTarget,
} from "./types.js";

const props = defineProps<{
  activities: CopilotActivityEvent[];
  running: boolean;
  durationMs: number;
  defaultOpen: boolean;
}>();

const emit = defineEmits<{
  (e: "stageTarget", target: CopilotStageTarget): void;
}>();

const userToggled = ref<boolean | null>(null);
const expandedSeqs = ref<Set<number>>(new Set());

const isOpen = computed<boolean>(() => {
  if (userToggled.value !== null) return userToggled.value;
  return props.running || props.defaultOpen;
});

watch(
  () => props.running,
  (nextRunning) => {
    if (nextRunning) userToggled.value = null;
  },
);

const executedCount = computed(
  () => props.activities.filter((a) => a.status === "executed").length,
);
const errorCount = computed(
  () => props.activities.filter((a) => a.status === "error").length,
);
const pendingCount = computed(
  () => props.activities.filter((a) => a.status === "pending_approval").length,
);

const headerLabel = computed<string>(() => {
  const total = props.activities.length;
  if (props.running) {
    const active = [...props.activities].reverse().find((a) => a.status === "running");
    if (active) {
      const info = describeToolActivity(active.tool_name);
      return `Running ${info.verb} (${total} step${total === 1 ? "" : "s"})`;
    }
    return `Calling Airalogy tools (${total} step${total === 1 ? "" : "s"})`;
  }
  const parts: string[] = [`Completed ${total} step${total === 1 ? "" : "s"}`];
  if (pendingCount.value > 0) parts.push(`${pendingCount.value} pending approval`);
  if (errorCount.value > 0) parts.push(`${errorCount.value} error${errorCount.value === 1 ? "" : "s"}`);
  else if (executedCount.value < total && pendingCount.value === 0) {
    parts.push(`${executedCount.value}/${total} succeeded`);
  }
  return parts.join(" · ");
});

const durationLabel = computed<string>(() => formatDurationCompact(props.durationMs));

function toggleGroup() {
  userToggled.value = !isOpen.value;
}

function toggleDetail(seq: number) {
  const next = new Set(expandedSeqs.value);
  if (next.has(seq)) next.delete(seq);
  else next.add(seq);
  expandedSeqs.value = next;
}

function onRowPrimaryClick(act: CopilotActivityEvent) {
  if (act.stage_target) {
    emit("stageTarget", act.stage_target);
  } else {
    toggleDetail(act.seq);
  }
}

function statusText(status: CopilotActivityEvent["status"]): string {
  if (status === "running") return "Running";
  if (status === "pending_approval") return "Pending approval";
  if (status === "error") return "Error";
  return "Completed";
}
</script>

<template>
  <div
    v-if="activities.length > 0"
    class="dsh-process-group"
    :class="{ 'is-open': isOpen, 'is-running': running }"
    data-testid="copilot-activity-timeline"
  >
    <!-- DSH TurnProcessNodeView + ChatGroupSeat header with icon-to-chevron hover swap -->
    <button
      type="button"
      class="dsh-process-header"
      :aria-expanded="isOpen"
      data-testid="copilot-process-toggle"
      @click="toggleGroup"
    >
      <span class="dsh-process-leading" aria-hidden="true">
        <span class="dsh-process-idle-icon">
          <Loader2 v-if="running" :size="13" class="copilot-spin" />
          <Activity v-else :size="13" />
        </span>
        <span class="dsh-process-chevron">
          <ChevronDown :size="14" :class="{ 'is-collapsed': !isOpen }" />
        </span>
      </span>

      <span class="dsh-process-label" :class="{ 'dsh-shimmer-text': running }">
        {{ headerLabel }}
      </span>

      <span v-if="durationLabel && !running" class="dsh-process-duration tabular">
        {{ durationLabel }}
      </span>
    </button>

    <!-- Collapsible Process Rows Body -->
    <div v-if="isOpen" class="dsh-process-body">
      <div
        v-for="act in activities"
        :key="act.seq"
        class="dsh-tool-item"
        :class="[`is-${act.status}`, { 'is-detail-open': expandedSeqs.has(act.seq) }]"
      >
        <div class="dsh-tool-row-bar">
          <!-- Primary row button preserves `activity-step-${seq}` for instant stage jump or detail toggle -->
          <button
            type="button"
            class="dsh-tool-row"
            :data-testid="`activity-step-${act.seq}`"
            :title="act.source_kind ? act.summary : act.stage_target ? `Jump main view to ${act.stage_target.label}` : `${act.tool_name}: ${act.summary}`"
            @click="onRowPrimaryClick(act)"
          >
            <span class="dsh-tool-leading" :class="`tone-${act.status}`">
              <Loader2 v-if="act.status === 'running'" :size="13" class="copilot-spin" />
              <ShieldAlert v-else-if="act.status === 'pending_approval'" :size="13" />
              <XCircle v-else-if="act.status === 'error'" :size="13" />
              <FileCode2 v-else-if="describeToolActivity(act.tool_name).category === 'protocol'" :size="13" />
              <Table2 v-else-if="describeToolActivity(act.tool_name).category === 'record'" :size="13" />
              <Eye v-else-if="describeToolActivity(act.tool_name).category === 'visual'" :size="13" />
              <Search v-else-if="act.source_kind || describeToolActivity(act.tool_name).category === 'search'" :size="13" />
              <Wrench v-else :size="13" />
            </span>

            <span class="dsh-tool-verb" :class="{ 'dsh-shimmer-text': act.status === 'running' }">
              {{ act.source_kind ? 'Research' : describeToolActivity(act.tool_name).verb }}
            </span>

            <span class="dsh-tool-sep" aria-hidden="true" />

            <span class="dsh-tool-summary" :class="`tone-${act.status}`">
              {{ act.summary }}
            </span>

            <span v-if="act.stage_target" class="dsh-tool-stage-pill">
              <Compass :size="11" />
              <span>{{ act.stage_target.label }}</span>
              <ArrowUpRight :size="11" />
            </span>
          </button>

          <button
            type="button"
            class="dsh-tool-inspect-btn"
            :aria-expanded="expandedSeqs.has(act.seq)"
            :title="expandedSeqs.has(act.seq) ? 'Collapse call details' : 'Inspect call details'"
            :data-testid="`activity-inspect-${act.seq}`"
            @click.stop="toggleDetail(act.seq)"
          >
            <ChevronRight :size="12" :class="{ 'is-rotated': expandedSeqs.has(act.seq) }" />
          </button>
        </div>

        <!-- DSH ToolRow `ioCard` structured detail disclosure -->
        <div v-if="expandedSeqs.has(act.seq)" class="dsh-tool-io-card">
          <div class="dsh-tool-io-row">
            <span class="dsh-tool-io-label">TOOL</span>
            <span class="dsh-tool-io-val mono">{{ act.tool_name }}</span>
          </div>
          <div class="dsh-tool-io-row">
            <span class="dsh-tool-io-label">STATE</span>
            <span class="dsh-tool-io-val" :class="`tone-${act.status}`">
              <CheckCircle2 v-if="act.status === 'executed'" :size="11" />
              {{ statusText(act.status) }} · {{ formatClockTime(act.timestamp) || act.timestamp }}
            </span>
          </div>
          <div class="dsh-tool-io-row">
            <span class="dsh-tool-io-label">OP</span>
            <span class="dsh-tool-io-val mono">{{ act.operation_id }}</span>
          </div>
          <div v-if="act.stage_target" class="dsh-tool-io-row">
            <span class="dsh-tool-io-label">STAGE</span>
            <span class="dsh-tool-io-val">
              {{ act.stage_target.label }}
              <code v-if="act.stage_target.deep_link" class="dsh-io-code">{{ act.stage_target.deep_link }}</code>
            </span>
          </div>
          <div v-if="act.stage_target?.cue?.message" class="dsh-tool-io-row">
            <span class="dsh-tool-io-label">CUE</span>
            <span class="dsh-tool-io-val">{{ act.stage_target.cue.message }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
