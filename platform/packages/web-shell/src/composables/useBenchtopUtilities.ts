import { computed, reactive, ref, watch, type InjectionKey, type Ref } from "vue";
import {
  createUtilityRegistry,
  type UtilityPillState,
  type UtilityRegistry,
} from "@airalogy/plugin-sdk-web";
import type { UiBootstrapPayload, UtilityManifestDescriptor } from "../api.js";

export interface BenchInstrumentInstance {
  instanceId: string;
  utilityUri: string;
  title: string;
  config: Record<string, unknown>;
  /** Minimized to a live Topbar pill (Shadow DOM stays mounted so timers keep ticking). */
  minimized: boolean;
  /** Viewport coordinates once user drags the card; null = smart auto-staggered bench placement. */
  x: number | null;
  y: number | null;
  /** Monotonic stacking order so clicked/dragged instruments rise to the front. */
  zOrder: number;
  openedAt: string;
  stageId?: string | null;
}

export type BenchUsageAction = "opened" | "completed" | "stamped" | "closed";
export type ShortcutLocation = "topbar" | "sidebar";

export interface BenchUsageEntry {
  entryId: string;
  timestamp: string;
  utilityUri: string;
  title: string;
  action: BenchUsageAction;
  summary: string;
  config: Record<string, unknown>;
  payload?: Record<string, unknown>;
  stageId?: string | null;
}

export interface BenchtopUtilitiesController {
  registry: UtilityRegistry;
  catalog: Ref<UtilityManifestDescriptor[]>;
  /** Independent floating instruments currently out on the workspace bench (or minimized to Topbar). */
  instances: Ref<BenchInstrumentInstance[]>;
  /** The launcher follows the user across projects. Individual shortcuts are project-specific. */
  toolsLocation: Ref<ShortcutLocation>;
  setToolsLocation: (location: ShortcutLocation) => void;
  pinnedUris: Ref<string[]>;
  shortcutLocation: (uri: string) => ShortcutLocation | null;
  setShortcutLocation: (uri: string, location: ShortcutLocation | null) => void;
  pinActionLabel: (uri: string) => string;
  /** Timestamped benchtop usage & telemetry history for the current project (newest first). */
  history: Ref<BenchUsageEntry[]>;
  poolOpen: Ref<boolean>;
  pills: Record<string, UtilityPillState>;
  syncFromBootstrap: (boot: UiBootstrapPayload | null) => void;
  /** Take an instrument out onto the workspace bench as a standalone floating card. */
  openUtility: (
    utilityUri: string,
    presetConfig?: Record<string, unknown>,
    title?: string,
    stageId?: string | null,
    options?: { forceNew?: boolean },
  ) => BenchInstrumentInstance | null;
  /** Alias for openUtility (never traps inside a closing dropdown). */
  useUtility: (
    utilityUri: string,
    presetConfig?: Record<string, unknown>,
    title?: string,
    stageId?: string | null,
  ) => BenchInstrumentInstance | null;
  /** Quick pin uses the launcher's current location. */
  togglePinShortcut: (utilityUri: string) => boolean;
  isShortcutPinned: (utilityUri: string) => boolean;
  /** Put an active benchtop instrument away (`×`). */
  closeInstance: (instanceId: string) => void;
  /** Dismiss all active benchtop instruments. */
  closeAllInstances: () => void;
  /** Minimize all active benchtop instruments to the Topbar. */
  minimizeAllInstances: () => void;
  /** Fold/unfold an active instrument between the benchtop canvas and its live Topbar pill (`—`). */
  toggleMinimize: (instanceId: string) => void;
  /** Ensure an active instrument is unfolded and brought to the front. */
  focusInstance: (instanceId: string) => void;
  bringToFront: (instanceId: string) => void;
  setPosition: (instanceId: string, x: number, y: number) => void;
  resetPosition: (instanceId: string) => void;
  updateConfig: (instanceId: string, nextConfig: Record<string, unknown>) => void;
  updatePill: (instanceId: string, pill: UtilityPillState | null) => void;
  /** Record a manual or plugin-emitted snapshot into the usage history ledger. */
  stampInstance: (
    instanceId: string,
    customEntry?: { label?: string; payload?: Record<string, unknown> },
  ) => BenchUsageEntry | null;
  deleteHistoryEntry: (entryId: string) => void;
  clearHistory: () => void;
}

