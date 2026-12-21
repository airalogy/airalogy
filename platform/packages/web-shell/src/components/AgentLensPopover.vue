<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { showTechDetails } from "../utils/humanize.js";
import { Camera, Check, Copy, Download, Eye, Radio, X } from "@lucide/vue";
import {
  captureLiveBrowserVisualSnapshot,
  isAgentLiveSyncEnabled,
  onAgentLiveSyncChange,
  pushVisualSnapshotToServer,
  setAgentLiveSyncEnabled,
  type ClientVisualSnapshot,
} from "../utils/agentVisualLens.js";

const emit = defineEmits<{
  (e: "close"): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
  (e: "syncChange", active: boolean): void;
}>();

const snapshot = ref<ClientVisualSnapshot | null>(null);
const liveSync = ref(isAgentLiveSyncEnabled());
const pushing = ref(false);
const copied = ref(false);
const lastSnapshotId = ref<string | null>(null);

let unsubSync: (() => void) | null = null;

function refreshLocalCapture() {
  snapshot.value = captureLiveBrowserVisualSnapshot();
}

function onToggleLiveSync() {
  const next = !liveSync.value;
  setAgentLiveSyncEnabled(next);
  liveSync.value = next;
  emit("syncChange", next);
  emit(
    "notify",
    "info",
    next
      ? "Live sharing is on. Connected agents can see updates as you work."
      : "Live sharing stopped.",
  );
}

async function onCopyMarkdown() {
  refreshLocalCapture();
  if (!snapshot.value) return;
  try {
    await navigator.clipboard.writeText(snapshot.value.markdown_wireframe);
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 1800);
    emit("notify", "success", "Page details copied.");
  } catch {
    emit("notify", "info", "Copy the text below manually.");
  }
}

async function onPinSnapshot() {
  pushing.value = true;
  try {
    const res = await pushVisualSnapshotToServer({ pinned: true, includePng: true });
    lastSnapshotId.value = res.snapshot_id;
    refreshLocalCapture();
    emit(
      "notify",
      "success",
      "Snapshot shared with connected agents.",
    );
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    pushing.value = false;
  }
}

function onDownloadSvg() {
  refreshLocalCapture();
  if (!snapshot.value) return;
  const blob = new Blob([snapshot.value.svg_inline], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `airalogy-visual-${snapshot.value.page.view_id}.svg`;
  a.click();
  URL.revokeObjectURL(url);
}

const agentCliHint = computed(() =>
  lastSnapshotId.value
    ? `airalogy visual active --save-image page.png   # latest: ${lastSnapshotId.value}`
    : "airalogy visual active --format markdown",
);

function closeOnEscape(event: KeyboardEvent) {
  if (event.key === "Escape") emit("close");
}

onMounted(() => {
  window.addEventListener("keydown", closeOnEscape);
  refreshLocalCapture();
  unsubSync = onAgentLiveSyncChange((val) => {
    liveSync.value = val;
    emit("syncChange", val);
  });
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", closeOnEscape);
  unsubSync?.();
});
</script>

<template>
  <div class="agent-lens-backdrop" data-private-visual data-testid="agent-lens-backdrop" @click.self="emit('close')">
    <section class="card agent-lens-popover" role="dialog" aria-labelledby="share-page-title" data-testid="agent-lens-popover">
      <div class="lens-row">
        <h3 id="share-page-title"><Eye :size="16" /> Share with agents</h3>
        <button type="button" class="icon-btn" aria-label="Close" @click="emit('close')"><X :size="15" /></button>
      </div>
      <p class="muted">Connected agents can see page text, charts and form entries. Check for sensitive information before sharing.</p>
      <div class="lens-row lens-option">
        <div>
          <strong>Share once</strong>
          <p class="muted">{{ snapshot?.page.title || "Current page" }}</p>
        </div>
        <button type="button" class="btn btn-sm btn-primary" :disabled="pushing" data-testid="agent-lens-pin-btn" @click="onPinSnapshot">
          <Camera :size="14" /> {{ pushing ? "Sharing…" : "Share snapshot" }}
        </button>
      </div>
      <div class="lens-row lens-option">
        <div>
          <strong>Live sharing</strong>
          <p class="muted">{{ liveSync ? "Agents receive updates as you work." : "Keep sharing as you move between pages." }}</p>
        </div>
        <button type="button" class="btn btn-sm btn-secondary" :aria-pressed="liveSync" data-testid="agent-lens-live-toggle" @click="onToggleLiveSync">
          <Radio :size="14" /> {{ liveSync ? "Stop sharing" : "Start live sharing" }}
        </button>
      </div>
      <details v-if="showTechDetails && snapshot" class="lens-option">
        <summary>Developer tools</summary>
        <p class="muted">
          {{ snapshot.elements.length }} elements · {{ snapshot.diagnostics.widget_summary.shadow_dom_widgets }} widgets ·
          {{ snapshot.diagnostics.widget_summary.charts_and_svgs }} charts · {{ snapshot.diagnostics.alerts.length }} alerts
        </p>
        <div class="row-actions">
          <button type="button" class="btn btn-sm btn-secondary" data-testid="agent-lens-copy-btn" @click="onCopyMarkdown">
            <Check v-if="copied" :size="13" /><Copy v-else :size="13" /> {{ copied ? "Copied" : "Copy Markdown" }}
          </button>
          <button type="button" class="btn btn-sm btn-secondary" data-testid="agent-lens-svg-btn" @click="onDownloadSvg">
            <Download :size="13" /> Save SVG
          </button>
        </div>
        <pre class="code-block">{{ agentCliHint }}</pre>
        <pre class="code-block" data-testid="agent-lens-wireframe-preview">{{ snapshot.markdown_wireframe }}</pre>
      </details>
    </section>
  </div>
</template>

<style scoped>
.agent-lens-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(24, 24, 27, 0.16);
  display: flex;
  justify-content: flex-end;
  align-items: flex-start;
  padding: 54px 20px 20px;
}
.agent-lens-popover {
  width: min(450px, 100%);
  max-height: 100%;
  overflow: auto;
  border-radius: var(--radius-popover);
  box-shadow: var(--shadow-md);
  border: 1px solid var(--border-default);
}
.lens-row, h3 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}
.lens-row { justify-content: space-between; }
.lens-row > div { min-width: 0; }
.lens-option {
  border-top: 1px solid var(--border-subtle);
  padding-top: 14px;
  margin-top: 14px;
  font-size: 13px;
}
p { margin: 4px 0 0; font-size: 12.5px; line-height: 1.5; overflow-wrap: anywhere; }
summary { cursor: pointer; }
.row-actions { margin-top: 10px; flex-wrap: wrap; }
pre { overflow: auto; max-height: 200px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
@media (max-width: 420px) {
  .lens-option { flex-wrap: wrap; }
}
</style>
