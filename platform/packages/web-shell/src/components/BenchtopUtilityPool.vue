<script setup lang="ts">
import { choiceFilter } from "@airalogy/plugin-sdk-web";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import {
  ArrowUpRight,
  BookmarkPlus,
  Check,
  Clock,
  Eye,
  EyeOff,
  FlaskConical,
  GripHorizontal,
  Hash,
  HelpCircle,
  History,
  Minus,
  PanelLeft,
  PanelTop,
  Pin,
  Play,
  Plus,
  Scale,
  Timer,
  Wrench,
  X,
} from "@lucide/vue";
import type {
  BenchInstrumentInstance,
  BenchUsageEntry,
  BenchtopUtilitiesController,
} from "../composables/useBenchtopUtilities.js";
import type { UtilityManifestDescriptor } from "../api.js";
import UtilityMountHost from "./UtilityMountHost.vue";

const props = withDefaults(
  defineProps<{
    controller: BenchtopUtilitiesController;
    sidebarTarget?: HTMLElement | null;
    sidebarCollapsed?: boolean;
    toolsPageActive?: boolean;
    copilotDocked?: boolean;
    copilotDockWidth?: number;
  }>(),
  { copilotDocked: false, copilotDockWidth: 420 },
);

const emit = defineEmits<{
  (e: "openToolsPage", tab?: "bench" | "history"): void;
  (e: "dismissDrawer"): void;
}>();

const triggerBtn = ref<HTMLButtonElement | null>(null);
const popoverEl = ref<HTMLElement | null>(null);
const searchQ = ref("");
const viewportW = ref(typeof window !== "undefined" ? window.innerWidth : 1280);
const viewportH = ref(typeof window !== "undefined" ? window.innerHeight : 860);
const recentlyStampedId = ref<string | null>(null);

const liveDrag = reactive<{
  instanceId: string | null;
  x: number;
  y: number;
}>({
  instanceId: null,
  x: 0,
  y: 0,
});

const catalogByUri = computed(() => {
  const map = new Map<string, UtilityManifestDescriptor>();
  for (const u of props.controller.catalog.value) {
    map.set(u.utility_uri, u);
  }
  return map;
});

const filteredCatalog = computed(() => {
  if (!searchQ.value.trim()) return props.controller.catalog.value;
  const match = choiceFilter(searchQ.value);
  return props.controller.catalog.value.filter((u) => match(u.title, u.description, u.utility_uri));
});

const recentHistory = computed(() => props.controller.history.value.slice(0, 2));

const inSidebar = computed(() => Boolean(props.sidebarTarget) && props.controller.toolsLocation.value === "sidebar");

// A running tool takes the place of its pin. Keep readouts visible when the rail is hidden or narrow.
const shortcuts = computed(() => {
  const { instances, pinnedUris, shortcutLocation, pills } = props.controller;
  const active = new Set(instances.value.map((inst) => inst.utilityUri));
  const seen = new Set<string>();
  function entry(uri: string, inst?: BenchInstrumentInstance) {
    const desc = catalogByUri.value.get(uri);
    const title = inst?.title ?? desc?.title ?? uri;
    const sidebar = Boolean(props.sidebarTarget) && shortcutLocation(uri) === "sidebar" &&
      (!inst || (!props.sidebarCollapsed && viewportW.value > 760));
    const key = inst && seen.has(uri) ? inst.instanceId : uri;
    seen.add(uri);
    return { key, uri, inst, title, sidebar, icon: desc?.icon, pill: inst && pills[inst.instanceId] };
  }
  return [
    ...instances.value.map((inst) => entry(inst.utilityUri, inst)),
    ...pinnedUris.value.filter((uri) => !active.has(uri)).map((uri) => entry(uri)),
  ];
});

function activateShortcut(uri: string, inst?: BenchInstrumentInstance) {
  emit("dismissDrawer");
  if (inst) props.controller.toggleMinimize(inst.instanceId);
  else props.controller.openUtility(uri);
}

function shortUtilityLabel(title: string): string {
  const base = title.replace(/\s*\([^)]*\)\s*/g, "").trim();
  if (/countdown timer/i.test(base)) return "Timer";
  if (/bench stopwatch/i.test(base)) return "Stopwatch";
  if (/dilution calculator/i.test(base)) return "Dilution";
  if (/molarity/i.test(base)) return "Molarity";
  if (/self-check/i.test(base)) return "Self-Check";
  if (/differential tally/i.test(base)) return "Tally counter";
  return title;
}

