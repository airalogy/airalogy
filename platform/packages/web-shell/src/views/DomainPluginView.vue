<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { TRANSLATE_OPERATION, useLanguage } from "../composables/useLanguage.js";
import type { ActiveExtensionEntry } from "@airalogy/spec";
import { worldTime,artifactContentUrl } from "../world.js";
import type { DomPageMountHandle, PluginPageContext } from "@airalogy/plugin-sdk-web";
import { pageInventory, pluginPageLoaders } from "virtual:airalogy-plugin-pages";
import {
  createSandboxTokenApi,
  providerCredentials,
  invokeCommand,
  uploadArtifactApi,
  type BootstrapCapabilities,
  type ProtocolSummary,
  type WebRouteItem,
} from "../api.js";

const props = defineProps<{
  menuId: string;
  resourceId?: string;
  webRoutes: WebRouteItem[];
  orgId: string;
  projectId: string;
  labSettings?: boolean;
  protocols: ProtocolSummary[];
  extensions?: Record<string, ActiveExtensionEntry[]>;
  capabilities?: BootstrapCapabilities;
}>();

const emit = defineEmits<{
  (e: "changed"): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
  (e: "navigate", route: { view: string; protocolId?: string; recordId?: string; stageId?: string; mode?: string; at?: string; resourceId?: string }): void;
  (e: "openEvidence", refId: string): void;
  (e: "askCopilot", opts: { prompt?: string; artifactIds?: string[]; refs?: string[]; autoSend?: boolean }): void;
}>();

const language = useLanguage();
const hostEl = ref<HTMLElement | null>(null);
const iframeEl = ref<HTMLIFrameElement | null>(null);
const iframeUrl = ref<string | null>(null);
const iframeReady = ref(false);
const iframeHeight = ref<number>(520);
const loading = ref(false);
const loadError = ref<string | null>(null);
let activeHandle: DomPageMountHandle | null = null;
let mountedEntryEsm: string | null = null;
let mountedIframeKey: string | null = null;
let mountSeq = 0;

const matchedRoute = computed<WebRouteItem | null>(
  () => props.webRoutes.find((r) => r.menu_id === props.menuId) ?? null,
);

const isCspIframe = computed(() => matchedRoute.value?.sandbox_mode === "csp-iframe");

const needsProject = computed(() =>
  !props.projectId && (!props.labSettings || isCspIframe.value),
);

function buildContext(route: WebRouteItem): PluginPageContext {
  return {
    asOf: worldTime,
    language: language.value,
    menuId: props.menuId,
    resourceId: props.resourceId,
    projectMenus: props.webRoutes.flatMap(r => r.menu_id?.startsWith("project_") ? [r.menu_id] : []),
    routePath: route.path,
    orgId: props.orgId,
    projectId: props.projectId,
    protocols: props.protocols.map((p) => ({
      protocol_id: p.protocol_id,
      version: p.version,
      title: p.title,
    })),
    capabilities: props.capabilities,
    invokeCommand,
    accountCredentials: worldTime || route.sandbox_mode === "csp-iframe" ? undefined : providerCredentials(route.plugin_id, props.orgId),
    uploadArtifact: uploadArtifactApi,
    getArtifactUrl: artifactContentUrl,
    notify: (level, msg) => emit("notify", level, msg),
    emitChanged: () => emit("changed"),
    getExtensions: <T = Record<string, unknown>>(pointId: string) =>
      ((props.extensions?.[pointId] ?? []) as ActiveExtensionEntry<T>[]),
    navigateTo: (route) => emit("navigate", route),
    openEvidence: worldTime ? undefined : (refId) => emit("openEvidence", refId),
    askCopilot: worldTime ? undefined : (opts) => emit("askCopilot", opts),
  };
}

function unmountActive() {
  mountSeq++;
  loading.value = false;
  if (activeHandle) {
    try {
      activeHandle.unmount();
    } catch {
      // isolate buggy plugin cleanup
    }
    activeHandle = null;
  }
  mountedEntryEsm = null;
  mountedIframeKey = null;
  iframeUrl.value = null;
  iframeReady.value = false;
}

