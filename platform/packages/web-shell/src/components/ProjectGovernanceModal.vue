<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  Bot,
  Check,
  Copy,
  Cpu,
  ExternalLink,
  KeyRound,
  Link2,
  Lock,
  ShieldCheck,
  Trash2,
  Unlock,
  User,
} from "@lucide/vue";
import {
  fetchProjectPrincipals,
  fetchTokens,
  fetchWorkspaceUsers,
  issueHandoffVoucherApi,
  previewHandoffVoucherApi,
  removeProjectPrincipalApi,
  revokeTokenApi,
  updateProjectGovernanceApi,
  upsertProjectPrincipalApi,
  type HandoffPreviewResult,
  type IssuedTokenSummary,
  type ProjectPrincipalItem,
  type ProjectSummary,
  type ProtocolSummary,
  type WorkspaceUser,
} from "../api.js";
import {
  APPROVAL_POLICY_OPTIONS,
  PROJECT_VISIBILITY_OPTIONS,
  getApprovalPolicyMatrix,
  humanizeDateTime,
  humanizeExpiry,
  passCheckMessages,
  summarizePassAccess,
  humanizeHandoffPreset,
  humanizePrincipalKind,
  humanizeRiskCeiling,
  humanizeStewardshipRole,
  humanizeVisibility,
  showTechDetails,
  type ApprovalPolicyLevel,
  type ProjectVisibilityLevel,
} from "../utils/humanize.js";
import UiSelect, { type UiSelectOption } from "./UiSelect.vue";
import HoldConfirmButton from "./motion/HoldConfirmButton.vue";
import LoadingButton from "./motion/LoadingButton.vue";
import OriginModal from "./motion/OriginModal.vue";
import SegmentedTabs from "./motion/SegmentedTabs.vue";
import type { PointOrigin } from "./motion/motionPresets.js";

const props = defineProps<{
  open: boolean;
  origin: PointOrigin | null;
  project: ProjectSummary | null;
  protocols: ProtocolSummary[];
  initialTab?: "boundary" | "principals" | "handoff" | null;
  initialProtocolId?: string | null;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "changed"): void;
  (e: "notify", level: "info" | "success" | "error", message: string): void;
}>();

const activeTab = ref<"boundary" | "principals" | "handoff">("boundary");
const tabs = [
  { id: "boundary", label: "Access & Approvals", testId: "gov-tab-boundary" },
  { id: "principals", label: "Members & Agents", testId: "gov-tab-principals" },
  { id: "handoff", label: "External Passes", testId: "gov-tab-handoff" },
];

const loading = ref(false);
const saving = ref(false);
const principals = ref<ProjectPrincipalItem[]>([]);
const workspaceUsers = ref<WorkspaceUser[]>([]);
const projectPasses = ref<IssuedTokenSummary[]>([]);
const loadingPasses = ref(false);
const revokingPassId = ref<string | null>(null);

// Tab 1: Access & Approvals
const visibility = ref<ProjectVisibilityLevel>("open");
const riskCeiling = ref<ApprovalPolicyLevel>("medium");
const visibilityOptions: UiSelectOption[] = PROJECT_VISIBILITY_OPTIONS;
const riskOptions: UiSelectOption[] = APPROVAL_POLICY_OPTIONS;
const policyMatrix = computed(() => getApprovalPolicyMatrix(riskCeiling.value));

// Tab 2: Members & Agents
const selectedMemberChoice = ref<string>("__custom__");
const newPrincipalId = ref("");
const newDisplayName = ref("");
const newPrincipalKind = ref<"human" | "external_agent" | "in_container_agent" | "instrument">("human");
const newStewardship = ref<"steward" | "participant">("participant");
const newCanAttest = ref("");
const issueIndependentToken = ref(false);
const mintedPrincipalToken = ref<{ principal_id: string; display_name: string; lineage_root: string; bearer_token: string } | null>(null);

const principalKindOptions: UiSelectOption[] = [
  { value: "human", label: "Lab Member", subtitle: "Researcher, student, or PI in your workspace" },
  { value: "external_agent", label: "External AI Agent", subtitle: "MCP client or automated reviewer agent" },
  { value: "in_container_agent", label: "Workspace AI Agent", subtitle: "Built-in autonomous lab assistant" },
  { value: "instrument", label: "Lab Instrument", subtitle: "LC-MS, sequencer, plate reader, or bioreactor" },
];
const stewardshipOptions: UiSelectOption[] = [
  { value: "participant", label: "Member", subtitle: "Log runs, draft SOPs, and submit work under project rules" },
  { value: "steward", label: "Manager", subtitle: "Approve pending requests, manage members, and issue passes" },
];

