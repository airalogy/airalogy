<script setup lang="ts">
import { computed, ref } from "vue";
import { M as Motion } from "motion-v";
import type { ApprovalTicket } from "../api.js";
import {
  humanizeActor,
  humanizeApprovalStatus,
  humanizeApprovalSummary,
  humanizeDateTime,
  humanizeDomain,
  humanizeEscalationReason,
  humanizeEventType,
  humanizeIdentifier,
  humanizePrincipalKind,
  humanizeRiskLevel,
  showTechDetails,
} from "../utils/humanize.js";
import HoldConfirmButton from "./motion/HoldConfirmButton.vue";
import LoadingButton from "./motion/LoadingButton.vue";
import RollingNumber from "./motion/RollingNumber.vue";
import SegmentedTabs from "./motion/SegmentedTabs.vue";
import { EASE_OUT_EXPO, staggerDelay } from "./motion/motionPresets.js";

const props = defineProps<{
  tickets: ApprovalTicket[];
  activeFilter: string;
  loading?: boolean;
  busy?: boolean;
}>();

const visibleTickets = computed(() =>
  props.activeFilter === "all"
    ? props.tickets
    : props.tickets.filter((t) => t.status === props.activeFilter),
);

function diffSummaryEntries(ticket: ApprovalTicket): Array<{ key: string; value: string }> {
  const tech = showTechDetails.value;
  const entries: Array<{ key: string; value: string }> = [];
  const seen = new Set<string>();
  const appendObject = (source: unknown, skipDigests: boolean) => {
    if (!source || typeof source !== "object" || Array.isArray(source)) return;
    for (const [k, v] of Object.entries(source as Record<string, unknown>)) {
      if (k.startsWith("_") || seen.has(k)) continue;
      if (skipDigests && !tech && /(?:^|_)digests?$/i.test(k)) continue;
      let formatted: string;
      if (v === null || v === undefined || v === "") formatted = "—";
      else if (typeof v === "boolean") formatted = v ? "Yes" : "No";
      else if (typeof v === "number") formatted = String(v);
      else if (typeof v === "string") formatted = tech ? v : humanizeApprovalSummary(v, false);
      else if (Array.isArray(v)) {
        const simple =
          v.length > 0 &&
          v.length <= 3 &&
          v.every((item) => (typeof item === "string" && item.length <= 28 && !/^sha256:/i.test(item)) || typeof item === "number");
        formatted = simple ? v.map((item) => (tech ? String(item) : humanizeApprovalSummary(String(item), false))).join(", ") : `${v.length} item${v.length === 1 ? "" : "s"}`;
      } else {
        const count = Object.keys(v as Record<string, unknown>).filter((ck) => !ck.startsWith("_")).length;
        formatted = `${count} field${count === 1 ? "" : "s"}`;
      }
      seen.add(k);
      entries.push({ key: tech ? k : humanizeIdentifier(k), value: formatted });
      if (entries.length >= 8) return;
    }
  };
  appendObject(ticket.preview_diff, false);
  if (entries.length < 4) {
    appendObject(ticket.preview_details, true);
  }
  return entries;
}

const emit = defineEmits<{
  (
    e: "decide",
    operationId: string,
    action: "approve" | "reject" | "approve-and-execute",
    note?: string,
  ): void;
  (e: "filterChange", status: string): void;
  (e: "refresh", operationId: string): void;
}>();

function isExpired(ticket: ApprovalTicket): boolean {
  if (ticket.status !== "pending_approval" && ticket.status !== "approved") return false;
  if (!ticket.expires_at) return false;
  const ms = Date.parse(ticket.expires_at);
  return Number.isFinite(ms) && ms <= Date.now();
}

const expandedId = ref<string | null>(null);
const attestationNotes = ref<Record<string, string>>({});

function governanceMeta(ticket: ApprovalTicket): Record<string, unknown> | null {
  const details = ticket.preview_details as Record<string, unknown> | undefined;
  const gov = details?._governance;
  return gov && typeof gov === "object" && !Array.isArray(gov)
    ? (gov as Record<string, unknown>)
    : null;
}

