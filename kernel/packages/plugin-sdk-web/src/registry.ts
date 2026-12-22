import type {
  ActiveExtensionEntry,
  ResolvedRefSummary,
  UtilityCategory,
  WidgetDensity,
  WidgetFootprint,
  WidgetIntent,
  WidgetLayoutDensity,
  WidgetMode,
  WidgetMountContext,
  WidgetMountHandle,
} from "@airalogy/spec";

import type { LanguageContext } from "./language.js";

export interface FallbackSpec {
  strategy: "text_template" | "file_card" | "json_tree" | "table_summary";
  template?: string | null;
}

export interface PluginProtocolRef {
  protocol_id: string;
  version: string;
  title: string;
}

export interface PluginArtifactMeta {
  artifact_id: string;
  sha256: string;
  media_type: string;
  size_bytes: number;
  filename: string;
}

export interface FrontendHostAdapter {
  readonly language?: LanguageContext;
  orgId?: string;
  projectId?: string;
  uploadArtifact?(file: File): Promise<PluginArtifactMeta>;
  getArtifactUrl?(artifactId: string): string;
  openArtifactLightbox?(artifactId: string): void;
  readArtifactTextPreview?(artifactId: string): Promise<string | null>;
  invokeCommand?<T = Record<string, unknown>>(
    operationSpecId: string,
    payload: Record<string, unknown>,
  ): Promise<{ status: string; result?: T; operation_id?: string }>;
  getExtensions?<T = Record<string, unknown>>(pointId: string): ActiveExtensionEntry<T>[];
  resolveRef?(key: string): ResolvedRefSummary | undefined;
  navigateTo?(route: { view: string; protocolId?: string; recordId?: string; stageId?: string }): void;
}

export interface ExtendedWidgetContext<TValue = unknown, TParams = Record<string, unknown>>
  extends WidgetMountContext<TValue, TParams> {
  /** Only provided by the protocol builder. Runtime input never edits a protocol. */
  protocolDefault?: { value: unknown; set: (value: unknown) => void };
  previousValue?: TValue;
  label?: string;
  ui?: Record<string, unknown>;
  host?: FrontendHostAdapter;
  /** Injected for wrapper widgets whose type declares `extends`, allowing delegation to the ancestor widget. */
  mountBaseWidget?: (
    container: HTMLElement,
    overrides?: Partial<ExtendedWidgetContext>,
  ) => WidgetMountHandle | null;
}

export interface PluginPageCapabilities {
  role: string;
  is_org_admin: boolean;
  is_project_steward: boolean;
  can_manage_org: boolean;
  can_manage_project: boolean;
  direct_risk_ceiling: string;
  domain_grants: Record<string, string>;
}

export interface SavedAccountKey {
  id: string;
  plugin_id: string;
  provider: string;
  masked_preview: string;
  created_at: string;
}

export interface PluginPageContext {
  readonly asOf?: import("@airalogy/spec").WorldTime;
  readonly language?: LanguageContext;
  /** Bound by the host to this page's provider and lab. No secret read access. */
  accountCredentials?: {
    get(): Promise<SavedAccountKey | null>;
    save(key: string): Promise<SavedAccountKey>;
    connect(id: string, options: { verify: boolean; makePrimary: boolean }): Promise<void>;
  };
  menuId: string;
  resourceId?: string;
  /** Available project destinations after filtering by active plugins. */
  projectMenus?: readonly string[];
  routePath: string;
  orgId: string;
  projectId: string;
  protocols: readonly PluginProtocolRef[];
  capabilities?: PluginPageCapabilities;
  invokeCommand<T = Record<string, unknown>>(
    operationSpecId: string,
    payload: Record<string, unknown>,
  ): Promise<{ status: string; result?: T; operation_id?: string }>;
  uploadArtifact(file: File, orgId: string, projectId?: string): Promise<PluginArtifactMeta>;
  getArtifactUrl(artifactId: string): string;
  notify(level: "info" | "success" | "error", message: string): void;
  emitChanged(): void;
  getExtensions?<T = Record<string, unknown>>(pointId: string): ActiveExtensionEntry<T>[];
  navigateTo?(route: { view: string; protocolId?: string; recordId?: string; stageId?: string; mode?: string; at?: string; resourceId?: string }): void;
  openEvidence?(ref: string): void;
  askCopilot?(opts: { prompt?: string; artifactIds?: string[]; refs?: string[]; autoSend?: boolean }): void;
}

