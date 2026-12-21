<script setup lang="ts">
withDefaults(
  defineProps<{
    edge: "left" | "right";
    dragging?: boolean;
    label: string;
    width: number;
    minWidth: number;
    maxWidth: number;
    testId?: string;
  }>(),
  { dragging: false, testId: undefined },
);

const emit = defineEmits<{
  (e: "pointerdown", ev: PointerEvent): void;
  (e: "dblclick", ev: MouseEvent): void;
  (e: "keydown", ev: KeyboardEvent): void;
}>();
</script>

<template>
  <div
    role="separator"
    aria-orientation="vertical"
    tabindex="0"
    class="pane-resizer"
    :class="[`edge-${edge}`, { 'is-dragging': dragging }]"
    :aria-label="label"
    :aria-valuenow="width"
    :aria-valuemin="minWidth"
    :aria-valuemax="maxWidth"
    :data-testid="testId"
    title="Drag to resize · Double-click to reset"
    @pointerdown="emit('pointerdown', $event)"
    @dblclick="emit('dblclick', $event)"
    @keydown="emit('keydown', $event)"
  >
    <span class="pane-resizer-line" aria-hidden="true" />
    <span class="pane-resizer-grip" aria-hidden="true" />
  </div>
</template>

<style scoped>
.pane-resizer {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 9px;
  z-index: 32;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
  display: flex;
  align-items: center;
  justify-content: center;
  outline: none;
}

.pane-resizer.edge-right {
  right: 0;
}

.pane-resizer.edge-left {
  left: 0;
}

.pane-resizer-line {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: transparent;
  transition: background-color 140ms ease;
}

.pane-resizer.edge-right .pane-resizer-line {
  right: 0;
}

.pane-resizer.edge-left .pane-resizer-line {
  left: 0;
}

.pane-resizer-grip {
  position: relative;
  width: 3px;
  height: 28px;
  border-radius: 999px;
  background: transparent;
  transition: background-color 140ms ease, transform 140ms ease;
}

.pane-resizer:hover .pane-resizer-line,
.pane-resizer:focus-visible .pane-resizer-line {
  background: var(--border-strong);
}

.pane-resizer:hover .pane-resizer-grip,
.pane-resizer:focus-visible .pane-resizer-grip {
  background: var(--text-muted);
}

.pane-resizer.is-dragging .pane-resizer-line {
  background: var(--accent-teal);
}

.pane-resizer.is-dragging .pane-resizer-grip {
  background: var(--accent-teal);
  transform: scaleY(1.25);
}
</style>
