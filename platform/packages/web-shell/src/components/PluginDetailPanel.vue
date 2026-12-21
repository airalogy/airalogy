<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ArrowUpRight, Blocks, Database, GitBranch, Layers, PanelsTopLeft, ShieldCheck, X } from "@lucide/vue";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import type { MenuSlotItem, PluginSummary } from "../api.js";
import ComponentPreviewStage from "./ComponentPreviewStage.vue";
import HoldConfirmButton from "./motion/HoldConfirmButton.vue";
import LoadingButton from "./motion/LoadingButton.vue";
import { humanizeTitle, showTechDetails } from "../utils/humanize.js";
import { componentTitle, hasPlatformTools } from "../utils/protocolComponents.js";

const props = defineProps<{
  plugin: PluginSummary | null;
  allPlugins?: PluginSummary[];
  menus?: MenuSlotItem[];
  registry?: WidgetRegistry;
  registryRevision?: number;
  typeFallbacks?: Record<string, FallbackSpec>;
  busy?: boolean;
  canManage: boolean;
  highlightDisable?: boolean;
}>();

const emit = defineEmits<{
  (e: "toggle", pluginId: string, enable: boolean): void;
  (e: "openMenu", menuId: string): void;
  (e: "selectPlugin", pluginId: string): void;
  (e: "close"): void;
}>();

const linkedMenus = computed(() =>
  props.plugin ? (props.menus ?? []).filter((m) => m.plugin_id === props.plugin!.id) : [],
);

const trustLabel = computed(() => {
  const t = props.plugin?.trust_tier?.toLowerCase() ?? "";
  if (props.plugin?.id === "airalogy.core" || t === "core") return "Core Runtime";
  if (
    t === "official" ||
    t.startsWith("official_") ||
    t === "verified" ||
    t === "first_party" ||
    t === "builtin"
  ) {
    return "Official";
  }
  return "Community";
});

const packageKindLabel = computed(() => {
  const k = props.plugin?.kind?.toLowerCase() ?? "";
  if (k === "domain") return "Platform Application";
  if (k === "type") return "Field Library";
  if (k === "hybrid") return "Hybrid Suite";
  if (k === "core") return "Core Runtime";
  return humanizeTitle(props.plugin?.kind ?? "");
});

const layerLabel = computed(() => {
  const l = props.plugin?.layer;
  if (l === "core") return "L0 Core";
  if (l === "foundation") return "L1 Foundation";
  if (l === "domain") return "L2 Domain";
  if (l === "pack") return "L3 Preset Pack";
  if (l === "compat") return "Compat";
  return "";
});

const nonCoreDeps = computed(() =>
  (props.plugin?.dependencies ?? []).filter((d) => d.id !== "airalogy.core"),
);
const dependents = computed(() => props.plugin?.dependents ?? []);
const activeHardDependents = computed(() =>
  dependents.value.filter((d) => d.enabled && !d.optional),
);
const extensionPoints = computed(() => props.plugin?.extension_points ?? []);
const contributedExtensions = computed(() => props.plugin?.contributed_extensions ?? []);
const hasTopology = computed(
  () =>
    nonCoreDeps.value.length > 0 ||
    dependents.value.length > 0 ||
    extensionPoints.value.length > 0 ||
    contributedExtensions.value.length > 0,
);

function pluginDisplayName(pluginId: string): string {
  const found = (props.allPlugins ?? []).find((p) => p.id === pluginId);
  return found ? humanizeTitle(found.name) : pluginId;
}

function pluginIcon(pluginId: string): string | null {
  const found = (props.allPlugins ?? []).find((p) => p.id === pluginId);
  return found?.icon ?? null;
}

const components = computed(() => props.plugin?.contributions?.components ?? []);
const info = computed(() => props.plugin?.contributions);
const activeCompKey = ref("");

watch(
  () => [props.plugin?.id, components.value.length],
  () => {
    const first = components.value[0];
    activeCompKey.value = first ? `${first.kind}:${first.uri}` : "";
  },
  { immediate: true },
);

const activeComponent = computed(
  () =>
    components.value.find((c) => `${c.kind}:${c.uri}` === activeCompKey.value) ??
    components.value[0] ??
    null,
);
</script>

