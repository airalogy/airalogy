<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useLanguage } from "../composables/useLanguage.js";
import { timeScale } from "../utils/timeScale.js";

const props = defineProps<{ now: Date; focus: Date; first?: string; historical: boolean }>();
const emit = defineEmits<{ jump: [date: Date] }>();
const lang = useLanguage();
const t = (en: string, zh: string) => (lang.value.preferences.ui === "zh-CN" ? zh : en);
const month = computed(
  () =>
    new Intl.DateTimeFormat(t("en-US", "zh-CN"), {
      year: "numeric",
      month: "short",
      timeZone: "UTC",
    }),
);
const scale = computed(() => timeScale(props.now, props.focus, props.first));
const rail = ref<HTMLElement>();
const horizontal = ref(false);
const length = ref(600);
const hover = ref<number | null>(null);
let pointer: number | null = null;
let observer: ResizeObserver | undefined;
const preview = computed(() => (hover.value === null ? undefined : scale.value.endOfMonth(hover.value)));
const marker = computed(() => hover.value ?? (props.historical ? scale.value.selected : null));
const spacing = computed(() => length.value / scale.value.months);
const yearStep = computed(() => Math.ceil((horizontal.value ? 46 : 28) / (12 * spacing.value)));

function measure(rect: DOMRectReadOnly) {
  horizontal.value = rect.width > rect.height;
  length.value = Math.max(rect.width, rect.height);
}
onMounted(() => {
  if (!rail.value || typeof ResizeObserver === "undefined") return;
  observer = new ResizeObserver(([entry]) => {
    if (entry) measure(entry.contentRect);
  });
  observer.observe(rail.value);
});
onBeforeUnmount(() => observer?.disconnect());
watch(scale, () => {
  hover.value = null;
});

function showYear(offset: number) {
  if (offset % (12 * yearStep.value)) return false;
  return marker.value === null || Math.abs(offset - marker.value) * spacing.value > (horizontal.value ? 50 : 28);
}
function move(e: PointerEvent) {
  if (pointer !== null && e.pointerId !== pointer) return;
  const box = rail.value!.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const ratio = box.width > box.height ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height;
  hover.value = Math.round(Math.max(0, Math.min(1, ratio)) * scale.value.months);
}
function start(e: PointerEvent) {
  if (e.button !== 0 || pointer !== null) return;
  pointer = e.pointerId;
  rail.value?.setPointerCapture?.(e.pointerId);
  move(e);
}
function commit() {
  if (preview.value) emit("jump", preview.value);
  cancel();
}
function cancel() {
  pointer = null;
  hover.value = null;
}
function release(e: PointerEvent) {
  if (e.pointerId !== pointer) return;
  move(e);
  commit();
}
function adjust(by: number) {
  hover.value = Math.max(0, Math.min(scale.value.months, (hover.value ?? scale.value.selected) + by));
}
function key(e: KeyboardEvent) {
  switch (e.key) {
    case "ArrowUp":
    case "ArrowLeft":
      adjust(-1);
      break;
    case "ArrowDown":
    case "ArrowRight":
      adjust(1);
      break;
    case "PageUp":
      adjust(-12);
      break;
    case "PageDown":
      adjust(12);
      break;
    case "Home":
      hover.value = 0;
      break;
    case "End":
      hover.value = scale.value.months;
      break;
    case "Enter":
    case " ":
      commit();
      break;
    case "Escape":
      if (hover.value === null) return;
      cancel();
      break;
    default:
      return;
  }
  e.preventDefault();
  e.stopPropagation();
}
</script>

