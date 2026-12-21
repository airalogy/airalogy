<script setup lang="ts">
import { computed, inject, nextTick, ref, watch } from "vue";
import {
  ArrowUpRight,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Pin,
  PinOff,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Wrench,
  Zap,
} from "@lucide/vue";
import { resolveIrTitle, type CaptureMode } from "@airalogy/spec";
import { canSegmentChoices, type FallbackSpec, type WidgetRegistry } from "@airalogy/plugin-sdk-web";
import { useArtifactManager } from "../../composables/useArtifactManager.js";
import { BENCHTOP_UTILITIES_KEY } from "../../composables/useBenchtopUtilities.js";
import { useRecordEvaluation } from "../../composables/useRecordEvaluation.js";
import { useRecordSubmission, type PreparedNotebookSubmitPayload } from "../../composables/useRecordSubmission.js";
import { isScalarOrObjectValidForCommit, useRecordValidation } from "../../composables/useRecordValidation.js";
import { localTimeInput, notebookTime } from "../../utils/notebookTime.js";
import { useRunSession } from "../../composables/useRunSession.js";
import { humanizeFieldLabel, humanizeTitle, showTechDetails } from "../../utils/humanize.js";
import UiSelect, { type UiSelectOption } from "../UiSelect.vue";
import WidgetSlot from "../WidgetSlot.vue";

const props = withDefaults(
  defineProps<{
    protocolIr: Record<string, any>;
    orgId: string;
    projectId: string;
    registry: WidgetRegistry;
    registryRevision?: number;
    typeFallbacks: Record<string, FallbackSpec>;
    savingDraft?: boolean;
    savingCommit?: boolean;
    defaultExpanded?: boolean;
  }>(),
  {
    savingDraft: false,
    savingCommit: false,
    defaultExpanded: true,
  },
);

