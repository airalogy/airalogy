<script setup lang="ts">
import { vSlideIndicator } from "./slideIndicator.js";

export interface TabOption {
  id: string;
  label: string;
  badge?: string | number;
  testId?: string;
}

defineProps<{
  tabs: TabOption[];
  modelValue: string;
  layoutId: string;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: string): void;
}>();
</script>

<template>
  <div class="segmented-tabs" role="tablist">
    <button
      v-for="t in tabs"
      :key="t.id"
      type="button"
      role="tab"
      class="segmented-tab-btn"
      :class="{ active: modelValue === t.id }"
      :aria-selected="modelValue === t.id"
      :data-testid="t.testId"
      @click="emit('update:modelValue', t.id)"
    >
      <span
        v-if="modelValue === t.id"
        class="segmented-tab-indicator"
        v-slide-indicator="layoutId"
      />
      <span class="segmented-tab-label">
        {{ t.label }}
        <span v-if="t.badge !== undefined" class="segmented-tab-badge">{{ t.badge }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.segmented-tabs {
  display: inline-flex;
  flex-wrap: nowrap;
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
  gap: 4px;
  padding: 4px;
  background: rgba(24, 24, 27, 0.045);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  margin-bottom: 18px;
}
.segmented-tabs::-webkit-scrollbar {
  display: none;
}
.segmented-tab-btn {
  position: relative;
  flex-shrink: 0;
  white-space: nowrap;
  border: 0;
  background: transparent;
  padding: 7px 14px;
  border-radius: 7px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
  cursor: pointer;
  transition: color 180ms cubic-bezier(0.22, 1, 0.36, 1), transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
}
@media (max-width: 640px) {
  .segmented-tab-btn {
    padding: 6px 10px;
    font-size: 12px;
  }
}
.segmented-tab-btn:active {
  transform: scale(0.97);
}
.segmented-tab-btn:hover {
  color: var(--text-primary);
}
.segmented-tab-btn.active {
  color: var(--text-primary);
}
.segmented-tab-indicator {
  position: absolute;
  inset: 0;
  background: #ffffff;
  border-radius: 7px;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08), 0 0 0 1px rgba(15, 23, 42, 0.05);
  z-index: 0;
}
.segmented-tab-label {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.segmented-tab-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(24, 24, 27, 0.08);
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
</style>
