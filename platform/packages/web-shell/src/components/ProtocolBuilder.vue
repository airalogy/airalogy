<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId } from "vue";
import {
  ArrowDown,
  ArrowUp,
  Blocks,
  CheckSquare,
  RotateCcw,
  FileText,
  FileUp,
  Hash,
  Image as ImageIcon,
  Link2,
  ListFilter,
  Plus,
  Table2,
  Type,
  X,
} from "@lucide/vue";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import { uploadArtifactApi } from "../api.js";
import {
  newEntry,
  newPlugin,
  newStep,
  type Entry,
  type Guide,
  type PluginOption,
} from "../utils/protocolBuilder.js";
import BlockInspectorPanel from "./protocols/BlockInspectorPanel.vue";
import ComponentLibraryModal from "./protocols/ComponentLibraryModal.vue";
import { useCanvasPreview } from "../composables/useCanvasPreview.js";
import { entryHistorySetting, isNumeric } from "../utils/notebookEntry.js";
import NotebookEntryInput from "./NotebookEntryInput.vue";
import NotebookEntryTools from "./NotebookEntryTools.vue";
import UiSelect from "./UiSelect.vue";
import WidgetSlot from "./WidgetSlot.vue";

const model = defineModel<Guide>({ required: true });
const guide = computed(() => reactive(model.value));
const props = withDefaults(
  defineProps<{
    orgId?: string;
    projectId?: string;
    plugins: PluginOption[];
    registry?: WidgetRegistry;
    registryRevision?: number;
    typeFallbacks?: Record<string, FallbackSpec>;
    draftLiveIr?: Record<string, any>;
    recentValues?: Map<string, string[]>;
    historyVersion?: string;
    outlineOpen?: boolean;
  }>(),
  {
    outlineOpen: false,
  },
);

const emit = defineEmits<{
  (e: "closeOutline"): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const brokenStepFigures = reactive<Record<string, boolean>>({});
const uploadingProseStepId = ref("");

interface StepProseFigure {
  rawToken: string;
  alt: string;
  src: string;
}

function extractStepFigures(instructions: string): StepProseFigure[] {
  if (!instructions || !instructions.includes("![")) return [];
  const out: StepProseFigure[] = [];
  const re = /!\[([^\]\n]*)\]\(([^)\n]+)\)/g;
  for (const m of instructions.matchAll(re)) {
    const src = (m[2] ?? "").trim();
    if (src.startsWith("/") || /^(https?:|blob:)/i.test(src)) {
      out.push({
        rawToken: m[0],
        alt: (m[1] ?? "").trim(),
        src,
      });
    }
  }
  return out;
}

function removeStepFigure(step: Guide["steps"][number], rawToken: string) {
  step.instructions = step.instructions
    .replace(rawToken, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function attachReferenceFigureToStep(step: Guide["steps"][number], file: File | undefined) {
  if (!file) return;
  const cleanTitle = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Reference Figure";
  uploadingProseStepId.value = step.id;
  try {
    let imgUrl = "";
    try {
      const meta = await uploadArtifactApi(file, props.orgId ?? "", props.projectId);
      imgUrl = `/api/artifacts/${meta.artifact_id}/content`;
    } catch (uploadErr) {
      if (props.orgId) throw uploadErr;
      if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
        imgUrl = URL.createObjectURL(file);
      }
    }
    if (!imgUrl) return;
    delete brokenStepFigures[imgUrl];
    const mdTag = `![${cleanTitle}](${imgUrl})`;
    step.instructions = step.instructions.trim() ? `${step.instructions.trim()}\n\n${mdTag}` : mdTag;
    const next = new Set(expandedEmptyProseSteps.value);
    next.add(step.id);
    expandedEmptyProseSteps.value = next;
    emit("notify", "success", `Inserted reference figure: ${file.name}`);
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    uploadingProseStepId.value = "";
  }
}

function onProseFigureInput(step: Guide["steps"][number], ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  void attachReferenceFigureToStep(step, file);
}

function onProsePaste(step: Guide["steps"][number], ev: ClipboardEvent) {
  const items = ev.clipboardData?.items;
  if (!items) return;
  for (const item of Array.from(items)) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        ev.preventDefault();
        void attachReferenceFigureToStep(step, file);
        return;
      }
    }
  }
}

function onProseDrop(step: Guide["steps"][number], ev: DragEvent) {
  const file = ev.dataTransfer?.files?.[0];
  if (file && file.type.startsWith("image/")) {
    ev.preventDefault();
    void attachReferenceFigureToStep(step, file);
  }
}

const pickerStepId = ref("");
const selectedEntryId = ref<string>("");
const expandedEmptyProseSteps = ref<Set<string>>(new Set());
const editor = ref<HTMLElement>();

const uid = useId();
const {
  formData, previewSteps, calculated, paste, dirty, setValue, onInput, reset, result, standbyTooltip,
} = useCanvasPreview(guide, () => props.draftLiveIr ?? {}, () => props.projectId);

const pickerStepIndex = computed(() =>
  guide.value.steps.findIndex((s) => s.id === pickerStepId.value),
);
const pickerStep = computed(() =>
  pickerStepIndex.value >= 0 ? guide.value.steps[pickerStepIndex.value] ?? null : null,
);

const selectedLocation = computed(() => {
  if (!selectedEntryId.value) return null;
  for (const step of guide.value.steps) {
    const idx = step.entries.findIndex((e) => e.id === selectedEntryId.value);
    if (idx >= 0) return { step, entry: step.entries[idx]!, index: idx };
  }
  return null;
});

const selectedPluginOption = computed(() => {
  const entry = selectedLocation.value?.entry;
  return entry?.plugin ? optionFor(entry.plugin) ?? null : null;
});

function optionFor(plugin: NonNullable<Entry["plugin"]>) {
  return props.plugins.find((opt) => opt.kind === plugin.kind && opt.uri === plugin.uri);
}

