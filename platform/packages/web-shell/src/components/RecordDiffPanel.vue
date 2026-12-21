<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { GitCompare, ShieldAlert, ShieldCheck } from "@lucide/vue";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import { invokeCommand } from "../api.js";
import { humanizeActor, humanizeDateTime, showTechDetails } from "../utils/humanize.js";
import UiSelect, { type UiSelectOption } from "./UiSelect.vue";
import WidgetSlot from "./WidgetSlot.vue";

const props = defineProps<{
  projectId: string;
  recordId: string;
  revisions: Array<Record<string, any>>;
  chainVerified: boolean;
  chainErrors: string[];
  protocolIr?: Record<string, any> | null;
  registry?: WidgetRegistry;
  registryRevision?: number;
  typeFallbacks?: Record<string, FallbackSpec>;
}>();

const varsById = computed(() => {
  const list = (props.protocolIr?.fields?.vars ?? []) as Array<Record<string, any>>;
  return new Map(list.map((v) => [v.id, v]));
});

function resolveDiffTypeUri(chg: Record<string, any>): string | null {
  const spec = varsById.value.get(chg.field_id);
  if (spec && typeof spec.type_uri === "string" && spec.kind !== "table") {
    return spec.type_uri;
  }
  const afterUri = chg.after && typeof chg.after === "object" ? chg.after.type_uri : null;
  if (typeof afterUri === "string") return afterUri;
  const beforeUri = chg.before && typeof chg.before === "object" ? chg.before.type_uri : null;
  if (typeof beforeUri === "string") return beforeUri;
  return null;
}

function shouldUseDiffWidget(chg: Record<string, any>): boolean {
  if (!props.registry) return false;
  const uri = resolveDiffTypeUri(chg);
  if (!uri) return false;
  return !uri.startsWith("airalogy.core/") || uri === "airalogy.core/file-ref" || uri === "airalogy.core/entity-ref" || uri === "airalogy.core/record-ref" || uri === "airalogy.core/json-object";
}

const fromRev = ref<number>(1);
const toRev = ref<number>(1);
const loading = ref(false);
const diffResult = ref<Record<string, any> | null>(null);
const diffError = ref<string | null>(null);

const revNumbers = computed(() =>
  props.revisions.map((r) => Number(r.revision)).sort((a, b) => a - b),
);

const revOptions = computed<UiSelectOption[]>(() =>
  revNumbers.value.map((n) => {
    const rev = props.revisions.find((r) => Number(r.revision) === n);
    const created = humanizeDateTime(rev?.audit?.created_at);
    return {
      value: n,
      label: `rev ${n}`,
      mono: true,
      badge: rev?.lifecycle_state === "committed" ? "Committed" : rev?.lifecycle_state === "voided" ? "Voided" : "Draft",
      badgeTone: rev?.lifecycle_state === "committed" ? "success" : rev?.lifecycle_state === "voided" ? "warm" : "neutral",
      subtitle: created || undefined,
    };
  }),
);

async function loadDiff() {
  if (!props.projectId || !props.recordId || revNumbers.value.length < 2) {
    diffResult.value = null;
    return;
  }
  loading.value = true;
  diffError.value = null;
  try {
    const res = await invokeCommand<Record<string, any>>("records.diff_revisions", {
      project_id: props.projectId,
      record_id: props.recordId,
      from_revision: fromRev.value,
      to_revision: toRev.value,
    });
    diffResult.value = res.result ?? null;
  } catch (err) {
    diffError.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.recordId, props.revisions.length],
  () => {
    const nums = revNumbers.value;
    if (nums.length >= 2) {
      toRev.value = nums[nums.length - 1]!;
      fromRev.value = nums[nums.length - 2]!;
      void loadDiff();
    } else if (nums.length === 1) {
      fromRev.value = nums[0]!;
      toRev.value = nums[0]!;
      diffResult.value = null;
    }
  },
  { immediate: true },
);

