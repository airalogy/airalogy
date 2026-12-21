<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { Blocks, LayoutGrid, Plus, Search, Sparkles, X } from "@lucide/vue";
import { choiceFilter, type FallbackSpec, type WidgetRegistry } from "@airalogy/plugin-sdk-web";
import { showTechDetails } from "../../utils/humanize.js";
import type { Guide, PluginOption } from "../../utils/protocolBuilder.js";
import ComponentPreviewStage from "../ComponentPreviewStage.vue";

const props = defineProps<{
  open: boolean;
  stepIndex: number;
  step: Guide["steps"][number] | null;
  plugins: PluginOption[];
  registry?: WidgetRegistry;
  registryRevision?: number;
  typeFallbacks?: Record<string, FallbackSpec>;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "select", option: PluginOption): void;
  (e: "addBatch", options: PluginOption[]): void;
}>();

const query = ref("");
const activeProvider = ref<string>("__all__");
const activeIndex = ref(0);
const searchInputRef = ref<HTMLInputElement | null>(null);

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      query.value = "";
      activeProvider.value = "__all__";
      activeIndex.value = 0;
      await nextTick();
      searchInputRef.value?.focus();
    }
  },
);

const allGroups = computed(() => {
  const groups = new Map<string, PluginOption[]>();
  for (const opt of props.plugins) {
    const key = opt.provider || "Protocol Extensions";
    const list = groups.get(key) ?? [];
    list.push(opt);
    groups.set(key, list);
  }
  return Array.from(groups.entries()).map(([provider, items]) => ({ provider, items }));
});

const visibleGroups = computed(() => {
  const match = choiceFilter(query.value);
  const base =
    activeProvider.value === "__all__"
      ? allGroups.value
      : allGroups.value.filter((g) => g.provider === activeProvider.value);
  if (!query.value.trim()) return base;
  return base
    .map((g) => ({
      provider: g.provider,
      items: g.items.filter((opt) => match(opt.title, opt.provider, opt.uri, opt.kind)),
    }))
    .filter((g) => g.items.length > 0);
});

const flatVisibleItems = computed(() => visibleGroups.value.flatMap((g) => g.items));

const previewedOption = computed<PluginOption | null>(
  () => flatVisibleItems.value[activeIndex.value] ?? flatVisibleItems.value[0] ?? null,
);

const selectedGroupObj = computed(() =>
  activeProvider.value === "__all__"
    ? null
    : allGroups.value.find((g) => g.provider === activeProvider.value) ?? null,
);

function indexOfOption(opt: PluginOption): number {
  return flatVisibleItems.value.findIndex((x) => x.uri === opt.uri && x.kind === opt.kind);
}

function usesInStep(option: PluginOption): number {
  if (!props.step) return 0;
  return props.step.entries.filter(
    ({ plugin }) => plugin?.uri === option.uri && plugin.kind === option.kind,
  ).length;
}

function onKeydown(ev: KeyboardEvent) {
  if (!props.open || ev.isComposing || ev.defaultPrevented) return;
  if (ev.key === "Escape") {
    ev.preventDefault();
    emit("close");
    return;
  }
  const target = ev.target as HTMLElement;
  if (target !== searchInputRef.value && !target.matches(".choice-card")) return;
  const items = flatVisibleItems.value;
  if (!items.length) return;
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    const step = ev.key === "ArrowDown" ? 1 : -1;
    activeIndex.value = (activeIndex.value + step + items.length) % items.length;
    const card = target.closest(".palette-dialog")?.querySelectorAll<HTMLButtonElement>(".choice-card")[activeIndex.value];
    if (target !== searchInputRef.value) card?.focus({ preventScroll: true });
    card?.scrollIntoView?.({ block: "nearest" });
  } else if (ev.key === "Enter" && target === searchInputRef.value) {
    ev.preventDefault();
    const picked = items[activeIndex.value] ?? items[0];
    if (picked) emit("select", picked);
  }
}
</script>

