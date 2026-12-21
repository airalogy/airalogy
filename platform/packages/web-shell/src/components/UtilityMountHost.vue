<script setup lang="ts">
import { useLanguage } from "../composables/useLanguage.js";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type {
  FrontendHostAdapter,
  UtilityMountHandle,
  UtilityPillState,
  UtilityRegistry,
} from "@airalogy/plugin-sdk-web";

const props = withDefaults(
  defineProps<{
    registry: UtilityRegistry;
    utilityUri: string;
    instanceId: string;
    title: string;
    config?: Record<string, unknown>;
    pinned?: boolean;
    surface?: "pool" | "dock" | "protocol";
    stageId?: string | null;
    host?: FrontendHostAdapter;
  }>(),
  {
    config: () => ({}),
    pinned: false,
    surface: "pool",
    stageId: null,
  },
);

const emit = defineEmits<{
  (e: "pill", pill: UtilityPillState | null): void;
  (e: "configChange", config: Record<string, unknown>): void;
  (e: "stamp", entry: { label: string; payload: Record<string, unknown> }): void;
}>();

const hostEl = ref<HTMLElement | null>(null);
const loading = ref(true);
const loadErr = ref<string | null>(null);
let handle: UtilityMountHandle | null = null;
let mountSeq = 0;

const language = useLanguage();
function buildCtx() {
  return {
    instanceId: props.instanceId,
    title: props.title,
    config: props.config ?? {},
    pinned: props.pinned,
    surface: props.surface,
    stageId: props.stageId,
    host: { ...props.host, language: props.host?.language ?? language.value },
    onPillUpdate: (pill: UtilityPillState | null) => emit("pill", pill),
    onConfigChange: (next: Record<string, unknown>) => emit("configChange", next),
    onStampTelemetry: (entry: { label: string; payload: Record<string, unknown> }) =>
      emit("stamp", entry),
  };
}

async function mountUtility() {
  const seq = ++mountSeq;
  handle?.unmount();
  handle = null;
  loading.value = true;
  loadErr.value = null;

  const ok = await props.registry.ensureLoaded(props.utilityUri);
  if (seq !== mountSeq) return;
  const def = ok ? props.registry.get(props.utilityUri) : undefined;
  if (!def || !hostEl.value) {
    loading.value = false;
    loadErr.value = `Utility '${props.utilityUri}' is not available.`;
    return;
  }
  try {
    handle = def.mount(hostEl.value, buildCtx());
    loading.value = false;
  } catch (err) {
    loading.value = false;
    loadErr.value = err instanceof Error ? err.message : String(err);
  }
}

onMounted(() => {
  void mountUtility();
});

watch(
  () => [props.utilityUri, props.instanceId],
  () => {
    void mountUtility();
  },
);

watch(
  () => [props.title, props.pinned, language.value],
  () => {
    handle?.update?.(buildCtx());
  },
);

onBeforeUnmount(() => {
  ++mountSeq;
  handle?.unmount();
  handle = null;
});
</script>

<template>
  <div class="utility-mount-host" :data-utility-uri="utilityUri">
    <div v-if="loading" class="utility-loading">Loading utility…</div>
    <div v-else-if="loadErr" class="utility-err">{{ loadErr }}</div>
    <div ref="hostEl" class="utility-shadow-root" />
  </div>
</template>

<style scoped>
.utility-mount-host {
  width: 100%;
}
.utility-loading {
  font-size: 12px;
  color: var(--text-muted);
  padding: 8px 4px;
}
.utility-err {
  font-size: 12px;
  color: var(--danger);
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
}
</style>
