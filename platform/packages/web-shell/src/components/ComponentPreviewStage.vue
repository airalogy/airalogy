<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Blocks, RotateCcw } from "@lucide/vue";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import type { WidgetMode } from "@airalogy/spec/types";
import { showTechDetails } from "../utils/humanize.js";
import WidgetSlot from "./WidgetSlot.vue";

const props = withDefaults(
  defineProps<{
    registry?: WidgetRegistry;
    registryRevision?: number;
    typeUri: string;
    title: string;
    kind: "type" | "block";
    provider?: string;
    schema?: { properties?: Record<string, Record<string, any>> };
    fallback?: FallbackSpec;
    enabled?: boolean;
    compact?: boolean;
  }>(),
  {
    registryRevision: 0,
    enabled: true,
    compact: false,
  },
);

const previewMode = ref<WidgetMode>("editor");
const previewValue = ref<unknown>(null);

const manifest = computed(() => props.registry?.getManifest(props.typeUri));

const densityLabel = computed(() => {
  if (props.kind === "block") return "Full Block";
  const d = props.registry?.getDensity(props.typeUri);
  if (d === "inline") return "Inline Capsule";
  if (d === "compact") return "Compact Grid Card";
  return "Full-Width Panel";
});

const sampleParams = computed<Record<string, unknown>>(() => {
  const srcProps =
    props.schema?.properties ??
    ((manifest.value?.param_schema as Record<string, any> | undefined)?.properties as
      | Record<string, Record<string, any>>
      | undefined) ??
    {};
  const out: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(srcProps)) {
    if (!prop || typeof prop !== "object") continue;
    if (prop.default !== undefined) out[key] = prop.default;
    else if (Array.isArray(prop.enum) && prop.enum.length > 0) out[key] = prop.enum[0];
  }
  return out;
});

function sampleFromSchemaProp(prop: Record<string, any>): unknown {
  if (prop.const !== undefined) return prop.const;
  if (prop.default !== undefined) return prop.default;
  if (Array.isArray(prop.examples) && prop.examples.length > 0) return prop.examples[0];
  if (Array.isArray(prop.enum) && prop.enum.length > 0) return prop.enum[0];
  if (prop.type === "boolean") return true;
  if (prop.type === "integer" || prop.type === "number") {
    const min = typeof prop.minimum === "number" ? prop.minimum : undefined;
    const max = typeof prop.maximum === "number" ? prop.maximum : undefined;
    if (min !== undefined && max !== undefined) {
      const mid = (min + max) / 2;
      return prop.type === "integer" ? Math.round(mid) : Math.round(mid * 100) / 100;
    }
    if (min !== undefined) return min === 0 ? 0 : Math.max(min, 60);
    return 0;
  }
  if (prop.type === "string") {
    const pat = typeof prop.pattern === "string" ? prop.pattern : "";
    const charClass = pat.match(/^\^\[([A-Za-z0-9]+)\]\+\$$/);
    if (charClass?.[1]) {
      const alphabet = charClass[1].slice(0, 4);
      return alphabet.repeat(6);
    }
    return "";
  }
  if (prop.type === "array") return [];
  return null;
}

function buildInitialSampleValue(): unknown {
  if (!props.registry || props.kind === "block") return null;
  const enums = props.registry.getEnumValues(props.typeUri);
  if (enums && enums.length > 0) return enums[0];

  const wire = manifest.value?.wire_value_schema as Record<string, any> | undefined;
  if (wire && wire.type === "object" && wire.properties && typeof wire.properties === "object") {
    const required = new Set<string>(Array.isArray(wire.required) ? wire.required : []);
    const obj: Record<string, unknown> = {};
    for (const [k, prop] of Object.entries(wire.properties as Record<string, Record<string, any>>)) {
      if (!required.has(k) && prop.const === undefined && prop.default === undefined) continue;
      obj[k] = sampleFromSchemaProp(prop);
    }
    return obj;
  }
  return null;
}

function resetSample() {
  previewValue.value = buildInitialSampleValue();
}

watch(
  () => [props.typeUri, props.kind, props.registryRevision],
  () => {
    previewMode.value = "editor";
    resetSample();
  },
  { immediate: true },
);

const paramNames = computed(() => {
  const srcProps =
    props.schema?.properties ??
    ((manifest.value?.param_schema as Record<string, any> | undefined)?.properties as
      | Record<string, Record<string, any>>
      | undefined) ??
    {};
  return Object.keys(srcProps);
});
</script>