<template>
  <aside class="plugin-detail-panel" data-testid="plugin-detail-panel">
    <template v-if="plugin">
      <header class="pd-head">
        <div class="pd-head-top">
          <div class="pd-head-identity">
            <div v-if="plugin.icon" class="pd-avatar-wrap">
              <img
                :src="plugin.icon"
                :alt="humanizeTitle(plugin.name)"
                class="pd-avatar"
                data-testid="plugin-detail-avatar"
              />
            </div>
            <div class="pd-title-block">
              <div class="pd-badges">
                <span class="badge" :class="plugin.enabled ? 'badge-success' : 'badge-neutral'">
                  {{ plugin.enabled ? "Enabled" : "Disabled" }}
                </span>
                <span v-if="layerLabel" class="badge badge-neutral">{{ layerLabel }}</span>
                <span class="muted tabular" style="font-size: 11.5px">{{ trustLabel }} · v{{ plugin.version }}</span>
              </div>
              <h3>{{ humanizeTitle(plugin.name) }}</h3>
            </div>
          </div>
          <button
            type="button"
            class="icon-btn pd-mobile-close"
            aria-label="Close plugin details"
            @click="emit('close')"
          >
            <X :size="15" />
          </button>
        </div>

        <p class="pd-desc">
          {{ plugin.description || "Installed workspace plugin extending platform tools or protocol fields." }}
        </p>

        <!-- Primary Action Bar -->
        <div class="pd-action-bar" :class="{ 'is-highlighted': highlightDisable }">
          <span v-if="plugin.id === 'airalogy.core'" class="pd-core-note">
            <ShieldCheck :size="14" /> Required core runtime — always active
          </span>
          <span v-else-if="!canManage" class="muted" style="font-size: 12px">
            Only lab admins can change plugin settings.
          </span>
          <template v-else-if="plugin.enabled">
            <div class="pd-action-copy">
              <strong>Active in this lab</strong>
              <small v-if="activeHardDependents.length > 0" style="color: #b45309">
                Required by {{ activeHardDependents.map((d) => pluginDisplayName(d.id)).join(", ") }} — disable dependents first.
              </small>
              <small v-else class="muted">Disabling hides its menus, commands, and new protocol fields.</small>
            </div>
            <HoldConfirmButton
              label="Hold to disable"
              :aria-label="`Hold to disable ${plugin.name} for this lab`"
              holding-label="Disabling…"
              variant="danger"
              size="sm"
              :disabled="busy || activeHardDependents.length > 0"
              @confirm="emit('toggle', plugin.id, false)"
            />
          </template>
          <template v-else>
            <div class="pd-action-copy">
              <strong>Currently disabled</strong>
              <small class="muted">Historical records stay readable in fallback mode.</small>
            </div>
            <LoadingButton
              variant="primary"
              size="sm"
              :aria-label="`Enable ${plugin.name} for this lab`"
              :loading="busy"
              @click="emit('toggle', plugin.id, true)"
            >
              Enable Plugin
            </LoadingButton>
          </template>
        </div>
      </header>

      <div class="pd-body">
        <!-- Platform Modules & Quick Navigation -->
        <section v-if="hasPlatformTools(plugin)" class="pd-section">
          <div class="pd-section-head">
            <PanelsTopLeft :size="14" />
            <strong>Platform Capabilities</strong>
          </div>

          <div v-if="linkedMenus.length > 0 && plugin.enabled" class="pd-links">
            <button
              v-for="m in linkedMenus"
              :key="m.id"
              type="button"
              class="pd-jump-btn"
              @click="emit('openMenu', m.id)"
            >
              <span>Open {{ m.label }}</span>
              <ArrowUpRight :size="14" />
            </button>
          </div>
          <div v-else-if="info?.pages.length" class="pd-chip-row">
            <span v-for="pg in info.pages" :key="pg" class="pd-chip">{{ pg }}</span>
          </div>

          <div class="pd-meta-strip">
            <span v-if="info?.operation_count" class="tabular">
              <strong>{{ info.operation_count }}</strong> action{{ info.operation_count === 1 ? "" : "s" }}
            </span>
            <span v-if="info?.job_count" class="tabular">
              <strong>{{ info.job_count }}</strong> job{{ info.job_count === 1 ? "" : "s" }}
            </span>
            <span>
              <strong>{{ plugin.storage_schema ? "Isolated" : "Stateless" }}</strong> storage
            </span>
          </div>
        </section>

        <!-- Protocol Components 2-Column Selector + Live Interactive Preview -->
        <section v-if="components.length > 0" class="pd-section">
          <div class="pd-section-head">
            <Blocks :size="14" />
            <strong>Protocol Components</strong>
            <span class="badge badge-neutral tabular" style="margin-left: auto">{{ components.length }}</span>
          </div>
          <div class="pd-comp-grid">
            <button
              v-for="item in components"
              :key="item.kind + item.uri"
              type="button"
              class="pd-comp-card"
              :class="{ active: activeComponent?.uri === item.uri && activeComponent?.kind === item.kind }"
              @click="activeCompKey = `${item.kind}:${item.uri}`"
            >
              <div class="pd-comp-title">{{ componentTitle(item.uri, item.title) }}</div>
              <div class="pd-comp-sub">
                <span>{{ item.kind === "type" ? (item.extends ? `Derived from ${item.extends}` : "Field") : "Block" }}</span>
                <span v-if="showTechDetails" class="mono">{{ item.uri }}</span>
              </div>
            </button>
          </div>
          <div v-if="activeComponent && registry" class="pd-live-preview-box" data-testid="plugin-detail-live-preview">
            <ComponentPreviewStage
              :registry="registry"
              :registry-revision="registryRevision"
              :type-uri="activeComponent.uri"
              :title="componentTitle(activeComponent.uri, activeComponent.title)"
              :kind="activeComponent.kind"
              :provider="humanizeTitle(plugin.name)"
              :fallback="typeFallbacks?.[activeComponent.uri]"
              :enabled="plugin.enabled"
              :compact="true"
            />
          </div>
        </section>

        <!-- Ecosystem Composition & Dependency Topology -->
        <section v-if="hasTopology" class="pd-section" data-testid="plugin-topology-section">
          <div class="pd-section-head">
            <GitBranch :size="14" />
            <strong>Composition &amp; Dependencies</strong>
          </div>
          <div v-if="nonCoreDeps.length > 0" class="pd-topo-group">
            <span class="pd-topo-label">Depends on</span>
            <div class="pd-chip-row">
              <button
                v-for="dep in nonCoreDeps"
                :key="dep.id"
                type="button"
                class="pd-topo-pill"
                :class="{ 'is-optional': dep.optional, 'is-inactive': !dep.enabled }"
                @click="emit('selectPlugin', dep.id)"
              >
                <img v-if="pluginIcon(dep.id)" :src="pluginIcon(dep.id)!" alt="" class="pd-topo-avatar" />
                <span>{{ pluginDisplayName(dep.id) }}</span>
                <small>{{ dep.optional ? "optional" : "required" }}</small>
              </button>
            </div>
          </div>
          <div v-if="dependents.length > 0" class="pd-topo-group">
            <span class="pd-topo-label">Extended / used by</span>
            <div class="pd-chip-row">
              <button
                v-for="dep in dependents"
                :key="dep.id"
                type="button"
                class="pd-topo-pill"
                :class="{ 'is-optional': dep.optional, 'is-inactive': !dep.enabled }"
                @click="emit('selectPlugin', dep.id)"
              >
                <img v-if="pluginIcon(dep.id)" :src="pluginIcon(dep.id)!" alt="" class="pd-topo-avatar" />
                <span>{{ pluginDisplayName(dep.id) }}</span>
                <small>{{ dep.optional ? "integrates" : "requires" }}</small>
              </button>
            </div>
          </div>
          <div v-if="extensionPoints.length > 0" class="pd-topo-group">
            <span class="pd-topo-label">Exposes extension points</span>
            <div class="pd-chip-row">
              <span v-for="ep in extensionPoints" :key="ep.id" class="pd-chip mono" :title="ep.description || ep.title">
                {{ ep.id }}
              </span>
            </div>
          </div>
          <div v-if="contributedExtensions.length > 0" class="pd-topo-group">
            <span class="pd-topo-label">Plugs into</span>
            <div class="pd-chip-row">
              <span v-for="ext in contributedExtensions" :key="ext.point + ext.id" class="pd-chip mono">
                {{ ext.point }} → {{ ext.id }}
              </span>
            </div>
          </div>
        </section>

        <!-- Governance & Technical Details -->
        <section class="pd-section">
          <div class="pd-section-head">
            <Database :size="14" />
            <strong>Isolation & Metadata</strong>
          </div>
          <dl class="pd-dl">
            <div>
              <dt>Data Isolation</dt>
              <dd>{{ plugin.storage_schema ? "Dedicated schema" : "Stateless runtime" }}</dd>
            </div>
            <div>
              <dt>Package Type</dt>
              <dd>{{ packageKindLabel }}</dd>
            </div>
            <template v-if="showTechDetails">
              <div>
                <dt>Plugin ID</dt>
                <dd class="mono">{{ plugin.id }}</dd>
              </div>
              <div v-if="plugin.storage_schema">
                <dt>Schema</dt>
                <dd class="mono">{{ plugin.storage_schema }}</dd>
              </div>
            </template>
          </dl>
        </section>
      </div>
    </template>

    <div v-else class="pd-empty">
      <Layers :size="20" class="muted" />
      <p class="muted">Select any plugin to inspect its pages, protocol fields, and controls.</p>
    </div>
  </aside>