function quickHintFor(u: UtilityManifestDescriptor): string {
  const uri = u.utility_uri;
  if (uri.includes("countdown")) return "Countdown";
  if (uri.includes("tally")) return "Count by category";
  if (uri.includes("stopwatch")) return "Multi-lap timer";
  if (uri.includes("dilution")) return "C1V1 = C2V2 stock";
  if (uri.includes("molarity")) return "MW × M × V mass";
  if (uri.includes("quiz")) return "Quick SOP check";
  return u.description || u.category;
}

function iconFor(name?: string, uri?: string) {
  if (name === "timer" || uri?.includes("countdown")) return Timer;
  if (name === "clock" || uri?.includes("stopwatch")) return Clock;
  if (name === "flask-conical" || uri?.includes("dilution")) return FlaskConical;
  if (name === "scale" || uri?.includes("molarity")) return Scale;
  if (name === "hash") return Hash;
  if (name === "help-circle" || uri?.includes("quiz")) return HelpCircle;
  return Wrench;
}

function instancesForUri(uri: string): BenchInstrumentInstance[] {
  return props.controller.instances.value.filter((inst) => inst.utilityUri === uri);
}

function handleStamp(inst: BenchInstrumentInstance, custom?: { label: string; payload: Record<string, unknown> }) {
  props.controller.stampInstance(inst.instanceId, custom);
  recentlyStampedId.value = inst.instanceId;
  setTimeout(() => {
    if (recentlyStampedId.value === inst.instanceId) recentlyStampedId.value = null;
  }, 1500);
}

function openToolsManager(tab: "bench" | "history" = "bench") {
  closePopover();
  emit("openToolsPage", tab);
}

async function moveLauncher() {
  closePopover();
  props.controller.setToolsLocation(inSidebar.value ? "topbar" : "sidebar");
  await nextTick();
  triggerBtn.value?.focus();
}

function relaunchRecent(entry: BenchUsageEntry) {
  props.controller.openUtility(entry.utilityUri, entry.config, entry.title, entry.stageId ?? null);
}

function gadgetStyle(inst: BenchInstrumentInstance, idx: number): Record<string, string | number> {
  const cardW = 324;
  const zIndex = 46 + (inst.zOrder % 40);
  if (liveDrag.instanceId === inst.instanceId) {
    return {
      left: `${liveDrag.x}px`,
      top: `${liveDrag.y}px`,
      zIndex: 88,
    };
  }
  if (inst.x !== null && inst.y !== null) {
    const clampedX = Math.max(12, Math.min(inst.x, Math.max(12, viewportW.value - cardW - 12)));
    const clampedY = Math.max(54, Math.min(inst.y, Math.max(54, viewportH.value - 64)));
    return {
      left: `${clampedX}px`,
      top: `${clampedY}px`,
      zIndex,
    };
  }
  const baseRight = props.copilotDocked
    ? Math.min(props.copilotDockWidth + 20, Math.max(20, viewportW.value - cardW - 20))
    : 22;
  const colOffset = (idx % 3) * 28;
  const rowOffset = (idx % 4) * 44;
  const rightPx = Math.min(baseRight + colOffset, Math.max(12, viewportW.value - cardW - 12));
  const bottomPx = Math.min(22 + rowOffset, Math.max(22, viewportH.value - 260));
  return {
    right: `${rightPx}px`,
    bottom: `${bottomPx}px`,
    zIndex,
  };
}

let dragCleanup: (() => void) | null = null;