<template>
  <div
    v-if="open"
    class="palette-backdrop"
    data-testid="component-library-modal"
    @click.self="emit('close')"
    @keydown="onKeydown"
  >
    <div
      class="palette-dialog"
      :class="{ 'has-preview': Boolean(registry && previewedOption) }"
      role="dialog"
      aria-modal="true"
      aria-label="Protocol component library"
    >
      <header class="palette-top">
        <div class="palette-search-wrap">
          <Search :size="15" class="muted" />
          <input
            ref="searchInputRef"
            v-model="query"
            type="text"
            autocomplete="off"
            class="palette-search-input"
            placeholder="Search protocol fields, instruments, or plugins…"
            aria-label="Filter protocol components"
            @input="activeIndex = 0"
          />
          <button
            v-if="query"
            type="button"
            class="palette-clear-btn"
            aria-label="Clear search"
            @click="
              query = '';
              activeIndex = 0;
            "
          >
            <X :size="12" />
          </button>
          <span class="palette-count tabular">{{ flatVisibleItems.length }} / {{ plugins.length }}</span>
        </div>
        <button type="button" class="icon-btn" aria-label="Close component library" @click="emit('close')">
          <X :size="15" />
        </button>
      </header>

      <div
        class="palette-body"
        :class="{
          'has-rail': allGroups.length > 1,
          'has-preview': Boolean(registry && previewedOption),
        }"
      >
        <aside v-if="allGroups.length > 1" class="palette-rail" aria-label="Plugin categories">
          <button
            type="button"
            class="palette-cat-btn"
            :class="{ active: activeProvider === '__all__' }"
            @click="
              activeProvider = '__all__';
              activeIndex = 0;
            "
          >
            <span class="palette-cat-name">All components</span>
            <span class="palette-cat-count tabular">{{ plugins.length }}</span>
          </button>
          <button
            v-for="grp in allGroups"
            :key="grp.provider"
            type="button"
            class="palette-cat-btn"
            :class="{ active: activeProvider === grp.provider }"
            @click="
              activeProvider = grp.provider;
              activeIndex = 0;
            "
          >
            <span class="palette-cat-name">{{ grp.provider }}</span>
            <span class="palette-cat-count tabular">{{ grp.items.length }}</span>
          </button>
        </aside>

        <div class="palette-main">
          <div
            v-if="selectedGroupObj && selectedGroupObj.items.length >= 2 && !query.trim()"
            class="palette-batch-bar"
          >
            <div class="palette-batch-copy">
              <LayoutGrid :size="14" />
              <span>
                <strong>{{ selectedGroupObj.provider }}</strong> · {{ selectedGroupObj.items.length }} fields
              </span>
            </div>
            <button
              type="button"
              class="btn btn-braun btn-sm"
              data-testid="palette-batch-insert-btn"
              @click="emit('addBatch', selectedGroupObj.items)"
            >
              <Sparkles :size="12" />
              <span>Insert all {{ selectedGroupObj.items.length }} as grid</span>
            </button>
          </div>

          <div class="choices" :class="{ 'single-col': Boolean(registry && previewedOption) }">
            <div class="picker-heading">
              <strong>Protocol components</strong>
              <span class="muted">Hover to preview · Click to add to step {{ stepIndex + 1 }}.</span>
            </div>

            <div v-if="!plugins.length" class="palette-empty">
              No components available. Enable component plugins in Plugin manager.
            </div>
            <div v-else-if="!visibleGroups.length" class="palette-empty">
              No components match "{{ query }}".
            </div>

            <template v-for="grp in visibleGroups" :key="grp.provider">
              <div v-if="allGroups.length > 1 && activeProvider === '__all__'" class="provider-group-label">
                <span>{{ grp.provider }}</span>
                <span class="muted tabular">{{ grp.items.length }}</span>
              </div>
              <button
                v-for="opt in grp.items"
                :key="opt.kind + opt.uri"
                type="button"
                :aria-label="opt.title"
                class="choice-card"
                :class="{
                  'is-focused':
                    previewedOption?.uri === opt.uri && previewedOption?.kind === opt.kind,
                }"
                @pointermove="activeIndex = indexOfOption(opt)"
                @focus="activeIndex = indexOfOption(opt)"
                @click="emit('select', opt)"
              >
                <div class="choice-card-top">
                  <span class="choice-icon"><Blocks :size="14" /></span>
                  <span class="choice-title">{{ opt.title }}</span>
                  <span v-if="usesInStep(opt)" class="in-step">{{ usesInStep(opt) }} in this step</span>
                </div>
                <div class="choice-meta">
                  <span>{{ opt.kind === "type" ? "Field" : "Block" }}{{ opt.provider ? " · " + opt.provider : "" }}</span>
                </div>
                <div v-if="showTechDetails" class="choice-uri mono muted">{{ opt.uri }}</div>
              </button>
            </template>
          </div>
        </div>

        <!-- Right Interactive Live Preview Stage -->
        <aside v-if="registry && previewedOption" class="palette-preview" data-testid="palette-live-preview">
          <div class="palette-preview-eyebrow">LIVE INTERACTIVE PREVIEW</div>
          <ComponentPreviewStage
            :registry="registry"
            :registry-revision="registryRevision"
            :type-uri="previewedOption.uri"
            :title="previewedOption.title"
            :kind="previewedOption.kind"
            :provider="previewedOption.provider"
            :schema="previewedOption.schema"
            :fallback="typeFallbacks?.[previewedOption.uri]"
          />
          <button
            type="button"
            class="btn btn-primary palette-insert-btn"
            data-testid="palette-preview-insert-btn"
            @click="emit('select', previewedOption)"
          >
            <Plus :size="14" />
            <span>Insert "{{ previewedOption.title }}" into Step {{ stepIndex + 1 }}</span>
          </button>
        </aside>
      </div>

      <footer class="palette-footer">
        <span class="muted">Hover or press ↑↓ to preview live appearance before inserting.</span>
        <span class="muted mono" style="font-size: 11px">↑↓ Preview · Enter Insert · Esc Close</span>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.palette-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1500;
  background: rgba(24, 24, 27, 0.36);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.palette-dialog {
  width: min(760px, 100%);
  max-height: min(640px, 88vh);
  background: #ffffff;
  border: 1px solid rgba(24, 24, 27, 0.14);
  border-radius: 14px;
  box-shadow: 0 24px 64px rgba(24, 24, 27, 0.22), 0 4px 14px rgba(24, 24, 27, 0.08);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.palette-dialog.has-preview {
  width: min(1020px, 100%);
}
.palette-top {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: #fcfbf9;
}
.palette-search-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 11px;
  height: 36px;
  border-radius: 9px;
  border: 1px solid var(--border-default);
  background: #ffffff;
}
.palette-search-wrap:focus-within {
  border-color: var(--text-primary);
  box-shadow: 0 0 0 3px rgba(24, 24, 27, 0.08);
}
.palette-search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  outline: none;
  font: inherit;
  font-size: 13.5px;
  color: var(--text-primary);
}
.palette-clear-btn {
  border: 0;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  border-radius: 999px;
}
.palette-clear-btn:hover {
  background: rgba(24, 24, 27, 0.08);
  color: var(--text-primary);
}
.palette-count {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
}

