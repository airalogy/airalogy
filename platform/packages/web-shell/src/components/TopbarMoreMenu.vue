<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { onClickOutside, onKeyStroke } from "@vueuse/core";
import { Code2, Ellipsis, Eye, RefreshCw } from "@lucide/vue";

const props = defineProps<{
  showTechDetails: boolean;
  agentSyncActive: boolean;
  showAgentLens: boolean;
  refreshing: boolean;
}>();

const emit = defineEmits<{
  (e: "refresh"): void;
  (e: "toggleTechDetails"): void;
  (e: "openAgentLens"): void;
}>();

const open = ref(false);
const triggerRef = ref<HTMLButtonElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);
const menuStyle = ref<Record<string, string>>({});

const hasActiveDevMode = computed(() => props.showTechDetails || props.agentSyncActive);

function computePosition() {
  const el = triggerRef.value;
  if (!el || typeof window === "undefined") return;
  const rect = el.getBoundingClientRect();
  const winW = window.innerWidth;
  const width = Math.min(264, winW - 16);
  let left = rect.right - width;
  left = Math.max(8, Math.min(left, winW - width - 8));
  menuStyle.value = {
    left: `${left}px`,
    top: `${rect.bottom + 6}px`,
    width: `${width}px`,
  };
}

function attachListeners() {
  if (typeof window === "undefined") return;
  window.addEventListener("resize", computePosition);
  window.addEventListener("scroll", computePosition, true);
}

function detachListeners() {
  if (typeof window === "undefined") return;
  window.removeEventListener("resize", computePosition);
  window.removeEventListener("scroll", computePosition, true);
}

function closeMenu(restoreFocus = false) {
  if (!open.value) return;
  try {
    (menuRef.value as HTMLElement & { hidePopover?: () => void })?.hidePopover?.();
  } catch {
    // ignore if browser lacks popover API or already hidden
  }
  open.value = false;
  detachListeners();
  if (restoreFocus) triggerRef.value?.focus();
}

async function openMenu() {
  open.value = true;
  computePosition();
  attachListeners();
  await nextTick();
  try {
    (menuRef.value as HTMLElement & { showPopover?: () => void })?.showPopover?.();
  } catch {
    // fallback to fixed positioning in environments without popover API
  }
  computePosition();
}

function toggleMenu() {
  if (open.value) closeMenu(false);
  else void openMenu();
}

function handleRefresh() {
  closeMenu(false);
  emit("refresh");
}

function handleToggleTech() {
  emit("toggleTechDetails");
}

function handleOpenLens() {
  closeMenu(false);
  emit("openAgentLens");
}

onClickOutside(menuRef, (ev) => {
  if (triggerRef.value && ev.target instanceof Node && triggerRef.value.contains(ev.target)) return;
  closeMenu(false);
});

onKeyStroke("Escape", () => {
  if (open.value) closeMenu(true);
});

onBeforeUnmount(() => {
  detachListeners();
});
</script>

