<script setup lang="ts">
import type { FallbackSpec, FrontendHostAdapter, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import { humanizeTitle, showTechDetails } from "../utils/humanize.js";
import WidgetSlot from "./WidgetSlot.vue";

defineProps<{
  refId: string;
  varDef: Record<string, any>;
  caption?: string;
  span?: number;
  variant?: "cell" | "panel";
  figNo?: string;
  autoReadonly?: boolean;
  isReadonly: boolean;
  mode: "preview" | "entry" | "archive";
  modelValue: unknown;
  protocolDefault?: { value: unknown; set: (value: unknown) => void };
  fallback?: FallbackSpec;
  registry: WidgetRegistry;
  registryRevision?: number;
  host?: FrontendHostAdapter;
}>();

const emit = defineEmits<{
  (e: "update", value: unknown): void;
}>();
</script>

<template>
  <section
    :class="[
      variant === 'panel' ? 'eln-embed-card' : 'eln-widget-cell',
      span && variant !== 'panel' ? `span-${span}` : '',
    ]"
    :data-field-id="refId"
    :data-follow-label="caption || varDef.label"
  >
    <div :class="variant === 'panel' ? 'eln-embed-header' : 'eln-widget-cell-head'">
      <div class="row-actions" style="gap: 7px; min-width: 0">
        <span v-if="figNo" class="eln-fig-badge mono">FIG. {{ figNo }}</span>
        <strong :class="variant === 'panel' ? '' : 'eln-widget-cell-title'">
          {{ humanizeTitle(String(caption || varDef.label || refId)) }}
        </strong>
        <span v-if="showTechDetails && caption" class="mono muted" style="font-size: 11px">{{ refId }}</span>
      </div>
      <span
        v-if="showTechDetails || autoReadonly"
        class="badge"
        :class="autoReadonly ? 'badge-warm' : 'badge-info mono'"
        style="margin-left: auto"
      >
        {{ autoReadonly ? "auto-generated" : varDef.type_uri }}
      </span>
    </div>

    <WidgetSlot
      :registry="registry"
      :registry-revision="registryRevision"
      :type-uri="varDef.type_uri"
      :mode="isReadonly || autoReadonly ? 'readonly' : 'editor'"
      :readonly="isReadonly || autoReadonly"
      :label="humanizeTitle(String(caption || varDef.label || refId))"
      :ui="varDef.ui"
      :model-value="modelValue"
      :protocol-default="mode === 'preview' ? protocolDefault : undefined"
      :params="varDef.params"
      :fallback="fallback"
      :host="host"
      @update:model-value="(val) => emit('update', val)"
    />
  </section>
</template>
