<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{
  value: number | string;
}>();

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

/**
 * Split into right-aligned slots so unchanged lower/higher digit positions remain locked
 * while ONLY the changing digit columns roll vertically (#13 Odometer Rolling Digits).
 */
const slots = computed(() => {
  const str = String(props.value);
  const len = str.length;
  return str.split("").map((ch, idx) => ({
    key: `pos-${len - idx}`,
    char: ch,
    digit: /^\d$/.test(ch) ? Number(ch) : null,
  }));
});
</script>

<template>
  <span class="rolling-number" :aria-label="String(value)">
    <template v-for="slot in slots" :key="slot.key">
      <span v-if="slot.digit !== null" class="rolling-digit-window" aria-hidden="true">
        <span
          class="rolling-digit-track"
          :style="{ transform: `translate3d(0, -${slot.digit * 10}%, 0)` }"
        >
          <span v-for="d in DIGITS" :key="d" class="rolling-digit-cell">{{ d }}</span>
        </span>
      </span>
      <span v-else class="rolling-static-char" aria-hidden="true">{{ slot.char }}</span>
    </template>
  </span>
</template>

<style scoped>
.rolling-number {
  display: inline-flex;
  align-items: baseline;
  font-variant-numeric: tabular-nums;
  line-height: 1.05;
}
.rolling-digit-window {
  display: inline-block;
  height: 1.05em;
  overflow: hidden;
  vertical-align: top;
}
.rolling-digit-track {
  display: flex;
  flex-direction: column;
  transition: transform 440ms cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}
.rolling-digit-cell {
  height: 1.05em;
  line-height: 1.05em;
  display: flex;
  align-items: center;
  justify-content: center;
}
.rolling-static-char {
  display: inline-block;
  line-height: 1.05em;
}
@media (prefers-reduced-motion: reduce) {
  .rolling-digit-track {
    transition: none;
  }
}
</style>
