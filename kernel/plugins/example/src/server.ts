/** Optional SDK entry for explicit embedding. Discovery reads the data file directly. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { definePlugin, type PluginDefinition } from "@airalogy/plugin-sdk";
import registration from "./worker.registration.json" with { type: "json" };

export { decodePhReading, encodePhReading, validatePhReading } from "./reading.js";
export const { manifest: PLUGIN_MANIFEST, commandManifest: COMMAND_MANIFEST,
  sqlMigrations: EXAMPLE_SQL_MIGRATIONS, sandboxValidatorSources } = registration;
export const PH_READING_SANDBOX_VALIDATOR_SOURCE = sandboxValidatorSources["acme.example/ph-reading"];
export const WORKER_ENTRY_PATH = fileURLToPath(new URL("../dist/worker.js", import.meta.url));

export function createPlugin(): PluginDefinition {
  const page = registration.sandboxPages.acme_ph_calibrations;
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    sqlMigrations: EXAMPLE_SQL_MIGRATIONS,
    sandboxValidatorSources,
    sandboxCodecSources: registration.sandboxCodecSources,
    typeDescriptors: registration.typeDescriptors as PluginDefinition['typeDescriptors'],
    workerEntryPath: WORKER_ENTRY_PATH,
    workerFiles: registration.workerFiles,
    sandboxPages: {
      acme_ph_calibrations: {
        title: page.title,
        inlineScript: readFileSync(new URL("../" + page.script, import.meta.url), "utf8"),
      },
    },
  });
}
export { createPlugin as createExamplePlugin };