export interface DomPageMountHandle {
  update(nextContext: PluginPageContext): void;
  unmount(): void;
}

export interface DomPageDefinition {
  contract: "dom-mount-v1";
  routePath: string;
  mount(container: HTMLElement, context: PluginPageContext): DomPageMountHandle;
}

export type LazyPageImporter = () => Promise<{
  default?: DomPageDefinition;
  page?: DomPageDefinition;
}>;

/** Lightweight XSS-safe DOM builder helper shared by plugin pages and widgets. */
export function domEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  opts?: { className?: string; text?: string; attrs?: Record<string, string>; style?: string },
  children?: Array<Node | string | null | undefined>,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (opts?.className) el.className = opts.className;
  if (opts?.text !== undefined) el.textContent = opts.text;
  if (opts?.style) el.setAttribute("style", opts.style);
  if (opts?.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) el.setAttribute(k, v);
  }
  if (children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      el.appendChild(typeof child === "string" ? doc.createTextNode(child) : child);
    }
  }
  return el;
}

export interface DomWidgetDefinition<TValue = unknown, TParams = Record<string, unknown>> {
  typeUri: string;
  modes: readonly WidgetMode[];
  density?: WidgetLayoutDensity;
  supportedDensities?: readonly WidgetDensity[];
  footprint?: WidgetFootprint;
  mount(
    container: HTMLElement,
    context: ExtendedWidgetContext<TValue, TParams>,
  ): WidgetMountHandle<TValue, TParams>;
}

/** Orthogonal intent/density helper for dom-mount-v2 widgets while remaining 100% compatible with dom-mount-v1. */
export function resolveWidgetPresentation(ctx: {
  mode: WidgetMode;
  intent?: WidgetIntent;
  density?: WidgetDensity;
  readonly?: boolean;
}): { intent: WidgetIntent; density: WidgetDensity } {
  const intent: WidgetIntent =
    ctx.intent ??
    (ctx.mode === "diff"
      ? "diff"
      : ctx.mode === "readonly" || ctx.readonly
        ? "view"
        : "edit");
  const density: WidgetDensity =
    ctx.density ?? (ctx.mode === "compact" ? "cell" : "panel");
  return { intent, density };
}

export interface UtilityPillState {
  label: string;
  badge?: string;
  tone?: "neutral" | "running" | "done" | "warn";
}

export interface UtilityMountContext<TConfig = Record<string, unknown>> {
  instanceId: string;
  title: string;
  config: TConfig;
  pinned: boolean;
  surface: "pool" | "dock" | "protocol";
  stageId?: string | null;
  host?: FrontendHostAdapter;
  onPillUpdate?: (pill: UtilityPillState | null) => void;
  onConfigChange?: (nextConfig: TConfig) => void;
  onStampTelemetry?: (entry: { label: string; payload: Record<string, unknown> }) => void;
}

export interface UtilityMountHandle<TConfig = Record<string, unknown>> {
  update?(nextContext: UtilityMountContext<TConfig>): void;
  unmount(): void;
}

export interface DomUtilityDefinition<TConfig = Record<string, unknown>> {
  utilityUri: string;
  title: string;
  category: UtilityCategory;
  pinnable?: boolean;
  multiInstance?: boolean;
  topbarPillCapable?: boolean;
  mount(container: HTMLElement, context: UtilityMountContext<TConfig>): UtilityMountHandle<TConfig>;
}

export type LazyUtilityImporter = () => Promise<{
  utilities?: DomUtilityDefinition[];
  utility?: DomUtilityDefinition;
  default?: DomUtilityDefinition | DomUtilityDefinition[];
}>;

export class UtilityRegistry {
  private defs = new Map<string, DomUtilityDefinition>();
  private loaders = new Map<string, LazyUtilityImporter>();
  private loading = new Map<string, Promise<boolean>>();

  register(def: DomUtilityDefinition): void {
    this.defs.set(def.utilityUri, def);
  }

  registerLazy(utilityUri: string, loader: LazyUtilityImporter): void {
    this.loaders.set(utilityUri, loader);
  }

  unregister(utilityUri: string): void {
    this.defs.delete(utilityUri);
    this.loaders.delete(utilityUri);
    this.loading.delete(utilityUri);
  }

  get(utilityUri: string): DomUtilityDefinition | undefined {
    return this.defs.get(utilityUri);
  }

  list(): DomUtilityDefinition[] {
    return [...this.defs.values()];
  }

