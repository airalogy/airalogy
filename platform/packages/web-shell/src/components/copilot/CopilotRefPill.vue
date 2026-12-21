<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import {
  ArrowUpRight,
  BookOpen,
  Camera,
  Compass,
  FileCode2,
  FolderOpen,
  Mail,
  Paperclip,
  Sparkles,
  Table2,
} from "@lucide/vue";
import type { CopilotStageTarget } from "./types.js";

export interface AiralogyInlineRef {
  kind:
    | "protocol"
    | "record"
    | "snapshot"
    | "artifact"
    | "mail"
    | "note"
    | "extraction"
    | "project"
    | "module";
  raw: string;
  label: string;
  subtitle: string;
  badge: string;
  target: CopilotStageTarget;
}

const props = defineProps<{
  item: AiralogyInlineRef;
}>();

const emit = defineEmits<{
  (e: "stageTarget", target: CopilotStageTarget): void;
}>();

const triggerEl = ref<HTMLButtonElement | null>(null);
const popoverEl = ref<HTMLDivElement | null>(null);
const hoverOpen = ref(false);
const popStyle = ref<Record<string, string>>({});
let closeTimer: ReturnType<typeof setTimeout> | null = null;

const iconKind = computed(() => props.item.kind);

function positionPopover() {
  const btn = triggerEl.value;
  if (!btn || typeof window === "undefined") return;
  const rect = btn.getBoundingClientRect();
  const popWidth = 264;
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - popWidth - 12));
  const preferAbove = rect.top > 140;
  popStyle.value = preferAbove
    ? { left: `${Math.round(left)}px`, top: `${Math.round(rect.top - 8)}px`, transform: "translateY(-100%)" }
    : { left: `${Math.round(left)}px`, top: `${Math.round(rect.bottom + 8)}px` };
}

function showPreview() {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  hoverOpen.value = true;
  positionPopover();
  const pop = popoverEl.value as (HTMLDivElement & { showPopover?: () => void }) | null;
  if (pop && typeof pop.showPopover === "function") {
    try {
      pop.showPopover();
    } catch {
      // Already open or unsupported in test runner
    }
  }
}

function scheduleHidePreview() {
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    hoverOpen.value = false;
    const pop = popoverEl.value as (HTMLDivElement & { hidePopover?: () => void }) | null;
    if (pop && typeof pop.hidePopover === "function") {
      try {
        pop.hidePopover();
      } catch {
        // Already hidden
      }
    }
  }, 110);
}

function onClick() {
  scheduleHidePreview();
  emit("stageTarget", props.item.target);
}

onBeforeUnmount(() => {
  if (closeTimer) clearTimeout(closeTimer);
});
</script>

<template>
  <span class="dsh-ref-pill-wrap">
    <button
      ref="triggerEl"
      type="button"
      class="dsh-ref-pill"
      :class="`is-${item.kind}`"
      :data-ref-kind="item.kind"
      :data-ref-id="item.raw"
      data-testid="copilot-ref-pill"
      @mouseenter="showPreview"
      @mouseleave="scheduleHidePreview"
      @focus="showPreview"
      @blur="scheduleHidePreview"
      @click="onClick"
    >
      <FileCode2 v-if="iconKind === 'protocol'" :size="11" />
      <Table2 v-else-if="iconKind === 'record'" :size="11" />
      <Camera v-else-if="iconKind === 'snapshot'" :size="11" />
      <Paperclip v-else-if="iconKind === 'artifact'" :size="11" />
      <Mail v-else-if="iconKind === 'mail'" :size="11" />
      <BookOpen v-else-if="iconKind === 'note'" :size="11" />
      <Sparkles v-else-if="iconKind === 'extraction'" :size="11" />
      <Compass v-else-if="iconKind === 'module'" :size="11" />
      <FolderOpen v-else :size="11" />
      <span class="dsh-ref-pill-label">{{ item.label }}</span>
    </button>

    <div
      ref="popoverEl"
      popover="manual"
      class="dsh-ref-hover-card"
      :class="{ 'is-open': hoverOpen }"
      :style="popStyle"
      role="tooltip"
      data-testid="copilot-ref-preview"
      @mouseenter="showPreview"
      @mouseleave="scheduleHidePreview"
    >
      <div class="dsh-ref-hover-head">
        <span class="dsh-ref-hover-badge">{{ item.badge }}</span>
        <span class="dsh-ref-hover-action">
          <span>Open</span>
          <ArrowUpRight :size="11" />
        </span>
      </div>
      <div class="dsh-ref-hover-title">{{ item.label }}</div>
      <div class="dsh-ref-hover-sub mono">{{ item.subtitle }}</div>
    </div>
  </span>
</template>