function togglePicker(stepId: string) {
  pickerStepId.value = pickerStepId.value === stepId ? "" : stepId;
}

function focusId(id: string) {
  void nextTick(() => editor.value?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)?.focus());
}

function scrollToStep(stepId: string) {
  const el = editor.value?.querySelector<HTMLElement>(`[data-step-anchor="${CSS.escape(stepId)}"]`);
  el?.scrollIntoView({ behavior: "smooth", block: "start" });
  emit("closeOutline");
}

function isStepProseVisible(step: Guide["steps"][number]): boolean {
  return Boolean(step.instructions.trim()) || expandedEmptyProseSteps.value.has(step.id) || guide.value.steps.length === 1;
}

function openStepProse(step: Guide["steps"][number]) {
  const next = new Set(expandedEmptyProseSteps.value);
  next.add(step.id);
  expandedEmptyProseSteps.value = next;
  void nextTick(() => {
    editor.value?.querySelector<HTMLElement>(`[data-prose-for="${CSS.escape(step.id)}"]`)?.focus();
  });
}

function onProseBlur(step: Guide["steps"][number]) {
  if (!step.instructions.trim()) {
    const next = new Set(expandedEmptyProseSteps.value);
    next.delete(step.id);
    expandedEmptyProseSteps.value = next;
  }
}

function addStep() {
  const step = newStep();
  guide.value.steps.push(step);
  focusId(step.id);
}

function moveStep(index: number, delta: -1 | 1) {
  const target = index + delta;
  if (target < 0 || target >= guide.value.steps.length) return;
  const [step] = guide.value.steps.splice(index, 1);
  if (step) guide.value.steps.splice(target, 0, step);
}

function addEntry(step: Guide["steps"][number], type: Entry["type"]) {
  const entry = newEntry(type);
  step.entries.push(entry);
  selectedEntryId.value = entry.id;
  focusId(entry.id);
}

function addImageEntry(step: Guide["steps"][number]) {
  const entry = newEntry("file");
  entry.extraParams = {
    accept: ["image/png", "image/jpeg", "image/webp", "image/svg+xml", "image/gif"],
  };
  step.entries.push(entry);
  selectedEntryId.value = entry.id;
  focusId(entry.id);
}

function isImageAcceptEntry(entry: Entry): boolean {
  const acc = entry.extraParams?.accept;
  return Array.isArray(acc) && acc.length > 0 && acc.every((m) => String(m).startsWith("image/"));
}

function addPluginToStep(step: Guide["steps"][number], option: PluginOption) {
  const entry = newPlugin(option);
  step.entries.push(entry);
  pickerStepId.value = "";
  selectedEntryId.value = entry.id;
  focusId(entry.id);
}

function addPluginBatchToStep(step: Guide["steps"][number], options: PluginOption[]) {
  const defaultSpan: Entry["span"] = options.length >= 3 ? 4 : options.length === 2 ? 6 : undefined;
  let lastId = "";
  for (const opt of options) {
    const entry = newPlugin(opt);
    if (defaultSpan && opt.kind === "type") entry.span = defaultSpan;
    step.entries.push(entry);
    lastId = entry.id;
  }
  pickerStepId.value = "";
  if (lastId) selectedEntryId.value = lastId;
}

function moveEntry(step: Guide["steps"][number], idx: number, delta: -1 | 1) {
  const target = idx + delta;
  if (target < 0 || target >= step.entries.length) return;
  const [item] = step.entries.splice(idx, 1);
  if (item) step.entries.splice(target, 0, item);
}

function duplicateEntry(step: Guide["steps"][number], idx: number) {
  const src = step.entries[idx];
  if (!src) return;
  const copy: Entry = {
    ...newEntry(src.type),
    label: src.label ? `${src.label} (Copy)` : "",
    unit: src.unit,
    required: src.required,
    ...(src.span ? { span: src.span } : {}),
    ...(src.options ? { options: [...src.options] } : {}),
    ...(src.extraParams ? { extraParams: { ...src.extraParams } } : {}),
    ...(src.security ? { security: { ...src.security } } : {}),
    ...(src.defaultValue !== undefined ? { defaultValue: src.defaultValue } : {}),
    ...(src.columns
      ? { columns: src.columns.map((c) => ({ ...c, ...(c.params ? { params: { ...c.params } } : {}) })) }
      : {}),
    ...(src.minRows !== undefined ? { minRows: src.minRows } : {}),
    ...(src.maxRows !== undefined ? { maxRows: src.maxRows } : {}),
    ...(src.plugin ? { plugin: { ...src.plugin, params: { ...src.plugin.params } } } : {}),
  };
  step.entries.splice(idx + 1, 0, copy);
  selectedEntryId.value = copy.id;
}

function removeEntry(step: Guide["steps"][number], idx: number) {
  const [removed] = step.entries.splice(idx, 1);
  if (removed && selectedEntryId.value === removed.id) {
    selectedEntryId.value = "";
  }
}

/**
 * Determine whether an entry renders a multi-control or wide interactive widget
 * that needs a full-width row (`span-12`) when no explicit `entry.span` was chosen.
 */
function isNaturallyFullWidth(entry: Entry): boolean {
  if (
    entry.type === "textarea" ||
    entry.type === "check" ||
    entry.type === "file" ||
    entry.type === "table" ||
    entry.type === "json" ||
    entry.type === "entity_ref" ||
    entry.type === "record_ref"
  ) {
    return true;
  }
  if ((entry.label ?? "").length > 38) return true;
  if (entry.plugin) {
    if (entry.plugin.kind === "block") return true;
    const uri = entry.plugin.uri;
    if (props.registry?.getDensity(uri) === "panel") return true;
    // Multi-control instrument, timer, molecular, script, quiz, and entity-picker widgets require full row measure
    if (
      uri.startsWith("airalogy.timer/") ||
      uri.startsWith("airalogy.measure/") ||
      uri.startsWith("airalogy.bio/") ||
      uri.startsWith("airalogy.code/") ||
      uri.startsWith("airalogy.quiz/") ||
      uri.startsWith("acme.") ||
      uri.endsWith("-ref")
    ) {
      return true;
    }
  }
  return false;
}