const workspaceMemberOptions = computed<UiSelectOption[]>(() => {
  const opts: UiSelectOption[] = workspaceUsers.value
    .filter((u) => !u.disabled_at)
    .map((u) => ({
      value: u.email,
      label: u.display_name || u.email,
      subtitle: `${u.email} · ${u.role}`,
    }));
  opts.push({
    value: "__custom__",
    label: "Enter email or member ID manually…",
    subtitle: "Invite someone by email or external identifier",
  });
  return opts;
});

function onSelectWorkspaceMember(choice: string) {
  selectedMemberChoice.value = choice;
  if (choice === "__custom__") {
    newPrincipalId.value = "";
    newDisplayName.value = "";
    return;
  }
  const found = workspaceUsers.value.find((u) => u.email === choice);
  if (found) {
    newPrincipalId.value = found.email;
    newDisplayName.value = found.display_name || found.email;
  }
}

watch(newPrincipalKind, (kind) => {
  if (kind !== "human") {
    selectedMemberChoice.value = "__custom__";
  } else if (workspaceUsers.value.length > 0 && !newPrincipalId.value) {
    const first = workspaceUsers.value.find((u) => !u.disabled_at);
    if (first) onSelectWorkspaceMember(first.email);
  }
});

// Tab 3: External Share Passes
const handoffPreset = ref<"blind_sample_run" | "co_author_propose" | "peer_review_readonly">("blind_sample_run");
const handoffName = ref("");
const handoffProtocolId = ref("");
const handoffMaxCommits = ref(24);
const handoffHours = ref(168);
const handoffPreview = ref<HandoffPreviewResult | null>(null);
const previewingHandoff = ref(false);
let previewSeq = 0;
let previewTimer: ReturnType<typeof setTimeout> | null = null;
const mintedHandoff = ref<{
  token_id: string;
  name: string;
  preset: string;
  deep_link: string;
  share_url: string;
} | null>(null);
const copiedKey = ref<string | null>(null);

const handoffPresetOptions: UiSelectOption[] = [
  {
    value: "blind_sample_run",
    label: "Blind Sample Submission",
    subtitle: "Submit results and see only those submissions",
  },
  {
    value: "co_author_propose",
    label: "Collaborator Proposal",
    subtitle: "Suggest changes for your team to approve",
  },
  {
    value: "peer_review_readonly",
    label: "Read-Only Review",
    subtitle: "View existing records without changing them",
  },
];

const expiryPresetOptions: UiSelectOption[] = [
  { value: "24", label: "1 day" },
  { value: "48", label: "2 days" },
  { value: "72", label: "3 days" },
  { value: "168", label: "7 days" },
  { value: "720", label: "30 days" },
  { value: "2160", label: "90 days" },
];

const protocolOptions = computed<UiSelectOption[]>(() => {
  const seen = new Set<string>();
  const opts: UiSelectOption[] = [{ value: "", label: "All protocols in this project" }];
  for (const p of props.protocols) {
    if (seen.has(p.protocol_id)) continue;
    seen.add(p.protocol_id);
    opts.push({
      value: p.protocol_id,
      label: p.title || p.protocol_id,
      subtitle: showTechDetails.value ? p.protocol_id : `v${p.version}`,
    });
  }
  return opts;
});

function inferTokenPreset(token: IssuedTokenSummary): string {
  const grant = token.grant ?? {};
  const constraints = (grant.resource_constraints ?? {}) as { isolation_mode?: string };
  if (constraints.isolation_mode === "self_submitted_only") return "blind_sample_run";
  const dg = (grant.domain_grants ?? {}) as Record<string, string>;
  if (dg.records === "write_review" || dg.protocols === "write_review") return "co_author_propose";
  if ((dg.records === "read" || !dg.records) && (dg.protocols === "read" || !dg.protocols)) {
    return "peer_review_readonly";
  }
  return "custom";
}

function passMaxCommits(token: IssuedTokenSummary): number | null {
  const lc = (token.grant?.lifecycle ?? {}) as { max_commits?: number };
  return typeof lc.max_commits === "number" ? lc.max_commits : null;
}

function passExpiresAt(token: IssuedTokenSummary): string | null {
  return typeof token.grant?.expires_at === "string" ? token.grant.expires_at : null;
}

function isPassExpired(token: IssuedTokenSummary): boolean {
  const exp = passExpiresAt(token);
  if (!exp) return false;
  const ts = Date.parse(exp);
  return Number.isFinite(ts) && ts <= Date.now();
}

function isPassActive(token: IssuedTokenSummary): boolean {
  if (token.revoked_at || isPassExpired(token)) return false;
  const maxC = passMaxCommits(token);
  if (maxC != null && (token.commits_used ?? 0) >= maxC) return false;
  return true;
}

