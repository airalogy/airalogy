<script setup lang="ts">
import { useLanguage } from "../composables/useLanguage.js";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { WidgetDensity, WidgetIntent, WidgetMode, WidgetMountHandle } from "@airalogy/spec/types";
import type { FallbackSpec, FrontendHostAdapter, WidgetRegistry } from "@airalogy/plugin-sdk-web";

const props = withDefaults(
  defineProps<{
    registry: WidgetRegistry;
    registryRevision?: number;
    typeUri: string;
    mode?: WidgetMode;
    intent?: WidgetIntent;
    density?: WidgetDensity;
    modelValue: unknown;
    protocolDefault?: { value: unknown; set: (value: unknown) => void };
    previousValue?: unknown;
    params?: Record<string, unknown>;
    label?: string;
    ui?: Record<string, unknown>;
    disabled?: boolean;
    readonly?: boolean;
    fallback?: FallbackSpec;
    host?: FrontendHostAdapter;
  }>(),
  {
    registryRevision: 0,
    mode: "editor",
    params: () => ({}),
    disabled: false,
    readonly: false,
  },
);

const emit = defineEmits<{
  (e: "update:modelValue", value: unknown): void;
}>();

const hostEl = ref<HTMLElement | null>(null);
const slotError = ref<string | null>(null);
const resolve = () => props.registry.resolve(props.typeUri, props.fallback);
const resolvedWidget = shallowRef(resolve());
let generation = 0;
const isFallback = computed(() => resolvedWidget.value.isFallback);
/**
 * Key host DOM node by fallback state so switching between Shadow DOM plugin widget
 * and Light DOM deterministic fallback always mounts into a clean container element.
 */
const slotKey = computed(() => `${props.typeUri}:${isFallback.value ? "fb" : "plugin"}:${props.registryRevision}`);
let handle: WidgetMountHandle | null = null;

const language = useLanguage();
function buildCtx() {
  return {
    mode: props.mode,
    intent: props.intent,
    density: props.density,
    protocolDefault: props.protocolDefault,
    value: props.modelValue,
    previousValue: props.previousValue,
    params: props.params,
    label: props.label,
    ui: props.ui,
    disabled: props.disabled,
    readonly: props.readonly,
    host: { ...props.host, language: props.host?.language ?? language.value },
    onChange: (next: unknown) => emit("update:modelValue", next),
  };
}

function safeMount(el: HTMLElement, def: { mount: (target: HTMLElement, ctx: ReturnType<typeof buildCtx>) => WidgetMountHandle }): WidgetMountHandle | null {
  try {
    slotError.value = null;
    return def.mount(el, buildCtx());
  } catch (err) {
    slotError.value = err instanceof Error ? err.message : String(err);
    console.error("[WidgetSlot] Plugin widget crashed during mount:", props.typeUri, err);
    return null;
  }
}

async function mountWidget(first = false) {
  const current = ++generation;
  try {
    handle?.unmount();
  } catch {
    // Isolate faulty plugin unmount
  }
  handle = null;
  slotError.value = null;
  if (!first) {
    resolvedWidget.value = resolve();
    await nextTick();
  }
  if (!hostEl.value || current !== generation) return;
  handle = safeMount(hostEl.value, resolvedWidget.value.definition);
  const { registry, typeUri } = props;
  if (!isFallback.value || !registry.hasLazy(typeUri)) return;
  try {
    const loaded = await registry.ensureLoaded(typeUri);
    if (!loaded || current !== generation || !hostEl.value) return;
    const next = resolve();
    if (next.isFallback) return;
    try {
      handle?.unmount();
    } catch {
      // ignore unmount error
    }
    handle = null;
    resolvedWidget.value = next;
    await nextTick();
    if (current === generation && hostEl.value) {
      handle = safeMount(hostEl.value, next.definition);
    }
  } catch (err) {
    console.warn("Unable to load widget", typeUri, err);
  }
}

onMounted(() => mountWidget(true));
onBeforeUnmount(() => {
  generation++;
  try {
    handle?.unmount();
  } catch {
    // ignore unmount error
  }
  handle = null;
});

watch(
  () => [props.typeUri, props.registry, props.fallback, props.registryRevision],
  () => mountWidget(),
);

watch(
  () => [props.modelValue, props.previousValue, props.mode, props.disabled, props.readonly, props.params, props.label, props.ui, props.protocolDefault, language.value],
  () => {
    try {
      handle?.update(buildCtx());
    } catch (err) {
      slotError.value = err instanceof Error ? err.message : String(err);
      console.error("[WidgetSlot] Plugin widget crashed during update:", props.typeUri, err);
    }
  },
  { deep: true },
);
</script>

<template>
  <div
    v-if="slotError"
    class="widget-slot widget-slot-error"
    data-slot-error="true"
    :data-aira-widget-type="typeUri"
    :data-aira-widget-mode="mode"
    :data-aira-widget-label="label || undefined"
    role="alert"
  >
    <strong>Widget isolated ({{ typeUri }})</strong>: {{ slotError }}
  </div>
  <div
    v-else
    :key="slotKey"
    ref="hostEl"
    class="widget-slot"
    :data-fallback="isFallback ? 'true' : 'false'"
    :data-aira-widget-type="typeUri"
    :data-aira-widget-mode="mode"
    :data-aira-widget-label="label || undefined"
  />
</template>
