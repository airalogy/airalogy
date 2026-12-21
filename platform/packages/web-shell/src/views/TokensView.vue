<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { Copy, RefreshCw } from "@lucide/vue";
import { M as Motion } from "motion-v";
import {
  createTokenApi,
  fetchTokens,
  revokeTokenApi,
  type IssuedTokenSummary,
  type PermissionDomain,
  type ProjectSummary,
} from "../api.js";
import TokenGrantBuilder from "../components/TokenGrantBuilder.vue";
import HoldConfirmButton from "../components/motion/HoldConfirmButton.vue";
import LoadingButton from "../components/motion/LoadingButton.vue";
import RollingNumber from "../components/motion/RollingNumber.vue";
import { EASE_OUT_EXPO } from "../components/motion/motionPresets.js";
import {
  humanizeAccessLevel,
  humanizeDateTime,
  humanizeDomain,
  humanizeExpiry,
  humanizeRiskCeiling,
  humanizeVoucherKind,
  showTechDetails,
} from "../utils/humanize.js";
import SegmentedTabs from "../components/motion/SegmentedTabs.vue";

const props = withDefaults(
  defineProps<{
    organizationId: string;
    domains: PermissionDomain[];
    projects: ProjectSummary[];
    scope?: "all" | "mine";
    embedded?: boolean;
    canIssue?: boolean;
  }>(),
  {
    scope: "all",
    embedded: false,
    canIssue: true,
  },
);

