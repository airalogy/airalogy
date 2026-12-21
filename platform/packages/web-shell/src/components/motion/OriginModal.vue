<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";
import { AnimatePresence, M as Motion } from "motion-v";
import { SPRING_BOUNCE, type PointOrigin } from "./motionPresets.js";

const props = withDefaults(
  defineProps<{
    open: boolean;
    origin?: PointOrigin | null;
    maxWidth?: string;
    testId?: string;
    ariaLabel?: string;
  }>(),
  {
    origin: null,
    maxWidth: "560px",
  },
);

const emit = defineEmits<{
  (e: "close"): void;
}>();

function onEscKey(ev: KeyboardEvent) {
  if (ev.key === "Escape" && props.open && !ev.defaultPrevented && !ev.isComposing) emit("close");
}
onMounted(() => {
  if (typeof window !== "undefined") window.addEventListener("keydown", onEscKey);
});
onBeforeUnmount(() => {
  if (typeof window !== "undefined") window.removeEventListener("keydown", onEscKey);
});

/**
 * Compute transform-origin relative to the viewport center where the modal settles,
 * so the dialog expands directly out of the triggering button (#7 Origin Scale).
 */
const dialogTransformOrigin = computed(() => {
  if (!props.origin || typeof window === "undefined") return "50% 50%";
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const dx = props.origin.x - vw / 2;
  const dy = props.origin.y - vh / 2;
  return `calc(50% + ${Math.round(dx)}px) calc(50% + ${Math.round(dy)}px)`;
});
</script>

<template>
  <Teleport to="body">
    <AnimatePresence>
      <Motion
        v-if="open"
        key="origin-modal-backdrop"
        as="div"
        class="modal-backdrop"
        :initial="{ opacity: 0 }"
        :animate="{ opacity: 1 }"
        :exit="{ opacity: 0 }"
        :transition="{ duration: 0.2 }"
        @click.self="emit('close')"
      >
        <Motion
          key="origin-modal-dialog"
          as="div"
          role="dialog"
          aria-modal="true"
          :aria-label="ariaLabel"
          class="modal-dialog"
          :data-testid="testId"
          :style="{
            width: `min(${maxWidth}, 100%)`,
            transformOrigin: dialogTransformOrigin,
          }"
          :initial="{ opacity: 0, scale: 0.72, y: 8 }"
          :animate="{ opacity: 1, scale: 1, y: 0 }"
          :exit="{ opacity: 0, scale: 0.82, y: 6 }"
          :transition="{ ...SPRING_BOUNCE, opacity: { duration: 0.1 } }"
        >
          <slot />
        </Motion>
      </Motion>
    </AnimatePresence>
  </Teleport>
</template>