async function loadProjectPasses() {
  if (!props.project) return;
  loadingPasses.value = true;
  try {
    projectPasses.value = await fetchTokens("all", {
      projectId: props.project.project_id,
      voucherKind: "handoff",
    });
  } catch {
    projectPasses.value = [];
  } finally {
    loadingPasses.value = false;
  }
}

async function loadGovernance() {
  if (!props.project) return;
  loading.value = true;
  try {
    const [data, users] = await Promise.all([
      fetchProjectPrincipals(props.project.project_id),
      fetchWorkspaceUsers().catch(() => [] as WorkspaceUser[]),
    ]);
    visibility.value = data.visibility === "restricted" ? "restricted" : "open";
    riskCeiling.value = (data.direct_risk_ceiling as ApprovalPolicyLevel) || "medium";
    principals.value = data.items;
    workspaceUsers.value = users;
    if (newPrincipalKind.value === "human" && users.length > 0 && !newPrincipalId.value) {
      const firstActive = users.find((u) => !u.disabled_at);
      if (firstActive) onSelectWorkspaceMember(firstActive.email);
    }
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    loading.value = false;
  }
}

const accessSummary = computed(() => summarizePassAccess(handoffPreview.value?.human_contract, props.protocols));

async function refreshHandoffPreview() {
  if (!props.open || activeTab.value !== "handoff" || !props.project) return;
  const seq = ++previewSeq;
  previewingHandoff.value = true;
  try {
    const res = await previewHandoffVoucherApi(props.project.project_id, {
      name: handoffName.value.trim() || humanizeHandoffPreset(handoffPreset.value),
      preset: handoffPreset.value,
      ...(handoffProtocolId.value ? { protocol_ids: [handoffProtocolId.value] } : {}),
      ...(handoffPreset.value === "blind_sample_run" ? { max_commits: Math.max(1, Number(handoffMaxCommits.value) || 1) } : {}),
      expires_in_hours: handoffHours.value,
    });
    if (seq === previewSeq) {
      handoffPreview.value = res && Array.isArray(res.checks) ? res : null;
    }
  } catch {
    if (seq === previewSeq) handoffPreview.value = null;
  } finally {
    if (seq === previewSeq) previewingHandoff.value = false;
  }
}

function invalidatePreview() {
  if (previewTimer) clearTimeout(previewTimer);
  previewSeq++;
  handoffPreview.value = null;
  previewingHandoff.value = false;
}
onBeforeUnmount(invalidatePreview);

function scheduleHandoffPreview() {
  invalidatePreview();
  previewingHandoff.value = true;
  previewTimer = setTimeout(() => {
    void refreshHandoffPreview();
  }, 120);
}

watch(
  [() => props.open, () => props.project?.project_id],
  ([isOpen, nextId], [prevOpen, prevId] = [false, undefined]) => {
    if (!isOpen || nextId !== prevId) invalidatePreview();
    if (!isOpen) {
      mintedPrincipalToken.value = mintedHandoff.value = null;
      issueIndependentToken.value = false;
    }
    if (isOpen && nextId && (!prevOpen || nextId !== prevId)) {
      mintedPrincipalToken.value = null;
      mintedHandoff.value = null;
      handoffPreview.value = null;
      if (!prevOpen) {
        if (props.initialTab) activeTab.value = props.initialTab;
        if (props.initialProtocolId) {
          handoffProtocolId.value = props.initialProtocolId;
          handoffPreset.value = "blind_sample_run";
        } else if (props.initialProtocolId === null && props.initialTab === "handoff") {
          handoffProtocolId.value = "";
        }
      }
      void loadGovernance();
      void loadProjectPasses();
      if (activeTab.value === "handoff") void refreshHandoffPreview();
    }
  },
  { immediate: true },
);

watch(
  [activeTab, handoffPreset, handoffProtocolId, handoffMaxCommits, handoffHours],
  () => {
    if (props.open && activeTab.value === "handoff" && props.project) {
      scheduleHandoffPreview();
    }
  },
);

async function saveBoundary() {
  if (!props.project) return;
  saving.value = true;
  try {
    await updateProjectGovernanceApi(props.project.project_id, {
      visibility: visibility.value,
      direct_risk_ceiling: riskCeiling.value,
    });
    emit(
      "notify",
      "success",
      `Saved permissions for "${props.project.name}" (${humanizeVisibility(visibility.value)} · ${humanizeRiskCeiling(riskCeiling.value)}).`,
    );
    emit("changed");
    await loadGovernance();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    saving.value = false;
  }
}