function onGadgetHeaderPointerDown(inst: BenchInstrumentInstance, ev: PointerEvent) {
  if (ev.button !== 0) return;
  const target = ev.target as HTMLElement | null;
  if (target?.closest("button")) return;
  const cardEl = (ev.currentTarget as HTMLElement | null)?.closest<HTMLElement>(".bench-gadget");
  if (!cardEl) return;

  ev.preventDefault();
  props.controller.bringToFront(inst.instanceId);

  const rect = cardEl.getBoundingClientRect();
  const startClientX = ev.clientX;
  const startClientY = ev.clientY;
  const startLeft = rect.left;
  const startTop = rect.top;
  const cardWidth = rect.width || 324;

  liveDrag.instanceId = inst.instanceId;
  liveDrag.x = Math.round(startLeft);
  liveDrag.y = Math.round(startTop);
  document.documentElement.classList.add("is-gadget-dragging");

  const onMove = (moveEv: PointerEvent) => {
    const nextX = startLeft + (moveEv.clientX - startClientX);
    const nextY = startTop + (moveEv.clientY - startClientY);
    liveDrag.x = Math.round(
      Math.max(12, Math.min(nextX, Math.max(12, window.innerWidth - cardWidth - 12))),
    );
    liveDrag.y = Math.round(Math.max(54, Math.min(nextY, Math.max(54, window.innerHeight - 56))));
  };

  const onEnd = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onEnd);
    window.removeEventListener("pointercancel", onEnd);
    document.documentElement.classList.remove("is-gadget-dragging");
    if (liveDrag.instanceId === inst.instanceId) {
      props.controller.setPosition(inst.instanceId, liveDrag.x, liveDrag.y);
      liveDrag.instanceId = null;
    }
    dragCleanup = null;
  };

  dragCleanup = onEnd;
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onEnd);
  window.addEventListener("pointercancel", onEnd);
}