const emit = defineEmits<{
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const tokens = ref<IssuedTokenSummary[]>([]);
const issuedSecret = ref<string | null>(null);
const loading = ref(false);
const revokingId = ref<string | null>(null);
const kindFilter = ref<"all" | "api_token" | "handoff" | "agent_principal">("all");
const kindFilterTabs = [
  { id: "all", label: "All Keys" },
  { id: "api_token", label: "Access Keys" },
  { id: "handoff", label: "External Passes" },
  { id: "agent_principal", label: "Agents & Instruments" },
];
const filteredTokens = computed(() => {
  if (kindFilter.value === "all") return tokens.value;
  return tokens.value.filter((t) => (t.voucher_kind ?? "api_token") === kindFilter.value);
});
function tokenExpiresAt(t: IssuedTokenSummary): string | null {
  return typeof t.grant?.expires_at === "string" ? t.grant.expires_at : null;
}
function tokenMaxCommits(t: IssuedTokenSummary): number | null {
  const lc = (t.grant?.lifecycle ?? {}) as { max_commits?: number };
  return typeof lc.max_commits === "number" ? lc.max_commits : null;
}
function isTokenExpired(t: IssuedTokenSummary): boolean {
  const exp = tokenExpiresAt(t);
  if (!exp) return false;
  const ts = Date.parse(exp);
  return Number.isFinite(ts) && ts <= Date.now();
}
async function copy(text: string) {
  if (typeof navigator !== "undefined" && navigator.clipboard) {
    await navigator.clipboard.writeText(text);
  }
}

const mcpEndpointUrl = computed(() => {
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${window.location.origin}/api/mcp`;
  }
  return "http://127.0.0.1:8000/api/mcp";
});

const mcpSnippet = computed(() => {
  const secret = issuedSecret.value ?? "<YOUR_SCOPED_TOKEN>";
  return JSON.stringify(
    {
      mcpServers: {
        "airalogy-2.0": {
          url: mcpEndpointUrl.value,
          headers: { Authorization: `Bearer ${secret}` },
        },
      },
    },
    null,
    2,
  );
});

async function loadTokens() {
  loading.value = true;
  try {
    tokens.value = await fetchTokens(props.scope);
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.scope,
  () => {
    void loadTokens();
  },
);

async function onCreateToken(payload: Record<string, unknown>) {
  try {
    const res = await createTokenApi(payload);
    issuedSecret.value = res.bearer_token;
    emit(
      "notify",
      "success",
      showTechDetails.value
        ? `Issued scoped token "${payload.name}" (${res.token_id}). Copy the secret now.`
        : `Created access key "${payload.name}" — copy it now before leaving this page.`,
    );
    await loadTokens();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  }
}

async function onRevoke(token: IssuedTokenSummary) {
  revokingId.value = token.token_id;
  try {
    await revokeTokenApi(token.token_id);
    emit(
      "notify",
      "info",
      showTechDetails.value
        ? `Revoked token ${token.token_id}.`
        : `Revoked "${token.name}".`,
    );
    await loadTokens();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    revokingId.value = null;
  }
}

async function copyText(text: string, label: string) {
  try {
    await copy(text);
    emit("notify", "success", `Copied ${label} to clipboard.`);
  } catch {
    emit("notify", "info", "Allow clipboard access and try again.");
  }
}

function summarizeDomains(grant: Record<string, unknown>): string {
  const dg = ((grant.domain_grants ?? grant.domains ?? {}) as Record<string, string>);
  const active = Object.entries(dg)
    .filter(([, level]) => level && level !== "none")
    .map(([k, v]) => `${k}:${v}`);
  return active.length ? active.join(", ") : "none";
}

function summarizeDomainsHuman(grant: Record<string, unknown>): string {
  const dg = ((grant.domain_grants ?? grant.domains ?? {}) as Record<string, string>);
  return (
    Object.entries(dg)
      .filter(([, lv]) => lv && lv !== "none")
      .map(([d, lv]) => `${humanizeDomain(d)} (${humanizeAccessLevel(String(lv))})`)
      .join(", ") || "None"
  );
}

onMounted(() => {
  void loadTokens();
});
</script>

<template>
  <div>
    <div v-if="!embedded" class="page-header">
      <div>
        <h1 class="editorial-title">
          {{ scope === "mine" ? "My Access Keys" : "External AI & Access Keys" }}
        </h1>
        <p>
          {{
            scope === "mine"
              ? "Issue and manage personal scoped Bearer tokens for MCP clients, CLI tools, or scripts."
              : "Inspect and audit all scoped Bearer tokens across the organization, or issue lab service keys."
          }}
        </p>
      </div>
      <span class="badge badge-info">
        <RollingNumber :value="tokens.filter((t) => !t.revoked_at).length" /> active token(s)
      </span>
    </div>

    <Motion
      v-if="issuedSecret"
      as="div"
      class="card"
      style="border-color: var(--success); background: var(--success-soft); margin-bottom: 16px"
      :initial="{ opacity: 0, y: -10, scale: 0.985 }"
      :animate="{ opacity: 1, y: 0, scale: 1 }"
      :transition="{ duration: 0.32, ease: EASE_OUT_EXPO }"
    >
      <div class="card-header">
        <h3>Developer key · Copy before closing</h3>
        <div class="row-actions">
          <button type="button" class="btn btn-secondary btn-sm" @click="copyText(issuedSecret, 'key')">Copy key</button>
          <button type="button" class="btn btn-secondary btn-sm" @click="copyText(`Bearer ${issuedSecret}`, 'Bearer header')">
            <Copy :size="13" />
            <span>Copy Bearer Header</span>
          </button>
          <button type="button" class="btn btn-primary btn-sm" @click="copyText(mcpSnippet, 'MCP config JSON')">
            <Copy :size="13" />
            <span>Copy MCP JSON</span>
          </button>
        </div>
      </div>
      <button class="btn btn-secondary btn-sm" type="button" @click="issuedSecret = null">Done</button>
    </Motion>

    <details v-if="canIssue && !issuedSecret" class="card">
      <summary style="cursor: pointer; font-weight: 600">Create a developer key</summary>
      <p class="muted">For scripts, instruments and MCP clients. Choose only the projects and permissions they need. Invite people from Members.</p>
      <TokenGrantBuilder
        :organization-id="props.organizationId"
        :domains="props.domains"
        :projects="props.projects"
        @submit="onCreateToken"
      />
    </details>

    <section class="card" :style="canIssue ? 'margin-top: 16px' : undefined">
      <div class="card-header">
        <div>
          <h3>{{ scope === "mine" ? "My Issued Keys" : "Organization Access Keys & Passes" }}</h3>
          <span class="muted">Hover a row to reveal the hold-to-revoke guard (prevents accidental disconnects).</span>
        </div>
        <LoadingButton variant="secondary" size="sm" :loading="loading" @click="loadTokens">
          <RefreshCw :size="13" />
          <span>Refresh</span>
        </LoadingButton>
      </div>

      <SegmentedTabs
        :model-value="kindFilter"
        :tabs="kindFilterTabs"
        layout-id="tokens-kind-filter"
        @update:model-value="(v) => (kindFilter = v as typeof kindFilter)"
      />

      <div v-if="filteredTokens.length === 0" class="muted">
        {{ scope === "mine" ? "No matching personal access keys yet." : "No matching keys or passes issued in this organization yet." }}
      </div>
      <div v-else class="data-table-wrap">
        <table class="data-table" data-testid="issued-tokens-table">
          <thead>
            <tr>
              <th>Name &amp; Type</th>
              <th v-if="scope === 'all'">Owner</th>
              <th>Status</th>
              <th>Approval Policy</th>
              <th>Granted Domains</th>
              <th>Quota &amp; Expiry</th>
              <th>Created</th>
              <th>Action</th>
            </tr>
          </thead>
          <TransitionGroup tag="tbody" name="list-flow">
            <tr v-for="t in filteredTokens" :key="t.token_id">
              <td>
                <div class="row-actions" style="gap: 6px">
                  <strong>{{ t.name }}</strong>
                  <span class="badge badge-neutral">{{ humanizeVoucherKind(t.voucher_kind) }}</span>
                </div>
                <div v-if="showTechDetails" class="mono muted">{{ t.token_id }}</div>
              </td>
              <td v-if="scope === 'all'" class="muted" style="white-space: nowrap">
                {{ t.created_by || "—" }}
              </td>
              <td>
                <span
                  class="badge"
                  :class="t.revoked_at || isTokenExpired(t) ? 'badge-danger' : 'badge-success'"
                >
                  {{ t.revoked_at ? "Revoked" : isTokenExpired(t) ? "Expired" : "Active" }}
                </span>
              </td>
              <td :class="{ mono: showTechDetails }">
                {{
                  showTechDetails
                    ? `${t.grant.organization_access} · ceiling=${t.grant.direct_risk_ceiling}`
                    : `${humanizeAccessLevel(String(t.grant.organization_access ?? ""))} · ${humanizeRiskCeiling(String(t.grant.direct_risk_ceiling ?? ""))}`
                }}
              </td>
              <td :class="{ mono: showTechDetails }" style="max-width: 220px">
                {{ showTechDetails ? summarizeDomains(t.grant) : summarizeDomainsHuman(t.grant) }}
              </td>
              <td class="muted tabular" style="white-space: nowrap">
                <div v-if="tokenMaxCommits(t) != null">{{ t.commits_used ?? 0 }} / {{ tokenMaxCommits(t) }} runs</div>
                <div>{{ humanizeExpiry(tokenExpiresAt(t)) }}</div>
              </td>
              <td class="muted tabular" :class="{ mono: showTechDetails }" style="white-space: nowrap">
                {{ showTechDetails ? t.created_at.slice(0, 10) : humanizeDateTime(t.created_at) }}
              </td>
              <td>
                <div v-if="!t.revoked_at && !isTokenExpired(t)" class="hover-reveal">
                  <HoldConfirmButton
                    label="Hold Revoke"
                    holding-label="Revoking…"
                    variant="danger"
                    size="sm"
                    :loading="revokingId === t.token_id"
                    :test-id="`revoke-token-${t.token_id}`"
                    @confirm="onRevoke(t)"
                  />
                </div>
                <span v-else class="muted">—</span>
              </td>
            </tr>
          </TransitionGroup>
        </table>
      </div>
    </section>
  </div>
</template>