  async ensureLoaded(utilityUri: string): Promise<boolean> {
    if (this.defs.has(utilityUri)) return true;
    const loader = this.loaders.get(utilityUri);
    if (!loader) return false;
    let pending = this.loading.get(utilityUri);
    if (!pending) {
      pending = loader()
        .then((mod) => {
          const items: DomUtilityDefinition[] = [];
          if (Array.isArray(mod.utilities)) items.push(...mod.utilities);
          if (mod.utility) items.push(mod.utility);
          if (Array.isArray(mod.default)) items.push(...mod.default);
          else if (mod.default && typeof (mod.default as DomUtilityDefinition).utilityUri === "string") {
            items.push(mod.default as DomUtilityDefinition);
          }
          for (const item of items) {
            if (item && typeof item.utilityUri === "string" && typeof item.mount === "function") {
              this.defs.set(item.utilityUri, item);
            }
          }
          return this.defs.has(utilityUri);
        })
        .catch(() => false)
        .finally(() => {
          this.loading.delete(utilityUri);
        });
      this.loading.set(utilityUri, pending);
    }
    return pending;
  }
}

export function createUtilityRegistry(): UtilityRegistry {
  return new UtilityRegistry();
}

function resolveTemplatePath(value: unknown, expr: string): string {
  const parts = expr.trim().split(".");
  let cur: unknown = value;
  for (const part of parts) {
    if (cur === null || cur === undefined) {
      return "";
    }
    if (part === "length" && (typeof cur === "string" || Array.isArray(cur))) {
      cur = cur.length;
    } else if (typeof cur === "object") {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return "";
    }
  }
  return cur === null || cur === undefined ? "" : String(cur);
}

/**
 * Deterministic fallback text/summary formatter used whenever a Type Plugin UI bundle
 * is not installed or disabled. Guarantees zero blank frames and readable scientific data.
 */
export function formatFallbackText(value: unknown, fallback?: FallbackSpec): string {
  if (value === null || value === undefined) {
    return "—";
  }
  if (fallback?.strategy === "text_template" && fallback.template) {
    return fallback.template.replace(/\{\{([^}]+)\}\}/g, (_m, expr: string) =>
      resolveTemplatePath(value, expr),
    );
  }
  if (fallback?.strategy === "file_card" && typeof value === "object") {
    const f = value as Record<string, unknown>;
    return `${String(f.filename ?? f.artifact_id ?? "file")} (${String(f.media_type ?? "application/octet-stream")})`;
  }
  if (fallback?.strategy === "table_summary" && Array.isArray(value)) {
    return `${value.length} row(s)`;
  }
  if (typeof value === "object") {
    return JSON.stringify(value, null, 2);
  }
  return String(value);
}

