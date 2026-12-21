<script setup lang="ts">
import { computed, ref } from "vue";
import type { TurnNavigatorItem } from "./types.js";

const props = defineProps<{
  turns: TurnNavigatorItem[];
  activeMessageId: string | null;
}>();

const emit = defineEmits<{
  (e: "selectTurn", messageId: string): void;
}>();

const hoveredIdx = ref<number | null>(null);

const hoveredTurn = computed<TurnNavigatorItem | null>(() => {
  if (hoveredIdx.value === null) return null;
  return props.turns[hoveredIdx.value] ?? null;
});

const previewTopPx = computed<number>(() => {
  if (hoveredIdx.value === null) return 0;
  return hoveredIdx.value * 14 + 5;
});
</script>

<template>
  <nav
    v-if="turns.length >= 2"
    class="dsh-turn-rail"
    aria-label="Conversation turns"
    data-testid="copilot-turn-rail"
    @mouseleave="hoveredIdx = null"
  >
    <div class="dsh-turn-marks" :style="{ height: `${turns.length * 14}px` }">
      <button
        v-for="(turn, idx) in turns"
        :key="turn.messageId"
        type="button"
        class="dsh-turn-mark"
        :class="{
          'is-active': activeMessageId === turn.messageId,
          'is-preview': hoveredIdx === idx,
          'is-busy': turn.running,
        }"
        :style="{ top: `${idx * 14}px` }"
        :aria-label="`Jump to turn ${turn.index}: ${turn.promptPreview}`"
        @mouseenter="hoveredIdx = idx"
        @focus="hoveredIdx = idx"
        @blur="hoveredIdx = null"
        @click="emit('selectTurn', turn.messageId)"
      />
    </div>

    <div
      v-if="hoveredTurn"
      class="dsh-turn-preview"
      :style="{ '--turn-preview-center': `${previewTopPx}px` }"
    >
      <div class="dsh-turn-preview-head">
        <span class="dsh-turn-preview-idx tabular">#{{ hoveredTurn.index }}</span>
        <span class="dsh-turn-preview-prompt">{{ hoveredTurn.promptPreview }}</span>
      </div>
      <div v-if="hoveredTurn.responsePreview" class="dsh-turn-preview-resp">
        {{ hoveredTurn.responsePreview }}
      </div>
    </div>
  </nav>
</template>