<template>
  <div class="topbar-more-root">
    <button
      ref="triggerRef"
      type="button"
      class="topbar-action topbar-icon-only topbar-more-trigger"
      :class="{ 'is-open': open }"
      aria-haspopup="menu"
      :aria-expanded="open"
      aria-label="Workspace & developer options"
      title="Workspace & developer options"
      data-testid="topbar-more-btn"
      @click="toggleMenu"
    >
      <Ellipsis :size="15" />
      <span
        v-if="hasActiveDevMode"
        class="topbar-more-dot"
        :class="{ 'is-live': agentSyncActive }"
        aria-hidden="true"
      />
    </button>

    <div
      v-if="open"
      ref="menuRef"
      popover="manual"
      class="topbar-more-menu"
      :style="menuStyle"
      role="menu"
      aria-label="Workspace & developer options"
      data-testid="topbar-more-menu"
    >
      <div class="topbar-more-section-label">Workspace</div>
      <button
        type="button"
        class="topbar-more-item"
        role="menuitem"
        :disabled="refreshing"
        data-testid="topbar-refresh-btn"
        @click="handleRefresh"
      >
        <RefreshCw :size="14" class="topbar-more-icon" :class="{ 'topbar-spin': refreshing }" />
        <span class="topbar-more-copy">
          <span class="topbar-more-title">{{ refreshing ? "Refreshing…" : "Refresh workspace" }}</span>
        </span>
      </button>

      <div class="topbar-more-divider" role="separator" />
      <div class="topbar-more-section-label">Display &amp; sharing</div>

      <button
        type="button"
        class="topbar-more-item"
        role="menuitemcheckbox"
        :aria-checked="showTechDetails"
        data-testid="toggle-tech-details-btn"
        @click="handleToggleTech"
      >
        <Code2 :size="14" class="topbar-more-icon" />
        <span class="topbar-more-copy">
          <span class="topbar-more-title">Technical Details</span>
          <span class="topbar-more-sub">Show internal IDs and developer tools</span>
        </span>
        <span class="topbar-more-switch" :class="{ 'is-on': showTechDetails }" aria-hidden="true">
          <span class="topbar-more-switch-knob" />
        </span>
      </button>

      <button
        type="button"
        class="topbar-more-item"
        role="menuitem"
        data-testid="toggle-agent-lens-btn"
        @click="handleOpenLens"
      >
        <Eye :size="14" class="topbar-more-icon" />
        <span class="topbar-more-copy">
          <span class="topbar-more-title">Share with agents</span>
          <span class="topbar-more-sub">Share a snapshot or live updates</span>
        </span>
        <span v-if="agentSyncActive" class="topbar-more-badge is-live">Live</span>
        <span v-else-if="showAgentLens" class="topbar-more-badge">Open</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.topbar-more-root {
  position: relative;
  display: inline-flex;
}
.topbar-more-trigger {
  position: relative;
}
.topbar-more-trigger.is-open {
  background: rgba(24, 24, 27, 0.07);
  color: var(--text-primary);
}
.topbar-more-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--text-primary);
  box-shadow: 0 0 0 1.5px var(--bg-surface);
}
.topbar-more-dot.is-live {
  background: var(--success);
}
.topbar-more-menu {
  position: fixed;
  inset: auto;
  margin: 0;
  z-index: 120;
  padding: 4px;
  background: var(--bg-surface);
  border: 1px solid rgba(24, 24, 27, 0.14);
  border-radius: var(--radius-popover);
  box-shadow: var(--shadow-md);
  color: var(--text-primary);
}
.topbar-more-section-label {
  font-size: 10.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
  padding: 6px 9px 4px;
}
.topbar-more-divider {
  height: 1px;
  margin: 4px 4px;
  background: var(--border-subtle);
}
.topbar-more-item {
  width: 100%;
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13px;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 9px;
  border-radius: 7px;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.topbar-more-item:hover:not(:disabled) {
  background: var(--paper-anodized);
}
.topbar-more-item:disabled {
  opacity: 0.55;
  cursor: default;
}
.topbar-more-icon {
  color: var(--text-secondary);
  flex-shrink: 0;
}
.topbar-more-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.topbar-more-title {
  font-size: 13px;
  font-weight: 520;
  color: var(--text-primary);
  line-height: 1.25;
}
.topbar-more-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.25;
}
.topbar-more-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--paper-anodized);
  color: var(--text-secondary);
  flex-shrink: 0;
}
.topbar-more-badge.is-live {
  background: var(--success-soft);
  color: var(--success);
}
.topbar-more-switch {
  width: 28px;
  height: 16px;
  border-radius: 999px;
  background: rgba(24, 24, 27, 0.16);
  padding: 2px;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  transition: background-color 140ms ease;
}
.topbar-more-switch.is-on {
  background: var(--accent);
}
.topbar-more-switch-knob {
  width: 12px;
  height: 12px;
  border-radius: 999px;
  background: var(--bg-surface);
  transform: translateX(0);
  transition: transform 140ms ease;
}
.topbar-more-switch.is-on .topbar-more-switch-knob {
  transform: translateX(12px);
}
</style>