async function addPrincipal() {
  if (!props.project || !newPrincipalId.value.trim()) return;
  saving.value = true;
  mintedPrincipalToken.value = null;
  const principalId = newPrincipalId.value.trim();
  const displayName = newDisplayName.value.trim() || principalId;
  try {
    const scopes = newCanAttest.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await upsertProjectPrincipalApi(props.project.project_id, {
      principal_id: principalId,
      principal_kind: newPrincipalKind.value,
      display_name: displayName,
      stewardship: newStewardship.value,
      ...(scopes.length > 0 ? { can_attest_facts: scopes } : {}),
      issue_independent_token: showTechDetails.value && newPrincipalKind.value !== "human" && issueIndependentToken.value,
    });
    const issued = res.issued_token as
      | { bearer_token?: string; lineage_root?: string }
      | undefined;
    if (issued?.bearer_token) {
      mintedPrincipalToken.value = {
        principal_id: principalId,
        display_name: displayName,
        lineage_root: String(issued.lineage_root ?? ""),
        bearer_token: issued.bearer_token,
      };
    }
    newPrincipalId.value = "";
    newDisplayName.value = "";
    newCanAttest.value = "";
    selectedMemberChoice.value = "__custom__";
    issueIndependentToken.value = false;
    emit(
      "notify",
      "success",
      `Saved ${displayName} as ${humanizeStewardshipRole(newStewardship.value)}.`,
    );
    emit("changed");
    await loadGovernance();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    saving.value = false;
  }
}

async function removePrincipal(principal: ProjectPrincipalItem) {
  if (!props.project) return;
  saving.value = true;
  try {
    await removeProjectPrincipalApi(props.project.project_id, principal.principal_id);
    emit("notify", "success", `Removed ${principal.display_name || principal.principal_id} from this project.`);
    emit("changed");
    await loadGovernance();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    saving.value = false;
  }
}

async function createHandoff() {
  if (!props.project || !handoffPreview.value?.allowed || !accessSummary.value || saving.value) return;
  saving.value = true;
  mintedHandoff.value = null;
  const passLabel = handoffName.value.trim() || humanizeHandoffPreset(handoffPreset.value);
  try {
    const res = await issueHandoffVoucherApi(props.project.project_id, {
      name: passLabel,
      preset: handoffPreset.value,
      ...(handoffProtocolId.value ? { protocol_ids: [handoffProtocolId.value] } : {}),
      ...(handoffPreset.value === "blind_sample_run" ? { max_commits: handoffMaxCommits.value } : {}),
      expires_in_hours: handoffHours.value,
    });
    const originBase =
      typeof window !== "undefined" && window.location?.origin
        ? `${window.location.origin}/`
        : "/";
    const shareUrl = `${originBase}${res.deep_link}`;
    mintedHandoff.value = {
      token_id: res.token_id,
      name: passLabel,
      preset: handoffPreset.value,
      deep_link: res.deep_link,
      share_url: shareUrl,
    };
    handoffName.value = "";
    emit(
      "notify",
      "success",
      `External pass "${passLabel}" created — copy the share link below.`,
    );
    emit("changed");
    await loadProjectPasses();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    saving.value = false;
  }
}

async function revokePass(pass: IssuedTokenSummary) {
  revokingPassId.value = pass.token_id;
  try {
    await revokeTokenApi(pass.token_id);
    emit("notify", "info", `Revoked external pass "${pass.name}".`);
    emit("changed");
    await loadProjectPasses();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    revokingPassId.value = null;
  }
}

function previewMintedPass() {
  if (!mintedHandoff.value || typeof window === "undefined") return;
  const link = mintedHandoff.value.deep_link;
  emit("close");
  window.location.hash = link;
}

async function copyText(key: string, text: string, label = "value") {
  try {
    await navigator.clipboard.writeText(text);
    copiedKey.value = key;
    emit("notify", "success", `Copied ${label} to clipboard.`);
    setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null;
    }, 1800);
  } catch {
    emit("notify", "error", "Allow clipboard access and try again.");
  }
}
</script>