const emit = defineEmits<{
  (
    e: "submit",
    payload: PreparedNotebookSubmitPayload,
    onDone: (committed: boolean) => void,
  ): void;
  (
    e: "openNotebook",
    seed: {
      data: Record<string, any>;
      steps: Record<string, { checked: boolean; annotation?: string | null }>;
      checks: Record<string, { checked: boolean; annotation?: string | null }>;
    },
  ): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const rootEl = ref<HTMLElement | null>(null);
const expanded = ref(props.defaultExpanded);
const showOptional = ref(false);
const pinnedFieldIds = ref<Set<string>>(new Set());
const pinSignoffs = ref(false);
const sessionLoggedCount = ref(0);
const captureMode = ref<CaptureMode>("retrospective");
const activeStageId = ref<string>("all");
const benchUtilities = inject(BENCHTOP_UTILITIES_KEY, null);

const emptyNodes = computed(() => []);

const session = useRunSession({
  protocolIr: () => props.protocolIr,
  mode: () => "entry",
  projectId: () => props.projectId,
  initialData: () => undefined,
  initialSteps: () => undefined,
  initialChecks: () => undefined,
  initialDerived: () => undefined,
  initialProvenance: () => undefined,
  initialArtifacts: () => undefined,
  initialExtensionData: () => undefined,
  editingRevision: () => null,
  recordMeta: () => null,
});

const {
  irVars,
  irSteps,
  irChecks,
  autoReadonlyTopIds,
  formData,
  formSteps,
  formChecks,
  defaultValueForField,
} = session;

const evaluation = useRecordEvaluation(session, {
  mode: () => "entry",
  initialDerived: () => undefined,
});

const validation = useRecordValidation(session, evaluation, {
  mode: () => "entry",
  notebookNodes: emptyNodes,
  isComputing: () => false,
  recordMeta: () => null,
  integrityVerified: () => null,
  chainVerified: () => null,
});

const submission = useRecordSubmission(session, evaluation);

const artifacts = useArtifactManager(session, evaluation, {
  mode: () => "entry",
  orgId: () => props.orgId,
  projectId: () => props.projectId,
  initialDerived: () => undefined,
  notebookNodes: emptyNodes,
  notify: (level, msg) => emit("notify", level, msg),
});

const { widgetHostAdapter } = artifacts;
const { assayKpis, formatMetricVal, markFieldOverridden } = evaluation;
const { guardFailures } = validation;

const CORE_INLINE_TYPES = new Set([
  "airalogy.core/string",
  "airalogy.core/integer",
  "airalogy.core/decimal",
  "airalogy.core/boolean",
  "airalogy.core/enum",
  "airalogy.core/datetime",
]);

const ROLE_ORDER: Record<string, number> = {
  context: 0,
  lineage: 1,
  input: 2,
  observation: 3,
  verdict: 4,
};

const ROLE_BADGE_LABELS: Record<string, string> = {
  context: "Context",
  lineage: "Lineage",
  input: "Input",
  observation: "Observation",
};

const irStages = computed<Array<Record<string, any>>>(() =>
  Array.isArray(props.protocolIr?.stages) ? (props.protocolIr.stages as Array<Record<string, any>>) : [],
);
const isMultiStage = computed(() => irStages.value.length > 1);
const irUtilities = computed<Array<Record<string, any>>>(() =>
  Array.isArray(props.protocolIr?.fields?.utilities)
    ? (props.protocolIr.fields.utilities as Array<Record<string, any>>)
    : [],
);

function isUtilityDisguisedVar(v: Record<string, any>): boolean {
  const uri = String(v.type_uri ?? "");
  return uri.startsWith("airalogy.timer/") || uri.startsWith("airalogy.quiz/");
}

function isCompactInputVar(v: Record<string, any>): boolean {
  if (autoReadonlyTopIds.value.has(v.id)) return false;
  if (v.kind === "table") return false;
  if (isUtilityDisguisedVar(v)) return false;
  return true;
}

function matchesActiveStage(item: Record<string, any>): boolean {
  if (!isMultiStage.value || activeStageId.value === "all") return true;
  const fallbackStage = String(irStages.value[0]?.id ?? "");
  return String(item.stage_id ?? fallbackStage) === activeStageId.value;
}

const editableInputVars = computed(() =>
  irVars.value
    .filter((v) => isCompactInputVar(v) && matchesActiveStage(v))
    .slice()
    .sort((a, b) => (ROLE_ORDER[String(a.role ?? "observation")] ?? 3) - (ROLE_ORDER[String(b.role ?? "observation")] ?? 3)),
);
const requiredInputVars = computed(() => editableInputVars.value.filter((v) => v.required !== false));
const optionalInputVars = computed(() => editableInputVars.value.filter((v) => v.required === false));
const requiredTableVars = computed(() =>
  irVars.value.filter(
    (v) =>
      v.kind === "table" &&
      v.required !== false &&
      !autoReadonlyTopIds.value.has(v.id) &&
      matchesActiveStage(v),
  ),
);
const hasManualWorkerAssigner = computed(
  () => evaluation.pythonWorkerNodes.value.length > 0 || evaluation.remoteJobNodes.value.length > 0,
);

const visibleInputVars = computed(() => {
  if (requiredInputVars.value.length === 0) return editableInputVars.value;
  return showOptional.value ? editableInputVars.value : requiredInputVars.value;
});

const requiredChecks = computed(() =>
  irChecks.value.filter((c) => c.required === true && matchesActiveStage(c)),
);
const failedCheck = computed(() => requiredChecks.value.find((c) => guardFailures.value.has(c.id)));
const requiredSteps = computed(() =>
  irSteps.value.filter((s) => s.checkable !== false && s.required_check === true && matchesActiveStage(s)),
);
const hasRequiredSignoffs = computed(
  () => captureMode.value === "guided" && (requiredChecks.value.length > 0 || requiredSteps.value.length > 0),
);

const activeStageMeta = computed(() =>
  isMultiStage.value && activeStageId.value !== "all"
    ? irStages.value.find((s) => String(s.id) === activeStageId.value) ?? null
    : null,
);

const quickReadiness = computed(() => {
  const reqVars = requiredInputVars.value;
  let done = 0;
  for (const v of reqVars) {
    const val = formData[v.id];
    if (isScalarOrObjectValidForCommit(v, val)) done += 1;
  }
  let total = reqVars.length;
  if (captureMode.value === "guided") {
    for (const s of requiredSteps.value) {
      total += 1;
      if (formSteps[s.id]?.checked) done += 1;
    }
    for (const c of requiredChecks.value) {
      total += 1;
      if (formChecks[c.id]?.checked && !guardFailures.value.has(c.id)) done += 1;
    }
  }
  return { done, total, complete: done >= total };
});

const isBusy = computed(() => props.savingDraft || props.savingCommit);

const canDirectCommit = computed(
  () =>
    !isBusy.value &&
    !failedCheck.value &&
    quickReadiness.value.complete &&
    requiredTableVars.value.length === 0 &&
    !hasManualWorkerAssigner.value,
);

function seedInitialStageAndPins() {
  const stages = irStages.value;
  activeStageId.value = stages.length > 1 ? String(stages[0]!.id) : "all";
  const nextPins = new Set<string>();
  for (const v of irVars.value) {
    if (v.role === "context") nextPins.add(String(v.id));
  }
  pinnedFieldIds.value = nextPins;
  pinSignoffs.value = false;
  showOptional.value = false;
  sessionLoggedCount.value = 0;
}

watch(
  () => `${props.projectId}:${props.protocolIr?.protocol?.id ?? ""}:${props.protocolIr?.protocol?.version ?? ""}`,
  () => {
    seedInitialStageAndPins();
  },
  { immediate: true },
);

function fieldLabel(v: Record<string, any>): string {
  return humanizeFieldLabel(resolveIrTitle(v), showTechDetails.value);
}

function stageVarCount(stageId: string): number {
  const fallbackStage = String(irStages.value[0]?.id ?? "");
  return irVars.value.filter(
    (v) => isCompactInputVar(v) && String(v.stage_id ?? fallbackStage) === stageId,
  ).length;
}

function fieldHint(v: Record<string, any>): string {
  const parts: string[] = [];
  const p = v.params ?? {};
  if (typeof p.unit === "string" && p.unit.trim()) parts.push(p.unit.trim());
  if (typeof p.min === "number" && typeof p.max === "number") parts.push(`${p.min}–${p.max}`);
  else if (typeof p.min === "number") parts.push(`≥ ${p.min}`);
  else if (typeof p.max === "number") parts.push(`≤ ${p.max}`);
  return parts.join(" · ");
}

function enumOptionsFor(v: Record<string, any>): UiSelectOption[] {
  const raw = Array.isArray(v.params?.values)
    ? v.params.values
    : Array.isArray(v.params?.enum)
      ? v.params.enum
      : [];
  return raw.map((val: unknown) => ({ value: String(val), label: String(val) }));
}

function isSegmentedEnum(v: Record<string, any>): boolean {
  if (v.type_uri !== "airalogy.core/enum") return false;
  return canSegmentChoices(enumOptionsFor(v));
}

function isPinned(fieldId: string): boolean {
  return pinnedFieldIds.value.has(fieldId);
}

function togglePin(fieldId: string) {
  const next = new Set(pinnedFieldIds.value);
  if (next.has(fieldId)) next.delete(fieldId);
  else next.add(fieldId);
  pinnedFieldIds.value = next;
}

function isNativeControl(v: Record<string, any>): boolean {
  return CORE_INLINE_TYPES.has(String(v.type_uri ?? ""));
}

function onNumberInput(fieldId: string, ev: Event) {
  const raw = (ev.target as HTMLInputElement).value.trim();
  if (raw === "") {
    formData[fieldId] = null;
  } else {
    const num = Number(raw);
    formData[fieldId] = Number.isFinite(num) ? num : null;
  }
  markFieldOverridden(fieldId);
}

function onTextInput(fieldId: string, ev: Event) {
  formData[fieldId] = (ev.target as HTMLInputElement).value;
  markFieldOverridden(fieldId);
}

function onEnumChange(fieldId: string, val: string | number) {
  formData[fieldId] = String(val);
  markFieldOverridden(fieldId);
}

function onBooleanSelect(fieldId: string, val: boolean) {
  formData[fieldId] = val;
  markFieldOverridden(fieldId);
}

function onWidgetUpdate(fieldId: string, val: unknown) {
  formData[fieldId] = val;
  markFieldOverridden(fieldId);
}

function resetUnpinnedFields() {
  for (const v of editableInputVars.value) {
    if (pinnedFieldIds.value.has(v.id)) continue;
    formData[v.id] = defaultValueForField(v);
  }
  if (!pinSignoffs.value) {
    for (const c of requiredChecks.value) {
      if (formChecks[c.id]) formChecks[c.id]!.checked = false;
    }
    for (const s of requiredSteps.value) {
      if (formSteps[s.id]) formSteps[s.id]!.checked = false;
    }
  }
}

function focusFirstUnpinnedField() {
  void nextTick(() => {
    const root = rootEl.value;
    if (!root) return;
    for (const v of visibleInputVars.value) {
      if (pinnedFieldIds.value.has(v.id)) continue;
      const cell = root.querySelector<HTMLElement>(`[data-quick-field="${v.id}"]`);
      const focusable = cell?.querySelector<HTMLElement>("input, button.ui-select-trigger");
      if (focusable) {
        focusable.focus();
        return;
      }
    }
  });
}

function submitQuick(lifecycleState: "draft" | "committed") {
  if (isBusy.value) return;
  if (lifecycleState === "committed" && !canDirectCommit.value) {
    emit(
      "notify",
      "info",
      "Complete all required inputs for this stage first, or save as a draft.",
    );
    return;
  }
  const sealStageId =
    lifecycleState === "committed" && activeStageMeta.value ? String(activeStageMeta.value.id) : null;
  const effectiveState =
    sealStageId && isMultiStage.value ? "in_progress" : lifecycleState;
  const payload = submission.buildSubmitPayload(effectiveState, {
    captureMode: captureMode.value,
    sealStageId,
  });
  emit("submit", payload, (ok) => {
    if (!ok) return;
    sessionLoggedCount.value += 1;
    resetUnpinnedFields();
    focusFirstUnpinnedField();
  });
}

function onSegmentKey(ev: KeyboardEvent) {
  if (ev.isComposing || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(ev.key)) return;
  const group = ev.currentTarget as HTMLElement;
  const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>("button:enabled"));
  const current = buttons.findIndex((button) => button === ev.target);
  if (current < 0) return;
  ev.preventDefault();
  const step = ev.key === "ArrowRight" || ev.key === "ArrowDown" ? 1 : -1;
  const next = buttons[(current + step + buttons.length) % buttons.length];
  next?.focus();
  next?.click();
}