function positionPopover() {
  viewportW.value = window.innerWidth;
  viewportH.value = window.innerHeight;
  const btn = triggerBtn.value;
  const pop = popoverEl.value;
  if (!btn || !pop) return;
  const rect = btn.getBoundingClientRect();
  const width = Math.min(412, window.innerWidth - 24);
  const beside = inSidebar.value && rect.right > 0 && rect.right + width + 32 <= window.innerWidth;
  const left = beside ? rect.right + 18 : Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
  const anchor = beside ? rect.top : rect.bottom + 8;
  const top = Math.max(12, Math.min(anchor, window.innerHeight - 320));
  pop.style.width = `${width}px`;
  pop.style.maxHeight = `${window.innerHeight - top - 12}px`;
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function closePopover() {
  props.controller.poolOpen.value = false;
}

function togglePopover() {
  if (props.controller.poolOpen.value) {
    closePopover();
  } else {
    emit("dismissDrawer");
    props.controller.poolOpen.value = true;
  }
}

watch(
  () => props.controller.poolOpen.value,
  (isOpen) => {
    const pop = popoverEl.value;
    if (!pop) return;
    if (isOpen) {
      positionPopover();
      try {
        if (!pop.matches(":popover-open")) pop.showPopover?.();
      } catch {
        // fallback for environments without popover API
      }
      requestAnimationFrame(positionPopover);
      void nextTick(() => pop.querySelector<HTMLElement>("input, .bench-tile-main")?.focus({ preventScroll: true }));
    } else {
      searchQ.value = "";
      try {
        if (pop.matches(":popover-open")) pop.hidePopover?.();
      } catch {
        // ignore
      }
    }
  },
);

function onDocPointerDown(ev: PointerEvent) {
  if (!props.controller.poolOpen.value) return;
  const path = typeof ev.composedPath === "function" ? ev.composedPath() : [ev.target];
  if (
    (popoverEl.value && path.includes(popoverEl.value)) ||
    (triggerBtn.value && path.includes(triggerBtn.value))
  ) {
    return;
  }
  closePopover();
}

function onKeydown(ev: KeyboardEvent) {
  if ((ev.metaKey || ev.ctrlKey) && ev.key === ".") {
    ev.preventDefault();
    togglePopover();
  } else if (ev.key === "Escape" && props.controller.poolOpen.value) {
    closePopover();
    triggerBtn.value?.focus({ preventScroll: true });
  }
}

onMounted(() => {
  document.addEventListener("pointerdown", onDocPointerDown, true);
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("resize", positionPopover);
});

onBeforeUnmount(() => {
  dragCleanup?.();
  document.removeEventListener("pointerdown", onDocPointerDown, true);
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("resize", positionPopover);
});
</script>

<template>
  <div class="bench-pool-wrap">
    <div v-if="shortcuts.length" class="bench-shortcuts">
      <Teleport
        v-for="item in shortcuts"
        :key="item.key"
        :to="sidebarTarget ?? 'body'"
        :disabled="!item.sidebar"
      >
        <button
          type="button"
          :class="[
            item.sidebar ? 'nav-item' : 'topbar-action',
            item.inst ? ['bench-live-pill', 'tabular', `tone-${item.pill?.tone ?? 'neutral'}`] : 'bench-shortcut-peg',
            { 'is-on-bench': item.inst && !item.inst.minimized },
          ]"
          :title="`${!item.inst ? 'Open' : item.inst.minimized ? 'Show' : 'Minimize'} ${item.title}`"
          :data-testid="`bench-${item.inst ? 'pill' : 'shortcut'}-${item.uri}`"
          @click="activateShortcut(item.uri, item.inst)"
        >
          <component :is="iconFor(item.icon, item.uri)" :size="item.sidebar ? 15 : 13" />
          <span v-if="!item.sidebar || !sidebarCollapsed" :class="item.inst ? 'bench-pill-val' : 'bench-shortcut-label'">
            {{ item.pill?.label || shortUtilityLabel(item.title) }}
          </span>
        </button>
      </Teleport>
    </div>

    <Teleport :to="sidebarTarget ?? 'body'" :disabled="!inSidebar">
      <button
        ref="triggerBtn"
        type="button"
        class="bench-pool-trigger"
        :class="inSidebar
          ? ['nav-item', { active: toolsPageActive }]
          : ['topbar-action', { 'is-active': controller.poolOpen.value, 'is-current': toolsPageActive }]"
        title="Benchtop Tools Quick Panel (⌘.)"
        aria-label="Tools"
        aria-haspopup="dialog"
        :aria-expanded="controller.poolOpen.value"
        aria-keyshortcuts="Meta+. Control+."
        :data-testid="inSidebar ? 'sidebar-bench-tools-btn' : 'topbar-bench-tools-btn'"
        @click="togglePopover"
      >
        <Wrench :size="inSidebar ? 15 : 13" />
        <span v-if="!inSidebar || !sidebarCollapsed" :class="inSidebar ? 'nav-item-label' : 'topbar-btn-text'">Tools</span>
        <span
          v-if="controller.instances.value.length > 0 && !(inSidebar && sidebarCollapsed)"
          class="tabular"
          :class="inSidebar ? 'nav-badge' : 'bench-pin-count'"
          title="Active instruments on bench"
        >
          {{ controller.instances.value.length }}
        </span>
      </button>
    </Teleport>

    <!-- The quick panel stays in the top layer regardless of the launcher position. -->
    <div
      ref="popoverEl"
      popover="manual"
      role="dialog"
      aria-label="Benchtop Tools"
      class="bench-pool-popover"
      :class="{ 'is-open': controller.poolOpen.value }"
      data-testid="bench-utility-pool-popover"
    >
      <div class="bench-pop-head">
        <div class="bench-pop-title-row">
          <span class="bench-pop-title">Benchtop Tools</span>
          <kbd class="bench-kbd">⌘.</kbd>
        </div>
        <div class="bench-pop-head-actions">
          <button
            type="button"
            class="bench-manage-link"
            data-testid="pool-open-tools-page"
            title="Open full Benchtop Tools manager & usage history"
            @click="openToolsManager('bench')"
          >
            <span>All tools</span>
            <ArrowUpRight :size="12" />
          </button>
          <button
            type="button"
            class="bench-icon-btn"
            aria-label="Close tools quick panel"
            @click="closePopover"
          >
            <X :size="14" />
          </button>
        </div>
      </div>

      <!-- Live Active Instruments Control Strip (when >= 1 instrument is running/open) -->
      <div v-if="controller.instances.value.length > 0" class="bench-active-strip">
        <div class="bench-strip-head">
          <span class="bench-strip-label">
            On Bench ({{ controller.instances.value.length }})
          </span>
          <div class="bench-strip-head-ctrl">
            <button
              type="button"
              class="bench-text-btn"
              @click="controller.minimizeAllInstances(); closePopover()"
            >
              Hide all
            </button>
            <span class="bench-sep" aria-hidden="true">·</span>
            <button
              type="button"
              class="bench-text-btn"
              data-testid="pool-clear-bench"
              @click="controller.closeAllInstances(); closePopover()"
            >
              Clear
            </button>
          </div>
        </div>
        <div class="bench-active-list">
          <div
            v-for="inst in controller.instances.value"
            :key="inst.instanceId"
            class="bench-active-row"
          >
            <button
              type="button"
              class="bench-active-focus"
              :title="inst.minimized ? 'Show on bench' : 'Bring to front'"
              @click="controller.focusInstance(inst.instanceId); closePopover()"
            >
              <span
                class="bench-dot"
                :class="`tone-${controller.pills[inst.instanceId]?.tone ?? (inst.minimized ? 'muted' : 'active')}`"
              />
              <component
                :is="iconFor(catalogByUri.get(inst.utilityUri)?.icon, inst.utilityUri)"
                :size="12"
              />
              <span class="bench-active-name">{{ shortUtilityLabel(inst.title) }}</span>
              <span
                v-if="controller.pills[inst.instanceId]?.label"
                class="bench-active-val tabular"
              >
                {{ controller.pills[inst.instanceId]?.label }}
              </span>
            </button>
            <div class="bench-active-btns">
              <button
                type="button"
                class="bench-icon-btn"
                :title="inst.minimized ? 'Show on bench' : 'Minimize to Topbar'"
                @click="controller.toggleMinimize(inst.instanceId)"
              >
                <Eye v-if="inst.minimized" :size="12" />
                <EyeOff v-else :size="12" />
              </button>
              <button
                type="button"
                class="bench-icon-btn"
                title="Save snapshot to Usage History"
                @click="handleStamp(inst)"
              >
                <Check v-if="recentlyStampedId === inst.instanceId" :size="12" />
                <BookmarkPlus v-else :size="12" />
              </button>
              <button
                type="button"
                class="bench-icon-btn is-close"
                title="Close instrument"
                @click="controller.closeInstance(inst.instanceId)"
              >
                <X :size="12" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Optional Search Bar (shown cleanly only when catalog grows beyond 6 tools) -->
      <div v-if="controller.catalog.value.length > 6" class="bench-search-row">
        <input
          v-model="searchQ"
          type="text"
          class="bench-search-input"
          placeholder="Filter benchtop tools…"
          aria-label="Filter benchtop tools"
        />
      </div>

      <!-- Crisp 2-Column Quick-Launch Grid (all core tools visible above the fold, zero scrolling!) -->
      <div class="bench-quick-grid-wrap">
        <div v-if="filteredCatalog.length === 0" class="bench-empty">
          No matching benchtop tools enabled.
        </div>
        <div v-else class="bench-quick-grid">
          <div
            v-for="u in filteredCatalog"
            :key="u.utility_uri"
            class="bench-tile"
            :class="{ 'is-active': instancesForUri(u.utility_uri).length > 0 }"
          >
            <button
              type="button"
              class="bench-tile-main"
              :data-testid="`pool-use-${u.utility_uri}`"
              :title="`Open ${u.title} on bench`"
              @click="controller.openUtility(u.utility_uri)"
            >
              <span class="bench-tile-ico-box">
                <component :is="iconFor(u.icon, u.utility_uri)" :size="14" />
              </span>
              <span class="bench-tile-copy">
                <span class="bench-tile-title">{{ u.title }}</span>
                <span class="bench-tile-hint">
                  <template v-if="instancesForUri(u.utility_uri).length > 0">
                    {{
                      instancesForUri(u.utility_uri).every((i) => i.minimized)
                        ? "Minimized · Show"
                        : "On Bench · Focus"
                    }}
                  </template>
                  <template v-else>{{ quickHintFor(u) }}</template>
                </span>
              </span>
            </button>

            <div class="bench-tile-corner">
              <button
                v-if="u.multi_instance && instancesForUri(u.utility_uri).length > 0"
                type="button"
                class="bench-corner-btn"
                title="Open another instance"
                :data-testid="`pool-open-extra-${u.utility_uri}`"
                @click.stop="
                  controller.openUtility(u.utility_uri, undefined, undefined, null, { forceNew: true })
                "
              >
                <Plus :size="11" />
              </button>
              <button
                v-if="u.pinnable"
                type="button"
                class="bench-corner-btn"
                :class="{ 'is-pinned': controller.isShortcutPinned(u.utility_uri) }"
                :aria-pressed="controller.isShortcutPinned(u.utility_uri)"
                :title="controller.pinActionLabel(u.utility_uri)"
                :data-testid="`pool-pin-${u.utility_uri}`"
                @click.stop="controller.togglePinShortcut(u.utility_uri)"
              >
                <Pin :size="13" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Recent Activity Footer Strip -->
      <div class="bench-pop-footer">
        <div v-if="recentHistory.length > 0" class="bench-recent-list">
          <div
            v-for="entry in recentHistory"
            :key="entry.entryId"
            class="bench-recent-row"
          >
            <span class="bench-recent-copy" :title="`${entry.title}: ${entry.summary}`">
              <strong>{{ shortUtilityLabel(entry.title) }}</strong>
              <span class="muted">· {{ entry.summary }}</span>
            </span>
            <button
              type="button"
              class="bench-relaunch-btn"
              title="Reopen with saved parameters"
              @click="relaunchRecent(entry)"
            >
              <Play :size="10" />
              <span>Run</span>
            </button>
          </div>
        </div>
        <div class="bench-footer-links">
          <button type="button" data-testid="pool-open-tools-history" @click="openToolsManager('history')">
            <History :size="13" />
            History
          </button>
          <button v-if="sidebarTarget" type="button" data-testid="pool-move-tools" @click="moveLauncher">
            <PanelTop v-if="inSidebar" :size="13" />
            <PanelLeft v-else :size="13" />
            {{ inSidebar ? "Move Tools to top bar" : "Move Tools to sidebar" }}
          </button>
        </div>
      </div>
    </div>

    <!-- Standalone Draggable Physical Benchtop Instruments (zero shared box, never auto-dismissed!) -->
    <Teleport to="body">
      <section
        v-for="(inst, idx) in controller.instances.value"
        :key="inst.instanceId"
        v-show="!inst.minimized"
        class="bench-gadget"
        :class="{ 'is-dragging': liveDrag.instanceId === inst.instanceId }"
        :style="gadgetStyle(inst, idx)"
        :data-testid="`bench-gadget-${inst.utilityUri}`"
        @pointerdown="controller.bringToFront(inst.instanceId)"
      >
        <header
          class="bench-gadget-head"
          title="Drag to move anywhere on your bench"
          @pointerdown="onGadgetHeaderPointerDown(inst, $event)"
        >
          <div class="bench-gadget-title">
            <GripHorizontal :size="13" class="bench-gadget-grip" />
            <component
              :is="iconFor(catalogByUri.get(inst.utilityUri)?.icon, inst.utilityUri)"
              :size="13"
              class="bench-gadget-ico"
            />
            <span class="bench-gadget-name">{{ inst.title }}</span>
          </div>

          <div class="bench-gadget-ctrl">
            <button
              type="button"
              class="bench-icon-btn"
              :class="{ 'is-saved': recentlyStampedId === inst.instanceId }"
              title="Log snapshot to Tools Usage History"
              aria-label="Log snapshot to history"
              :data-testid="`gadget-stamp-${inst.utilityUri}`"
              @click.stop="handleStamp(inst)"
            >
              <Check v-if="recentlyStampedId === inst.instanceId" :size="12" />
              <BookmarkPlus v-else :size="12" />
            </button>
            <button
              v-if="catalogByUri.get(inst.utilityUri)?.pinnable !== false"
              type="button"
              class="bench-icon-btn"
              :class="{ 'is-pinned': controller.isShortcutPinned(inst.utilityUri) }"
              :aria-pressed="controller.isShortcutPinned(inst.utilityUri)"
              :title="controller.pinActionLabel(inst.utilityUri)"
              :data-testid="`gadget-pin-${inst.utilityUri}`"
              @click.stop="controller.togglePinShortcut(inst.utilityUri)"
            >
              <Pin :size="12" />
            </button>
            <button
              type="button"
              class="bench-icon-btn"
              title="Minimize to Topbar pill (keeps running)"
              aria-label="Minimize to Topbar"
              :data-testid="`gadget-minimize-${inst.utilityUri}`"
              @click.stop="controller.toggleMinimize(inst.instanceId)"
            >
              <Minus :size="13" />
            </button>
            <button
              type="button"
              class="bench-icon-btn is-close"
              title="Close and put away"
              aria-label="Close instrument"
              :data-testid="`gadget-close-${inst.utilityUri}`"
              @click.stop="controller.closeInstance(inst.instanceId)"
            >
              <X :size="13" />
            </button>
          </div>
        </header>

        <div class="bench-gadget-body">
          <UtilityMountHost
            :registry="controller.registry"
            :utility-uri="inst.utilityUri"
            :instance-id="inst.instanceId"
            :title="inst.title"
            :config="inst.config"
            :pinned="controller.isShortcutPinned(inst.utilityUri)"
            surface="dock"
            :stage-id="inst.stageId"
            @pill="(p) => controller.updatePill(inst.instanceId, p)"
            @config-change="(cfg) => controller.updateConfig(inst.instanceId, cfg)"
            @stamp="(entry) => handleStamp(inst, entry)"
          />
        </div>
      </section>
    </Teleport>
  </div>
