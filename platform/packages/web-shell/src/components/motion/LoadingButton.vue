<script setup lang="ts">
import { ref, watch } from "vue";
import { Loader2 } from "@lucide/vue";

const props = withDefaults(
  defineProps<{
    loading?: boolean;
    disabled?: boolean;
    variant?: "primary" | "secondary" | "success" | "danger" | "white" | "ghost";
    size?: "sm" | "md";
    type?: "button" | "submit";
    testId?: string;
  }>(),
  {
    loading: false,
    disabled: false,
    variant: "primary",
    size: "md",
    type: "button",
  },
);

const emit = defineEmits<{
  (e: "click", event: MouseEvent): void;
}>();

const btnEl = ref<HTMLButtonElement | null>(null);
const lockedWidth = ref<number | null>(null);

watch(
  () => props.loading,
  (isLoading) => {
    if (isLoading && btnEl.value) {
      lockedWidth.value = Math.ceil(btnEl.value.getBoundingClientRect().width);
    } else if (!isLoading) {
      lockedWidth.value = null;
    }
  },
);

function onClick(ev: MouseEvent) {
  if (props.loading || props.disabled) return;
  if (btnEl.value) {
    lockedWidth.value = Math.ceil(btnEl.value.getBoundingClientRect().width);
  }
  emit("click", ev);
}
</script>

<template>
  <button
    ref="btnEl"
    :type="type"
    class="btn btn-tactile"
    :class="[
      `btn-${variant}`,
      size === 'sm' ? 'btn-sm' : '',
      { 'is-loading': loading },
    ]"
    :style="loading && lockedWidth ? { minWidth: `${lockedWidth}px` } : undefined"
    :disabled="disabled || loading"
    :data-testid="testId"
    @click="onClick"
  >
    <span class="btn-label" :class="{ hidden: loading }">
      <slot />
    </span>
    <span v-if="loading" class="btn-spinner" aria-hidden="true">
      <Loader2 :size="size === 'sm' ? 14 : 16" class="spin-icon" />
    </span>
  </button>
</template>

<style scoped>
.btn-tactile {
  position: relative;
  overflow: hidden;
}
.btn-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: opacity 150ms cubic-bezier(0.22, 1, 0.36, 1), transform 150ms cubic-bezier(0.22, 1, 0.36, 1);
}
.btn-label.hidden {
  opacity: 0;
  transform: scale(0.92);
}
.btn-spinner {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
}
.spin-icon {
  animation: spin-smooth 0.72s linear infinite;
}
@keyframes spin-smooth {
  to {
    transform: rotate(360deg);
  }
}
</style>
