import type {
  FallbackSpec,
  LazyUtilityImporter,
  LazyWidgetImporter,
  UtilityRegistry,
  WidgetRegistry,
} from "@airalogy/plugin-sdk-web";
import type { UiBootstrapPayload } from "../api.js";

export function syncBootstrapPluginUtilities(
  boot: UiBootstrapPayload,
  registry: UtilityRegistry,
  loaders: Record<string, LazyWidgetImporter>,
  dynamicUtilityUris: Set<string>,
): void {
  const activeUris = new Set<string>();
  for (const [uri, desc] of Object.entries(boot.utilities ?? {})) {
    const entryEsm = desc.entry_esm;
    if (!entryEsm) continue;
    const loader = loaders[entryEsm] as unknown as LazyUtilityImporter | undefined;
    if (!loader) continue;
    activeUris.add(uri);
    if (!registry.get(uri)) {
      registry.registerLazy(uri, loader);
    }
    dynamicUtilityUris.add(uri);
  }
  for (const prevUri of Array.from(dynamicUtilityUris)) {
    if (!activeUris.has(prevUri)) {
      registry.unregister(prevUri);
      dynamicUtilityUris.delete(prevUri);
    }
  }
}

/**
 * Synchronizes active plugin widgets (both lazy ESM chunks and ADR-007 zero-JS
 * derived types) and fallback descriptors from `/api/ui/bootstrap` into `WidgetRegistry`.
 */
export function syncBootstrapPluginWidgets(
  boot: UiBootstrapPayload,
  registry: WidgetRegistry,
  loaders: Record<string, LazyWidgetImporter>,
  dynamicTypeUris: Set<string>,
  prevFallbacks: Record<string, FallbackSpec>,
): Record<string, FallbackSpec> {
  const activeUris = new Set<string>();
  const nextFallbacks: Record<string, FallbackSpec> = { ...prevFallbacks };
  const derivedQueue: Array<[string, string, Record<string, unknown>]> = [];

  for (const [uri, desc] of Object.entries(boot.types)) {
    const fb = desc.fallback as FallbackSpec | undefined;
    if (fb) nextFallbacks[uri] = fb;
    const entryEsm = (desc.widgets as { entry_esm?: string } | undefined)?.entry_esm;
    if (entryEsm) {
      const loader = loaders[entryEsm];
      if (!loader) continue;
      activeUris.add(uri);
      if (!registry.has(uri) && !registry.hasLazy(uri)) {
        registry.registerLazy(uri, loader, desc);
      }
      dynamicTypeUris.add(uri);
    } else if (typeof desc.extends === "string" && desc.extends) {
      derivedQueue.push([uri, desc.extends, desc]);
    }
  }
  for (const [uri, baseUri, desc] of derivedQueue) {
    activeUris.add(uri);
    registry.registerDerived(uri, baseUri, desc);
    dynamicTypeUris.add(uri);
  }
  for (const [uri, desc] of Object.entries(boot.aimd_blocks ?? {})) {
    const fb = desc.fallback as FallbackSpec | undefined;
    if (fb) nextFallbacks[uri] = fb;
    const entryEsm = desc.widget_entry_esm as string | undefined;
    if (!entryEsm) continue;
    const loader = loaders[entryEsm];
    if (!loader) continue;
    activeUris.add(uri);
    if (!registry.has(uri) && !registry.hasLazy(uri)) {
      registry.registerLazy(uri, loader, desc);
    }
    dynamicTypeUris.add(uri);
  }
  for (const prevUri of Array.from(dynamicTypeUris)) {
    if (!activeUris.has(prevUri)) {
      registry.unregister(prevUri);
      dynamicTypeUris.delete(prevUri);
    }
  }
  return nextFallbacks;
}