</template>

<style scoped>
.bench-pool-wrap {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  gap: 5px;
}
.bench-shortcuts {
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.bench-pool-trigger {
  flex-shrink: 0;
}
.bench-pool-trigger.is-current:not(.is-active) {
  background: var(--paper-anodized);
  color: var(--text-primary);
}
.bench-pool-trigger.nav-item {
  order: -1;
}
.bench-pool-trigger.nav-item[aria-expanded="true"] {
  background: var(--bg-sidebar-hover);
}
.bench-pool-trigger.nav-item.active {
  background: var(--bg-sidebar-active);
}
.bench-shortcut-peg.nav-item .bench-shortcut-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bench-live-pill.nav-item {
  gap: 10px;
}
@media (max-width: 900px) {
  .bench-shortcut-peg.topbar-action .bench-shortcut-label {
    display: none;
  }
}

.bench-live-pill {
  flex-shrink: 0;
  gap: 5px;
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
}
.bench-live-pill.is-on-bench {
  border-color: var(--border-strong);
  background: var(--paper-warm);
}
.bench-live-pill.tone-running {
  background: var(--warn-soft);
  border-color: rgba(180, 83, 9, 0.35);
  color: var(--warn);
}
.bench-live-pill.tone-done {
  background: var(--success-soft);
  border-color: rgba(4, 120, 87, 0.35);
  color: var(--success);
}
.bench-pill-val {
  max-width: 124px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bench-shortcut-peg.topbar-action {
  gap: 5px;
  color: var(--text-secondary);
}
.bench-shortcut-peg:hover {
  color: var(--text-primary);
}

.bench-pin-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--paper-anodized);
  color: var(--text-primary);
  font-size: 10.5px;
  font-weight: 650;
}
.bench-pool-trigger.is-active .bench-pin-count {
  background: rgba(255, 255, 255, 0.22);
  color: #ffffff;
}

