<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AlertTriangle, Check, CheckCircle2, Copy, KeyRound, ShieldAlert, ShieldCheck } from "@lucide/vue";
import {
  issueHandoffVoucherApi,
  previewHandoffVoucherApi,
  type ProtocolSummary,
  type HandoffPreviewResult,
  type HandoffVoucherInput,
} from "../../api.js";
import { passCheckMessages, showTechDetails, summarizePassAccess } from "../../utils/humanize.js";
import { copyTextToClipboard } from "./types.js";

const props = withDefaults(
  defineProps<{
    projectId: string;
    protocols: ProtocolSummary[];
    payload: Record<string, unknown>;
    canIssue?: boolean;
  }>(),
  {
    canIssue: true,
  },
);

const emit = defineEmits<{
  (e: "workspaceMutated"): void;
  (e: "openSharing", protocolId: string | null): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const effectiveProjectId = computed(
  () => String(props.payload.project_id ?? props.projectId ?? "").trim(),
);

const initialRequest = computed<Record<string, unknown>>(() => {
  const r = props.payload.request;
  return r && typeof r === "object" && !Array.isArray(r) ? (r as Record<string, unknown>) : {};
});

const preview = ref<HandoffPreviewResult | null>(null);
const maxCommitsInput = ref<string>("");
const expiresHoursInput = ref<string>("");
const rechecking = ref(false);
const issuing = ref(false);
const errorMsg = ref("");
const issued = ref<{ share_url: string } | null>(null);
const copied = ref(false);

watch(
  () => props.payload,
  (next) => {
    const rawPreview = next.preview;
    if (rawPreview && typeof rawPreview === "object" && !Array.isArray(rawPreview)) {
      preview.value = rawPreview as HandoffPreviewResult;
      const hc = preview.value.human_contract;
      maxCommitsInput.value = hc?.max_commits != null ? String(hc.max_commits) : "";
      expiresHoursInput.value = hc?.effective_hours != null ? String(hc.effective_hours) : "48";
    } else {
      preview.value = null;
    }
    issued.value = null;
    errorMsg.value = "";
  },
  { immediate: true },
);

const contract = computed(() => preview.value?.human_contract ?? null);
const summary = computed(() => summarizePassAccess(contract.value, props.protocols));
const preset = computed<HandoffVoucherInput["preset"]>(() => {
  const raw = String(initialRequest.value.preset ?? preview.value?.preset ?? "blind_sample_run");
  if (raw === "co_author_propose" || raw === "peer_review_readonly" || raw === "custom") return raw;
  return "blind_sample_run";
});

const protocolIds = computed<string[]>(() => {
  const fromReq = Array.isArray(initialRequest.value.protocol_ids)
    ? (initialRequest.value.protocol_ids as unknown[]).map(String).filter(Boolean)
    : [];
  if (fromReq.length > 0) return fromReq;
  return contract.value?.protocol_ids ?? [];
});

const statusTone = computed(() => {
  if (issued.value) return "is-ok";
  if (!preview.value?.allowed) return "is-err";
  if (preview.value.has_clamps) return "is-warn";
  return "is-ok";
});

const statusLabel = computed(() => {
  if (issued.value) return "Pass issued";
  if (!preview.value?.allowed) return "Blocked by limit";
  if (preview.value.has_clamps) return "Adjusted to limit";
  return "Ready to issue";
});

const notableChecks = computed(() =>
  (preview.value?.checks ?? []).filter((c) => c.status !== "pass"),
);

function parsePositiveInt(raw: string): number | undefined {
  const n = Number(raw.trim());
  if (!raw.trim() || !Number.isFinite(n) || n <= 0) return undefined;
  return Math.floor(n);
}

async function onRecheck() {
  if (!effectiveProjectId.value || rechecking.value || issued.value) return;
  rechecking.value = true;
  errorMsg.value = "";
  try {
    const res = await previewHandoffVoucherApi(effectiveProjectId.value, {
      name: String(initialRequest.value.name ?? preview.value?.name ?? "").trim() || undefined,
      preset: preset.value,
      ...(protocolIds.value.length > 0 ? { protocol_ids: protocolIds.value } : {}),
      ...(initialRequest.value.isolation_mode === "self_submitted_only" ||
      initialRequest.value.isolation_mode === "none"
        ? { isolation_mode: initialRequest.value.isolation_mode }
        : {}),
      max_commits: parsePositiveInt(maxCommitsInput.value),
      expires_in_hours: parsePositiveInt(expiresHoursInput.value) ?? 48,
      pinned_batch_id:
        typeof initialRequest.value.pinned_batch_id === "string"
          ? initialRequest.value.pinned_batch_id
          : null,
    });
    if (res) preview.value = res;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    rechecking.value = false;
  }
}

async function onIssue() {
  if (!effectiveProjectId.value || !preview.value?.allowed || issuing.value || issued.value) return;
  issuing.value = true;
  errorMsg.value = "";
  try {
    const res = await issueHandoffVoucherApi(effectiveProjectId.value, {
      name:
        String(initialRequest.value.name ?? preview.value.name ?? "").trim() ||
        `${contract.value?.preset_label ?? "External Pass"}`,
      preset: preset.value,
      ...(protocolIds.value.length > 0 ? { protocol_ids: protocolIds.value } : {}),
      ...(initialRequest.value.isolation_mode === "self_submitted_only" ||
      initialRequest.value.isolation_mode === "none"
        ? { isolation_mode: initialRequest.value.isolation_mode }
        : {}),
      max_commits: parsePositiveInt(maxCommitsInput.value),
      expires_in_hours: parsePositiveInt(expiresHoursInput.value) ?? 48,
      pinned_batch_id:
        typeof initialRequest.value.pinned_batch_id === "string"
          ? initialRequest.value.pinned_batch_id
          : null,
    });
    const cleanLink = String(res.deep_link || "").replace(/^\/+/, "");
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    issued.value = {
      share_url: `${origin}/${cleanLink}`,
    };
    emit("workspaceMutated");
    emit("notify", "success", "External pass created. Copy the link to share it.");
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
    emit("notify", "error", errorMsg.value);
  } finally {
    issuing.value = false;
  }
}

async function onCopyLink() {
  if (!issued.value) return;
  const ok = await copyTextToClipboard(issued.value.share_url);
  if (ok) {
    copied.value = true;
    emit("notify", "success", "One-time share link copied.");
    setTimeout(() => {
      copied.value = false;
    }, 2000);
  }
}
</script>

<template>
  <section
    v-if="preview"
    class="dsh-action-card"
    :class="statusTone"
    data-testid="copilot-handoff-voucher-card"
  >
    <header class="dsh-action-card-head">
      <div class="dsh-action-card-title-row">
        <KeyRound :size="14" class="dsh-action-card-icon" />
        <span class="dsh-action-card-kicker">{{ contract?.preset_label || "External Pass" }}</span>
        <span class="dsh-action-card-badge" :class="statusTone">
          <ShieldCheck v-if="statusTone === 'is-ok'" :size="11" />
          <AlertTriangle v-else-if="statusTone === 'is-warn'" :size="11" />
          <ShieldAlert v-else :size="11" />
          {{ statusLabel }}
        </span>
      </div>
      <div class="dsh-action-card-title">{{ preview.name || "External Access Pass" }}</div>
    </header>

    <ul v-if="summary && preview.allowed" class="dsh-action-bullets">
      <li>{{ summary.access }}</li>
      <li>{{ summary.scope }}</li>
      <li>Expires {{ summary.end }}</li>
    </ul>

    <div v-if="notableChecks.length > 0" class="dsh-action-notes">
      <div v-for="chk in notableChecks" :key="chk.dimension" class="dsh-action-note-row">
        <span v-if="showTechDetails">{{ chk.label }} · {{ chk.reason }}</span>
        <span v-else-if="chk.status === 'blocked'">{{ passCheckMessages[chk.dimension] }}</span>
        <span v-else>Your sharing permissions limit this pass. Review the updated access above.</span>
      </div>
    </div>

    <div v-if="!issued" class="dsh-action-inline-controls">
      <label v-if="contract?.record_access !== 'read'" class="dsh-action-mini-field">
        <span>Submission limit</span>
        <input
          v-model="maxCommitsInput"
          type="number"
          min="1"
          placeholder="∞"
          :disabled="rechecking || issuing"
          @change="onRecheck"
        />
      </label>
      <label class="dsh-action-mini-field">
        <span>Hours</span>
        <input
          v-model="expiresHoursInput"
          type="number"
          min="1"
          max="2160"
          :disabled="rechecking || issuing"
          @change="onRecheck"
        />
      </label>
    </div>

    <div v-if="issued" class="dsh-action-issued" data-testid="copilot-handoff-issued">
      <div class="dsh-action-issued-line">
        <CheckCircle2 :size="14" />
        <span>Share privately. Only the first person to sign in and accept gets access.</span>
      </div>
      <button type="button" class="dsh-action-btn primary" @click="onCopyLink">
        <Check v-if="copied" :size="13" />
        <Copy v-else :size="13" />
        <span>{{ copied ? "Copied" : "Copy Share Link" }}</span>
      </button>
    </div>

    <p v-if="errorMsg" class="dsh-action-error">{{ errorMsg }}</p>

    <footer class="dsh-action-card-foot">
      <button
        type="button"
        class="dsh-action-btn"
        @click="emit('openSharing', protocolIds[0] ?? null)"
      >
        Open Sharing
      </button>
      <button
        v-if="!issued"
        type="button"
        class="dsh-action-btn primary"
        :disabled="!canIssue || !preview.allowed || rechecking || issuing"
        data-testid="copilot-issue-pass-btn"
        @click="onIssue"
      >
        {{ issuing ? "Issuing…" : rechecking ? "Checking…" : "Issue Pass" }}
      </button>
    </footer>
  </section>
</template>