function escalationReasons(ticket: ApprovalTicket): string[] {
  const gov = governanceMeta(ticket);
  return Array.isArray(gov?.escalation_reasons) ? (gov.escalation_reasons as string[]) : [];
}

function recordedAttestations(ticket: ApprovalTicket): Array<Record<string, unknown>> {
  const details = ticket.preview_details as Record<string, unknown> | undefined;
  return Array.isArray(details?._attestations)
    ? (details._attestations as Array<Record<string, unknown>>)
    : [];
}

const filters = [
  { id: "pending_approval", label: "Pending", testId: "approval-filter-pending_approval" },
  { id: "approved", label: "Approved", testId: "approval-filter-approved" },
  { id: "executed", label: "Executed", testId: "approval-filter-executed" },
  { id: "rejected", label: "Rejected", testId: "approval-filter-rejected" },
  { id: "all", label: "All History", testId: "approval-filter-all" },
];

function riskBadge(risk: string): string {
  if (risk === "high") return "badge-danger";
  if (risk === "medium") return "badge-warn";
  return "badge-info";
}

function statusBadge(status: string): string {
  if (status === "executed" || status === "approved") return "badge-success";
  if (status === "rejected" || status === "failed") return "badge-danger";
  return "badge-warn";
}

function provenanceBadgeLabel(ticket: ApprovalTicket): string {
  const details = ticket.preview_details as Record<string, unknown> | undefined;
  const prov = (details?._provenance as Record<string, unknown> | undefined) ?? null;
  if (prov?.actor_kind === "in_container_agent" || prov?.ephemeral) {
    const hop = Number(prov.hop_depth ?? 1);
    return showTechDetails.value ? `In-Container Agent · hop ${hop}` : "Workspace AI Agent";
  }
  if (prov?.actor_kind === "handoff_guest") return "External Pass";
  if (ticket.source_channel === "mcp") return "External AI / MCP";
  return "Web";
}
</script>

