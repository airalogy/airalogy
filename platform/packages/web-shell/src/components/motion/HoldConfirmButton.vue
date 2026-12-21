<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { Loader2 } from "@lucide/vue";

const props = withDefaults(
  defineProps<{
    label: string;
    holdingLabel?: string;
    durationMs?: number;
    variant?: "danger" | "secondary" | "warn";
    size?: "sm" | "md";
    disabled?: boolean;
    loading?: boolean;
    testId?: string;
  }>(),
  {
    holdingLabel: "Hold…",
    durationMs: 650,
    variant: "danger",
    size: "sm",
    disabled: false,
    loading: false,
  },
);

const emit = defineEmits<{
  (e: "confirm"): void;
}>();

const holding = ref(false);
const progress = ref(0);
const canceledHint = ref(false);
let rafId: number | null = null;
let startTs = 0;
let hintTimer: ReturnType<typeof setTimeout> | null = null;

function clearRaf() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function startHold() {
  if (props.disabled || props.loading || holding.value) return;
  holding.value = true;
  canceledHint.value = false;
  startTs = performance.now();

  const tick = (now: number) => {
    if (!holding.value) return;
    const elapsed = now - startTs;
    const pct = Math.min(1, elapsed / props.durationMs);
    progress.value = pct;
    if (pct >= 1) {
      holding.value = false;
      clearRaf();
      progress.value = 0;
      emit("confirm");
      return;
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

function cancelHold(showHint = true) {
  if (!holding.value) return;
  const hadProgress = progress.value > 0.04 && progress.value < 1;
  holding.value = false;
  clearRaf();
  progress.value = 0;
  if (showHint && hadProgress) {
    canceledHint.value = true;
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = setTimeout(() => {
      canceledHint.value = false;
    }, 1100);
  }
}

function onKeyDown(ev: KeyboardEvent) {
  if (ev.repeat) return;
  if (ev.key === "Enter" || ev.key === " ") {
    ev.preventDefault();
    startHold();
  }
}

function onKeyUp(ev: KeyboardEvent) {
  if (ev.key === "Enter" || ev.key === " ") {
    cancelHold(true);
  }
}

onBeforeUnmount(() => {
  clearRaf();
  if (hintTimer) clearTimeout(hintTimer);
});
</script>

<template>
  <button
    type="button"
    class="btn hold-confirm-btn"
    :class="[
      `btn-${variant}`,
      size === 'sm' ? 'btn-sm' : '',
      { 'is-holding': holding, 'is-canceled': canceledHint },
    ]"
    :disabled="disabled || loading"
    :data-testid="testId"
    :title="`Press and hold (${Math.round(durationMs / 100) / 10}s) to confirm`"
    @pointerdown.prevent="startHold"
    @pointerup="cancelHold(true)"
    @pointerleave="cancelHold(false)"
    @pointercancel="cancelHold(false)"
    @keydown="onKeyDown"
    @keyup="onKeyUp"
  >
    <span
      class="hold-fill"
      :style="{ transform: `scaleX(${progress})` }"
      aria-hidden="true"
    />
    <span class="hold-content">
      <Loader2 v-if="loading" :size="13" class="spin-icon" />
      <template v-else-if="holding">{{ holdingLabel }}</template>
      <template v-else-if="canceledHint">Hold longer</template>
      <template v-else>{{ label }}</template>
    </span>
  </button>
</template>

<style scoped>
.hold-confirm-btn {
  position: relative;
  overflow: hidden;
  user-select: none;
  touch-action: none;
  min-width: 82px;
}
.hold-confirm-btn.is-holding {
  transform: scale(0.965);
}
.hold-confirm-btn.is-canceled {
  animation: hold-nudge 260ms cubic-bezier(0.36, 0.07, 0.19, 0.97);
}
.hold-fill {
  position: absolute;
  inset: 0;
  transform-origin: left center;
  background: currentColor;
  opacity: 0.22;
  pointer-events: none;
  will-change: transform;
}
.hold-confirm-btn:not(.is-holding) .hold-fill {
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}
.hold-content {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.spin-icon {
  animation: spin-hold 0.72s linear infinite;
}
@keyframes spin-hold {
  to {
    transform: rotate(360deg);
  }
}
@keyframes hold-nudge {
  0%, 100% { transform: translateX(0); }
  25% { transform: translateX(-3px); }
  75% { transform: translateX(3px); }
}
</style>