<template>
  <div class="preview-stage" :class="{ 'is-compact': compact }" data-testid="component-preview-stage">
    <div class="ps-head">
      <div class="ps-title-wrap">
        <div class="ps-title-row">
          <strong class="ps-title">{{ title }}</strong>
          <span class="ps-density-pill">{{ densityLabel }}</span>
        </div>
        <div class="ps-sub muted">
          <span>{{ kind === "type" ? "Field" : "Block" }}</span>
          <template v-if="provider"> · {{ provider }}</template>
          <template v-if="showTechDetails"> · <code class="mono">{{ typeUri }}</code></template>
        </div>
      </div>

      <div class="ps-controls">
        <div class="ps-mode-seg" role="tablist" aria-label="Preview render mode">
          <button
            type="button"
            class="ps-mode-btn"
            :class="{ active: previewMode === 'editor' }"
            @click="previewMode = 'editor'"
          >
            Editor
          </button>
          <button
            type="button"
            class="ps-mode-btn"
            :class="{ active: previewMode === 'compact' }"
            @click="previewMode = 'compact'"
          >
            Compact
          </button>
          <button
            type="button"
            class="ps-mode-btn"
            :class="{ active: previewMode === 'readonly' }"
            @click="previewMode = 'readonly'"
          >
            Readonly
          </button>
        </div>
        <button
          type="button"
          class="ps-reset-btn"
          title="Reset interactive preview"
          aria-label="Reset interactive preview"
          @click="resetSample"
        >
          <RotateCcw :size="12" />
        </button>
      </div>
    </div>

    <div class="ps-canvas">
      <div v-if="!enabled" class="ps-disabled-note">
        <Blocks :size="16" class="muted" />
        <span>Enable this plugin to load its live interactive preview.</span>
      </div>
      <div v-else-if="!registry" class="ps-disabled-note">
        <Blocks :size="16" class="muted" />
        <span>Live preview unavailable in offline unit mode.</span>
      </div>
      <div v-else class="ps-widget-frame" :class="`mode-${previewMode}`">
        <WidgetSlot
          :registry="registry"
          :registry-revision="registryRevision"
          :type-uri="typeUri"
          :mode="previewMode"
          :readonly="previewMode === 'readonly'"
          :label="title"
          :model-value="previewValue"
          :params="sampleParams"
          :fallback="fallback"
          @update:model-value="(v) => (previewValue = v)"
        />
      </div>
    </div>

    <div v-if="paramNames.length > 0 && !compact" class="ps-meta-foot">
      <span class="muted">Configurable:</span>
      <span class="ps-meta-tags">{{ paramNames.slice(0, 4).join(" · ") }}{{ paramNames.length > 4 ? ` +${paramNames.length - 4}` : "" }}</span>
    </div>
  </div>
</template>

<style scoped>
.preview-stage {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.ps-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ps-title-wrap {
  min-width: 0;
}
.ps-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.ps-title {
  font-size: 13.5px;
  font-weight: 650;
  color: var(--text-primary);
}
.ps-density-pill {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  background: #f4f3ef;
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}
.ps-sub {
  margin-top: 2px;
  font-size: 11.5px;
  word-break: break-all;
}
.ps-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.ps-mode-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}
.ps-mode-btn {
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 11px;
  font-weight: 560;
  padding: 3px 8px;
  border-radius: 5px;
  cursor: pointer;
}
.ps-mode-btn.active {
  background: #ffffff;
  color: var(--text-primary);
  font-weight: 640;
  box-shadow: 0 1px 2px rgba(24, 24, 27, 0.08);
}
.ps-reset-btn {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.ps-reset-btn:hover {
  color: var(--text-primary);
  border-color: var(--border-strong);
}
.ps-canvas {
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background:
    radial-gradient(circle at 1px 1px, rgba(24, 24, 27, 0.055) 1px, transparent 0) 0 0 / 14px 14px,
    #faf9f6;
  padding: 14px 12px;
  min-height: 110px;
  max-height: 310px;
  overflow: auto;
  display: flex;
  flex-direction: column;
}
.preview-stage.is-compact .ps-canvas {
  min-height: 86px;
  max-height: 250px;
  padding: 11px 10px;
}
.ps-widget-frame {
  margin: auto 0;
  background: #ffffff;
  border: 1px solid rgba(24, 24, 27, 0.09);
  border-radius: 9px;
  padding: 10px 11px;
  box-shadow: 0 2px 8px rgba(24, 24, 27, 0.04);
  min-width: 0;
}
.ps-widget-frame.mode-compact {
  align-self: flex-start;
  padding: 6px 10px;
}
.ps-disabled-note {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 18px 10px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}
.ps-meta-foot {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 11.5px;
  flex-wrap: wrap;
}
.ps-meta-tags {
  color: var(--text-secondary);
  font-weight: 520;
}
</style>
