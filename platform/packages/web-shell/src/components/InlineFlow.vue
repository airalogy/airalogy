<script setup lang="ts">
import { Zap } from "@lucide/vue";
import UiSelect from "./UiSelect.vue";
import { computeAdaptiveInputCh, type WidgetRegistry } from "@airalogy/plugin-sdk-web";
import { isVerdictField } from "../composables/useRecordEvaluation.js";
import type { FlowSegment } from "../utils/aimdNotebook.js";
import { humanizeFieldList, humanizeTitle, showTechDetails } from "../utils/humanize.js";
import RichSpans from "./RichSpans.vue";

const props = defineProps<{
  segments: FlowSegment[];
  varsById: Map<string, Record<string, any>>;
  autoReadonlyTopIds: Set<string>;
  isReadonly: boolean;
  formData: Record<string, any>;
  registry?: WidgetRegistry;
  showMissingHint?: boolean;
  derivedState: (id: string) => string;
  resolvedDerivedValue: (id: string) => any;
  missingInputsFor: (id: string) => string[];
  standbyTooltip: (id: string) => string;
  fieldPlaceholder: (id: string) => string;
}>();

const emit = defineEmits<{
  (e: "inlineInput", refId: string, rawVal: string, typeUri: string): void;
  (e: "boolChange", refId: string, checked: boolean): void;
}>();

function adaptiveInputStyle(val: unknown, placeholder: string, isNum: boolean): Record<string, string> {
  const ch = computeAdaptiveInputCh(val, placeholder, {
    minCh: isNum ? 6 : 8,
    maxCh: isNum ? 18 : 40,
    extraCh: isNum ? 4 : 3,
    isNumber: isNum,
  });
  return { width: `${ch}ch` };
}

function chipInfo(refId: string) {
  const v = props.varsById.get(refId);
  const derived = props.autoReadonlyTopIds.has(refId);
  const st = derived ? props.derivedState(refId) : "";
  const val = derived ? props.resolvedDerivedValue(refId) : props.formData[refId];
  const typeUri = String(v?.type_uri ?? "");
  const enumValues =
    props.registry?.getEnumValues(typeUri, v) ??
    (Array.isArray(v?.params?.values) && v.params.values.length > 0 ? v.params.values.map(String) : null);
  return {
    v,
    label: humanizeTitle(String(v?.label || refId), showTechDetails.value),
    unit: v?.params?.unit || "",
    derived,
    st,
    val,
    typeUri,
    enumValues,
    isNum: typeUri === "airalogy.core/decimal" || typeUri === "airalogy.core/integer",
    isBool: typeUri === "airalogy.core/boolean",
    isVerdict: isVerdictField(v),
  };
}
</script>

<template>
  <template v-for="(seg, sIdx) in segments" :key="sIdx">
    <RichSpans v-if="seg.kind === 'spans'" :spans="seg.spans" />
    <template v-else>
      <span
        v-for="c in [chipInfo(seg.refId)]"
        :key="seg.refId"
        class="eln-inline-var"
        :class="{
          'is-compact-dedup': seg.precededByLabel,
          'is-archive': isReadonly,
          'is-derived': c.derived,
          'is-standby': c.st === 'standby',
          'is-stale': c.st === 'stale',
          'is-pass': c.st === 'pass',
          'is-fail': c.st === 'fail',
        }"
        :title="c.st === 'standby' ? standbyTooltip(seg.refId) : c.label"
        :data-field-id="seg.refId"
      >
        <span v-if="!seg.precededByLabel" class="eln-var-tag">{{ c.label }}</span>

        <template v-if="c.derived">
          <span v-if="c.st === 'standby'" class="eln-standby-dot" />
          <Zap v-else :size="12" />
          <strong class="mono tabular">
            <template v-if="c.st === 'standby'">STANDBY</template>
            <template v-else-if="c.st === 'stale'">↻ STALE</template>
            <template v-else-if="typeof c.val === 'boolean'">
              <template v-if="c.isVerdict">
                {{ showTechDetails ? (c.val ? "PASS (true)" : "FAIL (false)") : (c.val ? "PASS" : "FAIL") }}
              </template>
              <template v-else>{{ c.val ? "true" : "false" }}</template>
            </template>
            <template v-else>{{ c.val ?? "—" }}</template>
          </strong>
          <span
            v-if="showMissingHint && c.st === 'standby' && missingInputsFor(seg.refId).length > 0"
            class="eln-var-hint"
            :class="{ mono: showTechDetails }"
          >
            · {{ showTechDetails ? "awaiting" : "enter" }} {{ humanizeFieldList(missingInputsFor(seg.refId), varsById) }}
          </span>
          <span v-else-if="c.st !== 'standby' && c.unit" class="eln-var-unit">{{ c.unit }}</span>
        </template>

        <template v-else-if="isReadonly">
          <strong class="mono tabular">{{ c.val ?? "—" }}</strong>
          <span v-if="c.unit" class="eln-var-unit">{{ c.unit }}</span>
        </template>

        <template v-else>
          <input
            v-if="c.isBool"
            type="checkbox"
            :checked="Boolean(c.val)"
            @change="emit('boolChange', seg.refId, ($event.target as HTMLInputElement).checked)"
          />
          <UiSelect
            v-else-if="c.enumValues"
            variant="inline"
            size="sm"
            mono
            :model-value="c.val"
            :options="c.enumValues.map((value: string) => ({ value, label: value }))"
            :aria-label="c.label"
            :test-id="`inline-var-${seg.refId}`"
            @update:model-value="emit('inlineInput', seg.refId, String($event), c.typeUri)"
          />
          <input
            v-else
            class="eln-inline-input tabular"
            :type="c.isNum ? 'number' : 'text'"
            step="any"
            :style="adaptiveInputStyle(c.val, fieldPlaceholder(seg.refId), c.isNum)"
            :value="c.val ?? ''"
            :placeholder="fieldPlaceholder(seg.refId)"
            :aria-label="c.label"
            :data-testid="`inline-var-${seg.refId}`"
            @input="emit('inlineInput', seg.refId, ($event.target as HTMLInputElement).value, c.typeUri)"
          />
          <span v-if="c.unit" class="eln-var-unit">{{ c.unit }}</span>
        </template>
      </span>
    </template>
  </template>
</template>
