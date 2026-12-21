<script setup lang="ts">
import { computed } from "vue";
import { ArrowUpRight, CheckCircle2, Loader2, ShieldAlert, XCircle } from "@lucide/vue";
import type {
  CopilotActivityEvent,
  CopilotApprovalDecision,
  CopilotStageTarget,
} from "./types.js";

const props = defineProps<{
  activity: CopilotActivityEvent;
  decision?: CopilotApprovalDecision | null;
  busy: boolean;
}>();

const emit = defineEmits<{
  (e: "approve", operationId: string): void;
  (e: "reject", operationId: string): void;
  (e: "inspectStage", target: CopilotStageTarget): void;
}>();

const isApprovedTone = computed(
  () => props.decision === "approved" || props.decision === "executed",
);

const isRejectedTone = computed(
  () => props.decision === "rejected" || props.decision === "failed" || props.decision === "expired",
);

const stripTitle = computed(() => {
  switch (props.decision) {
    case "executed":
      return "Approved & executed";
    case "approved":
      return "Approved";
    case "rejected":
      return "Change request rejected";
    case "failed":
      return "Execution failed";
    case "expired":
      return "Approval request expired";
    default:
      return "Approval guardrail · Human sign-off required";
  }
});
</script>

<template>
  <div
    v-if="activity.approval_operation_id"
    class="dsh-approval-card"
    :class="{
      'is-approved': isApprovedTone,
      'is-rejected': isRejectedTone,
    }"
    data-testid="copilot-inline-approval"
  >
    <div class="dsh-approval-strip">
      <CheckCircle2 v-if="isApprovedTone" :size="14" />
      <XCircle v-else-if="isRejectedTone" :size="14" />
      <ShieldAlert v-else :size="14" />
      <span class="dsh-approval-strip-title">{{ stripTitle }}</span>
      <code class="dsh-approval-op-id">{{ activity.approval_operation_id }}</code>
    </div>

    <div class="dsh-approval-body">
      <div class="dsh-approval-headline">
        {{ activity.approval_preview?.headline || activity.summary }}
      </div>

      <!-- Structured Dry-Run Impact Table (Tufte single-hairline, zero nested cards) -->
      <div
        v-if="activity.approval_preview && activity.approval_preview.rows.length > 0"
        class="dsh-approval-table-wrap"
        data-testid="copilot-approval-preview-table"
      >
        <table class="dsh-approval-table">
          <thead>
            <tr>
              <th>Resource</th>
              <th>Action</th>
              <th class="is-num">Count</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(row, rIdx) in activity.approval_preview.rows"
              :key="rIdx"
              data-testid="copilot-approval-preview-row"
            >
              <td class="dsh-approval-res">{{ row.resource }}</td>
              <td>
                <span class="dsh-approval-action-tag" :class="`is-${row.action}`">
                  {{ row.action }}
                </span>
              </td>
              <td class="is-num tabular">{{ row.count }}</td>
              <td class="dsh-approval-examples">{{ row.examples }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div
        v-if="activity.approval_preview?.irreversible_note"
        class="dsh-approval-irreversible"
        data-testid="copilot-approval-irreversible-note"
      >
        {{ activity.approval_preview.irreversible_note }}
      </div>

      <div class="dsh-approval-meta">
        <code class="dsh-approval-tool">{{ activity.tool_name }}</code>
        <button
          v-if="!decision && activity.stage_target"
          type="button"
          class="dsh-approval-stage-link"
          @click="emit('inspectStage', activity.stage_target)"
        >
          <span>Inspect in Inbox</span>
          <ArrowUpRight :size="12" />
        </button>
      </div>
    </div>

    <div v-if="!decision" class="dsh-approval-actions">
      <span class="dsh-approval-hint">Write action held by guardrail. Review impact before approving.</span>
      <div class="dsh-approval-btns">
        <button
          type="button"
          class="dsh-approval-reject-btn"
          :disabled="busy"
          data-testid="copilot-inline-reject-btn"
          @click="emit('reject', activity.approval_operation_id!)"
        >
          Reject
        </button>
        <button
          type="button"
          class="dsh-approval-approve-btn"
          :disabled="busy"
          data-testid="copilot-inline-approve-btn"
          @click="emit('approve', activity.approval_operation_id!)"
        >
          <Loader2 v-if="busy" :size="12" class="copilot-spin" />
          <span>{{ busy ? "Executing…" : "Approve & Execute" }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
