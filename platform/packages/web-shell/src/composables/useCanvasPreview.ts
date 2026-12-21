import { computed, ref, watch, type Ref } from "vue";
import { useRunSession } from "./useRunSession.js";
import { useRecordEvaluation } from "./useRecordEvaluation.js";
import { humanizeFieldLabel } from "../utils/humanize.js";
import type { EntryPaste, EntryRow } from "../utils/notebookEntry.js";
import { assignedFieldIds, type Entry, type Guide } from "../utils/protocolBuilder.js";

/** A local test session. No draft writes, record submission, or remote worker execution. */
export function useCanvasPreview(
  guide: Ref<Guide>,
  protocolIr: () => Record<string, any>,
  projectId: () => string | undefined,
) {
  const empty = () => undefined;
  const session = useRunSession({
    protocolIr, projectId, authorSource: () => guide.value, mode: () => "preview",
    initialData: empty, initialSteps: empty, initialChecks: empty, initialDerived: empty,
    initialProvenance: empty, initialArtifacts: empty, initialExtensionData: empty,
    editingRevision: empty, recordMeta: empty,
  });
  const evaluation = useRecordEvaluation(session, { mode: () => "preview", initialDerived: empty });
  const { formData, varsById } = session;
  const paste = ref<EntryPaste | null>(null);
  const dirty = ref(false);
  const calculated = computed(() => assignedFieldIds(guide.value));

  // Keep non-numeric entries in the row order so paste cannot cross a widget or formula.
  function toRow(entry: Entry): EntryRow {
    const spec = varsById.value.get(entry.id);
    const kind = calculated.value.has(entry.id) ? "inline"
      : entry.type === "integer" || entry.type === "decimal" ? entry.type
      : entry.type === "string" ? "text" : "inline";
    return {
      id: entry.id,
      label: humanizeFieldLabel(entry.label || entry.id),
      hint: "",
      kind,
      field: {
        ...spec,
        type_uri: "airalogy.core/" + entry.type,
        params: { ...spec?.params, ...entry.extraParams, unit: entry.unit },
        required: entry.required,
      },
      segment: { kind: "inline_var", refId: entry.id },
    };
  }
  const previewSteps = computed(() => guide.value.steps.map(step => ({ step, rows: step.entries.map(toRow) })));

  function setValue(id: string, value: unknown) {
    if (calculated.value.has(id)) return;
    formData[id] = value;
    evaluation.markFieldOverridden(id);
    dirty.value = true;
  }

  function onInput(id: string, raw: string, typeUri: string) {
    const numeric = typeUri === "airalogy.core/integer" || typeUri === "airalogy.core/decimal";
    setValue(id, numeric ? (raw === "" ? null : Number(raw)) : raw);
  }

  function reset() {
    paste.value = null;
    session.hydrateState();
    dirty.value = false;
  }

  function result(id: string) {
    return evaluation.derivedState(id) === "standby" ? "—"
      : evaluation.formatMetricVal(evaluation.resolvedDerivedValue(id), varsById.value.get(id));
  }

  // Editing the layout invalidates any pending paste mapping, but preserves compatible answers.
  watch(
    () => guide.value.steps.map(step => step.entries.map(field => [field.id, field.type, field.label])),
    () => { paste.value = null; },
  );
  watch([() => guide.value, projectId], () => { dirty.value = false; paste.value = null; });

  return { formData, previewSteps, calculated, paste, dirty, setValue, onInput, reset, result, standbyTooltip: evaluation.standbyTooltip };
}