function onKeydown(ev: KeyboardEvent) {
  if (ev.isComposing) return;
  if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
    ev.preventDefault();
    submitQuick(canDirectCommit.value ? "committed" : "draft");
  }
}

function handoffToNotebook() {
  emit("openNotebook", {
    data: submission.buildCleanData(),
    steps: Object.fromEntries(
      Object.entries(formSteps).map(([k, s]) => [k, { checked: s.checked, annotation: s.annotation || null }]),
    ),
    checks: Object.fromEntries(
      Object.entries(formChecks).map(([k, c]) => [k, { checked: c.checked, annotation: c.annotation || null }]),
    ),
  });
}
</script>

<template>
  <section
    ref="rootEl"
    class="quick-log-sheet"
    data-testid="quick-record-entry-bar"
    @keydown="onKeydown"
  >
    <div class="quick-log-head">
      <div class="quick-log-head-left">
        <span class="quick-log-title">
          <Zap :size="14" />
          <strong>Quick Log</strong>
        </span>
        <span class="quick-log-readiness tabular">
          {{ quickReadiness.done }}/{{ quickReadiness.total }} ready
        </span>
        <span
          v-if="sessionLoggedCount > 0"
          class="badge badge-success tabular"
          data-testid="quick-log-session-count"
        >
          +{{ sessionLoggedCount }} logged
        </span>
        <template v-if="assayKpis.length > 0 && (expanded || assayKpis.some((k) => k.state !== 'standby'))">
          <span
            v-for="kpi in assayKpis.slice(0, 3)"
            :key="kpi.id"
            class="quick-log-kpi tabular"
            :class="`is-${kpi.state}`"
          >
            <span class="quick-log-kpi-label">{{ humanizeFieldLabel(kpi.label, showTechDetails) }}</span>
            <strong>{{ kpi.state === "standby" ? "—" : formatMetricVal(kpi.value, kpi.fieldSpec) }}</strong>
            <span v-if="kpi.unit && kpi.state !== 'standby'" class="quick-log-kpi-unit">{{ kpi.unit }}</span>
          </span>
        </template>
      </div>

      <div class="quick-log-head-right">
        <button
          v-if="expanded"
          type="button"
          class="btn btn-secondary btn-sm"
          data-testid="quick-log-capture-mode-toggle"
          :title="captureMode === 'retrospective' ? 'Retrospective mode: fast data logging without SOP checkboxes. Click to switch to Guided SOP mode.' : 'Guided SOP mode: enforces required procedural checks.'"
          @click="captureMode = captureMode === 'retrospective' ? 'guided' : 'retrospective'"
        >
          <span>{{ captureMode === "retrospective" ? "Fast Data Log" : "Guided SOP" }}</span>
        </button>

        <button
          v-if="expanded && optionalInputVars.length > 0 && requiredInputVars.length > 0"
          type="button"
          class="btn btn-secondary btn-sm"
          data-testid="quick-log-toggle-optional"
          @click="showOptional = !showOptional"
        >
          <SlidersHorizontal :size="12" />
          <span>{{ showOptional ? "Required only" : `+${optionalInputVars.length} optional` }}</span>
        </button>

        <button
          type="button"
          class="btn btn-secondary btn-sm"
          data-testid="quick-log-open-notebook"
          title="Transfer current values into the full protocol notebook"
          @click="handoffToNotebook"
        >
          <span>Full Notebook</span>
          <ArrowUpRight :size="12" />
        </button>

        <button
          type="button"
          class="btn btn-secondary btn-sm"
          :title="expanded ? 'Collapse Quick Log' : 'Expand Quick Log'"
          :aria-expanded="expanded"
          data-testid="quick-log-collapse-btn"
          @click="expanded = !expanded"
        >
          <ChevronUp v-if="expanded" :size="14" />
          <ChevronDown v-else :size="14" />
          <span>{{ expanded ? "Hide" : "Quick Log" }}</span>
        </button>
      </div>
    </div>

    <div v-if="expanded" class="quick-log-body">
      <!-- Temporal Multi-Stage Focus Track (reduces 18+ flat fields down to 2-5 per stage) -->
      <div v-if="isMultiStage" class="quick-log-stages" data-testid="quick-log-stage-track">
        <span class="quick-log-stages-label">
          <CalendarClock :size="12" />
          <span>Stage</span>
        </span>
        <div class="quick-log-stage-pills" role="tablist">
          <button
            v-for="(st, idx) in irStages"
            :key="st.id"
            type="button"
            class="quick-log-stage-pill tabular"
            :class="{ active: activeStageId === st.id }"
            :data-testid="`quick-stage-${st.id}`"
            @click="activeStageId = String(st.id)"
          >
            <span>{{ st.ordinal ?? idx + 1 }}. {{ String(st.title ?? "").replace(/^\d+\.\s*/, "") }}</span>
            <span class="quick-log-stage-cnt">{{ stageVarCount(String(st.id)) }}</span>
          </button>
          <button
            type="button"
            class="quick-log-stage-pill"
            :class="{ active: activeStageId === 'all' }"
            data-testid="quick-stage-all"
            @click="activeStageId = 'all'"
          >
            All Stages
          </button>
        </div>
      </div>

      <!-- Optional Non-Blocking Benchtop Utilities Linked to Protocol -->
      <div v-if="irUtilities.length > 0" class="quick-log-utils-strip">
        <span class="quick-log-stages-label">
          <Wrench :size="12" />
          <span>Bench Tools</span>
        </span>
        <button
          v-for="u in irUtilities"
          :key="u.id"
          type="button"
          class="quick-log-util-chip"
          :title="`Open ${u.title} as a floating benchtop tool`"
          @click="benchUtilities?.openUtility(String(u.utility_uri), u.preset_config ?? {}, String(u.title ?? u.id), u.stage_id ?? null)"
        >
          <Wrench :size="11" />
          <span>{{ u.title }}</span>
        </button>
      </div>

      <div
        v-if="requiredTableVars.length > 0 || hasManualWorkerAssigner"
        class="quick-log-handoff-note"
        data-testid="quick-log-complex-hint"
      >
        <span>
          This protocol requires
          {{
            requiredTableVars.length > 0 && hasManualWorkerAssigner
              ? "table rows and compute steps"
              : requiredTableVars.length > 0
                ? "structured table rows"
                : "manual computation"
          }}
          before commit. Fill scalar values here, save a draft, or continue in Full Notebook.
        </span>
      </div>

      <div v-if="visibleInputVars.length > 0" class="quick-log-grid">
        <div
          v-for="v in visibleInputVars"
          :key="v.id"
          class="quick-log-field"
          :class="{ 'is-widget': !isNativeControl(v), 'is-pinned': isPinned(v.id) }"
          :data-quick-field="v.id"
        >
          <div class="quick-log-field-head">
            <label class="quick-log-label" :for="`ql_${v.id}`">
              <span>{{ fieldLabel(v) }}</span>
              <span v-if="v.required !== false" class="quick-log-req" aria-hidden="true">*</span>
              <span v-if="v.role && ROLE_BADGE_LABELS[v.role]" class="quick-log-role-tag">
                {{ ROLE_BADGE_LABELS[v.role] }}
              </span>
              <span v-if="fieldHint(v)" class="quick-log-unit tabular">{{ fieldHint(v) }}</span>
            </label>
            <button
              type="button"
              class="quick-log-pin"
              :class="{ active: isPinned(v.id) }"
              :aria-pressed="isPinned(v.id)"
              :title="isPinned(v.id) ? 'Pinned: value kept for next entry' : 'Pin value to reuse on next entry'"
              :data-testid="`quick-pin-${v.id}`"
              @click="togglePin(v.id)"
            >
              <Pin v-if="isPinned(v.id)" :size="11" />
              <PinOff v-else :size="11" />
            </button>
          </div>

          <!-- Enum (2-4 short options -> Tactile Segmented Pills per design.md §5; 5+ -> UiSelect) -->
          <div
            v-if="isSegmentedEnum(v)"
            class="quick-log-bool-seg"
            role="radiogroup"
            @keydown="onSegmentKey"
            :aria-label="fieldLabel(v)"
            :data-testid="`quick-input-${v.id}`"
          >
            <button
              v-for="opt in enumOptionsFor(v)"
              :key="opt.value"
              type="button"
              class="quick-log-bool-btn"
              role="radio"
              :class="{ active: String(formData[v.id] ?? '') === opt.value }"
              :aria-checked="String(formData[v.id] ?? '') === opt.value"
              :data-testid="`quick-input-${v.id}-opt-${opt.value}`"
              @click="onEnumChange(v.id, opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>

          <UiSelect
            v-else-if="v.type_uri === 'airalogy.core/enum'"
            :model-value="String(formData[v.id] ?? '')"
            :options="enumOptionsFor(v)"
            placeholder="Select…"
            size="sm"
            :aria-label="fieldLabel(v)"
            :test-id="`quick-input-${v.id}`"
            @update:model-value="(val) => onEnumChange(v.id, val)"
          />

          <!-- Boolean -> Tactile 2-option Segmented Toggle -->
          <div
            v-else-if="v.type_uri === 'airalogy.core/boolean'"
            class="quick-log-bool-seg"
            role="radiogroup"
            @keydown="onSegmentKey"
            :aria-label="fieldLabel(v)"
          >
            <button
              type="button"
              class="quick-log-bool-btn"
              role="radio"
              :class="{ active: formData[v.id] === true }"
              :aria-checked="formData[v.id] === true"
              :data-testid="`quick-input-${v.id}-true`"
              @click="onBooleanSelect(v.id, true)"
            >
              Yes
            </button>
            <button
              type="button"
              class="quick-log-bool-btn"
              role="radio"
              :class="{ active: formData[v.id] === false }"
              :aria-checked="formData[v.id] === false"
              :data-testid="`quick-input-${v.id}-false`"
              @click="onBooleanSelect(v.id, false)"
            >
              No
            </button>
          </div>

          <!-- Integer / Decimal -->
          <input
            v-else-if="v.type_uri === 'airalogy.core/integer' || v.type_uri === 'airalogy.core/decimal'"
            :id="`ql_${v.id}`"
            type="number"
            class="input quick-log-input tabular"
            :step="v.type_uri === 'airalogy.core/integer' ? '1' : 'any'"
            :min="typeof v.params?.min === 'number' ? v.params.min : undefined"
            :max="typeof v.params?.max === 'number' ? v.params.max : undefined"
            :value="formData[v.id] ?? ''"
            :placeholder="fieldHint(v) || '0'"
            :data-testid="`quick-input-${v.id}`"
            @input="onNumberInput(v.id, $event)"
          />

          <!-- Datetime -->
          <input
            v-else-if="v.type_uri === 'airalogy.core/datetime'"
            :id="`ql_${v.id}`"
            type="datetime-local"
            class="input quick-log-input tabular"
            step="1"
            :value="localTimeInput(formData[v.id])"
            :data-testid="`quick-input-${v.id}`"
            @input="onWidgetUpdate(v.id, notebookTime(($event.target as HTMLInputElement).value))"
          />

          <!-- Plain String -->
          <input
            v-else-if="v.type_uri === 'airalogy.core/string'"
            :id="`ql_${v.id}`"
            type="text"
            class="input quick-log-input"
            :value="String(formData[v.id] ?? '')"
            placeholder="Enter value…"
            :data-testid="`quick-input-${v.id}`"
            @input="onTextInput(v.id, $event)"
          />

          <!-- Entity Ref, Measurement Reading, File Ref, or Plugin Widget -->
          <div v-else class="quick-log-widget-wrap">
            <WidgetSlot
              :registry="registry"
              :registry-revision="registryRevision"
              :type-uri="v.type_uri"
              mode="editor"
              intent="edit"
              density="inline"
              :readonly="false"
              :label="fieldLabel(v)"
              :ui="v.ui"
              :model-value="formData[v.id]"
              :params="v.params"
              :fallback="typeFallbacks[v.type_uri]"
              :host="widgetHostAdapter"
              @update:model-value="(val) => onWidgetUpdate(v.id, val)"
            />
          </div>
        </div>
      </div>

      <!-- Compact Required Sign-Offs Row -->
      <div v-if="hasRequiredSignoffs" class="quick-log-signoffs">
        <span class="quick-log-signoffs-label">Required checks</span>
        <div class="quick-log-signoffs-list">
          <label
            v-for="s in requiredSteps"
            :key="`step_${s.id}`"
            class="quick-log-check-pill"
            :class="{ checked: formSteps[s.id]?.checked }"
          >
            <input
              type="checkbox"
              :checked="Boolean(formSteps[s.id]?.checked)"
              :data-testid="`quick-step-${s.id}`"
              @change="formSteps[s.id] && (formSteps[s.id]!.checked = ($event.target as HTMLInputElement).checked)"
            />
            <span>{{ humanizeTitle(String(s.title || s.id), showTechDetails) }}</span>
          </label>
          <label
            v-for="c in requiredChecks"
            :key="`chk_${c.id}`"
            class="quick-log-check-pill"
            :class="{ checked: formChecks[c.id]?.checked && !guardFailures.has(c.id) }"
          >
            <input
              type="checkbox"
              :checked="Boolean(formChecks[c.id]?.checked)"
              :data-testid="`quick-check-${c.id}`"
              @change="formChecks[c.id] && (formChecks[c.id]!.checked = ($event.target as HTMLInputElement).checked)"
            />
            <span>{{ humanizeTitle(resolveIrTitle(c), showTechDetails) }}</span>
          </label>
        </div>
        <button
          type="button"
          class="quick-log-pin"
          :class="{ active: pinSignoffs }"
          :aria-pressed="pinSignoffs"
          :title="pinSignoffs ? 'Checks kept across entries' : 'Keep checks ticked for next entry'"
          data-testid="quick-pin-signoffs"
          @click="pinSignoffs = !pinSignoffs"
        >
          <Pin v-if="pinSignoffs" :size="11" />
          <PinOff v-else :size="11" />
        </button>
      </div>

      <p v-if="failedCheck && (quickReadiness.complete || formChecks[failedCheck.id]?.checked)" role="alert" style="color: var(--danger)">
        {{ guardFailures.get(failedCheck.id) }}
      </p>
      <div class="quick-log-footer">
        <span class="quick-log-shortcut muted">
          Pin repeating context fields to carry them over · Press ⌘↵ to log &amp; continue
        </span>
        <div class="quick-log-actions">
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            :disabled="isBusy"
            title="Clear unpinned fields"
            data-testid="quick-log-clear-btn"
            @click="resetUnpinnedFields"
          >
            <RotateCcw :size="12" />
            <span>Clear</span>
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            :disabled="isBusy"
            data-testid="quick-log-draft-btn"
            @click="submitQuick('draft')"
          >
            <span>{{ savingDraft ? "Saving…" : "Save Draft" }}</span>
          </button>
          <button
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="!canDirectCommit"
            data-testid="quick-log-commit-btn"
            @click="submitQuick('committed')"
          >
            <Send :size="12" />
            <span>
              {{
                savingCommit
                  ? "Logging…"
                  : activeStageMeta
                    ? `Seal Stage ${activeStageMeta.ordinal ?? 1} & Next`
                    : "Commit & Next"
              }}
            </span>
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.quick-log-sheet {
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-sm);
  margin-bottom: 14px;
  overflow: hidden;
}

