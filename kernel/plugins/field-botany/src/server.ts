/**
 * Field botany & phenotyping enumerations — L3 Zero-Code Declarative Preset Pack (ADR-007 / ADR-008).
 *
 * Derives 5 reusable vocabulary types directly from `airalogy.core/enum` via
 * `extends` + `preset_params` in `plugin.manifest.json` with zero custom validators
 * and zero frontend bundle.
 */

import { readFileSync } from "node:fs";
import { definePlugin, type PluginDefinition } from "@airalogy/plugin-sdk";

export const DECLARATIVE_MANIFEST: Record<string, unknown> = JSON.parse(
  readFileSync(new URL("../plugin.manifest.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: structuredClone(DECLARATIVE_MANIFEST),
  });
}

export default createPlugin;
