import { extension, definePlugin, officialManifest, pluginDep } from "@airalogy/plugin-sdk";
const path = "/projects/:projectId/atlas";
export const PLUGIN_MANIFEST = officialManifest({
  slug: "atlas",
  name: "Resource Atlas",
  version: "1.0.0",
  kind: "domain",
  layer: "domain",
  trustTier: "official_isolated",
  description: "Offline map of georeferenced project resources and routes contributed by enabled providers.",
  deps: [pluginDep("airalogy.core")],
  hostCaps: ["records:read"],
  extensions: [
    extension("airalogy.core/resource-views", "locate", {
      menu_id: "project_atlas",
      label: "Locate on map",
      label_zh: "在地图上查看",
      applies: "located",
    }),
  ],
  menus: [
    {
      id: "project_atlas",
      label: "Lab Map",
      order: 209,
      icon: "map",
      route_path: path,
      slot: "project.sidebar",
      group: "operations",
    },
  ],
  webRoutes: [{ path, entry_esm: "@airalogy/plugin-atlas", contract: "dom-mount-v1", required_domain: "records" }],
});
export function createPlugin() {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
  });
}
export default createPlugin;