<template>
  <section class="approval-inbox" data-testid="approval-inbox">
    <div class="page-header">
      <div>
        <h1 class="editorial-title">Approval Inbox</h1>
        <p>
          {{
            showTechDetails
              ? "Review dry-run diffs and cryptographically bound JCS digests before external AI or operator writes commit."
              : "Review and approve pending data imports, external AI actions, and protocol updates before they take effect."
          }}
        </p>
      </div>
      <span class="badge badge-info">
        <RollingNumber :value="visibleTickets.length" /> {{ visibleTickets.length === 1 ? "request" : "requests" }}
      </span>
    </div>

    <SegmentedTabs
      :model-value="activeFilter"
      :tabs="filters"
      layout-id="approvals-filter-tabs"
      @update:model-value="(val) => emit('filterChange', val)"
    />

    <div v-if="loading && visibleTickets.length === 0" class="empty-state" data-testid="approvals-loading">
      <p class="muted">Loading requests…</p>
    </div>

    <div v-else-if="visibleTickets.length === 0" class="empty-state">
      <h3>No requests in "{{ filters.find((f) => f.id === activeFilter)?.label ?? activeFilter }}"</h3>
      <p>
        {{
          showTechDetails
            ? "Dry-run operations and write_review requests from Web UI or external MCP agents appear here automatically."
            : "Changes from team members, external passes, or AI assistants that require approval appear here automatically."
        }}
      </p>
      <button
        v-if="activeFilter !== 'all'"
        type="button"
        class="btn btn-secondary btn-sm"
        style="margin-top: 10px"
        @click="emit('filterChange', 'all')"
      >
        View All History
      </button>
    </div>

    <TransitionGroup v-else :key="activeFilter" name="list-flow" tag="div">
      <Motion
        v-for="(t, idx) in visibleTickets"
        :key="t.operation_id"
        as="article"
        class="card"
        :data-testid="`approval-ticket-${t.operation_id}`"
        :initial="{ opacity: 0, y: 12 }"
        :animate="{ opacity: 1, y: 0 }"
        :transition="{ duration: 0.3, delay: staggerDelay(idx), ease: EASE_OUT_EXPO }"
      >
        <div class="card-header">
          <div class="row-actions" style="gap: 8px; flex-wrap: wrap">
            <strong :class="{ mono: showTechDetails }">
              {{ showTechDetails ? t.operation_spec_id : humanizeEventType(t.operation_spec_id) }}
            </strong>
            <span class="badge" :class="statusBadge(t.status)">
              {{ showTechDetails ? t.status : humanizeApprovalStatus(t.status) }}
            </span>
            <span v-if="isExpired(t)" class="badge badge-danger" data-testid="approval-expired-badge">
              Expired
            </span>
            <span v-else-if="t.risk_level === 'high'" class="badge" :class="riskBadge(t.risk_level)">
              {{ showTechDetails ? `risk: ${t.risk_level}` : humanizeRiskLevel(t.risk_level) }}
            </span>
            <span class="muted" style="font-size: 12px" data-testid="approval-provenance-badge">
              <template v-if="showTechDetails || isExpired(t) || t.risk_level !== 'high'">
                {{ showTechDetails ? `risk: ${t.risk_level}` : humanizeRiskLevel(t.risk_level) }} ·
              </template>
              {{ provenanceBadgeLabel(t) }}
            </span>
          </div>
          <span class="muted tabular" style="font-size: 12px">
            {{ showTechDetails ? t.created_at.slice(0, 16).replace("T", " ") : humanizeDateTime(t.created_at) }}
          </span>
        </div>

        <p style="margin: 0 0 10px">{{ humanizeApprovalSummary(t.preview_summary, showTechDetails) }}</p>

        <div
          v-if="isExpired(t)"
          style="margin: 0 0 10px; padding: 8px 10px; border-radius: var(--radius-control); background: var(--warn-soft); color: var(--warn); font-size: 12.5px"
        >
          {{
            showTechDetails
              ? `This preview expired on ${t.expires_at.slice(0, 16).replace("T", " ")}. Refresh Preview to re-verify the bound digest before executing.`
              : `This preview expired on ${humanizeDateTime(t.expires_at)}. Click Refresh Preview to confirm nothing changed before applying.`
          }}
        </div>

        <div
          v-if="escalationReasons(t).length > 0"
          class="escalation-strip"
          data-testid="approval-escalation-signals"
          style="margin: 0 0 10px; padding: 8px 10px; border-radius: var(--radius-control); background: var(--warn-soft); color: var(--warn); font-size: 12.5px"
        >
          <strong>{{ showTechDetails ? "Factual Verification Signals: " : "Why review is required: " }}</strong>
          <span :class="{ mono: showTechDetails }">
            {{ escalationReasons(t).map((r) => humanizeEscalationReason(r, showTechDetails)).join(" · ") }}
          </span>
        </div>

        <div
          v-if="recordedAttestations(t).length > 0"
          style="margin: 0 0 10px; padding: 8px 10px; border-radius: var(--radius-control); background: var(--success-soft); color: var(--success); font-size: 12.5px"
        >
          <strong>{{ showTechDetails ? "Verified Attestation: " : "Verification Note: " }}</strong>
          <span>{{ recordedAttestations(t)[recordedAttestations(t).length - 1]?.summary }}</span>
          <span v-if="showTechDetails" class="mono" style="margin-left: 8px; opacity: 0.85">
            ({{ recordedAttestations(t)[recordedAttestations(t).length - 1]?.actor_kind }} ·
            {{ recordedAttestations(t)[recordedAttestations(t).length - 1]?.principal_id }})
          </span>
          <span v-else style="margin-left: 8px; opacity: 0.85">
            ({{ humanizePrincipalKind(String(recordedAttestations(t)[recordedAttestations(t).length - 1]?.actor_kind ?? "")) }})
          </span>
        </div>

        <div class="row-actions" style="margin-bottom: 12px; justify-content: space-between">
          <div style="font-size: 13px">
            <span class="muted">Requested by: </span><strong>{{ humanizeActor(t.actor_id) }}</strong>
            <span class="muted" style="margin-left: 12px">Area: </span>
            <span :class="{ mono: showTechDetails }">
              {{ showTechDetails ? t.resource_domain : humanizeDomain(t.resource_domain) }}
            </span>
          </div>
          <code v-if="showTechDetails" class="digest-chip">{{ t.bound_digest }}</code>
        </div>

        <div v-if="t.status === 'pending_approval'" style="margin-bottom: 10px">
          <input
            v-model="attestationNotes[t.operation_id]"
            class="input"
            type="text"
            placeholder="Optional review note (e.g. Verified readings against blank control)"
            :data-testid="`attestation-note-${t.operation_id}`"
          />
        </div>

        <div class="row-actions" style="justify-content: space-between">
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            @click="expandedId = expandedId === t.operation_id ? null : t.operation_id"
          >
            {{ expandedId === t.operation_id ? "Hide Details" : "Inspect Changes" }}
          </button>

          <div v-if="t.status === 'pending_approval'" class="row-actions">
            <button
              v-if="isExpired(t)"
              type="button"
              class="btn btn-primary btn-sm"
              :disabled="busy"
              :data-testid="`refresh-preview-${t.operation_id}`"
              @click="emit('refresh', t.operation_id)"
            >
              Refresh Preview
            </button>
            <LoadingButton
              variant="success"
              size="sm"
              :loading="busy"
              :disabled="isExpired(t)"
              :test-id="`approve-exec-${t.operation_id}`"
              @click="emit('decide', t.operation_id, 'approve-and-execute', attestationNotes[t.operation_id])"
            >
              Approve & Execute
            </LoadingButton>
            <button
              v-if="showTechDetails"
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="busy || isExpired(t)"
              :data-testid="`approve-only-${t.operation_id}`"
              title="Approve without executing immediately (two-phase commit)"
              @click="emit('decide', t.operation_id, 'approve', attestationNotes[t.operation_id])"
            >
              Approve Only
            </button>
            <HoldConfirmButton
              label="Hold to Reject"
              holding-label="Rejecting…"
              variant="danger"
              size="sm"
              :disabled="busy"
              :test-id="`reject-${t.operation_id}`"
              @confirm="emit('decide', t.operation_id, 'reject', attestationNotes[t.operation_id])"
            />
          </div>
          <div v-else-if="t.status === 'approved' && isExpired(t)" class="row-actions">
            <span v-if="t.decided_by" class="muted">Decided by {{ humanizeActor(t.decided_by) }}</span>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              :disabled="busy"
              :data-testid="`refresh-preview-${t.operation_id}`"
              @click="emit('refresh', t.operation_id)"
            >
              Refresh Preview
            </button>
          </div>
          <span v-else-if="t.decided_by" class="muted">Decided by {{ humanizeActor(t.decided_by) }}</span>
        </div>

        <div v-if="expandedId === t.operation_id" style="margin-top: 10px">
          <dl
            v-if="!showTechDetails && diffSummaryEntries(t).length > 0"
            class="briefing-dl"
            style="margin: 0 0 10px; padding: 10px 12px; border-radius: var(--radius-control); background: var(--paper-warm); border: 1px solid var(--border-subtle)"
          >
            <div v-for="entry in diffSummaryEntries(t)" :key="entry.key">
              <dt>{{ entry.key }}</dt>
              <dd style="overflow-wrap: anywhere">{{ entry.value }}</dd>
            </div>
          </dl>
          <p v-else-if="!showTechDetails" class="muted" style="margin: 0 0 8px; font-size: 12.5px">
            No additional field changes beyond the summary above.
          </p>
          <details :open="showTechDetails">
            <summary class="muted" style="cursor: pointer; font-size: 12px; font-weight: 600">
              Technical payload &amp; verification snapshot
            </summary>
            <div style="margin: 8px 0 6px">
              <span class="muted" style="font-size: 12px">Verification digest: </span>
              <code class="digest-chip">{{ t.bound_digest }}</code>
            </div>
            <pre class="code-block">{{
              JSON.stringify({ preview_diff: t.preview_diff, preview_details: t.preview_details }, null, 2)
            }}</pre>
          </details>
        </div>
      </Motion>
    </TransitionGroup>
  </section>
</template>