function effectiveSpan(step: Guide["steps"][number], entry: Entry): 4 | 6 | 12 {
  if (entry.type === "check" || entry.type === "table" || entry.plugin?.kind === "block") return 12;
  if (entry.span) return entry.span;
  if (isNaturallyFullWidth(entry)) return 12;
  const compactCount = step.entries.filter((e) => !e.span && !isNaturallyFullWidth(e)).length;
  return compactCount >= 2 ? 6 : 12;
}

function onStepKeydown(step: Guide["steps"][number], ev: KeyboardEvent) {
  if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    const target = ev.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
      const val = (target as HTMLInputElement | HTMLTextAreaElement).value;
      if (val.trim() === "") {
        ev.preventDefault();
        pickerStepId.value = step.id;
      }
    }
  }
}
</script>

<template>
  <div
    ref="editor"
    class="canvas-studio"
    :class="{ 'has-drawer-open': Boolean(selectedLocation) || outlineOpen }"
    data-testid="visual-protocol-canvas"
  >
    <!-- Center Direct-Manipulation Editorial Monograph Sheet (Single Elevation) -->
    <div class="canvas-paper" @click.self="selectedEntryId = ''">
      <header class="canvas-masthead">
        <div class="canvas-eyebrow">
          <span class="eln-mode-tag is-preview">PROTOCOL CANVAS</span>
          <span class="muted tabular" style="font-size: 12px">Version {{ guide.version }}</span>
          <div v-if="guide.steps.some(s => s.entries.length)" class="canvas-trial">
            <span>Test values aren’t saved</span>
            <button type="button" :disabled="!dirty && !paste" aria-label="Reset test values" @click="reset">
              <RotateCcw :size="13" /> Reset
            </button>
          </div>
        </div>

        <!-- Auto-Growing Multi-Line Editorial Title (never clips long CJK/English titles) -->
        <div class="ag-wrap ag-title" :data-replicated="guide.title || 'Untitled protocol'">
          <textarea
            v-model="guide.title"
            rows="1"
            class="name canvas-title-input"
            placeholder="Untitled protocol"
            aria-label="Protocol name"
            @keydown.enter.prevent
          />
        </div>

        <!-- Auto-Growing Summary -->
        <div
          class="ag-wrap ag-summary"
          :data-replicated="guide.summary || 'Describe experimental objective, target samples, and acceptance criteria…'"
        >
          <textarea
            v-model="guide.summary"
            rows="1"
            class="canvas-summary-input"
            placeholder="Describe experimental objective, target samples, and acceptance criteria…"
            aria-label="Protocol purpose"
          />
        </div>
      </header>

      <div class="canvas-steps">
        <section
          v-for="({ step, rows }, i) in previewSteps"
          :key="step.id"
          class="canvas-step"
          :data-step-anchor="step.id" :data-step-id="step.id" :data-follow-label="'Step ' + (i + 1)"
          @keydown="onStepKeydown(step, $event)"
        >
          <div class="canvas-step-head">
            <span class="eln-step-num tabular">STEP {{ String(i + 1).padStart(2, "0") }}</span>

            <!-- Auto-Growing Multi-Line Step Title -->
            <div
              class="ag-wrap ag-step-title"
              :data-replicated="step.title || `Step ${i + 1} title (e.g. Sample Registration & QC)`"
            >
              <textarea
                :id="step.id"
                v-model="step.title"
                rows="1"
                class="canvas-step-title"
                :aria-label="'Step ' + (i + 1) + ' title'"
                :placeholder="`Step ${i + 1} title (e.g. Sample Registration & QC)`"
                @keydown.enter.prevent
              />
            </div>

            <div class="canvas-step-actions">
              <button
                v-if="!isStepProseVisible(step)"
                type="button"
                class="step-note-trigger"
                title="Add benchtop instructions to this step"
                @click="openStepProse(step)"
              >
                <FileText :size="12" />
                <span>+ Instructions</span>
              </button>
              <label
                class="step-note-trigger"
                style="cursor: pointer"
                title="Insert reference figure image into step instructions (or paste / drop an image)"
              >
                <ImageIcon :size="12" />
                <span>{{ uploadingProseStepId === step.id ? "Uploading…" : "+ Ref Figure" }}</span>
                <input
                  type="file"
                  accept="image/*"
                  style="display: none"
                  :data-testid="`step-ref-figure-input-${i + 1}`"
                  @change="onProseFigureInput(step, $event)"
                />
              </label>
              <button
                type="button"
                class="icon-btn"
                title="Move step up"
                :aria-label="'Move step ' + (i + 1) + ' up'"
                :disabled="i === 0"
                @click="moveStep(i, -1)"
              >
                <ArrowUp :size="13" />
              </button>
              <button
                type="button"
                class="icon-btn"
                title="Move step down"
                :aria-label="'Move step ' + (i + 1) + ' down'"
                :disabled="i === guide.steps.length - 1"
                @click="moveStep(i, 1)"
              >
                <ArrowDown :size="13" />
              </button>
              <button
                type="button"
                class="icon-btn"
                title="Remove step"
                :aria-label="'Remove step ' + (i + 1)"
                :disabled="guide.steps.length === 1"
                @click="guide.steps.splice(i, 1)"
              >
                <X :size="13" />
              </button>
            </div>
          </div>

          <!-- Auto-Growing Step Instructions (expands to full height without 2-line scrollbars) -->
          <div
            v-if="isStepProseVisible(step)"
            class="ag-wrap ag-prose"
            :data-replicated="step.instructions || 'Write benchtop instructions or critical precautions for this step (paste or drop images to embed reference figures)…'"
          >
            <textarea
              v-model="step.instructions"
              rows="1"
              class="canvas-step-prose"
              :data-prose-for="step.id"
              :aria-label="'Step ' + (i + 1) + ' instructions'"
              placeholder="Write benchtop instructions or critical precautions for this step (paste or drop images to embed reference figures)…"
              @blur="onProseBlur(step)"
              @paste="onProsePaste(step, $event)"
              @dragover.prevent
              @drop="onProseDrop(step, $event)"
            />
          </div>

          <!-- Live De-Boxed Preview of Reference Figures Embedded in Step Instructions -->
          <div v-if="extractStepFigures(step.instructions).length > 0" class="canvas-prose-figures">
            <figure
              v-for="(fig, fIdx) in extractStepFigures(step.instructions)"
              :key="`${fig.src}-${fIdx}`"
              class="canvas-prose-fig"
            >
              <div v-if="brokenStepFigures[fig.src]" class="canvas-prose-fig-broken">
                <span>Broken image URL: <code>{{ fig.src }}</code></span>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  @click="removeStepFigure(step, fig.rawToken)"
                >
                  Remove
                </button>
              </div>
              <template v-else>
                <div class="canvas-prose-fig-img-wrap">
                  <img
                    :src="fig.src"
                    :alt="fig.alt || 'Reference figure'"
                    class="canvas-prose-fig-img"
                    @error="brokenStepFigures[fig.src] = true"
                  />
                  <button
                    type="button"
                    class="canvas-prose-fig-del"
                    title="Remove reference figure from instructions"
                    @click="removeStepFigure(step, fig.rawToken)"
                  >
                    <X :size="12" />
                  </button>
                </div>
                <figcaption v-if="fig.alt" class="canvas-prose-fig-cap">{{ fig.alt }}</figcaption>
              </template>
            </figure>
          </div>

          <!-- Live 12-Column Container-Responsive Grid of Protocol Blocks -->
          <div v-if="step.entries.length > 0" class="canvas-grid" data-entry-group>
            <template v-for="(entry, j) in step.entries" :key="entry.id">
            <NotebookEntryTools v-if="isNumeric(rows[j]!)" v-model="paste"
              :rows="rows" :index="j" :form-data="formData" @inline-input="onInput" />
            <div
              class="canvas-block"
              :class="[
                `span-${effectiveSpan(step, entry)}`,
                {
                  'is-selected': selectedEntryId === entry.id,
                  'is-check': entry.type === 'check',
                  'is-plugin': Boolean(entry.plugin),
                },
              ]"
              :data-canvas-entry-id="entry.id"
              :data-follow-label="entry.label"
              @click="selectedEntryId = entry.id"
            >
              <!-- Floating Block Quick Controls (revealed on hover / selection) -->
              <div class="canvas-block-bar" @click.stop>
                <template v-if="entry.type !== 'check' && entry.type !== 'table' && entry.plugin?.kind !== 'block'">
                  <button
                    type="button"
                    class="cb-mini"
                    :class="{ active: entry.span === 4 }"
                    title="1/3 width (3 columns)"
                    @click="entry.span = entry.span === 4 ? undefined : 4"
                  >
                    1/3
                  </button>
                  <button
                    type="button"
                    class="cb-mini"
                    :class="{ active: entry.span === 6 }"
                    title="1/2 width (2 columns)"
                    @click="entry.span = entry.span === 6 ? undefined : 6"
                  >
                    1/2
                  </button>
                  <button
                    type="button"
                    class="cb-mini"
                    :class="{ active: entry.span === 12 }"
                    title="Full width"
                    @click="entry.span = entry.span === 12 ? undefined : 12"
                  >
                    Full
                  </button>
                  <span class="cb-sep" />
                </template>
                <button
                  type="button"
                  class="cb-mini"
                  title="Move earlier"
                  :disabled="j === 0"
                  @click="moveEntry(step, j, -1)"
                >
                  <ArrowUp :size="11" />
                </button>
                <button
                  type="button"
                  class="cb-mini"
                  title="Move later"
                  :disabled="j === step.entries.length - 1"
                  @click="moveEntry(step, j, 1)"
                >
                  <ArrowDown :size="11" />
                </button>
                <button
                  type="button"
                  class="cb-mini is-del"
                  :aria-label="'Remove ' + (entry.label || 'item ' + (j + 1))"
                  @click="removeEntry(step, j)"
                >
                  <X :size="11" />
                </button>
              </div>

              <!-- QC Check Block Visual (wraps long verification prompts cleanly) -->
              <template v-if="entry.type === 'check'">
                <div class="canvas-check-row">
                  <input class="canvas-check-box" type="checkbox" :aria-label="entry.label || 'Test check'"
                    :checked="Boolean(formData[entry.id])" @click.stop
                    @change="setValue(entry.id, ($event.target as HTMLInputElement).checked)" />
                  <div
                    class="ag-wrap ag-inline-label"
                    :data-replicated="entry.label || 'What must be verified / signed off?'"
                  >
                    <textarea
                      :id="entry.id"
                      v-model="entry.label"
                      rows="1"
                      class="canvas-inline-title"
                      :aria-label="'Step ' + (i + 1) + ' item ' + (j + 1)"
                      placeholder="What must be verified / signed off?"
                      @keydown.enter.prevent
                    />
                  </div>
                  <span v-if="entry.required" class="badge badge-warn" style="flex-shrink: 0">QC Gate</span>
                </div>
              </template>

              <!-- Plugin Field / Block with Live Real WidgetSlot Preview -->
              <template v-else-if="entry.plugin">
                <div class="canvas-block-head">
                  <div
                    v-if="entry.plugin.kind !== 'block'"
                    class="ag-wrap ag-inline-label"
                    :data-replicated="entry.label || 'Field label'"
                  >
                    <textarea
                      :id="entry.id"
                      v-model="entry.label"
                      rows="1"
                      class="canvas-inline-title"
                      :aria-label="'Step ' + (i + 1) + ' item ' + (j + 1)"
                      placeholder="Field label"
                      @keydown.enter.prevent
                    />
                  </div>
                  <strong v-else class="canvas-static-title">
                    {{ optionFor(entry.plugin)?.title ?? entry.plugin.uri }}
                  </strong>
                  <div class="canvas-block-badges">
                    <span v-if="entry.required" class="canvas-req-dot" title="Required" />
                    <span v-if="!optionFor(entry.plugin)" class="badge badge-warm">Unavailable</span>
                  </div>
                </div>

                <div v-if="registry" class="canvas-widget-live" @click.stop @keydown.stop>
                  <WidgetSlot
                    :registry="registry"
                    :registry-revision="registryRevision"
                    :type-uri="entry.plugin.uri"
                    mode="editor"
                    :readonly="false"
                    :disabled="false"
                    :label="entry.label"
                    :model-value="formData[entry.id] ?? null"
                    @update:model-value="setValue(entry.id, $event)"
                    :params="entry.plugin.params"
                    :fallback="typeFallbacks?.[entry.plugin.uri]"
                  />
                </div>
                <div v-else class="canvas-widget-stub">
                  <Blocks :size="14" />
                  <span>{{ optionFor(entry.plugin)?.title ?? entry.plugin.uri }}</span>
                </div>
              </template>

              <!-- Core Field Visual Preview -->
              <template v-else>
                <div class="canvas-block-head">
                  <div
                    class="ag-wrap ag-inline-label"
                    :data-replicated="entry.label || 'Untitled field…'"
                  >
                    <textarea
                      :id="entry.id"
                      v-model="entry.label"
                      rows="1"
                      class="canvas-inline-title"
                      :aria-label="'Step ' + (i + 1) + ' item ' + (j + 1)"
                      placeholder="Untitled field…"
                      @keydown.enter.prevent
                    />
                  </div>
                  <div class="canvas-block-badges">
                    <span
                      v-if="calculated.has(entry.id)"
                      class="canvas-auto-chip"
                      title="Auto-calculated formula output"
                    >
                      fx Auto
                    </span>
                    <span v-else-if="entry.required" class="canvas-req-dot" title="Required" />
                  </div>
                </div>

                <output v-if="calculated.has(entry.id)" class="canvas-result" :data-field-id="entry.id"
                  :aria-label="entry.label" :title="result(entry.id) === '—' ? standbyTooltip(entry.id) : undefined">
                  {{ result(entry.id) }} <span v-if="entry.unit">{{ entry.unit }}</span>
                </output>
                <NotebookEntryInput
                  v-else-if="rows[j]!.kind !== 'inline'"
                  :input-id="uid + '-' + entry.id" :row="rows[j]!" :form-data="formData"
                  :recent-values="recentValues" :show-history="entryHistorySetting(entry) === true"
                  :history-version="historyVersion"
                  :placeholder="entry.type === 'string' ? 'Try a value…' : '—'"
                  @click.stop @keydown.stop @inline-input="onInput" @paste-values="paste = $event"
                />
                <div v-else-if="entry.type === 'file'" class="canvas-file-preview">
                  <ImageIcon v-if="isImageAcceptEntry(entry)" :size="14" />
                  <FileUp v-else :size="14" />
                  <span>
                    {{
                      isImageAcceptEntry(entry)
                        ? "Drop figure image (PNG · JPEG · WebP · SVG) or click to browse"
                        : "Drop image, data table, sequence, or file (verified SHA-256)"
                    }}
                  </span>
                </div>
                <textarea v-else-if="entry.type === 'textarea'" class="canvas-textarea-preview"
                  :aria-label="entry.label || 'Test notes'" :value="formData[entry.id] ?? ''"
                  placeholder="Try a note…" @click.stop @keydown.stop
                  @input="setValue(entry.id, ($event.target as HTMLTextAreaElement).value)" />
                <div v-else-if="entry.type === 'table'" class="canvas-table-preview">
                  <div class="canvas-table-cols">
                    <span v-for="col in entry.columns ?? []" :key="col.id" class="canvas-col-pill">
                      {{ col.label || col.id }}
                    </span>
                  </div>
                  <span class="muted tabular" style="font-size: 11px; flex-shrink: 0">
                    Repeatable table · {{ (entry.columns ?? []).length }} cols
                  </span>
                </div>
                <div v-else-if="entry.type === 'enum'" @click.stop @keydown.stop>
                  <UiSelect :model-value="formData[entry.id]" :aria-label="entry.label || 'Test choice'"
                    :options="(entry.options ?? []).filter(Boolean).map(value => ({ label: value, value }))"
                    @update:model-value="setValue(entry.id, $event)" />
                </div>
                <label v-else-if="entry.type === 'boolean'" class="canvas-toggle" @click.stop>
                  <input type="checkbox" :checked="Boolean(formData[entry.id])" :aria-label="entry.label || 'Test value'"
                    @change="setValue(entry.id, ($event.target as HTMLInputElement).checked)" />
                  {{ formData[entry.id] ? 'Yes' : 'No' }}
                </label>
                <input v-else-if="entry.type === 'datetime'" class="canvas-input-preview" type="datetime-local"
                  :aria-label="entry.label || 'Test date'" :value="formData[entry.id] ?? ''" @click.stop @keydown.stop
                  @input="setValue(entry.id, ($event.target as HTMLInputElement).value)" />
                <div
                  v-else-if="entry.type === 'record_ref' || entry.type === 'entity_ref'"
                  class="canvas-input-preview"
                >
                  <span class="muted canvas-preview-clip" style="display: inline-flex; align-items: center; gap: 6px">
                    <Link2 :size="13" style="flex-shrink: 0" />
                    <span>
                      {{ entry.type === "record_ref" ? "Linked experimental record…" : "Linked entity reference…" }}
                    </span>
                  </span>
                </div>
                <div v-else class="canvas-input-preview">
                  <span class="muted canvas-preview-clip">
                    {{ entry.type === "json" ? "{ structured JSON }" : "Text input…" }}
                  </span>
                </div>
              </template>
            </div>
            </template>
          </div>

          <div v-else class="canvas-step-empty">
            Add fields, sign-off checks, or specialized scientific widgets below.
          </div>

          <!-- Quiet Single-Line Step Insert Strip (replaces heavy 2-row 8-button wall) -->
          <div class="add-strip">
            <div class="add-strip-left">
              <span class="add-strip-plus" aria-hidden="true">+</span>
              <button type="button" class="add-chip" @click="addEntry(step, 'string')">
                <Type :size="11" /> <span>Text</span>
              </button>
              <button type="button" class="add-chip" @click="addEntry(step, 'textarea')">
                <FileText :size="11" /> <span>Notes</span>
              </button>
              <button type="button" class="add-chip" @click="addEntry(step, 'decimal')">
                <Hash :size="11" /> <span>Number</span>
              </button>
              <button type="button" class="add-chip" @click="addEntry(step, 'enum')">
                <ListFilter :size="11" /> <span>Choice</span>
              </button>
              <button type="button" class="add-chip" @click="addEntry(step, 'table')">
                <Table2 :size="11" /> <span>Table</span>
              </button>
              <button type="button" class="add-chip" @click="addImageEntry(step)">
                <ImageIcon :size="11" /> <span>Image</span>
              </button>
              <button type="button" class="add-chip" @click="addEntry(step, 'file')">
                <FileUp :size="11" /> <span>File</span>
              </button>
              <button type="button" class="add-chip" @click="addEntry(step, 'record_ref')">
                <Link2 :size="11" /> <span>Ref</span>
              </button>
              <button type="button" class="add-chip" @click="addEntry(step, 'check')">
                <CheckSquare :size="11" /> <span>Check</span>
              </button>
            </div>
            <button
              type="button"
              class="add-library-pill"
              :aria-expanded="pickerStepId === step.id"
              data-testid="open-component-library-btn"
              @click="togglePicker(step.id)"
            >
              <Blocks :size="12" />
              <span>Component Library</span>
            </button>
          </div>
        </section>
      </div>

      <button type="button" class="canvas-add-step-btn" @click="addStep">
        <Plus :size="14" />
        <span>Add Next Step</span>
      </button>
    </div>

    <!-- Right Contextual Margin Outline / Block Property Inspector -->
    <div
      class="canvas-rail-slot"
      :class="{ 'is-drawer-visible': Boolean(selectedLocation) || outlineOpen }"
    >
      <BlockInspectorPanel
        :guide="guide"
        :selected-step="selectedLocation?.step ?? null"
        :selected-entry="selectedLocation?.entry ?? null"
        :selected-entry-index="selectedLocation?.index ?? -1"
        :history-count="recentValues?.get(selectedEntryId)?.length ?? 0"
        :history-version="historyVersion"
        :plugin-option="selectedPluginOption"
        @deselect="selectedEntryId = ''"
        @close-outline="emit('closeOutline')"
        @jump-step="scrollToStep"
        @move="(d) => selectedLocation && moveEntry(selectedLocation.step, selectedLocation.index, d)"
        @duplicate="selectedLocation && duplicateEntry(selectedLocation.step, selectedLocation.index)"
        @remove="selectedLocation && removeEntry(selectedLocation.step, selectedLocation.index)"
      />
    </div>

    <!-- Centered Floating Spotlight Component Library Modal -->
    <ComponentLibraryModal
      :open="Boolean(pickerStep)"
      :step-index="pickerStepIndex"
      :step="pickerStep"
      :plugins="plugins"
      :registry="registry"
      :registry-revision="registryRevision"
      :type-fallbacks="typeFallbacks"
      @close="pickerStepId = ''"
      @select="(opt) => pickerStep && addPluginToStep(pickerStep, opt)"
      @add-batch="(opts) => pickerStep && addPluginBatchToStep(pickerStep, opts)"
    />
  </div>