.bench-pool-popover {
  position: fixed;
  margin: 0;
  padding: 0;
  border-radius: var(--radius-popover);
  border: 1px solid rgba(24, 24, 27, 0.14);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-md);
  overflow-y: auto;
  overscroll-behavior: contain;
  z-index: 60;
}
.bench-pool-popover:not(.is-open):not(:popover-open) {
  display: none;
}

.bench-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 10px 10px 13px;
  background: var(--paper-warm);
  border-bottom: 1px solid var(--border-subtle);
}
.bench-pop-title-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.bench-pop-title {
  font-size: 13px;
  font-weight: 650;
  color: var(--text-primary);
}
.bench-kbd {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--paper-anodized);
  border: 1px solid var(--border-default);
  color: var(--text-muted);
}
.bench-pop-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.bench-manage-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font: 560 11.5px/1 var(--font-sans);
  cursor: pointer;
}
.bench-manage-link:hover {
  background: var(--paper-anodized);
  color: var(--text-primary);
}

/* Active on Bench Live Strip */
.bench-active-strip {
  padding: 8px 11px;
  border-bottom: 1px solid var(--border-subtle);
  background: rgba(252, 251, 249, 0.7);
}
.bench-strip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}
.bench-strip-label {
  font-size: 10.5px;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
}
.bench-strip-head-ctrl {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.bench-text-btn {
  border: 0;
  background: transparent;
  padding: 0;
  font: 560 11px/1 var(--font-sans);
  color: var(--text-secondary);
  cursor: pointer;
}
.bench-text-btn:hover {
  color: var(--text-primary);
  text-decoration: underline;
}
.bench-sep {
  color: var(--text-muted);
  font-size: 11px;
}
.bench-active-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bench-active-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 7px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}
.bench-active-focus {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
}
.bench-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--text-muted);
}
.bench-dot.tone-active {
  background: var(--accent-teal);
}
.bench-dot.tone-running {
  background: var(--warn);
}
.bench-dot.tone-done {
  background: var(--success);
}
.bench-active-name {
  font-size: 12px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.bench-active-val {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  margin-left: auto;
}
.bench-active-btns {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
}

.bench-search-row {
  padding: 8px 11px 0;
}
.bench-search-input {
  width: 100%;
  height: 28px;
  padding: 0 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-primary);
  font: 12px/1 var(--font-sans);
}
.bench-search-input:focus {
  outline: none;
  border-color: var(--accent);
}