export function createFallbackWidget(
  typeUri: string,
  fallback?: FallbackSpec,
): DomWidgetDefinition {
  return {
    typeUri,
    modes: ["editor", "compact", "readonly", "diff"],
    mount(container, initialCtx) {
      const render = (ctx: ExtendedWidgetContext) => {
        container.textContent = "";
        const wrap = container.ownerDocument.createElement("div");
        wrap.className = "airalogy-fallback-widget";
        wrap.dataset.typeUri = typeUri;
        wrap.dataset.mode = ctx.mode;

        const badge = container.ownerDocument.createElement("span");
        badge.className = "airalogy-fallback-badge";
        badge.textContent = `Fallback (${typeUri})`;
        wrap.appendChild(badge);

        if (ctx.mode === "diff") {
          const pre = container.ownerDocument.createElement("pre");
          pre.textContent = `- ${formatFallbackText(ctx.previousValue, fallback)}\n+ ${formatFallbackText(ctx.value, fallback)}`;
          wrap.appendChild(pre);
        } else {
          const body = container.ownerDocument.createElement("div");
          body.className = "airalogy-fallback-body";
          body.textContent = formatFallbackText(ctx.value, fallback);
          wrap.appendChild(body);
        }
        container.appendChild(wrap);
      };
      render(initialCtx);
      return {
        update(nextCtx) {
          render(nextCtx as ExtendedWidgetContext);
        },
        unmount() {
          container.textContent = "";
        },
      };
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyDomWidgetDefinition = DomWidgetDefinition<any, any>;

export type LazyWidgetImporter = () => Promise<{
  default?: AnyDomWidgetDefinition;
  widget?: AnyDomWidgetDefinition;
  createWidget?: (uri: string, manifest: Record<string, unknown>) => AnyDomWidgetDefinition;
}>;

/**
 * Helper to mount heterogeneous plugin widgets inside an isolated Shadow DOM root
 * so plugin CSS never leaks into or collides with the pure Vue 3 Web Shell.
 */
export function mountInShadowDom(
  container: HTMLElement,
  cssText: string,
  renderIntoRoot: (rootEl: HTMLElement) => void,
  onCleanup?: () => void,
): { shadowRoot: ShadowRoot; mountPoint: HTMLElement; cleanup: () => void } {
  const shadowRoot = container.shadowRoot ?? container.attachShadow({ mode: "open" });
  shadowRoot.textContent = "";
  const style = container.ownerDocument.createElement("style");
  style.textContent = cssText;
  const mountPoint = container.ownerDocument.createElement("div");
  mountPoint.className = "airalogy-plugin-shadow-root";
  shadowRoot.appendChild(style);
  shadowRoot.appendChild(mountPoint);
  renderIntoRoot(mountPoint);
  return {
    shadowRoot,
    mountPoint,
    cleanup: () => {
      onCleanup?.();
      mountPoint.textContent = "";
    },
  };
}

export class WidgetRegistry {
  private readonly widgets = new Map<string, DomWidgetDefinition>();
  private readonly lazyLoaders = new Map<string, LazyWidgetImporter>();
  private readonly manifests = new Map<string, Record<string, unknown>>();
  private readonly derivedTypes = new Map<string, { baseTypeUri: string; manifest: Record<string, unknown> }>();

  register(definition: AnyDomWidgetDefinition, manifest?: Record<string, unknown>): void {
    this.widgets.set(definition.typeUri, definition);
    this.derivedTypes.delete(definition.typeUri);
    if (manifest) this.manifests.set(definition.typeUri, manifest);
  }

  registerLazy(typeUri: string, importer: LazyWidgetImporter, manifest: Record<string, unknown> = {}): void {
    this.manifests.set(typeUri, manifest);
    this.derivedTypes.delete(typeUri);
    this.lazyLoaders.set(typeUri, async () => {
      const mod = await importer();
      return mod.createWidget ? { widget: mod.createWidget(typeUri, manifest) } : mod;
    });
  }

  /** Register a zero-JS derived type inheriting its ancestor's widget and merging preset_params. */
  registerDerived(typeUri: string, baseTypeUri: string, manifest: Record<string, unknown> = {}): void {
    this.widgets.delete(typeUri);
    this.lazyLoaders.delete(typeUri);
    const enriched = { ...manifest, extends: baseTypeUri };
    this.manifests.set(typeUri, enriched);
    this.derivedTypes.set(typeUri, { baseTypeUri, manifest: enriched });
  }

  unregister(typeUri: string): void {
    this.widgets.delete(typeUri);
    this.lazyLoaders.delete(typeUri);
    this.manifests.delete(typeUri);
    this.derivedTypes.delete(typeUri);
  }

  getManifest(typeUri: string): Record<string, unknown> | undefined {
    return this.manifests.get(typeUri);
  }

  private walkDerivationChain(typeUri: string): {
    ancestorUri: string | null;
    rootTypeUri: string;
    presetParams: Record<string, unknown>;
    chainManifests: Record<string, unknown>[];
  } {
    const chain: Array<{ uri: string; manifest: Record<string, unknown> }> = [];
    const seen = new Set<string>();
    let cur: string | null = typeUri;
    let depth = 0;
    while (cur && !seen.has(cur) && depth <= 5) {
      seen.add(cur);
      const derived = this.derivedTypes.get(cur);
      const manifest: Record<string, unknown> = derived?.manifest ?? this.manifests.get(cur) ?? {};
      chain.push({ uri: cur, manifest });
      if (this.widgets.has(cur) || this.lazyLoaders.has(cur)) {
        if (cur !== typeUri) {
          break;
        }
      }
      const next: string | null =
        derived?.baseTypeUri ??
        (typeof manifest.extends === "string" ? manifest.extends : null);
      if (!next) break;
      cur = next;
      depth += 1;
    }
    const mergedPresets: Record<string, unknown> = {};
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const pp = chain[i]!.manifest.preset_params;
      if (pp && typeof pp === "object" && !Array.isArray(pp)) {
        Object.assign(mergedPresets, pp);
      }
    }
    const leafManifest = chain[0]?.manifest ?? {};
    const lastUri = chain[chain.length - 1]?.uri ?? typeUri;
    const rootTypeUri =
      typeof leafManifest.root_type_uri === "string" ? leafManifest.root_type_uri : lastUri;
    const ancestorUri = chain.length > 1 ? lastUri : null;
    return {
      ancestorUri,
      rootTypeUri,
      presetParams: mergedPresets,
      chainManifests: chain.map((c) => c.manifest),
    };
  }

  getEnumValues(typeUri: string, fieldSpec?: Record<string, unknown>): string[] | null {
    const params = fieldSpec?.params as Record<string, unknown> | undefined;
    if (Array.isArray(params?.values) && params.values.length > 0) {
      return params.values.map(String);
    }
    const { presetParams } = this.walkDerivationChain(typeUri);
    if (Array.isArray(presetParams.values) && presetParams.values.length > 0) {
      return presetParams.values.map(String);
    }
    const wire = this.manifests.get(typeUri)?.wire_value_schema as Record<string, unknown> | undefined;
    if (Array.isArray(wire?.enum) && wire.enum.length > 0) {
      return wire.enum.map(String);
    }
    return null;
  }

  getDensity(typeUri: string, fieldSpec?: Record<string, unknown>): WidgetLayoutDensity {
    const ui = fieldSpec?.ui as Record<string, unknown> | undefined;
    if (ui?.density === "inline" || ui?.density === "compact" || ui?.density === "panel") {
      return ui.density;
    }
    const loaded = this.widgets.get(typeUri);
    if (loaded?.density) return loaded.density;
    const { ancestorUri, rootTypeUri, chainManifests } = this.walkDerivationChain(typeUri);
    for (const m of chainManifests) {
      if (m.density === "inline" || m.density === "compact" || m.density === "panel") {
        return m.density;
      }
      const mWidgets = m.widgets as Record<string, unknown> | undefined;
      if (mWidgets?.density === "inline" || mWidgets?.density === "compact" || mWidgets?.density === "panel") {
        return mWidgets.density;
      }
    }
    if (ancestorUri && this.widgets.get(ancestorUri)?.density) {
      return this.widgets.get(ancestorUri)!.density!;
    }
    const manifest = this.manifests.get(typeUri);
    if (
      rootTypeUri === "airalogy.core/file-ref" ||
      rootTypeUri === "airalogy.core/table" ||
      rootTypeUri === "airalogy.core/json-object"
    ) {
      return "panel";
    }
    if (fieldSpec?.kind === "scalar") return "compact";
    const wire = manifest?.wire_value_schema as Record<string, unknown> | undefined;
    if (wire?.type === "string" || wire?.type === "number" || wire?.type === "integer" || wire?.type === "boolean") {
      return "compact";
    }
    if (wire?.type === "object" && wire.properties && typeof wire.properties === "object") {
      const entries = Object.entries(wire.properties as Record<string, Record<string, unknown>>).filter(
        ([k]) => k !== "type_uri",
      );
      const allSimple =
        entries.length > 0 &&
        entries.length <= 4 &&
        entries.every(([, prop]) => {
          const t = prop?.type;
          return t === "number" || t === "integer" || t === "boolean" || (t === "string" && !prop?.maxLength);
        });
      if (allSimple && !entries.some(([k]) => k === "source" || k === "sequence" || k === "answer")) {
        return "compact";
      }
    }
    return "panel";
  }

  has(typeUri: string): boolean {
    if (this.widgets.has(typeUri)) return true;
    if (this.derivedTypes.has(typeUri)) {
      const { ancestorUri } = this.walkDerivationChain(typeUri);
      return Boolean(ancestorUri && this.widgets.has(ancestorUri));
    }
    return false;
  }

  hasLazy(typeUri: string): boolean {
    if (this.lazyLoaders.has(typeUri)) return true;
    if (this.derivedTypes.has(typeUri)) {
      const { ancestorUri } = this.walkDerivationChain(typeUri);
      return Boolean(ancestorUri && this.lazyLoaders.has(ancestorUri));
    }
    return false;
  }

  async ensureLoaded(typeUri: string): Promise<boolean> {
    if (this.widgets.has(typeUri)) {
      const m = this.manifests.get(typeUri);
      if (typeof m?.extends === "string") {
        await this.ensureLoaded(m.extends);
      }
      return true;
    }
    if (this.derivedTypes.has(typeUri)) {
      const { ancestorUri } = this.walkDerivationChain(typeUri);
      if (!ancestorUri) return false;
      return this.ensureLoaded(ancestorUri);
    }
    const loader = this.lazyLoaders.get(typeUri);
    if (!loader) {
      return false;
    }
    const m = this.manifests.get(typeUri);
    if (typeof m?.extends === "string") {
      await this.ensureLoaded(m.extends);
    }
    const mod = await loader();
    const def = mod.default ?? mod.widget;
    if (this.lazyLoaders.get(typeUri) !== loader || !def) {
      return false;
    }
    this.widgets.set(typeUri, def);
    return true;
  }

  private wrapDerivedContext(
    typeUri: string,
    baseUri: string,
    rootTypeUri: string,
    presetParams: Record<string, unknown>,
    manifest: Record<string, unknown>,
    ctx: ExtendedWidgetContext,
  ): ExtendedWidgetContext {
    const isPluginObjectDerivation = !rootTypeUri.startsWith("airalogy.core/");
    const normIn = (val: unknown): unknown => {
      if (isPluginObjectDerivation && val && typeof val === "object" && !Array.isArray(val)) {
        const obj = val as Record<string, unknown>;
        if (obj.type_uri === typeUri) {
          return { ...obj, type_uri: baseUri };
        }
      }
      return val;
    };
    return {
      ...ctx,
      value: normIn(ctx.value),
      previousValue: normIn(ctx.previousValue),
      label: ctx.label || (typeof manifest.title === "string" ? manifest.title : undefined),
      params: { ...presetParams, ...(ctx.params ?? {}) },
      onChange: ctx.onChange
        ? (next: unknown) => {
            if (isPluginObjectDerivation && next && typeof next === "object" && !Array.isArray(next)) {
              const obj = next as Record<string, unknown>;
              if (obj.type_uri === baseUri) {
                ctx.onChange?.({ ...obj, type_uri: typeUri });
                return;
              }
            }
            ctx.onChange?.(next);
          }
        : undefined,
    };
  }

  resolve(typeUri: string, fallback?: FallbackSpec): { definition: DomWidgetDefinition; isFallback: boolean } {
    const found = this.widgets.get(typeUri);
    if (found) {
      const manifest = this.manifests.get(typeUri);
      const baseUri = typeof manifest?.extends === "string" ? manifest.extends : null;
      if (baseUri) {
        const { rootTypeUri, presetParams } = this.walkDerivationChain(typeUri);
        const wrappedDef: DomWidgetDefinition = {
          ...found,
          mount: (container, initialCtx) => {
            const attachDelegate = (ctx: ExtendedWidgetContext): ExtendedWidgetContext => ({
              ...ctx,
              params: { ...presetParams, ...(ctx.params ?? {}) },
              mountBaseWidget: (subEl, overrides = {}) => {
                const baseResolved = this.resolve(baseUri);
                if (baseResolved.isFallback) return null;
                const mergedCtx = this.wrapDerivedContext(
                  typeUri,
                  baseUri,
                  rootTypeUri,
                  presetParams,
                  manifest ?? {},
                  { ...ctx, ...overrides },
                );
                return baseResolved.definition.mount(subEl, mergedCtx);
              },
            });
            const handle = found.mount(container, attachDelegate(initialCtx));
            return {
              update(nextCtx) {
                handle.update(attachDelegate(nextCtx as ExtendedWidgetContext));
              },
              unmount() {
                handle.unmount();
              },
            };
          },
        };
        return { definition: wrappedDef, isFallback: false };
      }
      return { definition: found, isFallback: false };
    }

    if (this.derivedTypes.has(typeUri)) {
      const { ancestorUri, rootTypeUri, presetParams } = this.walkDerivationChain(typeUri);
      const baseDef = ancestorUri ? this.widgets.get(ancestorUri) : undefined;
      if (ancestorUri && baseDef) {
        const manifest = this.manifests.get(typeUri) ?? {};
        const derivedDef: DomWidgetDefinition = {
          typeUri,
          modes: baseDef.modes,
          density: this.getDensity(typeUri),
          mount: (container, initialCtx) => {
            const adapt = (ctx: ExtendedWidgetContext) =>
              this.wrapDerivedContext(typeUri, ancestorUri, rootTypeUri, presetParams, manifest, ctx);
            const handle = baseDef.mount(container, adapt(initialCtx));
            return {
              update(nextCtx) {
                handle.update(adapt(nextCtx as ExtendedWidgetContext));
              },
              unmount() {
                handle.unmount();
              },
            };
          },
        };
        return { definition: derivedDef, isFallback: false };
      }
    }

    return { definition: createFallbackWidget(typeUri, fallback), isFallback: true };
  }
}