</template>

<style scoped>
.canvas-studio {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 256px;
  gap: 24px;
  align-items: start;
  width: 100%;
  max-width: var(--measure-workbench);
  margin-inline: auto;
  margin-bottom: 18px;
}

.canvas-paper {
  container: canvas-paper / inline-size;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-sm);
  padding: 28px 32px 26px;
  min-width: 0;
}

/* Pure-CSS Grid Mirror Auto-Growing Textareas (zero clipping, zero 2-line scrollbars) */
.ag-wrap {
  display: grid;
  min-width: 0;
  flex: 1;
}
.ag-wrap::after {
  content: attr(data-replicated) " ";
  white-space: pre-wrap;
  word-break: break-word;
  visibility: hidden;
  pointer-events: none;
  grid-area: 1 / 1 / 2 / 2;
}
.ag-wrap > textarea {
  grid-area: 1 / 1 / 2 / 2;
  width: 100%;
  min-width: 0;
  resize: none;
  overflow: hidden;
  word-break: break-word;
}

.canvas-masthead {
  padding-bottom: 18px;
  margin-bottom: 22px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.canvas-eyebrow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 9px;
}
.ag-title::after,
.canvas-title-input {
  font-family: var(--font-editorial);
  font-size: 26px;
  font-weight: 600;
  line-height: 1.26;
  letter-spacing: -0.02em;
  padding: 4px 6px;
  margin: 0 -6px;
  border-radius: 8px;
  border: 1px solid transparent;
}
.canvas-title-input {
  background: transparent;
  color: var(--text-primary);
  outline: none;
  transition: background-color 140ms ease, border-color 140ms ease;
}
.canvas-title-input:hover {
  background: var(--paper-warm);
}
.canvas-title-input:focus {
  background: var(--paper-warm);
  border-color: var(--border-strong);
}