/* 2-Column Zero-Scroll Quick-Launch Grid */
.bench-quick-grid-wrap {
  padding: 10px 11px;
}
.bench-empty {
  padding: 14px 10px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}
.bench-quick-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}
@media (max-width: 390px) {
  .bench-quick-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.bench-tile {
  position: relative;
  display: flex;
  border-radius: var(--radius-control);
  border: 1px solid var(--border-subtle);
  background: var(--paper-warm);
  transition: border-color 120ms ease, background-color 120ms ease;
}
.bench-tile:hover {
  border-color: var(--border-strong);
  background: var(--paper-anodized);
}
.bench-tile.is-active {
  border-color: rgba(15, 118, 110, 0.32);
  background: rgba(15, 118, 110, 0.045);
}
.bench-tile-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 28px 10px 9px;
  border: 0;
  background: transparent;
  text-align: left;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.bench-tile-ico-box {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-primary);
  flex-shrink: 0;
}
.bench-tile-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}
.bench-tile-title {
  font-size: 12.5px;
  font-weight: 620;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.bench-tile-hint {
  font-size: 11px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
.bench-tile.is-active .bench-tile-hint {
  color: var(--accent-teal);
  font-weight: 560;
}

.bench-tile-corner {
  position: absolute;
  top: 2px;
  right: 2px;
  flex-direction: column;
  display: inline-flex;
  gap: 2px;
}
.bench-corner-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 5px;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  opacity: 0.72;
  transition: opacity 120ms ease, background-color 120ms ease, color 120ms ease;
}
.bench-tile:hover .bench-corner-btn,
.bench-corner-btn.is-pinned {
  opacity: 1;
}
.bench-corner-btn:hover {
  background: var(--bg-surface);
  color: var(--text-primary);
}
.bench-corner-btn.is-pinned {
  background: rgba(15, 118, 110, 0.14);
  color: var(--accent-teal);
}

/* Recent Activity + Manager Footer */
.bench-pop-footer {
  border-top: 1px solid var(--border-subtle);
  background: var(--paper-warm);
}
.bench-recent-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 7px 11px 5px;
  border-bottom: 1px solid var(--border-subtle);
}
.bench-recent-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
}
.bench-recent-copy {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--text-primary);
}
.bench-relaunch-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font: 560 10.5px/1 var(--font-sans);
  cursor: pointer;
  flex-shrink: 0;
}
.bench-relaunch-btn:hover {
  background: var(--paper-anodized);
  color: var(--text-primary);
}
.bench-footer-links {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  padding: 4px;
}
.bench-footer-links button {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px;
  border-radius: var(--radius-sm);
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font: 560 12px/1 var(--font-sans);
  cursor: pointer;
}
.bench-footer-links button:hover {
  background: var(--paper-anodized);
  color: var(--text-primary);
}