<template>
  <OriginModal
    :open="open"
    :origin="origin"
    max-width="660px"
    test-id="project-governance-modal"
    @close="emit('close')"
  >
    <div class="card-header gov-modal-header">
      <div style="min-width: 0">
        <h3 style="margin: 0">Sharing &amp; Permissions</h3>
        <p class="muted" style="margin: 2px 0 0; font-size: 12.5px">
          {{ project?.name }}
        </p>
      </div>
      <button type="button" class="btn btn-secondary btn-sm" style="flex-shrink: 0" @click="emit('close')">
        Close
      </button>
    </div>

    <div style="margin-bottom: 14px">
      <SegmentedTabs
        :model-value="activeTab"
        :tabs="tabs"
        layout-id="project-governance-tabs"
        @update:model-value="(v) => (activeTab = v as 'boundary' | 'principals' | 'handoff')"
      />
    </div>

    <!-- Tab 1: Access & Approvals -->
    <div v-if="activeTab === 'boundary'" class="gov-section">
      <div class="field-row">
        <span class="field-label">Project Visibility</span>
        <UiSelect
          :model-value="visibility"
          :options="visibilityOptions"
          aria-label="Project visibility"
          test-id="gov-visibility-select"
          @update:model-value="(v) => (visibility = v as ProjectVisibilityLevel)"
        />
      </div>

      <div class="field-row">
        <span class="field-label">Approval Policy</span>
        <UiSelect
          :model-value="riskCeiling"
          :options="riskOptions"
          aria-label="Approval policy"
          test-id="gov-ceiling-select"
          @update:model-value="(v) => (riskCeiling = v as ApprovalPolicyLevel)"
        />
      </div>

      <!-- Live Consequence Preview Strip (Zero guess-work!) -->
      <div class="gov-policy-matrix" data-testid="gov-policy-preview">
        <div class="gov-policy-matrix-head">What happens under "{{ humanizeRiskCeiling(riskCeiling) }}"</div>
        <div class="gov-policy-matrix-grid">
          <div v-for="row in policyMatrix" :key="row.area" class="gov-policy-cell">
            <strong class="gov-policy-cell-title">{{ row.area }}</strong>
            <div>
              <span
                class="badge"
                :class="row.mode === 'direct' ? 'badge-success' : 'badge-warn'"
              >
                {{ row.label }}
              </span>
            </div>
            <span class="gov-policy-cell-sub">{{ row.examples }}</span>
          </div>
        </div>
      </div>

      <div class="gov-hint-row">
        <Lock v-if="visibility === 'restricted'" :size="14" style="flex-shrink: 0; margin-top: 2px" />
        <Unlock v-else :size="14" style="flex-shrink: 0; margin-top: 2px" />
        <span>
          {{
            visibility === "restricted"
              ? "Private projects are hidden from workspace listings, data queries, and AI search unless explicitly shared via Members & Agents or an External Pass."
              : "Open projects let any workspace member view SOPs and submit work according to the approval policy above."
          }}
        </span>
      </div>

      <div class="row-actions" style="justify-content: flex-end; margin-top: 12px">
        <LoadingButton
          variant="primary"
          :loading="saving || loading"
          test-id="gov-save-boundary-btn"
          @click="saveBoundary"
        >
          Save Settings
        </LoadingButton>
      </div>
    </div>

    <!-- Tab 2: Members & Agents -->
    <div v-else-if="activeTab === 'principals'" class="gov-section">
      <div v-if="principals.length === 0" class="muted" style="font-size: 13px; padding: 8px 0">
        No project-specific members or agents added yet. Workspace members inherit the project visibility setting.
      </div>
      <div v-else class="gov-ledger">
        <div
          v-for="p in principals"
          :key="p.principal_id"
          class="gov-ledger-row"
          :data-testid="`gov-principal-${p.principal_id}`"
        >
          <div class="gov-ledger-main">
            <span class="gov-kind-icon">
              <User v-if="p.principal_kind === 'human'" :size="14" />
              <Cpu v-else-if="p.principal_kind === 'instrument'" :size="14" />
              <Bot v-else :size="14" />
            </span>
            <div>
              <strong style="font-size: 13px">{{ p.display_name || p.principal_id }}</strong>
              <div class="muted" :class="{ mono: showTechDetails }" style="font-size: 11.5px">
                <template v-if="showTechDetails">
                  {{ p.principal_kind }} · {{ p.principal_id }} · {{ p.lineage_root }}
                </template>
                <template v-else>
                  {{ humanizePrincipalKind(p.principal_kind) }}
                  <span v-if="p.display_name && p.display_name !== p.principal_id && p.principal_id.includes('@')"> · {{ p.principal_id }}</span>
                </template>
              </div>
            </div>
          </div>
          <div class="row-actions">
            <span class="badge" :class="p.stewardship === 'steward' ? 'badge-info' : 'badge-neutral'">
              {{ humanizeStewardshipRole(p.stewardship) }}
            </span>
            <button
              type="button"
              class="icon-btn"
              title="Remove from project"
              :disabled="saving"
              @click="removePrincipal(p)"
            >
              <Trash2 :size="13" />
            </button>
          </div>
        </div>
      </div>

      <hr class="gov-rule" />

      <form class="gov-form" @submit.prevent="addPrincipal">
        <div class="gov-form-grid">
          <div class="field-row">
            <span class="field-label">Account Type</span>
            <UiSelect
              :model-value="newPrincipalKind"
              :options="principalKindOptions"
              aria-label="Account type"
              test-id="gov-principal-kind-select"
              @update:model-value="(v) => (newPrincipalKind = v as typeof newPrincipalKind)"
            />
          </div>
          <div class="field-row">
            <span class="field-label">Project Role</span>
            <UiSelect
              :model-value="newStewardship"
              :options="stewardshipOptions"
              aria-label="Project role"
              test-id="gov-principal-role-select"
              @update:model-value="(v) => (newStewardship = v as 'steward' | 'participant')"
            />
          </div>
        </div>

        <div v-if="newPrincipalKind === 'human' && workspaceUsers.length > 0" class="field-row">
          <span class="field-label">Choose Workspace Member</span>
          <UiSelect
            :model-value="selectedMemberChoice"
            :options="workspaceMemberOptions"
            searchable="auto"
            aria-label="Workspace member"
            test-id="gov-member-picker"
            @update:model-value="(v) => onSelectWorkspaceMember(String(v))"
          />
        </div>

        <div v-if="newPrincipalKind !== 'human' || selectedMemberChoice === '__custom__'" class="gov-form-grid">
          <label class="field-row">
            <span class="field-label">
              {{ newPrincipalKind === "human" ? "Email or User ID *" : "Agent / Instrument ID *" }}
            </span>
            <input
              v-model="newPrincipalId"
              class="input"
              type="text"
              :placeholder="newPrincipalKind === 'human' ? 'e.g. alice@lab.org' : 'e.g. agt_qc_auditor or lcms_02'"
              data-testid="gov-principal-id-input"
              required
            />
          </label>
          <label class="field-row">
            <span class="field-label">Display Name</span>
            <input
              v-model="newDisplayName"
              class="input"
              type="text"
              :placeholder="newPrincipalKind === 'human' ? 'e.g. Dr. Alice Chen' : 'e.g. QC Auditor Agent'"
            />
          </label>
        </div>

        <label v-if="showTechDetails && newPrincipalKind !== 'human'" class="gov-check-row">
          <input v-model="issueIndependentToken" type="checkbox" />
          <span>Generate a dedicated access key for this {{ humanizePrincipalKind(newPrincipalKind).toLowerCase() }}</span>
        </label>

        <details class="gov-advanced">
          <summary>Custom review permissions</summary>
          <label class="field-row" style="margin-top: 8px; margin-bottom: 0">
            <span class="field-label">What can they review? (optional, separated by commas)</span>
            <input
              v-model="newCanAttest"
              class="input mono"
              type="text"
              placeholder="e.g. records, protocols, qc_review (Managers default to all)"
            />
          </label>
        </details>

        <div class="row-actions" style="justify-content: flex-end; margin-top: 10px">
          <LoadingButton type="submit" variant="primary" size="sm" :loading="saving" test-id="gov-add-principal-btn">
            <ShieldCheck :size="14" />
            <span>Add to Project</span>
          </LoadingButton>
        </div>
      </form>

      <div v-if="mintedPrincipalToken" class="gov-secret-strip" data-testid="gov-minted-principal-token">
        <div class="row-actions" style="justify-content: space-between; margin-bottom: 6px">
          <strong style="font-size: 12.5px">Access Key for {{ mintedPrincipalToken.display_name }} (shown once)</strong>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            @click="copyText('prin', mintedPrincipalToken.bearer_token, 'access key')"
          >
            <Check v-if="copiedKey === 'prin'" :size="13" />
            <Copy v-else :size="13" />
            <span>{{ copiedKey === "prin" ? "Copied" : "Copy Key" }}</span>
          </button>
        </div>
        <div v-if="showTechDetails" class="muted mono" style="font-size: 11px; margin-bottom: 4px">
          lineage_root: {{ mintedPrincipalToken.lineage_root }}
        </div>
      </div>
    </div>

    <!-- Tab 3: External Share Passes -->
    <div v-else class="gov-section">
      <form class="gov-form" @submit.prevent="createHandoff">
        <div class="gov-form-grid gov-pass-fields">
          <div class="field-row">
            <span class="field-label">What can they do?</span>
            <UiSelect
              :model-value="handoffPreset"
              :options="handoffPresetOptions"
              aria-label="What can they do?"
              test-id="gov-handoff-preset-select"
              @update:model-value="(v) => (handoffPreset = v as typeof handoffPreset)"
            />
          </div>
          <div class="field-row">
            <span class="field-label">Access duration</span>
            <UiSelect
              :model-value="String(handoffHours)"
              :options="expiryPresetOptions"
              aria-label="Access duration"
              @update:model-value="(v) => (handoffHours = Number(v) || 168)"
            />
          </div>
          <div class="field-row gov-protocol-field" :class="{ 'is-wide': handoffPreset === 'blind_sample_run' }">
            <span class="field-label">Which protocol?</span>
            <UiSelect
              :model-value="handoffProtocolId"
              :options="protocolOptions"
              aria-label="Which protocol?"
              @update:model-value="(v) => (handoffProtocolId = String(v))"
            />
          </div>
          <label class="field-row">
            <span class="field-label">Pass name (optional)</span>
            <input
              v-model="handoffName"
              class="input"
              type="text"
              :placeholder="humanizeHandoffPreset(handoffPreset)"
              data-testid="gov-handoff-name-input"
            />
          </label>
          <label v-if="handoffPreset === 'blind_sample_run'" class="field-row">
            <span class="field-label">Submission limit</span>
            <input v-model.number="handoffMaxCommits" class="input tabular" type="number" min="1" max="10000" required />
          </label>
        </div>
        <div v-if="handoffPreview" class="gov-voucher-preview" aria-live="polite" data-testid="gov-handoff-preview-card">
          <strong>{{ handoffPreview.allowed ? "Recipient access" : "This pass can’t be created" }}</strong>
          <p v-if="handoffPreview.has_clamps && handoffPreview.allowed" class="gov-voucher-alert is-warn">
            Your sharing permissions limit this pass. The details below show what the recipient will get.
          </p>
          <template v-if="handoffPreview.allowed && accessSummary">
            <p>{{ accessSummary.access }}</p>
            <dl>
              <dt>Protocol</dt><dd>{{ accessSummary.scope }}</dd>
              <dt>Expires</dt><dd>{{ accessSummary.end }}</dd>
            </dl>
            <p class="muted">Only the first person to sign in and accept this link gets access. They can’t grant access to others.</p>
          </template>
          <p v-for="chk in handoffPreview.checks.filter(c => c.status === 'blocked')" :key="chk.dimension" class="gov-voucher-alert is-err">
            {{ passCheckMessages[chk.dimension] }}
          </p>
          <details v-if="showTechDetails" class="gov-advanced">
            <summary>Technical details</summary>
            <div v-for="chk in handoffPreview.checks" :key="chk.dimension">{{ chk.label }} · {{ chk.reason }}</div>
          </details>
        </div>
        <div v-else class="gov-voucher-preview muted" role="status">
          <span v-if="previewingHandoff">Checking access…</span>
          <div v-else class="row-actions">
            Couldn’t check access.
            <button type="button" class="btn btn-sm btn-secondary" @click="refreshHandoffPreview">Try again</button>
          </div>
        </div>

        <div class="row-actions" style="justify-content: flex-end; margin-top: 8px">
          <LoadingButton
            type="submit"
            variant="primary"
            size="sm"
            :loading="saving"
            :disabled="!handoffPreview?.allowed || !accessSummary"
            test-id="gov-issue-handoff-btn"
          >
            <KeyRound :size="14" />
            <span>Create External Pass</span>
          </LoadingButton>
        </div>
      </form>

      <div v-if="mintedHandoff" class="gov-secret-strip" data-testid="gov-minted-handoff">
        <div class="row-actions" style="justify-content: space-between; margin-bottom: 6px">
          <div>
            <strong style="font-size: 13px">{{ mintedHandoff.name }} — Ready to Share</strong>
            <div class="muted" style="font-size: 11.5px">
              Share privately. The first account to accept gets access until expiry or revocation. You can preview it first.
            </div>
          </div>
          <div class="row-actions">
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-testid="gov-copy-share-link-btn"
              @click="copyText('share_link', mintedHandoff.share_url, 'share link')"
            >
              <Check v-if="copiedKey === 'share_link'" :size="13" />
              <Link2 v-else :size="13" />
              <span>{{ copiedKey === "share_link" ? "Link Copied" : "Copy Share Link" }}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              title="Preview this workspace using the pass"
              data-testid="gov-preview-pass-btn"
              @click="previewMintedPass"
            >
              <ExternalLink :size="13" />
              <span>Preview Pass</span>
            </button>
          </div>
        </div>
      </div>

      <hr class="gov-rule" />

      <!-- Active & Recent Passes for This Project -->
      <div class="gov-passes-block" data-testid="gov-project-passes">
        <div class="gov-passes-head">
          <strong>External passes</strong>
          <span class="muted tabular" style="font-size: 12px">
            {{ projectPasses.filter(isPassActive).length }} active · {{ projectPasses.length }} total
          </span>
        </div>
        <div v-if="loadingPasses" class="muted" style="font-size: 12.5px; padding: 6px 0">Loading passes…</div>
        <div v-else-if="projectPasses.length === 0" class="muted" style="font-size: 12.5px; padding: 6px 0">
          No external passes issued for this project yet.
        </div>
        <div v-else class="gov-ledger">
          <div
            v-for="pass in projectPasses"
            :key="pass.token_id"
            class="gov-ledger-row"
            :data-testid="`gov-pass-row-${pass.token_id}`"
          >
            <div style="min-width: 0">
              <div class="row-actions" style="gap: 6px">
                <strong style="font-size: 13px">{{ pass.name }}</strong>
                <span
                  class="badge"
                  :class="isPassActive(pass) ? 'badge-success' : 'badge-danger'"
                >
                  {{ pass.revoked_at ? "Revoked" : isPassExpired(pass) ? "Expired" : isPassActive(pass) ? "Active" : "Limit Reached" }}
                </span>
              </div>
              <div class="muted tabular" style="font-size: 11.5px; margin-top: 2px">
                <template v-if="pass.name !== humanizeHandoffPreset(inferTokenPreset(pass))">
                  {{ humanizeHandoffPreset(inferTokenPreset(pass)) }} ·
                </template>
                <template v-if="passMaxCommits(pass) != null">
                  {{ pass.commits_used ?? 0 }} / {{ passMaxCommits(pass) }} submissions ·
                </template>
                {{ pass.revoked_at ? "Revoked " + humanizeDateTime(pass.revoked_at) : humanizeExpiry(passExpiresAt(pass)) }}
                <template v-if="showTechDetails"> · <span class="mono">{{ pass.token_id }}</span></template>
              </div>
            </div>
            <div v-if="isPassActive(pass)">
              <HoldConfirmButton
                label="Hold to revoke"
                holding-label="Revoking…"
                variant="danger"
                size="sm"
                title="Press and hold to revoke this external pass"
                style="white-space: nowrap"
                :loading="revokingPassId === pass.token_id"
                :test-id="`gov-revoke-pass-${pass.token_id}`"
                @confirm="revokePass(pass)"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  </OriginModal>