.ag-summary::after,
.canvas-summary-input {
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.55;
  padding: 4px 6px;
  margin: 0 -6px;
  border-radius: 8px;
  border: 1px solid transparent;
}
.canvas-summary-input {
  background: transparent;
  color: var(--text-secondary);
  outline: none;
}
.canvas-summary-input:hover,
.canvas-summary-input:focus {
  background: var(--paper-warm);
  border-color: var(--border-subtle);
}

.canvas-steps {
  display: flex;
  flex-direction: column;
  gap: 24px;
}
.canvas-step {
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding-bottom: 22px;
  border-bottom: 1px solid var(--border-subtle);
  scroll-margin-top: 84px;
}
.canvas-step:last-child {
  border-bottom: 0;
  padding-bottom: 4px;
}
.canvas-step-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.canvas-step-head .eln-step-num {
  margin-top: 5px;
  flex-shrink: 0;
}
.ag-step-title::after,
.canvas-step-title {
  font-family: var(--font-sans);
  font-size: 16px;
  font-weight: 650;
  line-height: 1.38;
  letter-spacing: -0.015em;
  padding: 3px 7px;
  border-radius: 7px;
  border: 1px solid transparent;
}
.canvas-step-title {
  background: transparent;
  color: var(--text-primary);
  outline: none;
}
.canvas-step-title:hover,
.canvas-step-title:focus {
  background: var(--bg-subtle);
  border-color: var(--border-subtle);
}
.canvas-step-actions {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-top: 2px;
  flex-shrink: 0;
  opacity: 0.65;
  transition: opacity 140ms ease;
}
.canvas-step:hover .canvas-step-actions,
.canvas-step:focus-within .canvas-step-actions {
  opacity: 1;
}
.step-note-trigger {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  height: 26px;
  padding: 0 7px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}