async function handleSandboxMessage(event: MessageEvent) {
  if (!isCspIframe.value || !iframeEl.value || event.source !== iframeEl.value.contentWindow) {
    return;
  }
  const msg = event.data as Record<string, unknown> | null;
  if (!msg || msg.channel !== "airalogy-sandbox-v1") return;
  if (msg.type === "ready") sendLocale();
  if (msg.type === "mounted") {
    iframeReady.value = true;
    return;
  }
  if (msg.type === "resize" && typeof msg.height === "number" && msg.height > 100) {
    iframeHeight.value = Math.min(2400, Math.max(240, Math.ceil(msg.height) + 24));
    return;
  }
  if (msg.type === "invokeCommand" && typeof msg.operationId === "string") {
    const reqId = msg.id;
    try {
      // Sandboxed pages receive a locale, never the host's model capability.
      if (msg.operationId === TRANSLATE_OPERATION) throw new Error("Translation requires a trusted reading view.");
      const args =
        msg.args && typeof msg.args === "object" && !Array.isArray(msg.args)
          ? { ...(msg.args as Record<string, unknown>), project_id: props.projectId }
          : { project_id: props.projectId };
      const result = await invokeCommand(msg.operationId, args);
      iframeEl.value.contentWindow?.postMessage(
        { channel: "airalogy-sandbox-v1", type: "response", id: reqId, ok: true, result },
        "*",
      );
    } catch (err) {
      iframeEl.value.contentWindow?.postMessage(
        {
          channel: "airalogy-sandbox-v1",
          type: "response",
          id: reqId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
        "*",
      );
    }
  }
}

function sendLocale() {
  if (!isCspIframe.value) return;
  iframeEl.value?.contentWindow?.postMessage({
    channel: "airalogy-sandbox-v1", type: "locale", locale: language.value.preferences.ui,
  }, "*");
}

watch(() => language.value.preferences.ui, sendLocale);

if (typeof window !== "undefined") {
  window.addEventListener("message", handleSandboxMessage);
}

async function syncMount() {
  const route = matchedRoute.value;
  if (needsProject.value || !route) {
    unmountActive();
    loadError.value = null;
    return;
  }

  // Opaque-Origin CSP Iframe Sandbox path (third_party_worker plugins, ADR-008)
  if (route.sandbox_mode === "csp-iframe") {
    const iframeKey = `${route.plugin_id}:${route.menu_id ?? route.path}:${props.projectId}`;
    if (mountedIframeKey === iframeKey && iframeUrl.value) return;
    unmountActive();
    loadError.value = null;
    loading.value = true;
    const seq = ++mountSeq;
    try {
      const { iframe_url } = await createSandboxTokenApi({
        plugin_id: route.plugin_id,
        route_id: route.menu_id ?? route.path,
        project_id: props.projectId,
      });
      if (seq !== mountSeq) return;
      mountedIframeKey = iframeKey;
      iframeUrl.value = iframe_url;
    } catch (err) {
      if (seq !== mountSeq) return;
      loadError.value = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === mountSeq) loading.value = false;
    }
    return;
  }

  const el = hostEl.value;
  if (!el) return;

  const owner = pageInventory[route.entry_esm];
  if (!owner || owner.id !== route.plugin_id || route.contract !== "dom-mount-v1" ||
      (route.plugin_version && route.plugin_version !== owner.version)) {
    unmountActive();
    loadError.value = "This workspace needs an updated plugin bundle. Reload the page or ask your administrator to update the web app.";
    return;
  }

  const ctx = buildContext(route);
  if (activeHandle && mountedEntryEsm === route.entry_esm) {
    try {
      activeHandle.update(ctx);
    } catch (err) {
      loadError.value = err instanceof Error ? err.message : String(err);
    }
    return;
  }

  const loader = pluginPageLoaders[route.entry_esm];
  if (!loader) {
    unmountActive();
    loadError.value = `No local ESM bundle registered for plugin route entrypoint '${route.entry_esm}'.`;
    return;
  }

  unmountActive();
  loadError.value = null;
  loading.value = true;
  const seq = ++mountSeq;
  try {
    const mod = await loader();
    if (seq !== mountSeq || !hostEl.value) return;
    const def = mod.default ?? mod.page;
    if (!def || def.contract !== "dom-mount-v1") {
      loadError.value = `Plugin entrypoint '${route.entry_esm}' does not export a valid dom-mount-v1 page.`;
      return;
    }
    mountedEntryEsm = route.entry_esm;
    activeHandle = def.mount(hostEl.value, buildContext(route));
  } catch (err) {
    if (seq !== mountSeq) return;
    loadError.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === mountSeq) loading.value = false;
  }
}

watch(
  () => [
    props.menuId,
    props.labSettings,
    props.projectId,
    props.orgId,
    props.protocols.length,
    props.capabilities?.role,
    language.value,
    matchedRoute.value?.entry_esm,
    matchedRoute.value?.plugin_id,
    matchedRoute.value?.plugin_version,
    matchedRoute.value?.contract,
    matchedRoute.value?.sandbox_mode,
    hostEl.value,
  ],
  () => {
    void syncMount();
  },
  { immediate: true, flush: "post" },
);

onBeforeUnmount(() => {
  mountSeq += 1;
  unmountActive();
  if (typeof window !== "undefined") {
    window.removeEventListener("message", handleSandboxMessage);
  }
});
</script>

<template>
  <div v-if="needsProject" class="empty-state">
    <h3>Select or create a project first</h3>
    <p>Domain plugins store data scoped to a project inside their isolated PostgreSQL schemas.</p>
  </div>

  <div v-else-if="!matchedRoute && labSettings" class="empty-state">
    <h3>AI settings unavailable</h3>
    <p>Check that the provider is enabled for this lab.</p>
  </div>
  <section v-else-if="!matchedRoute" class="card" data-testid="domain-plugin-fallback">
    <h2>Extension Slot: {{ menuId }}</h2>
    <p class="muted">
      Mounted dynamically from Extension Host slot <code>{{ menuId }}</code>. Register a
      <code>contributes.routes.web_routes</code> entry in this plugin's manifest to render a custom page.
    </p>
  </section>

  <div v-else :data-follow-ready="!loading && !loadError && (!isCspIframe || iframeReady)">
    <div v-if="loadError" class="toast toast-error" style="margin-bottom: 12px">
      <span>Plugin page failed to mount ({{ matchedRoute.plugin_id }}): {{ loadError }}</span>
    </div>
    <div v-else-if="loading" class="empty-state">
      <p>Loading plugin module <code>{{ matchedRoute.entry_esm }}</code>…</p>
    </div>
    <iframe
      v-if="isCspIframe && iframeUrl"
      ref="iframeEl"
      :src="iframeUrl"
      sandbox="allow-scripts"
      class="domain-plugin-sandbox-iframe"
      data-testid="domain-plugin-csp-iframe"
      :data-plugin-id="matchedRoute.plugin_id"
      :style="{ width: '100%', height: `${iframeHeight}px`, border: '1px solid var(--border-subtle, #e2e8f0)', borderRadius: '10px' }"
    />
    <div v-else ref="hostEl" class="domain-plugin-host" :data-plugin-id="matchedRoute.plugin_id" />
  </div>
</template>