.palette-body {
  display: grid;
  grid-template-columns: 1fr;
  min-height: 0;
  flex: 1;
  overflow: hidden;
}
.palette-body.has-rail {
  grid-template-columns: 192px minmax(0, 1fr);
}
.palette-body.has-preview {
  grid-template-columns: minmax(0, 1fr) 365px;
}
.palette-body.has-rail.has-preview {
  grid-template-columns: 192px minmax(250px, 1fr) 365px;
}
.palette-rail {
  border-right: 1px solid var(--border-subtle);
  background: #faf9f6;
  padding: 10px 8px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.palette-cat-btn {
  flex: none;
  min-height: 36px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  padding: 7px 10px;
  border-radius: 8px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 520;
  text-align: left;
  cursor: pointer;
}
.palette-cat-btn:hover {
  background: rgba(24, 24, 27, 0.05);
  color: var(--text-primary);
}
.palette-cat-btn.active {
  background: #ffffff;
  color: var(--text-primary);
  font-weight: 630;
  box-shadow: 0 1px 3px rgba(24, 24, 27, 0.08), 0 0 0 1px rgba(24, 24, 27, 0.06);
}
.palette-cat-name {
  min-width: 0;
  overflow-wrap: anywhere;
}
.palette-cat-count {
  font-size: 11px;
  color: var(--text-muted);
  background: rgba(24, 24, 27, 0.05);
  padding: 1px 6px;
  border-radius: 999px;
}
.palette-main {
  overflow-y: auto;
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  min-width: 0;
}
.palette-batch-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 11px;
  border-radius: 9px;
  background: #fff7ed;
  border: 1px solid rgba(234, 88, 12, 0.24);
  font-size: 12px;
}
.palette-batch-copy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #9a3412;
}
.choices {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}
.choices.single-col {
  grid-template-columns: 1fr;
}
.picker-heading {
  grid-column: 1 / -1;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 2px;
}
.picker-heading strong {
  font-size: 13px;
}
.picker-heading span {
  font-size: 11.5px;
}
.provider-group-label {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}
.provider-group-label:first-of-type {
  padding-top: 2px;
  border-top: 0;
}
.choice-card {
  min-width: 0;
  overflow-wrap: anywhere;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: #fcfbf9;
  color: var(--text-primary);
  text-align: left;
  font: inherit;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}
