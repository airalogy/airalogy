/**
 * Official `airalogy.core` plugin assembly entrypoint.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { CommandRouter, ExtensionHost } from "@airalogy/extension-host";
import { definePlugin, type PluginDefinition } from "@airalogy/plugin-sdk";
import type { Database } from "../db.js";
import type { RemoteJobManager } from "../remoteJobs.js";
import type { ProjectSecretStore } from "../storage.js";
import type { VisualContextService } from "../visual.js";
import { buildArtifactOperations } from "./artifactOps.js";
import { buildGovernanceOperations, buildGovernancePrecheckHandlers } from "./governanceOps.js";
import { CORE_COMMAND_MANIFEST, CORE_PLUGIN_MANIFEST } from "./manifests.js";
import { buildOrgAndAdminOperations } from "./orgOps.js";
import { buildProtocolOperations, makeProtocolLookup } from "./protocolOps.js";
import { buildRecordAndSnapshotOperations } from "./recordOps.js";
import { buildVisualOperations } from "./visualOps.js";

export { CORE_COMMAND_MANIFEST, CORE_PLUGIN_MANIFEST };

export function createCorePlugin(params: {
  db: Database;
  storageDir: string;
  host: ExtensionHost;
  getRouter?: () => CommandRouter;
  getRouterAt?: (time: import("@airalogy/plugin-sdk").WorldTime) => Promise<CommandRouter>;
  getTokenCommitCount?: (tokenId: string) => Promise<number>;
  onVoucherCommit?: (tokenId: string) => Promise<void>;
  remoteJobs?: RemoteJobManager | null;
  secretStore?: ProjectSecretStore | null;
  visual?: VisualContextService | null;
  defaultBaseUrl?: string;
}): PluginDefinition {
  const protocolsRoot = join(params.storageDir, "protocols");
  const stagingRoot = join(params.storageDir, "staging");
  mkdirSync(protocolsRoot, { recursive: true });
  mkdirSync(stagingRoot, { recursive: true });

  const getLatestProtocolRow = makeProtocolLookup(params.db);
  const orgHandlers = buildOrgAndAdminOperations({
    db: params.db,
    getLatestProtocolRow,
    getRouter: params.getRouter,
    getRouterAt: params.getRouterAt,
    remoteJobs: params.remoteJobs,
    secretStore: params.secretStore,
  });
  const governanceDeps = {
    db: params.db,
    host: params.host,
    getRouter:
      params.getRouter ??
      (() => {
        throw new Error("CommandRouter not attached to core plugin.");
      }),
    getTokenCommitCount: params.getTokenCommitCount,
    onVoucherCommit: params.onVoucherCommit,
  };
  const governanceHandlers = buildGovernanceOperations(governanceDeps);
  const governancePreviewHandlers = buildGovernancePrecheckHandlers(governanceDeps);
  const protoOps = buildProtocolOperations({
    db: params.db,
    protocolsRoot,
    host: params.host,
    getLatestProtocolRow,
  });
  const recOps = buildRecordAndSnapshotOperations({
    db: params.db,
    stagingRoot,
    host: params.host,
    getLatestProtocolRow,
  });
  const artifactHandlers = buildArtifactOperations(params.getRouter);
  const visualHandlers = buildVisualOperations({
    visual: params.visual,
    defaultBaseUrl: params.defaultBaseUrl,
  });

  return definePlugin({
    manifest: CORE_PLUGIN_MANIFEST,
    commandManifest: CORE_COMMAND_MANIFEST,
    handlers: {
      ...orgHandlers,
      ...governanceHandlers,
      ...protoOps.handlers,
      ...recOps.handlers,
      ...artifactHandlers,
      ...visualHandlers,
    },
    previewHandlers: { ...governancePreviewHandlers },
    prepareHandlers: { ...protoOps.prepareHandlers, ...recOps.prepareHandlers },
    commitHandlers: { ...protoOps.commitHandlers, ...recOps.commitHandlers },
    cleanupHandlers: recOps.cleanupHandlers,
  });
}
