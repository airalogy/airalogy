/**
 * Tier-3 Supervised Bun Worker entrypoint for third-party reference plugin `acme.example`.
 *
 * Zero runtime host/internal imports: safe to load inside a scrubbed child process by
 * `BunPluginWorkerHost` while proxying all storage calls back through GuardedHostAdapter IPC.
 * Also provides the Tier-2 QuickJS-WASM validator source for `acme.example/ph-reading`.
 */

import type {
  OperationContext,
  PluginDefinition,
} from "@airalogy/plugin-sdk";
import type { CoreTypeDescriptor } from "@airalogy/protocol-kernel";

import { decodePhReading, encodePhReading, validatePhReading } from "./reading.js";
import registration from "./worker.registration.json" with { type: "json" };

export const { manifest: PLUGIN_MANIFEST, commandManifest: COMMAND_MANIFEST,
  sqlMigrations: EXAMPLE_SQL_MIGRATIONS, sandboxValidatorSources } = registration;
export const PH_READING_SANDBOX_VALIDATOR_SOURCE = sandboxValidatorSources["acme.example/ph-reading"];

const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";
let lastUlidTime = 0;
let lastUlidRand: number[] = [];

function newWorkerUlid(prefix: string): string {
  const now = Date.now();
  const chars = new Array<string>(26);
  let t = now;
  for (let i = 9; i >= 0; i -= 1) {
    chars[i] = CROCKFORD[t % 32]!;
    t = Math.floor(t / 32);
  }
  let rand: number[];
  if (now === lastUlidTime && lastUlidRand.length === 16) {
    rand = [...lastUlidRand];
    for (let i = 15; i >= 0; i -= 1) {
      if (rand[i]! < 31) {
        rand[i] = rand[i]! + 1;
        break;
      }
      rand[i] = 0;
    }
  } else {
    rand = new Array<number>(16);
    const bytes = new Uint8Array(16);
    const webCrypto = (
      globalThis as unknown as { crypto?: { getRandomValues: (arr: Uint8Array) => Uint8Array } }
    ).crypto;
    if (webCrypto) {
      webCrypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    for (let i = 0; i < 16; i += 1) {
      rand[i] = bytes[i]! & 31;
    }
  }
  lastUlidTime = now;
  lastUlidRand = rand;
  for (let i = 0; i < 16; i += 1) {
    chars[10 + i] = CROCKFORD[rand[i]!]!;
  }
  return `${prefix}_${chars.join("")}`;
}

function nowUtcIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

export { decodePhReading, encodePhReading, validatePhReading } from "./reading.js";

export async function handleLogCalibration(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const calId = newWorkerUlid("cal");
  const projectId = String(args.project_id);
  const doc: Record<string, unknown> = {
    calibration_id: calId,
    project_id: projectId,
    meter_serial: String(args.meter_serial),
    slope_percent: Number(args.slope_percent),
    logged_by: ctx.actorId,
    logged_at: nowUtcIso(),
  };
  await ctx.host.storage.putDocument("calibrations", calId, doc, {
    orgId: ctx.orgId,
    projectId,
  });
  return doc;
}

export async function handleListCalibrations(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const items = await ctx.host.storage.listDocuments("calibrations", {
    projectId: String(args.project_id),
    limit: 100,
  });
  return { items };
}

export const PH_READING_TYPE_DESCRIPTOR: CoreTypeDescriptor = {
  ...registration.typeDescriptors["acme.example/ph-reading"] as CoreTypeDescriptor,
  validator: validatePhReading,
  tabular_encode: encodePhReading,
  tabular_decode: decodePhReading,
};

export function createPlugin(): PluginDefinition {
  return {
    pluginId: "acme.example",
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    handlers: {
      "acme.example.log_calibration": handleLogCalibration,
      "acme.example.list_calibrations": handleListCalibrations,
    },
    typeDescriptors: {
      "acme.example/ph-reading": PH_READING_TYPE_DESCRIPTOR,
    },
    sqlMigrations: EXAMPLE_SQL_MIGRATIONS,
    sandboxValidatorSources,
  };
}

export default createPlugin;