.choice-card:hover,
.choice-card.is-focused {
  background: #ffffff;
  border-color: var(--text-primary);
  box-shadow: 0 3px 10px rgba(24, 24, 27, 0.08);
}
.choice-card-top {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
}
.choice-icon {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  color: var(--accent-teal, #0f766e);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.choice-title {
  font-size: 13px;
  font-weight: 620;
  min-width: 0;
}
.in-step {
  margin-left: auto;
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: #ecfdf5;
  color: #047857;
}
.choice-meta {
  font-size: 11.5px;
  color: var(--text-muted);
}
.choice-uri {
  font-size: 10.5px;
  word-break: break-all;
}

.palette-preview {
  border-left: 1px solid var(--border-subtle);
  background: #fcfbf9;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  overflow-y: auto;
  min-width: 0;
}
.palette-preview-eyebrow {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--text-muted);
}
.palette-insert-btn {
  margin-top: auto;
  width: 100%;
  justify-content: center;
}

.palette-empty {
  grid-column: 1 / -1;
  padding: 28px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
}
.palette-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 14px;
  border-top: 1px solid var(--border-subtle);
  background: #fcfbf9;
  font-size: 11.5px;
}

@media (max-width: 880px) {
  .palette-body.has-rail,
  .palette-body.has-rail.has-preview,
  .palette-body.has-preview {
    grid-template-columns: 1fr;
  }
  .palette-rail {
    flex-direction: row;
    max-height: 88px;
    overflow-x: auto;
    border-right: 0;
    border-bottom: 1px solid var(--border-subtle);
  }
  .palette-cat-btn {
    width: auto;
    max-width: 100%;
  }
  .palette-preview {
    border-left: 0;
    border-top: 1px solid var(--border-subtle);
  }
  .palette-footer {
    display: none;
  }
}

@media (max-width: 520px) {
  .choices { grid-template-columns: minmax(0, 1fr); }
}
</style>