</template>

<style scoped>
.plugin-detail-panel {
  position: sticky;
  top: 72px;
  align-self: start;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  border-radius: 13px;
  box-shadow: var(--shadow-sm);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.pd-head {
  padding: 18px 18px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: #fcfbf9;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pd-head-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.pd-head-identity {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}
.pd-avatar-wrap {
  width: 44px;
  height: 44px;
  border-radius: 11px;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  padding: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-shadow: 0 1px 2px rgba(24, 24, 27, 0.05);
}
.pd-avatar {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.pd-topo-avatar {
  width: 14px;
  height: 14px;
  object-fit: contain;
  border-radius: 3px;
  flex-shrink: 0;
}
.pd-title-block h3 {
  margin: 6px 0 0;
  font-size: 17px;
  font-weight: 660;
  letter-spacing: -0.015em;
}
.pd-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.pd-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-secondary);
}
.pd-action-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 9px;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  transition: border-color 180ms ease, box-shadow 180ms ease;
}
.pd-action-bar.is-highlighted {
  border-color: var(--danger);
  box-shadow: 0 0 0 3px rgba(185, 28, 28, 0.12);
}
.pd-action-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 150px;
}
.pd-action-copy strong {
  font-size: 12.5px;
}
.pd-action-copy small {
  font-size: 11px;
  line-height: 1.35;
}
.pd-core-note {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 560;
  color: var(--success);
}
.pd-body {
  padding: 14px 18px 18px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-height: calc(100vh - 290px);
  overflow-y: auto;
}
.pd-section {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.pd-section-head {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: var(--text-primary);
}
.pd-links {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.pd-jump-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: #fcfbf9;
  color: var(--text-primary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.pd-jump-btn:hover {
  background: #ffffff;
  border-color: var(--text-primary);
}
.pd-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.pd-chip {
  font-size: 12px;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}
.pd-topo-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.pd-topo-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}
.pd-topo-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid rgba(24, 24, 27, 0.14);
  background: #ffffff;
  color: var(--text-primary);
  font: inherit;
  font-size: 11.5px;
  font-weight: 560;
  cursor: pointer;
}
.pd-topo-pill:hover {
  border-color: var(--text-primary);
  background: #fcfbf9;
}
.pd-topo-pill small {
  font-size: 10px;
  color: var(--text-muted);
  text-transform: uppercase;
}
.pd-topo-pill.is-optional {
  border-style: dashed;
}
.pd-topo-pill.is-inactive {
  opacity: 0.6;
}
.pd-meta-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 14px;
  padding-top: 6px;
  border-top: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
}
.pd-meta-strip strong {
  color: var(--text-primary);
  font-weight: 620;
}
.pd-comp-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}
.pd-comp-card {
  width: 100%;
  text-align: left;
  font: inherit;
  padding: 8px 10px;
  border-radius: 8px;
  background: #fcfbf9;
  border: 1px solid var(--border-subtle);
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}
.pd-comp-card:hover {
  background: #ffffff;
  border-color: var(--border-strong);
}
.pd-comp-card.active {
  background: #ffffff;
  border-color: var(--text-primary);
  box-shadow: 0 0 0 2px rgba(24, 24, 27, 0.08);
}
.pd-live-preview-box {
  margin-top: 4px;
  padding: 11px 12px;
  border-radius: 10px;
  background: #fcfbf9;
  border: 1px solid var(--border-subtle);
}
.pd-comp-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.pd-comp-sub {
  margin-top: 2px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  font-size: 11px;
  color: var(--text-muted);
  min-width: 0;
}
.pd-comp-sub > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pd-dl {
  margin: 0;
  display: grid;
  gap: 7px;
  font-size: 12.5px;
}
.pd-dl > div {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-subtle);
}
.pd-dl > div:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}
.pd-dl dt {
  color: var(--text-muted);
}
.pd-dl dd {
  margin: 0;
  font-weight: 560;
  text-align: right;
  word-break: break-all;
}
.pd-empty {
  padding: 40px 20px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.pd-mobile-close {
  display: none;
}
@media (max-width: 980px) {
  .pd-mobile-close {
    display: inline-flex;
  }
}
</style>