</template>

<style scoped>
.gov-modal-header {
  flex-wrap: nowrap;
  align-items: flex-start;
  gap: 16px;
}

.gov-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.gov-policy-matrix {
  padding: 10px 12px;
  border-radius: var(--radius-control);
  background: var(--paper-anodized);
  border: 1px solid var(--border-subtle);
}

.gov-policy-matrix-head {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: 8px;
}

.gov-policy-matrix-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.gov-policy-cell {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-right: 10px;
  border-right: 1px solid var(--border-subtle);
}

.gov-policy-cell:last-child {
  padding-right: 0;
  border-right: 0;
}

.gov-policy-cell-title {
  font-size: 12.5px;
  color: var(--text-primary);
  line-height: 1.25;
}

.gov-policy-cell-sub {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.35;
}

.gov-hint-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 12px;
  border-radius: var(--radius-control);
  background: var(--paper-warm);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.45;
}

.gov-ledger {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--border-subtle);
}

.gov-ledger-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 2px;
  border-bottom: 1px solid var(--border-subtle);
}

.gov-ledger-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.gov-kind-icon {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--paper-anodized);
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.gov-rule {
  border: 0;
  border-top: 1px solid var(--border-subtle);
  margin: 8px 0;
}

.gov-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.gov-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 10px;
}