.bench-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.bench-icon-btn:hover {
  background: var(--paper-anodized);
  color: var(--text-primary);
}
.bench-icon-btn.is-pinned {
  background: rgba(15, 118, 110, 0.12);
  color: var(--accent-teal);
}
.bench-icon-btn.is-saved {
  background: var(--success-soft);
  color: var(--success);
}
.bench-icon-btn.is-close:hover {
  background: var(--danger-soft);
  color: var(--danger);
}

/* Standalone Physical Benchtop Instrument Card */
.bench-gadget {
  position: fixed;
  width: min(324px, calc(100vw - 24px));
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-md);
  border: 1px solid rgba(24, 24, 27, 0.16);
  background: var(--bg-surface);
  box-shadow: var(--shadow-md);
  overflow: hidden;
  transition: box-shadow 140ms ease, border-color 140ms ease;
}
.bench-gadget.is-dragging {
  border-color: var(--accent-teal);
  box-shadow: 0 20px 44px rgba(24, 24, 27, 0.18), 0 4px 12px rgba(24, 24, 27, 0.08);
}

.bench-gadget-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 8px 7px 10px;
  background: var(--paper-warm);
  border-bottom: 1px solid var(--border-subtle);
  cursor: grab;
  user-select: none;
  touch-action: none;
}
.bench-gadget.is-dragging .bench-gadget-head {
  cursor: grabbing;
}
.bench-gadget-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.bench-gadget-grip {
  color: var(--text-muted);
  flex-shrink: 0;
  opacity: 0.7;
}
.bench-gadget-ico {
  color: var(--text-secondary);
  flex-shrink: 0;
}
.bench-gadget-name {
  font-size: 12px;
  font-weight: 630;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bench-gadget-ctrl {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.bench-gadget-body {
  padding: 10px 11px 11px;
  max-height: min(440px, calc(100vh - 120px));
  overflow-y: auto;
}
</style>
