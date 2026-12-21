<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, watch } from "vue";
import type { WorldPage } from "../world.js";

const props = defineProps<{
  viewer: string;
  href: string;
  depth: number;
  label: string;
}>();
const emit = defineEmits<{
  activate: [];
  page: [data: WorldPage];
  wheelStep: [event: WheelEvent];
  shortcut: [event: KeyboardEvent];
}>();
const frame = ref<HTMLIFrameElement>();
const page = shallowRef<WorldPage>();
const source = props.href;

// Keep the document, scroll position and plugin state when a window comes
// forward. A route change from the active window only invalidates its siblings.
watch(
  () => props.href,
  (href) => {
    if (!props.depth) return;
    page.value = undefined;
    // A nested history entry would make Back act on an invisible sibling.
    // The initial src can differ from the actual route after in-page navigation.
    frame.value?.contentWindow?.location.replace(href);
  },
);
watch([page, () => props.depth], () => {
  if (!props.depth && page.value) emit("page", page.value);
});

function onWheel(event: WheelEvent) {
  if (!props.depth) emit("wheelStep", event);
}
function onKey(event: KeyboardEvent) {
  if (!props.depth && (event.key === "Escape" || event.key === "Enter")) emit("shortcut", event);
}
function loaded() {
  const win = frame.value?.contentWindow;
  win?.addEventListener("wheel", onWheel, { capture: true, passive: false });
  win?.addEventListener("keydown", onKey);
}
onBeforeUnmount(() => {
  const win = frame.value?.contentWindow;
  win?.removeEventListener("wheel", onWheel, true);
  win?.removeEventListener("keydown", onKey);
});
</script>

<template>
  <div class="time-window" :data-depth="depth" :aria-hidden="depth < 0 || undefined">
    <iframe
      ref="frame"
      data-world-window
      :data-viewer="viewer"
      :title="label"
      :inert="depth !== 0"
      :aria-hidden="depth !== 0 || undefined"
      :tabindex="depth ? -1 : 0"
      :src="source"
      @world-page="page = ($event as CustomEvent<WorldPage>).detail"
      @load="loaded"
    />
    <button v-if="depth > 0" class="time-select" type="button" :aria-label="label" @click="emit('activate')">
      <span>{{ label }}</span>
    </button>
  </div>
</template>