.quick-log-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 14px;
  background: var(--paper-warm);
  border-bottom: 1px solid var(--border-subtle);
}

.quick-log-head-left,
.quick-log-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.quick-log-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-primary);
}

.quick-log-readiness {
  font-size: 11.5px;
  color: var(--text-muted);
}

.quick-log-kpi {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  background: var(--paper-anodized);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}

.quick-log-kpi strong {
  font-weight: 650;
  color: var(--text-primary);
}

.quick-log-stages {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--border-subtle);
}
.quick-log-stages-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
}
.quick-log-stage-pills {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 2px;
  border-radius: var(--radius-control);
  background: var(--paper-anodized);
}
.quick-log-stage-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font: 560 12px/1 var(--font-sans);
  cursor: pointer;
}
.quick-log-stage-pill.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}
.quick-log-stage-cnt {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-muted);
}
.quick-log-utils-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.quick-log-util-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px dashed var(--border-strong);
  background: var(--paper-warm);
  color: var(--text-secondary);
  font: 560 11.5px/1 var(--font-sans);
  cursor: pointer;
}
.quick-log-util-chip:hover {
  background: var(--paper-anodized);
  color: var(--text-primary);
}
.quick-log-role-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--paper-anodized);
  color: var(--text-muted);
  flex-shrink: 0;
  white-space: nowrap;
}