export const BENCHTOP_UTILITIES_KEY: InjectionKey<BenchtopUtilitiesController> =
  Symbol("airalogy.benchtop.utilities");

const STORAGE_KEY_PREFIX = "airalogy:bench-gadgets:v2:";
const MAX_HISTORY_ENTRIES = 150;

interface PersistedBenchState {
  pinnedUris: string[];
  instances: BenchInstrumentInstance[];
  history: BenchUsageEntry[];
}

function uid(prefix = "utl"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function summarizeConfig(utilityUri: string, config: Record<string, unknown>): string {
  if (utilityUri.includes("countdown")) {
    const secs = Number(config.default_target_seconds ?? config.target_seconds ?? 0);
    if (secs > 0) {
      const m = Math.floor(secs / 60);
      const s = secs % 60;
      return `Target ${m > 0 ? `${m}m` : ""}${s > 0 ? `${s}s` : ""}`;
    }
  }
  if (utilityUri.includes("dilution")) {
    const c1 = config.c1 ?? config.stock_conc;
    const c2 = config.c2 ?? config.target_conc;
    const v2 = config.v2 ?? config.final_vol;
    if (c1 != null && c2 != null && v2 != null) {
      return `C1=${c1} → C2=${c2}, V2=${v2} ${String(config.unit ?? "µL")}`;
    }
  }
  if (utilityUri.includes("molarity")) {
    const mw = config.mw;
    const m = config.molarity;
    const v = config.volume;
    if (mw != null && m != null && v != null) {
      return `MW ${mw}, ${m} mM, ${v} mL`;
    }
  }
  return "";
}

export function useBenchtopUtilities(projectId: Ref<string>, userId: Ref<string> = ref("guest")): BenchtopUtilitiesController {
  const registry = createUtilityRegistry();
  const catalogMap = ref<Record<string, UtilityManifestDescriptor>>({});
  const instances = ref<BenchInstrumentInstance[]>([]);
  const legacyPins = ref<string[]>([]);
  const toolsLocation = ref<ShortcutLocation>("topbar");
  const shortcuts = ref(new Map<string, ShortcutLocation>());
  const locationKey = computed(() => `airalogy:tools-location:${userId.value}`);
  const shortcutsKey = computed(() => `airalogy:tool-pins:${userId.value}:${projectId.value}`);
  const pinnedUris = computed(() =>
    [...shortcuts.value.keys()].filter((uri) => catalogMap.value[uri]?.pinnable),
  );
  const history = ref<BenchUsageEntry[]>([]);
  const poolOpen = ref(false);
  const pills = reactive<Record<string, UtilityPillState>>({});
  let zCounter = 10;

  const catalog = computed<UtilityManifestDescriptor[]>(() =>
    Object.values(catalogMap.value).sort((a, b) =>
      a.category === b.category
        ? a.title.localeCompare(b.title)
        : a.category.localeCompare(b.category),
    ),
  );

  function loadPersisted(pid: string) {
    if (typeof window === "undefined" || !pid) {
      instances.value = [];
      legacyPins.value = [];
      history.value = [];
      return;
    }
    try {
      const raw = window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${pid}`);
      if (!raw) {
        instances.value = [];
        legacyPins.value = [];
        history.value = [];
        return;
      }
      const parsed = JSON.parse(raw) as Partial<PersistedBenchState>;
      legacyPins.value = Array.isArray(parsed.pinnedUris)
        ? parsed.pinnedUris.filter((u): u is string => typeof u === "string")
        : [];
      if (Array.isArray(parsed.instances)) {
        instances.value = parsed.instances
          .filter(
            (item): item is BenchInstrumentInstance =>
              Boolean(item && typeof item.instanceId === "string" && typeof item.utilityUri === "string"),
          )
          .map((item, idx) => ({
            instanceId: item.instanceId,
            utilityUri: item.utilityUri,
            title: item.title || item.utilityUri,
            config: item.config && typeof item.config === "object" ? item.config : {},
            minimized: Boolean(item.minimized),
            x: typeof item.x === "number" && Number.isFinite(item.x) ? item.x : null,
            y: typeof item.y === "number" && Number.isFinite(item.y) ? item.y : null,
            zOrder: typeof item.zOrder === "number" ? item.zOrder : idx + 1,
            openedAt: typeof item.openedAt === "string" ? item.openedAt : new Date().toISOString(),
            stageId: item.stageId ?? null,
          }));
        zCounter = instances.value.reduce((max, item) => Math.max(max, item.zOrder), 10) + 1;
      } else {
        instances.value = [];
      }
      if (Array.isArray(parsed.history)) {
        history.value = parsed.history
          .filter(
            (entry): entry is BenchUsageEntry =>
              Boolean(entry && typeof entry.entryId === "string" && typeof entry.utilityUri === "string"),
          )
          .slice(0, MAX_HISTORY_ENTRIES);
      } else {
        history.value = [];
      }
    } catch {
      instances.value = [];
      legacyPins.value = [];
      history.value = [];
    }
  }

  function savePersisted() {
    if (typeof window === "undefined" || !projectId.value) return;
    try {
      const state: PersistedBenchState = {
        pinnedUris: legacyPins.value,
        instances: instances.value,
        history: history.value.slice(0, MAX_HISTORY_ENTRIES),
      };
      window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${projectId.value}`, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
  }

  function appendHistory(entry: Omit<BenchUsageEntry, "entryId" | "timestamp">): BenchUsageEntry {
    const full: BenchUsageEntry = {
      ...entry,
      entryId: uid("log"),
      timestamp: new Date().toISOString(),
    };
    history.value = [full, ...history.value].slice(0, MAX_HISTORY_ENTRIES);
    savePersisted();
    return full;
  }

  watch(projectId, (pid) => loadPersisted(pid), { immediate: true });

  watch(locationKey, (key) => {
    try {
      toolsLocation.value = localStorage.getItem(key) === "sidebar" ? "sidebar" : "topbar";
    } catch {
      toolsLocation.value = "topbar";
    }
  }, { immediate: true });

  watch(shortcutsKey, (key) => {
    // Older versions stored top bar pins alongside the project's shared instrument state.
    const pins = new Map<string, ShortcutLocation>();
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      if (saved && typeof saved === "object" && !Array.isArray(saved)) {
        for (const [uri, location] of Object.entries(saved)) {
          if (location === "topbar" || location === "sidebar") pins.set(uri, location);
        }
        shortcuts.value = pins;
        return;
      }
    } catch {
      // Invalid or unavailable personal preferences fall back to existing project pins.
    }
    shortcuts.value = new Map(legacyPins.value.map((uri) => [uri, "topbar"]));
  }, { immediate: true });

  function setToolsLocation(location: ShortcutLocation) {
    toolsLocation.value = location;
    try {
      localStorage.setItem(locationKey.value, location);
    } catch { /* Keep the in-memory preference when storage is unavailable. */ }
  }

  function shortcutLocation(uri: string): ShortcutLocation | null {
    return shortcuts.value.get(uri) ?? null;
  }

  function setShortcutLocation(uri: string, location: ShortcutLocation | null) {
    if (location === null) shortcuts.value.delete(uri);
    else if (catalogMap.value[uri]?.pinnable) shortcuts.value.set(uri, location);
    else return;
    try {
      localStorage.setItem(shortcutsKey.value, JSON.stringify(Object.fromEntries(shortcuts.value)));
    } catch { /* Shortcuts still work during this session. */ }
  }

  function pinActionLabel(uri: string) {
    const current = shortcutLocation(uri);
    const target = (current ?? toolsLocation.value) === "sidebar" ? "sidebar" : "top bar";
    return `${current ? "Unpin" : "Pin"} ${catalogMap.value[uri]?.title ?? uri} ${current ? "from" : "to"} ${target}`;
  }

  function syncFromBootstrap(boot: UiBootstrapPayload | null) {
    catalogMap.value = { ...(boot?.utilities ?? {}) };
    const active = new Set(Object.keys(catalogMap.value));
    if (active.size > 0) {
      const nextInstances = instances.value.filter((p) => active.has(p.utilityUri));
      if (nextInstances.length !== instances.value.length) {
        instances.value = nextInstances;
        savePersisted();
      }
    }
  }

  function bringToFront(instanceId: string) {
    zCounter += 1;
    const nextZ = zCounter;
    instances.value = instances.value.map((inst) =>
      inst.instanceId === instanceId ? { ...inst, zOrder: nextZ } : inst,
    );
  }

  function focusInstance(instanceId: string) {
    zCounter += 1;
    const nextZ = zCounter;
    instances.value = instances.value.map((inst) =>
      inst.instanceId === instanceId ? { ...inst, minimized: false, zOrder: nextZ } : inst,
    );
    savePersisted();
  }

  function openUtility(
    utilityUri: string,
    presetConfig?: Record<string, unknown>,
    title?: string,
    stageId?: string | null,
    options?: { forceNew?: boolean },
  ): BenchInstrumentInstance | null {
    const desc = catalogMap.value[utilityUri];
    if (!options?.forceNew || (desc && !desc.multi_instance)) {
      const existing = instances.value.find((p) => p.utilityUri === utilityUri);
      if (existing) {
        zCounter += 1;
        const nextZ = zCounter;
        instances.value = instances.value.map((p) =>
          p.instanceId === existing.instanceId
            ? {
                ...p,
                minimized: false,
                zOrder: nextZ,
                ...(presetConfig && Object.keys(presetConfig).length > 0
                  ? { config: { ...p.config, ...presetConfig } }
                  : {}),
              }
            : p,
        );
        poolOpen.value = false;
        savePersisted();
        return instances.value.find((p) => p.instanceId === existing.instanceId) ?? existing;
      }
    }

    zCounter += 1;
    const resolvedTitle = title || desc?.title || utilityUri;
    const resolvedConfig = { ...(presetConfig ?? {}) };
    const inst: BenchInstrumentInstance = {
      instanceId: uid(),
      utilityUri,
      title: resolvedTitle,
      config: resolvedConfig,
      minimized: false,
      x: null,
      y: null,
      zOrder: zCounter,
      openedAt: new Date().toISOString(),
      stageId: stageId ?? null,
    };
    instances.value = [...instances.value, inst];
    poolOpen.value = false;
    const cfgSummary = summarizeConfig(utilityUri, resolvedConfig);
    appendHistory({
      utilityUri,
      title: resolvedTitle,
      action: "opened",
      summary: cfgSummary ? `Opened on bench · ${cfgSummary}` : "Opened on bench",
      config: resolvedConfig,
      stageId: stageId ?? null,
    });
    return inst;
  }

  function useUtility(
    utilityUri: string,
    presetConfig?: Record<string, unknown>,
    title?: string,
    stageId?: string | null,
  ): BenchInstrumentInstance | null {
    return openUtility(utilityUri, presetConfig, title, stageId);
  }

  function isShortcutPinned(utilityUri: string): boolean {
    return shortcuts.value.has(utilityUri);
  }

  function togglePinShortcut(utilityUri: string): boolean {
    setShortcutLocation(utilityUri, isShortcutPinned(utilityUri) ? null : toolsLocation.value);
    return isShortcutPinned(utilityUri);
  }

  function closeInstance(instanceId: string) {
    const target = instances.value.find((p) => p.instanceId === instanceId);
    const lastPill = pills[instanceId];
    instances.value = instances.value.filter((p) => p.instanceId !== instanceId);
    delete pills[instanceId];
    if (target) {
      const readout = lastPill?.label?.trim();
      const cfgHint = summarizeConfig(target.utilityUri, target.config);
      appendHistory({
        utilityUri: target.utilityUri,
        title: target.title,
        action: "closed",
        summary: readout
          ? `Closed · final readout ${readout}`
          : cfgHint
            ? `Closed · ${cfgHint}`
            : "Closed and cleared from bench",
        config: { ...target.config },
        stageId: target.stageId ?? null,
      });
    } else {
      savePersisted();
    }
  }

  function closeAllInstances() {
    for (const inst of [...instances.value]) {
      closeInstance(inst.instanceId);
    }
  }

  function minimizeAllInstances() {
    if (instances.value.length === 0) return;
    instances.value = instances.value.map((p) => ({ ...p, minimized: true }));
    savePersisted();
  }

  function toggleMinimize(instanceId: string) {
    zCounter += 1;
    const nextZ = zCounter;
    instances.value = instances.value.map((p) =>
      p.instanceId === instanceId
        ? { ...p, minimized: !p.minimized, zOrder: !p.minimized ? p.zOrder : nextZ }
        : p,
    );
    savePersisted();
  }

  function setPosition(instanceId: string, x: number, y: number) {
    instances.value = instances.value.map((p) =>
      p.instanceId === instanceId ? { ...p, x: Math.round(x), y: Math.round(y) } : p,
    );
    savePersisted();
  }

  function resetPosition(instanceId: string) {
    zCounter += 1;
    const nextZ = zCounter;
    instances.value = instances.value.map((p) =>
      p.instanceId === instanceId
        ? { ...p, x: null, y: null, minimized: false, zOrder: nextZ }
        : p,
    );
    savePersisted();
  }

  function updateConfig(instanceId: string, nextConfig: Record<string, unknown>) {
    let changed = false;
    instances.value = instances.value.map((p) => {
      if (p.instanceId !== instanceId) return p;
      changed = true;
      return { ...p, config: { ...nextConfig } };
    });
    if (changed) savePersisted();
  }

  function updatePill(instanceId: string, pill: UtilityPillState | null) {
    const prev = pills[instanceId];
    if (!pill) {
      delete pills[instanceId];
      return;
    }
    pills[instanceId] = pill;
    // Automatically log timer completion transitions (`running` -> `done`)
    if (pill.tone === "done" && prev?.tone === "running") {
      const target = instances.value.find((p) => p.instanceId === instanceId);
      if (target) {
        appendHistory({
          utilityUri: target.utilityUri,
          title: target.title,
          action: "completed",
          summary: `Completed · ${pill.label}`,
          config: { ...target.config },
          stageId: target.stageId ?? null,
        });
      }
    }
  }

  function stampInstance(
    instanceId: string,
    customEntry?: { label?: string; payload?: Record<string, unknown> },
  ): BenchUsageEntry | null {
    const target = instances.value.find((p) => p.instanceId === instanceId);
    if (!target) return null;
    const livePill = pills[instanceId];
    const summary =
      customEntry?.label?.trim() ||
      (livePill?.label ? `Snapshot · ${livePill.label}` : "") ||
      summarizeConfig(target.utilityUri, target.config) ||
      "Saved benchtop snapshot";
    return appendHistory({
      utilityUri: target.utilityUri,
      title: target.title,
      action: "stamped",
      summary,
      config: { ...target.config },
      ...(customEntry?.payload ? { payload: { ...customEntry.payload } } : {}),
      stageId: target.stageId ?? null,
    });
  }

  function deleteHistoryEntry(entryId: string) {
    history.value = history.value.filter((h) => h.entryId !== entryId);
    savePersisted();
  }

  function clearHistory() {
    history.value = [];
    savePersisted();
  }

  return {
    registry,
    catalog,
    instances,
    toolsLocation,
    setToolsLocation,
    pinnedUris,
    shortcutLocation,
    setShortcutLocation,
    pinActionLabel,
    history,
    poolOpen,
    pills,
    syncFromBootstrap,
    openUtility,
    useUtility,
    togglePinShortcut,
    isShortcutPinned,
    closeInstance,
    closeAllInstances,
    minimizeAllInstances,
    toggleMinimize,
    focusInstance,
    bringToFront,
    setPosition,
    resetPosition,
    updateConfig,
    updatePill,
    stampInstance,
    deleteHistoryEntry,
    clearHistory,
  };
}