.step-note-trigger:hover {
  background: var(--paper-anodized);
  color: var(--text-primary);
}

.ag-prose::after,
.canvas-step-prose {
  font-family: var(--font-sans);
  font-size: 13.5px;
  line-height: 1.58;
  padding: 8px 11px;
  border-radius: 8px;
  border: 1px solid transparent;
}
.canvas-step-prose {
  background: var(--paper-warm);
  color: var(--text-secondary);
  border-left: 2px solid var(--border-default);
  outline: none;
}
.canvas-step-prose:focus {
  background: var(--bg-surface);
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.canvas-prose-figures {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.canvas-prose-fig {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-width: 100%;
}
.canvas-prose-fig-img-wrap {
  position: relative;
  display: inline-flex;
  max-width: 100%;
}
.canvas-prose-fig-img {
  display: block;
  max-width: 100%;
  max-height: 260px;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
}
.canvas-prose-fig-del {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 140ms ease;
}
.canvas-prose-fig-img-wrap:hover .canvas-prose-fig-del {
  opacity: 1;
}
.canvas-prose-fig-del:hover {
  color: var(--danger);
  border-color: var(--danger);
}
.canvas-prose-fig-cap {
  font-size: 12px;
  color: var(--text-muted);
}
.canvas-prose-fig-broken {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  border-radius: 7px;
  border: 1px dashed var(--border-default);
  background: var(--paper-warm);
  font-size: 12px;
  color: var(--text-secondary);
}

/* De-boxed Monograph Field Blocks (single surface elevation, calm hairline hover) */
.canvas-trial, .canvas-trial button {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 12px;
}
.canvas-trial { margin-left: auto; }
.canvas-trial button {
  background: transparent;
  border: 0;
  padding: 5px 4px;
  color: var(--accent-teal);
  font-weight: 600;
  cursor: pointer;
}
.canvas-trial button:enabled:hover { text-decoration: underline; }
.canvas-trial button:disabled { color: var(--text-muted); cursor: default; }
.canvas-toggle, .canvas-result {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  font-size: 13px;
}
.canvas-result {
  justify-content: center;
  overflow-wrap: anywhere;
  background: var(--paper-anodized);
  border-radius: var(--radius-control);
  color: var(--accent-teal);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
.canvas-toggle input, .canvas-check-box { accent-color: var(--accent-teal); }
.canvas-grid :deep(.entry-control) { cursor: text; font-size: 13px; }
.canvas-grid :deep(.entry-tools) { flex-wrap: wrap; }

.canvas-grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 10px 12px;
}
.canvas-block {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: var(--paper-warm);
  cursor: pointer;
  min-width: 0;
  transition: border-color 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
}
.canvas-block.span-4 {
  grid-column: span 4;
}
.canvas-block.span-6 {
  grid-column: span 6;
}
.canvas-block.span-12 {
  grid-column: span 12;
}

/* Container-responsive step-up so narrow / docked Co-Pilot columns NEVER crush cards */
@container canvas-paper (max-width: 680px) {
  .canvas-block.span-4 {
    grid-column: span 6;
  }
}
@container canvas-paper (max-width: 500px) {
  .canvas-block.span-4,
  .canvas-block.span-6 {
    grid-column: span 12;
  }
}

.canvas-block:hover {
  border-color: var(--border-default);
  background: var(--bg-surface);
}
.canvas-block.is-selected {
  border-color: var(--text-primary);
  background: var(--bg-surface);
  box-shadow: 0 0 0 2px rgba(24, 24, 27, 0.08);
}
.canvas-block.is-check {
  padding: 9px 12px;
  background: var(--paper-warm);
  border-color: var(--border-subtle);
}

.canvas-block-bar {
  position: absolute;
  top: -11px;
  right: 8px;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-sm);
  opacity: 0;
  pointer-events: none;
  transition: opacity 130ms ease;
  z-index: 5;
}
.canvas-block:hover .canvas-block-bar,
.canvas-block.is-selected .canvas-block-bar {
  opacity: 1;
  pointer-events: auto;
}
.cb-mini {
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 10.5px;
  font-weight: 600;
  height: 21px;
  padding: 0 6px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.cb-mini:hover:not(:disabled) {
  background: var(--bg-subtle);
  color: var(--text-primary);
}
.cb-mini.active {
  background: var(--accent);
  color: #ffffff;
}
.cb-mini.is-del:hover {
  background: var(--danger-soft);
  color: var(--danger);
}
.cb-mini:disabled {
  opacity: 0.35;
  cursor: default;
}
.cb-sep {
  width: 1px;
  height: 12px;
  background: var(--border-subtle);
  margin: 0 2px;
}

.canvas-block-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.canvas-block-badges {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  margin-top: 4px;
}
.ag-inline-label::after,
.canvas-inline-title {
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.38;
  padding: 1px 3px;
  margin: 0 -3px;
  border-radius: 5px;
  border: 0;
}
.canvas-inline-title {
  background: transparent;
  color: var(--text-primary);
  outline: none;
}
.canvas-inline-title:focus {
  background: var(--bg-subtle);
}
.canvas-static-title {
  font-size: 13px;
  font-weight: 600;
}
.canvas-req-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--braun-orange);
  flex-shrink: 0;
}