.quick-log-kpi.is-pass {
  background: var(--success-soft);
  border-color: rgba(4, 120, 87, 0.22);
}

.quick-log-kpi.is-pass strong {
  color: var(--success);
}

.quick-log-kpi.is-fail {
  background: var(--danger-soft);
  border-color: rgba(185, 28, 28, 0.22);
}

.quick-log-kpi.is-fail strong {
  color: var(--danger);
}

.quick-log-kpi-label {
  color: var(--text-muted);
}

.quick-log-kpi-unit {
  color: var(--text-muted);
  font-size: 10.5px;
}

.quick-log-body {
  padding: 12px 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.quick-log-handoff-note {
  padding: 8px 11px;
  border-radius: var(--radius-sm);
  background: var(--warn-soft);
  border: 1px solid rgba(180, 83, 9, 0.22);
  color: var(--warn);
  font-size: 12px;
  line-height: 1.45;
}

.quick-log-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
  gap: 10px 14px;
  align-items: end;
}

.quick-log-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.quick-log-field.is-widget {
  grid-column: span 1;
}

.quick-log-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.quick-log-label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 5px;
  font-size: 12px;
  font-weight: 560;
  line-height: 1.3;
  color: var(--text-secondary);
  min-width: 0;
}

.quick-log-req {
  color: var(--braun-orange);
  font-weight: 700;
}