<template>
  <div
    ref="rail"
    class="world-ruler"
    role="slider"
    tabindex="0"
    :aria-label="
      t('Timeline. Use arrows to choose a month and Enter to visit it.', '时间轴，用方向键选择月份，按回车前往')
    "
    :aria-orientation="horizontal ? 'horizontal' : 'vertical'"
    :aria-valuemin="0"
    :aria-valuemax="scale.months"
    :aria-valuenow="hover ?? scale.selected"
    :aria-valuetext="month.format(preview ?? focus)"
    @keydown="key"
    @blur="cancel"
    @pointerdown="start"
    @pointermove="move"
    @pointerup="release"
    @pointercancel="cancel"
    @lostpointercapture="cancel"
    @pointerleave="pointer === null && cancel()"
  >
    <span
      v-for="tick in scale.ticks"
      :key="tick.offset"
      aria-hidden="true"
      class="ruler-tick"
      :class="{
        major: tick.major,
        quarter: tick.quarter,
        near: hover !== null && Math.abs(tick.offset - hover) <= 2 * scale.stride,
        faint: !tick.quarter && spacing < 4 && tick.offset % 2 !== 0,
        current: historical && tick.offset === scale.selected,
      }"
      :style="{ '--offset': (tick.offset / scale.months) * 100 + '%' }"
    >
      <span v-if="tick.major && showYear(tick.offset)">{{ tick.year }}</span>
    </span>
    <div
      v-if="marker !== null"
      aria-hidden="true"
      class="ruler-position"
      :class="{ preview }"
      :style="{ '--offset': (marker / scale.months) * 100 + '%' }"
    >
      <span>{{ month.format(preview ?? focus) }}</span>
    </div>
  </div>
</template>

<style scoped>
.world-ruler {
  position: fixed;
  z-index: 3;
  right: 0;
  top: max(46px, 8dvh);
  bottom: var(--time-foot);
  width: var(--time-right);
  cursor: crosshair;
  user-select: none;
  touch-action: none;
  font-variant-numeric: tabular-nums;
  outline-offset: -2px;
}
.world-ruler:focus-visible {
  outline: 1px solid var(--time-light);
  border-radius: var(--radius-control);
}
.ruler-tick,
.ruler-position {
  position: absolute;
  top: var(--offset, 0);
  right: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  height: 1px;
  width: 12%;
  background: currentColor;
  color: rgba(255, 255, 255, 0.36);
  transition:
    width 160ms var(--ease-out-expo),
    color 150ms;
  pointer-events: none;
}
.ruler-tick.quarter {
  width: 18%;
  color: rgba(255, 255, 255, 0.54);
}
.ruler-tick.major {
  width: 26%;
  color: rgba(255, 255, 255, 0.84);
}
.ruler-tick.near {
  width: 31%;
  color: rgba(255, 255, 255, 0.88);
}
.ruler-tick.faint {
  visibility: hidden;
}
.ruler-tick.current,
.ruler-position {
  height: 2px;
  width: 31%;
  background: var(--time-light);
  box-shadow: 0 0 12px var(--time-light);
}
.ruler-position::before {
  position: absolute;
  left: 0;
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--time-light);
  box-shadow: 0 0 12px var(--time-light);
}
.ruler-tick span,
.ruler-position span {
  position: absolute;
  right: calc(100% + 10px);
  font-weight: 500;
  font-size: 13px;
  line-height: 1.3;
  white-space: nowrap;
}
.ruler-position span {
  color: var(--time-light);
  font-weight: 650;
  text-shadow: 0 1px 4px var(--text-primary);
}
.ruler-position.preview span {
  padding: 6px 10px;
  color: var(--text-primary);
  text-shadow: none;
  background: var(--bg-surface);
  border-radius: var(--radius-control);
  box-shadow: var(--shadow-md);
}
@media (max-width: 900px), (max-height: 540px) {
  .world-ruler {
    inset: auto 42px 0;
    bottom: calc(var(--time-foot) - 42px);
    width: auto;
    height: 38px;
  }
  .ruler-tick,
  .ruler-position {
    top: 0;
    left: var(--offset, 0);
    right: auto;
    align-items: flex-start;
    justify-content: center;
    width: 1px !important;
    height: 6px;
  }
  .ruler-tick.quarter {
    height: 9px;
  }
  .ruler-tick.major,
  .ruler-tick.near {
    height: 13px;
  }
  .ruler-position,
  .ruler-tick.current {
    height: 14px;
    width: 2px !important;
  }
  .ruler-position::before {
    left: auto;
    bottom: 0;
  }
  .ruler-tick span,
  .ruler-position span {
    top: 17px;
    right: auto;
    font-size: 11px;
  }
  .world-ruler:focus-visible {
    outline: none;
  }
  .world-ruler:focus-visible::before {
    content: "";
    position: absolute;
    inset: 0 -32px;
    border-radius: var(--radius-control);
    outline: 1px solid var(--time-light);
    pointer-events: none;
  }
  .ruler-position.preview span {
    top: 15px;
    padding: 3px 6px;
  }
}
</style>
