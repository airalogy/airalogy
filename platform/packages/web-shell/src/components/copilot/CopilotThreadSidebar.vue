<script setup lang="ts">
import { computed, ref } from "vue";
import {
  Bot,
  MessageSquarePlus,
  PanelLeftClose,
  Search,
  Trash2,
  X,
} from "@lucide/vue";
import {
  formatRelativeCompactTime,
  groupThreadsByDate,
  type DetectedDriverInfo,
  type ThreadSummaryItem,
} from "./types.js";
import { useResizablePane } from "../../composables/useResizablePane.js";
import PaneResizer from "../PaneResizer.vue";

const props = defineProps<{
  projectName: string;
  threads: ThreadSummaryItem[];
  activeThreadId: string;
  runningThreadId: string | null;
  selectedDriverShortName: string;
  driverById: (driverId: string) => DetectedDriverInfo | null;
  driverAvatar: (driver: DetectedDriverInfo | null | undefined) => string | null;
}>();

const emit = defineEmits<{
  (e: "newThread"): void;
  (e: "selectThread", threadId: string): void;
  (e: "deleteThread", threadId: string): void;
  (e: "collapse"): void;
}>();

const searchQuery = ref("");

const filteredThreads = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return props.threads;
  return props.threads.filter((t) => t.title.toLowerCase().includes(q));
});

const groupedThreads = computed(() => groupThreadsByDate(filteredThreads.value));

const threadRailPane = useResizablePane({
  storageKey: "copilot-threads",
  defaultWidth: 248,
  minWidth: 192,
  maxWidth: () => (typeof window !== "undefined" ? Math.min(440, Math.round(window.innerWidth * 0.4)) : 400),
  direction: "right",
});
</script>

<template>
  <aside
    class="dsh-thread-rail"
    data-testid="copilot-thread-rail"
    :style="{ '--thread-rail-w': `${threadRailPane.width.value}px` }"
  >
    <div class="dsh-rail-header">
      <button
        type="button"
        class="dsh-rail-new-btn"
        data-testid="rail-new-session-btn"
        @click="emit('newThread')"
      >
        <MessageSquarePlus :size="14" />
        <span>New thread</span>
      </button>
      <button
        type="button"
        class="dsh-rail-collapse-btn"
        title="Collapse thread sidebar"
        data-testid="copilot-collapse-rail-btn"
        @click="emit('collapse')"
      >
        <PanelLeftClose :size="14" />
      </button>
    </div>

    <div v-if="threads.length > 0" class="dsh-rail-search-wrap">
      <Search :size="13" class="dsh-rail-search-icon" />
      <input
        v-model="searchQuery"
        type="text"
        class="dsh-rail-search-input"
        placeholder="Filter threads…"
        aria-label="Search conversation threads"
        data-testid="copilot-thread-search-input"
      />
      <button
        v-if="searchQuery"
        type="button"
        class="dsh-rail-search-clear"
        aria-label="Clear search"
        @click="searchQuery = ''"
      >
        <X :size="12" />
      </button>
    </div>

    <div v-if="threads.length === 0" class="dsh-rail-empty">
      <p>No threads yet</p>
      <span>Ask {{ selectedDriverShortName }} on the right to start a new research thread.</span>
    </div>

    <div v-else-if="groupedThreads.length === 0" class="dsh-rail-empty">
      <p>No matching threads</p>
      <span>Try another keyword or start a new thread above.</span>
    </div>

    <div v-else class="dsh-rail-scroll">
      <div v-for="group in groupedThreads" :key="group.key" class="dsh-rail-group">
        <div class="dsh-rail-group-label">{{ group.label }}</div>
        <div
          v-for="thr in group.items"
          :key="thr.thread_id"
          class="dsh-session-row"
          :class="{
            active: thr.thread_id === activeThreadId,
            running: thr.thread_id === runningThreadId,
          }"
          :data-testid="`thread-item-${thr.thread_id}`"
          role="button"
          tabindex="0"
          @click="emit('selectThread', thr.thread_id)"
          @keydown.enter.prevent="emit('selectThread', thr.thread_id)"
        >
          <span class="dsh-session-slot">
            <span
              v-if="thr.thread_id === runningThreadId"
              class="dsh-session-live-dot"
              title="Running"
            />
            <img
              v-else-if="driverAvatar(driverById(thr.driver_id))"
              :src="driverAvatar(driverById(thr.driver_id))!"
              alt=""
              class="dsh-session-avatar"
            />
            <Bot v-else :size="13" />
          </span>

          <span class="dsh-session-title" :title="thr.title">{{ thr.title }}</span>

          <span class="dsh-session-resting tabular">
            {{ formatRelativeCompactTime(thr.updated_at) }}
          </span>

          <span class="dsh-session-actions">
            <button
              type="button"
              class="dsh-session-delete-btn"
              title="Delete thread"
              @click.stop="emit('deleteThread', thr.thread_id)"
            >
              <Trash2 :size="12" />
            </button>
          </span>
        </div>
      </div>
    </div>

    <div class="dsh-rail-footer">
      <span class="dsh-rail-project-name" :title="projectName">{{ projectName || "Current project" }}</span>
      <span class="dsh-rail-count tabular">{{ threads.length }} thread{{ threads.length === 1 ? "" : "s" }}</span>
    </div>

    <PaneResizer
      edge="right"
      label="Resize conversation threads sidebar"
      :dragging="threadRailPane.dragging.value"
      :width="threadRailPane.width.value"
      :min-width="threadRailPane.minWidth"
      :max-width="threadRailPane.maxWidth.value"
      test-id="resizer-copilot-threads"
      @pointerdown="threadRailPane.onPointerDown"
      @dblclick="threadRailPane.reset"
      @keydown="threadRailPane.onKeydown"
    />
  </aside>
</template>