.quick-log-unit {
  font-size: 11px;
  font-weight: 450;
  color: var(--text-muted);
  flex-shrink: 0;
  white-space: nowrap;
}

.quick-log-pin {
  appearance: none;
  background: transparent;
  border: 1px solid transparent;
  color: var(--text-muted);
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  opacity: 0.55;
  transition: opacity 120ms ease, background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.quick-log-field:hover .quick-log-pin,
.quick-log-pin:focus-visible,
.quick-log-pin.active {
  opacity: 1;
}

.quick-log-pin:hover {
  background: var(--paper-anodized);
  color: var(--text-primary);
}

.quick-log-pin.active {
  background: rgba(15, 118, 110, 0.1);
  border-color: rgba(15, 118, 110, 0.25);
  color: var(--accent-teal);
}

.quick-log-field.is-pinned .quick-log-input {
  border-color: rgba(15, 118, 110, 0.35);
  background: var(--paper-warm);
}

.quick-log-input {
  height: 32px;
  padding: 0 10px;
  font-size: 13px;
}

.quick-log-bool-seg {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  padding: 2px;
  min-height: 32px;
  border-radius: var(--radius-control);
  background: var(--paper-anodized);
  border: 1px solid var(--border-subtle);
}

.quick-log-bool-btn {
  appearance: none;
  flex: 1 1 auto;
  min-height: 26px;
  padding: 2px 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 560;
  white-space: normal;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

@media (pointer: coarse) {
  .quick-log-bool-btn { min-height: 36px; }
}

.quick-log-bool-btn.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

.quick-log-widget-wrap {
  min-width: 0;
}

.quick-log-signoffs {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.quick-log-signoffs-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  white-space: nowrap;
}

.quick-log-signoffs-list {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex: 1 1 auto;
}

.quick-log-check-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  font-size: 12px;
  color: var(--text-primary);
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.quick-log-check-pill.checked {
  background: var(--success-soft);
  border-color: rgba(4, 120, 87, 0.25);
  color: var(--success);
}

.quick-log-check-pill input {
  accent-color: var(--success);
  margin: 0;
}

.quick-log-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.quick-log-shortcut {
  font-size: 11.5px;
}

.quick-log-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-left: auto;
}
</style>