.gov-check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-secondary);
  cursor: pointer;
}

.gov-advanced {
  font-size: 12px;
  color: var(--text-secondary);
}

.gov-advanced > summary {
  cursor: pointer;
  user-select: none;
  color: var(--text-muted);
  font-weight: 500;
}

.gov-advanced > summary:hover {
  color: var(--text-primary);
}

.gov-secret-strip {
  margin-top: 8px;
  padding: 11px 12px;
  border-radius: var(--radius-control);
  background: var(--success-soft);
  border: 1px solid var(--border-default);
}

.gov-pass-fields { grid-template-columns: minmax(0, 5fr) minmax(0, 3fr); gap: 14px; }
.gov-pass-fields .field-row { min-width: 0; margin-bottom: 0; }
.gov-protocol-field.is-wide { grid-column: 1 / -1; }
@media (max-width: 600px) { .gov-pass-fields { grid-template-columns: minmax(0, 1fr); } }

.gov-voucher-preview {
  margin-top: 8px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
  display: grid;
  gap: 8px;
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.gov-voucher-preview p, .gov-voucher-preview dd { margin: 0; }
.gov-voucher-preview dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  margin: 0;
  gap: 4px 18px;
}
.gov-voucher-preview dt { color: var(--text-muted); }

.gov-voucher-alert {
  padding: 6px 9px;
  border-radius: var(--radius-sm);
  font-size: 11.5px;
  line-height: 1.4;
}

.gov-voucher-alert.is-warn {
  background: var(--warn-soft);
  color: var(--warn);
}

.gov-voucher-alert.is-err {
  background: var(--danger-soft);
  color: var(--danger);
}

.gov-passes-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.gov-passes-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-primary);
}

@media (max-width: 600px) {
  .gov-policy-matrix-grid {
    grid-template-columns: 1fr;
  }
  .gov-policy-cell {
    padding-right: 0;
    padding-bottom: 8px;
    border-right: 0;
    border-bottom: 1px solid var(--border-subtle);
  }
  .gov-policy-cell:last-child {
    padding-bottom: 0;
    border-bottom: 0;
  }
}
</style>
