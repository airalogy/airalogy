/// <reference types="vite/client" />

declare module "virtual:airalogy-plugin-widgets" {
  import type { LazyWidgetImporter } from "@airalogy/plugin-sdk-web";
  export const pluginWidgetLoaders: Record<string, LazyWidgetImporter>;
  export const widgetInventory: Record<string, { id: string; version: string }>;
}

declare module "virtual:airalogy-plugin-pages" {
  import type { LazyPageImporter } from "@airalogy/plugin-sdk-web";
  export const pluginPageLoaders: Record<string, LazyPageImporter>;
  export const pageInventory: Record<string, { id: string; version: string }>;
}