watch([fromRev, toRev], () => {
  if (revNumbers.value.length >= 2) {
    void loadDiff();
  }
});

function formatVal(val: any): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "string") {
    return val.length > 260 ? `${val.slice(0, 260)}… (${val.length} chars)` : val;
  }
  if (typeof val === "object") {
    if (val.type_uri === "airalogy.core/file-ref") {
      return `${val.artifact_id} (${val.media_type})`;
    }
    return JSON.stringify(val);
  }
  return String(val);
}
</script>

<template>
  <div class="diff-panel" data-testid="record-diff-panel">
    <!-- Revision Chain Verification Banner -->
    <div
      class="diff-chain-banner"
      :class="chainVerified ? 'is-ok' : 'is-bad'"
      data-testid="revision-chain-status"
    >
      <div class="row-actions">
        <ShieldCheck v-if="chainVerified" :size="16" />
        <ShieldAlert v-else :size="16" />
        <strong>
          {{
            chainVerified
              ? `Cryptographic Revision Chain Verified (${revisions.length} revision${revisions.length === 1 ? "" : "s"})`
              : "Revision Chain Verification Failed"
          }}
        </strong>
      </div>
      <span class="mono" style="font-size: 11.5px; opacity: 0.85">
        RFC 8785 JCS · parent_revision_digest linked
      </span>
    </div>

    <div v-if="chainErrors.length > 0" class="toast toast-error" style="margin-top: 10px">
      {{ chainErrors.join("; ") }}
    </div>

    <!-- Revision Timeline List -->
    <div class="diff-timeline">
      <div
        v-for="r in revisions"
        :key="r.revision"
        class="diff-timeline-item"
      >
        <div class="row-actions" style="justify-content: space-between">
          <div class="row-actions">
            <span class="eln-step-num">rev {{ r.revision }}</span>
            <span class="badge" :class="r.lifecycle_state === 'committed' ? 'badge-success' : 'badge-warn'">
              {{ r.lifecycle_state === "committed" ? "Committed" : r.lifecycle_state === "voided" ? "Voided" : "Draft" }}
            </span>
            <span class="muted" style="font-size: 12px">{{ humanizeActor(r.audit?.created_by) }}</span>
          </div>
          <span class="muted tabular" :class="{ mono: showTechDetails }" style="font-size: 11.5px">
            {{ showTechDetails ? r.audit?.created_at : humanizeDateTime(r.audit?.created_at) }}
          </span>
        </div>
        <div v-if="r.audit?.comment" style="font-size: 12.5px; margin-top: 4px; color: var(--text-primary)">
          {{ r.audit.comment }}
        </div>
        <div v-if="showTechDetails" class="mono muted" style="font-size: 11px; margin-top: 4px">
          rev: {{ String(r.integrity?.revision_digest ?? "").slice(0, 24) }}…
          <template v-if="r.audit?.parent_revision_digest">
            ← parent: {{ String(r.audit.parent_revision_digest).slice(0, 24) }}…
          </template>
          <template v-else> · genesis revision</template>
        </div>
      </div>
    </div>

    <!-- Comparison Controls -->
    <div v-if="revNumbers.length < 2" class="empty-state" style="padding: 24px">
      <h3 style="font-size: 15px">Only 1 revision recorded so far</h3>
      <p style="margin-bottom: 0">Click <strong>Revise</strong> or <strong>Resume Draft</strong> to create rev 2 and compare field-level diffs.</p>
    </div>

    <template v-else>
      <div class="diff-controls">
        <div class="row-actions">
          <GitCompare :size="15" />
          <strong style="font-size: 13px">Compare</strong>
          <UiSelect
            :model-value="fromRev"
            :options="revOptions"
            variant="pill"
            size="sm"
            mono
            :min-menu-width="190"
            aria-label="Base revision"
            test-id="diff-from-select"
            @update:model-value="(v) => (fromRev = Number(v))"
          />
          <span class="muted">→</span>
          <UiSelect
            :model-value="toRev"
            :options="revOptions"
            variant="pill"
            size="sm"
            mono
            :min-menu-width="190"
            aria-label="Target revision"
            test-id="diff-to-select"
            @update:model-value="(v) => (toRev = Number(v))"
          />
        </div>

        <div v-if="diffResult?.summary" class="row-actions">
          <span class="badge badge-info">{{ diffResult.summary.total_changes }} change(s)</span>
          <span v-if="diffResult.summary.data_changed" class="badge badge-warm">
            {{ diffResult.summary.data_changed }} data
          </span>
          <span v-if="diffResult.summary.derived_changed" class="badge badge-success">
            {{ diffResult.summary.derived_changed }} derived
          </span>
          <span v-if="diffResult.summary.artifacts_added" class="badge badge-info">
            +{{ diffResult.summary.artifacts_added }} artifact(s)
          </span>
        </div>
      </div>

      <div v-if="loading" class="muted" style="padding: 12px 0">Computing semantic revision diff…</div>
      <div v-else-if="diffError" class="toast toast-error">{{ diffError }}</div>

      <div v-else-if="diffResult" class="diff-sections">
        <div v-if="diffResult.summary.total_changes === 0" class="muted" style="padding: 12px 0">
          No content differences between rev {{ fromRev }} and rev {{ toRev }}.
        </div>

        <!-- Data Changes -->
        <section v-if="diffResult.data_changes?.length" class="diff-group">
          <h4 class="diff-group-title">User Data Changes ({{ diffResult.data_changes.length }})</h4>
          <div v-for="chg in diffResult.data_changes" :key="chg.field_id" class="diff-item-card" :data-diff-field="chg.field_id"
            :data-follow-ref="'field:' + chg.field_id" :data-follow-label="varsById.get(chg.field_id)?.label">
            <div class="row-actions" style="justify-content: space-between; margin-bottom: 6px">
              <div>
                <strong>{{ chg.label }}</strong>
                <span class="mono muted" style="margin-left: 6px">{{ chg.field_id }}</span>
              </div>
              <span class="badge" :class="chg.status === 'added' ? 'badge-success' : chg.status === 'removed' ? 'badge-danger' : 'badge-warm'">
                {{ chg.status }}
              </span>
            </div>

            <!-- Stable `_row_id`-keyed Table Diff -->
            <div v-if="chg.row_changes?.length" class="diff-table-rows">
              <div v-for="rc in chg.row_changes" :key="rc.row_id" class="diff-row-card">
                <div class="row-actions" style="margin-bottom: 4px">
                  <code class="mono">{{ rc.row_id }}</code>
                  <span class="badge" :class="rc.status === 'added' ? 'badge-success' : rc.status === 'removed' ? 'badge-danger' : 'badge-warm'">
                    row {{ rc.status }}
                  </span>
                </div>
                <div v-if="rc.cell_changes?.length" class="diff-cell-list">
                  <div v-for="cc in rc.cell_changes" :key="cc.column_id" class="diff-cell-line">
                    <span class="mono muted">{{ cc.column_id }}:</span>
                    <span class="diff-before mono">{{ formatVal(cc.before) }}</span>
                    <span>→</span>
                    <span class="diff-after mono">{{ formatVal(cc.after) }}</span>
                  </div>
                </div>
                <div v-else-if="rc.status === 'added'" class="diff-after mono" style="font-size: 11.5px">
                  {{ formatVal(rc.after) }}
                </div>
                <div v-else-if="rc.status === 'removed'" class="diff-before mono" style="font-size: 11.5px">
                  {{ formatVal(rc.before) }}
                </div>
              </div>
            </div>

            <!-- Plugin / Structured 4-Mode `diff` Widget -->
            <div v-else-if="shouldUseDiffWidget(chg) && registry" class="diff-widget-wrap">
              <WidgetSlot
                :registry="registry"
                :registry-revision="registryRevision ?? 0"
                :type-uri="resolveDiffTypeUri(chg)!"
                mode="diff"
                :readonly="true"
                :previous-value="chg.before"
                :model-value="chg.after"
                :params="varsById.get(chg.field_id)?.params ?? {}"
                :fallback="typeFallbacks?.[resolveDiffTypeUri(chg)!]"
              />
            </div>

            <!-- Scalar / Markdown Diff -->
            <div v-else class="diff-value-pair">
              <div class="diff-before mono">{{ formatVal(chg.before) }}</div>
              <div class="diff-after mono">{{ formatVal(chg.after) }}</div>
            </div>
          </div>
        </section>

        <!-- Derived Assigner Output Changes -->
        <section v-if="diffResult.derived_changes?.length" class="diff-group">
          <h4 class="diff-group-title">Derived Worker / Formula Outputs ({{ diffResult.derived_changes.length }})</h4>
          <div v-for="chg in diffResult.derived_changes" :key="chg.field_id" class="diff-item-card"
            :data-follow-ref="'field:' + chg.field_id" :data-follow-label="varsById.get(chg.field_id)?.label">
            <div class="row-actions" style="justify-content: space-between; margin-bottom: 4px">
              <strong class="mono">{{ chg.field_id }}</strong>
              <span class="badge badge-warm">{{ chg.status }}</span>
            </div>
            <div v-if="shouldUseDiffWidget(chg) && registry" class="diff-widget-wrap">
              <WidgetSlot
                :registry="registry"
                :registry-revision="registryRevision ?? 0"
                :type-uri="resolveDiffTypeUri(chg)!"
                mode="diff"
                :readonly="true"
                :previous-value="chg.before"
                :model-value="chg.after"
                :params="varsById.get(chg.field_id)?.params ?? {}"
                :fallback="typeFallbacks?.[resolveDiffTypeUri(chg)!]"
              />
            </div>
            <div v-else class="diff-value-pair">
              <div class="diff-before mono">{{ formatVal(chg.before) }}</div>
              <div class="diff-after mono">{{ formatVal(chg.after) }}</div>
            </div>
          </div>
        </section>

        <!-- Step & Check Changes -->
        <section v-if="diffResult.step_changes?.length || diffResult.check_changes?.length" class="diff-group">
          <h4 class="diff-group-title">Steps & Verification Checks</h4>
          <div v-for="s in diffResult.step_changes" :key="`s-${s.id}`" class="diff-item-card">
            <strong class="mono">step.{{ s.id }}</strong>
            <div class="diff-value-pair" style="margin-top: 4px">
              <div class="diff-before mono">{{ formatVal(s.before) }}</div>
              <div class="diff-after mono">{{ formatVal(s.after) }}</div>
            </div>
          </div>
          <div v-for="c in diffResult.check_changes" :key="`c-${c.id}`" class="diff-item-card">
            <strong class="mono">check.{{ c.id }}</strong>
            <div class="diff-value-pair" style="margin-top: 4px">
              <div class="diff-before mono">{{ formatVal(c.before) }}</div>
              <div class="diff-after mono">{{ formatVal(c.after) }}</div>
            </div>
          </div>
        </section>

        <!-- Artifact Changes -->
        <section v-if="diffResult.artifacts_added?.length || diffResult.artifacts_removed?.length" class="diff-group">
          <h4 class="diff-group-title">SHA-256 Artifacts</h4>
          <div class="row-actions" style="gap: 6px">
            <span v-for="a in diffResult.artifacts_added" :key="`add-${a.artifact_id}`" class="badge badge-success mono">
              + {{ a.filename }} ({{ a.artifact_id.slice(0, 14) }}…)
            </span>
            <span v-for="a in diffResult.artifacts_removed" :key="`rm-${a.artifact_id}`" class="badge badge-danger mono">
              − {{ a.filename }} ({{ a.artifact_id.slice(0, 14) }}…)
            </span>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>