.canvas-widget-live {
  cursor: auto;
  min-width: 0;
  overflow-x: auto;
}
.canvas-widget-stub {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 8px 10px;
  border-radius: 7px;
  background: var(--bg-surface);
  border: 1px dashed var(--border-default);
  font-size: 12.5px;
  color: var(--text-secondary);
}
.canvas-input-preview {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 33px;
  padding: 4px 10px;
  border-radius: var(--radius-control);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  min-width: 0;
}
.canvas-preview-clip {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.canvas-auto-chip {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  color: var(--accent-teal);
  background: var(--paper-anodized);
  border: 1px solid var(--border-subtle);
  padding: 1px 6px;
  border-radius: 999px;
  flex-shrink: 0;
}
.canvas-table-preview {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-control);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}
.canvas-table-cols {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.canvas-col-pill {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  padding: 2px 7px;
  border-radius: 5px;
}
.canvas-file-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 44px;
  padding: 8px 12px;
  border-radius: var(--radius-control);
  border: 1px dashed var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12.5px;
  text-align: center;
}
.canvas-textarea-preview {
  resize: vertical;
  width: 100%;
  color: var(--text-primary);
  min-height: 64px;
  padding: 9px 11px;
  border-radius: var(--radius-control);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  font-size: 12.5px;
  line-height: 1.5;
}
.canvas-check-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
}
.canvas-check-box {
  width: 15px;
  height: 15px;
  margin-top: 3px;
  border-radius: 4px;
  border: 1.5px solid var(--border-strong);
  background: var(--bg-surface);
  flex-shrink: 0;
}
.canvas-step-empty {
  padding: 14px;
  border-radius: 8px;
  border: 1px dashed var(--border-subtle);
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
}

/* Quiet Single-Line Add Strip (replaces noisy 2-row 8-button wall on every step) */
.add-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 3px;
  opacity: 0.78;
  transition: opacity 140ms ease;
}
.canvas-step:hover .add-strip,
.canvas-step:focus-within .add-strip {
  opacity: 1;
}
.add-strip-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
}
.add-strip-plus {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  padding: 0 2px;
}
.add-chip {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  height: 26px;
  padding: 0 6px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  gap: 3.5px;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.add-chip:hover {
  background: var(--paper-anodized);
  border-color: var(--border-subtle);
  color: var(--text-primary);
}
.add-library-pill {
  appearance: none;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 11.5px;
  font-weight: 560;
  height: 26px;
  padding: 0 9px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.add-library-pill:hover {
  background: var(--paper-anodized);
  border-color: var(--border-strong);
}

.canvas-add-step-btn {
  margin-top: 18px;
  width: 100%;
  height: 38px;
  border-radius: 9px;
  border: 1px dashed var(--border-default);
  background: var(--paper-warm);
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 560;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}
.canvas-add-step-btn:hover {
  background: var(--bg-surface);
  color: var(--text-primary);
  border-color: var(--text-primary);
}

.canvas-rail-slot {
  position: sticky;
  top: 112px;
  align-self: start;
}

/* Container-query collapse when Co-Pilot is docked open or stage < 940px */
@container author-stage (max-width: 940px) {
  .canvas-studio {
    grid-template-columns: minmax(0, 1fr);
  }
  .canvas-paper {
    padding: 22px 20px;
  }
  .canvas-rail-slot {
    display: none;
  }
  .canvas-rail-slot.is-drawer-visible {
    display: block;
    position: absolute;
    top: 8px;
    right: 8px;
    bottom: 8px;
    width: min(304px, calc(100% - 16px));
    z-index: 35;
    pointer-events: none;
  }
  .canvas-rail-slot.is-drawer-visible > * {
    position: sticky;
    top: 72px;
    pointer-events: auto;
  }
}

@media (max-width: 980px) {
  .canvas-studio {
    grid-template-columns: minmax(0, 1fr);
  }
  .canvas-rail-slot {
    display: none;
  }
  .canvas-rail-slot.is-drawer-visible {
    display: block;
    position: absolute;
    top: 8px;
    right: 8px;
    bottom: 8px;
    width: min(304px, calc(100% - 16px));
    z-index: 35;
    pointer-events: none;
  }
  .canvas-rail-slot.is-drawer-visible > * {
    position: sticky;
    top: 72px;
    pointer-events: auto;
  }
}
</style>
