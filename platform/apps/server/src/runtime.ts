/**
 * Explicit per-app PlatformRuntime container (zero module-level global singletons, ADR-008).
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { publishWorkspaceEvent } from "./events.js";
import { allowHistoricalOperation, historicalCoreRead } from "./core/world.js";
import { CommandRouter, ExtensionHost, type HistoricalRead } from "@airalogy/extension-host";
import {
  OperationError,
  utcNowIso,
  type OperationContext,
  type OperationHandler,
  type PluginDefinition,
  type PluginProxyResolver,
} from "@airalogy/plugin-sdk";
import {
  BunPluginWorkerHost,
  PythonWorkerBridge,
  QuickJsSandbox,
} from "@airalogy/sandbox";
import { AuthService, type AuthenticatedUser } from "./auth.js";
import type { PlatformConfig } from "./config.js";
import { createCorePlugin } from "./core/index.js";
import { Database } from "./db.js";
import { runPluginSchemaMigrations } from "./migrations.js";
import { discoverWorkspacePlugins } from "./pluginDiscovery.js";
import { RemoteJobManager } from "./remoteJobs.js";
import {
  AuditEventStore,
  CoreReadAdapter,
  HostAdapterImpl,
  LocalArtifactStore,
  ProjectSecretStore,
  ScopedPluginStorage,
  SqlOperationStore,
} from "./storage.js";
import { EphemeralLoopbackTokenIssuer } from "./loopbackTokens.js";
import { VisualContextService } from "./visual.js";

export interface PlatformRuntimeOptions {
  plugins?: PluginDefinition[];
  declarativePacks?: Array<Record<string, unknown>>;
  sandboxPages?: Record<string, { title: string; inlineScript: string }>;
  /** Automatically discover single-package TS plugins & zero-code packs from the sibling `kernel/plugins/*` during startup(). */
  autoDiscoverPlugins?: boolean;
  pluginDirs?: string[];
}

interface LabServices {
  host: ExtensionHost;
  remoteJobs: RemoteJobManager;
  visual: VisualContextService;
  loopbackTokens: EphemeralLoopbackTokenIssuer;
  router: CommandRouter;
}

export class PlatformRuntime {
  public readonly config: PlatformConfig;
  public readonly db: Database;
  public readonly auth: AuthService;
  public readonly artifacts: LocalArtifactStore;
  public readonly events: AuditEventStore;
  public readonly coreRead: CoreReadAdapter;
  public readonly opStore: SqlOperationStore;
  public readonly secrets: ProjectSecretStore;
  public readonly quickjs: QuickJsSandbox;
  public readonly bunWorkerHost: BunPluginWorkerHost;
  public readonly pythonWorker: PythonWorkerBridge;
  private readonly labs = new Map<string, LabServices>();
  private readonly pluginStates = new Map<string, Map<string, boolean>>();
  private pluginWrites: Promise<void> = Promise.resolve();
  private pluginRevision = -1n;
  // Preserve the startup and single-lab embedding API.
  get host() { return this.forOrg(this.config.defaultOrgId).host; }
  get remoteJobs() { return this.forOrg(this.config.defaultOrgId).remoteJobs; }
  get visual() { return this.forOrg(this.config.defaultOrgId).visual; }
  get loopbackTokens() { return this.forOrg(this.config.defaultOrgId).loopbackTokens; }
  get router() { return this.forOrg(this.config.defaultOrgId).router; }
  public readonly sandboxPages = new Map<string, { title: string; inlineScript: string }>();
  public readonly sidecarProxies = new Map<string, PluginProxyResolver>();
  private readonly autoDiscoverPlugins: boolean;
  private readonly pluginDirs?: string[];
  private readonly workers = new Map<string, { host: BunPluginWorkerHost; path: string; files?: string[]; operations: string[] }>();

  constructor(config: PlatformConfig, options?: PlatformRuntimeOptions) {
    this.config = config;
    this.autoDiscoverPlugins = options?.autoDiscoverPlugins ?? false;
    this.pluginDirs = options?.pluginDirs;
    mkdirSync(config.storageDir, { recursive: true });
    this.db = new Database(config.databaseUrl);
    if (config.multiInstance && this.db.dialect !== "postgresql") {
      throw new Error("Multi-instance mode requires PostgreSQL.");
    }
    this.auth = new AuthService(this.db, {
      defaultOrgId: config.defaultOrgId,
      sessionTtlDays: config.sessionTtlDays,
    }, config.multiInstance);
    this.artifacts = new LocalArtifactStore(this.db, config.storageDir);
    this.events = new AuditEventStore(this.db);
    this.coreRead = new CoreReadAdapter(this.db);
    this.opStore = new SqlOperationStore(this.db);
    this.secrets = new ProjectSecretStore(this.db, config.storageDir);
    this.quickjs = new QuickJsSandbox();
    this.bunWorkerHost = new BunPluginWorkerHost();
    this.pythonWorker = new PythonWorkerBridge({ protocolDir: config.storageDir });

    this.forOrg(config.defaultOrgId);
    if (options?.plugins && options.plugins.length > 0) {
      this.registerPluginsWithSandbox(options.plugins);
    }
    if (options?.declarativePacks) {
      for (const pack of options.declarativePacks) {
        this.host.registerDeclarativePack(pack);
      }
    }
    if (options?.sandboxPages) {
      for (const [key, page] of Object.entries(options.sandboxPages)) {
        this.sandboxPages.set(key, page);
      }
    }
  }

  // Operation handlers capture the host, job manager and router. Keep those bindings
  // together for the lifetime of a lab, including delayed jobs and agent callbacks.
  forOrg(orgId: string): LabServices {
    const existing = this.labs.get(orgId);
    if (existing) return existing;
    const config = this.config;
    const displayHost = config.host === "0.0.0.0" ? "127.0.0.1" : config.host;
    const defaultBaseUrl = `http://${displayHost}:${config.port}`;

    const host = new ExtensionHost({ allowHostDefaults: orgId === config.defaultOrgId });
    const visual = new VisualContextService({
      db: this.db,
      artifacts: this.artifacts,
      host,
      opStore: this.opStore,
    });
    const loopbackTokens = new EphemeralLoopbackTokenIssuer({
      db: this.db,
      host,
      visual,
      baseUrl: defaultBaseUrl,
      serverVersion: config.version,
    });
    const remoteJobs = new RemoteJobManager(this.db, this.artifacts, {
      host,
      secretStore: this.secrets,
      loopbackIssuer: loopbackTokens,
    });
    const router = this.createRouter(host, orgId);

    // Mount official airalogy.core plugin (with lazy router & voucher commit metering hooks)
    host.registerPlugin(
      createCorePlugin({
        db: this.db,
        storageDir: config.storageDir,
        host,
        getRouter: () => router,
        getRouterAt: (time) => this.routerAt(orgId, time),
        getTokenCommitCount: (tid) => this.getTokenCommitCount(tid),
        onVoucherCommit: (tid) => this.incrementVoucherCommit(tid),
        remoteJobs,
        secretStore: this.secrets,
        visual,
        defaultBaseUrl,
      }),
    );

    if (orgId !== config.defaultOrgId) {
      // Only share installed definitions. Activation starts from manifest defaults.
      host.registerManyTopologically(
        this.host.topologicalOrder().filter((id) => id !== "airalogy.core")
          .map((id) => this.host.getPlugin(id)!.definition),
      );
      this.applyPluginStates(host, orgId);
    }
    const services = { host, visual, loopbackTokens, remoteJobs, router };
    this.labs.set(orgId, services);
    return services;
  }

  private isolatedTypes(def: PluginDefinition): PluginDefinition["typeDescriptors"] {
    const types: NonNullable<PluginDefinition["typeDescriptors"]> = {};
    for (const [uri, descriptor] of Object.entries(def.typeDescriptors ?? {})) {
      const validator = def.sandboxValidatorSources?.[uri];
      const codec = def.sandboxCodecSources?.[uri];
      if (!uri.startsWith(def.pluginId + "/") || descriptor.type_uri !== uri ||
          !validator || (descriptor.tabular_supported && (!codec?.encode || !codec.decode))) {
        throw new OperationError("invalid_plugin_registration", "Incomplete isolated type " + uri, { statusCode: 422 });
      }
      // Copy data only, including when the application embeds an SDK definition directly.
      const { validator: _, tabular_encode, tabular_decode, validate_params, ...metadata } = descriptor;
      types[uri] = {
        ...structuredClone(metadata),
        validator: (value, params, path) => {
          const errors = this.quickjs.evalSync(validator, [value, params, path]);
          if (!Array.isArray(errors) || !errors.every(e => typeof e === "string")) {
            throw new OperationError("invalid_operation_output", "Invalid validator result for " + uri);
          }
          return errors;
        },
        tabular_encode: codec ? value => {
          const cell = this.quickjs.evalSync(codec.encode, [value]);
          if (typeof cell !== "string") throw new OperationError("invalid_operation_output", "Invalid cell for " + uri);
          return cell;
        } : null,
        tabular_decode: codec ? raw => this.quickjs.evalSync(codec.decode, [raw]) : null,
      };
    }
    return types;
  }

  /**
   * Wrap `third_party_worker` plugin handlers so invocations execute inside Tier-3
   * `BunPluginWorkerHost` (scrubbed child Bun process over JSON-Lines IPC), then register
   * all plugins in topological dependency order.
   */
  private registerPluginsWithSandbox(plugins: PluginDefinition[]): void {
    const wrapped = plugins.map((def): PluginDefinition => {
      if (def.sandboxPages) {
        for (const [routeId, page] of Object.entries(def.sandboxPages)) {
          this.sandboxPages.set(`${def.pluginId}:${routeId}`, page);
        }
      }
      const trustTier = String(def.manifest.trust_tier ?? "");
      if (def.sidecarProxy && trustTier !== "third_party_worker") {
        this.sidecarProxies.set(def.pluginId, def.sidecarProxy);
      }
      if (trustTier !== "third_party_worker") return def;
      // Do not forward a factory's other callbacks (jobs, validators,
      // preview/commit or proxies) around the worker boundary.
      if (!def.workerEntryPath) {
        if (def.commandManifest || def.handlers || def.prepareHandlers || def.jobHandlers ||
            (def.manifest.dependencies as { ts_runtime?: { entry_server?: string } })?.ts_runtime?.entry_server) {
          throw new OperationError("worker_entry_required", "Third-party operations require a worker entry.", {statusCode: 422});
        }
        return { pluginId: def.pluginId, manifest: def.manifest, enabledByDefault: def.enabledByDefault };
      }
      const host = this.workers.size ? new BunPluginWorkerHost() : this.bunWorkerHost;
      const ops = (def.commandManifest?.operations as Array<{ id: string }> | undefined) ?? [];
      this.workers.set(def.pluginId, { host, path: def.workerEntryPath, files: def.workerFiles, operations: ops.map(op => op.id) });
      const handlers: Record<string, OperationHandler> = {};
      for (const { id } of ops) {
        handlers[id] = (ctx, args) => host.invokeHandler(def.pluginId, id, "handler", ctx, args);
      }
      return {
        pluginId: def.pluginId, manifest: def.manifest, enabledByDefault: def.enabledByDefault,
        typeDescriptors: this.isolatedTypes(def),
        workerEntryPath: def.workerEntryPath, sandboxValidatorSources: def.sandboxValidatorSources,
        sqlMigrations: def.sqlMigrations, commandManifest: def.commandManifest, handlers,
        sandboxPages: def.sandboxPages,
      };
    });
    this.host.registerManyTopologically(wrapped);
  }

  private createRouter(host: ExtensionHost, orgId: string) {
    return new CommandRouter(host, this.opStore, (id) => this.buildHostAdapter(id, orgId), (id, read) => {
      if (read.orgId !== orgId || !allowHistoricalOperation(host, id, read)) {
        throw new OperationError("history_unavailable", "This operation requires a live workspace.", { statusCode: 403 });
      }
      return this.buildHostAdapter(id, orgId, read, host);
    });
  }

  buildHostAdapter(pluginId: string, labId = this.config.defaultOrgId, read?: HistoricalRead, view?: ExtensionHost): HostAdapterImpl {
    const { host, loopbackTokens } = this.forOrg(labId);
    let schemaName = "plugin_core_internal";
    for (const p of host.listPlugins()) {
      if (p.id === pluginId && typeof p.storage_schema === "string" && p.storage_schema) {
        schemaName = p.storage_schema;
        break;
      }
    }
    const registered = host.getPlugin(pluginId);
    const manifest = registered?.definition.manifest;
    const trustTier = String(manifest?.trust_tier ?? "");
    const hostCaps =
      ((manifest?.permissions as Record<string, unknown> | undefined)?.host_adapter as
        | string[]
        | undefined) ?? [];
    const canReadProjectSecrets =
      trustTier !== "third_party_worker" && hostCaps.includes("secrets:project:read");
    const canIssueLoopback =
      trustTier !== "third_party_worker" && hostCaps.includes("tokens:ephemeral:issue");

    return new HostAdapterImpl({
      artifacts: read && pluginId !== "airalogy.core"
        ? new LocalArtifactStore(this.db, this.config.storageDir, read)
        : this.artifacts,
      events: this.events,
      storage: new ScopedPluginStorage(this.db, schemaName, read ? {
        time: read.time, orgId: labId, projectId: read.projectId,
        occurrence: trustTier !== "third_party_worker" ? registered?.definition.occurrence : undefined,
      } : undefined),
      coreRead: read ? historicalCoreRead(this.db, this.coreRead, read) : this.coreRead,
      worker: this.pythonWorker,
      tsSandbox: this.quickjs,
      typeRegistryGetter: () => (view ?? host).activeTypeRegistry(),
      extensionsView: (view ?? host).extensionRegistryView(),
      projectSecrets: canReadProjectSecrets
        ? {
            resolve: (orgId: string, projectId?: string | null) =>
              this.secrets.resolveSecrets({ orgId, projectId }),
          }
        : null,
      loopbackMcp: canIssueLoopback ? loopbackTokens : null,
    });
  }

  async startup(): Promise<void> {
    if (this.autoDiscoverPlugins) {
      const discovered = await discoverWorkspacePlugins(this.pluginDirs);
      if (discovered.plugins.length > 0) {
        this.registerPluginsWithSandbox(discovered.plugins);
      }
      for (const pack of discovered.declarativePacks) {
        if (!this.host.getPlugin(String(pack.id ?? ""))) {
          this.host.registerDeclarativePack(pack);
        }
      }
    }
    try {
      if (this.workers.size) await this.quickjs.initialize();
      for (const [pluginId, worker] of this.workers) {
        await worker.host.loadPlugin(pluginId, worker.path, worker.operations, worker.files);
      }
      await this.db.startupLock(() => this.initializeStorage());
      await this.remoteJobs.startRecovery();
    } catch (err) {
      for (const { host } of this.workers.values()) host.close();
      await this.db.close();
      throw err;
    }
  }

  private async checkReplicaConfig(): Promise<void> {
    const existing = await this.db.queryOne("SELECT fingerprint FROM core_replica_config WHERE id=1");
    if (!this.config.multiInstance) {
      if (existing) throw Error("This database requires AIRALOGY_MULTI_INSTANCE=1.");
      return;
    }
    // The marker travels with the regular storage backup. Never recreate a
    // missing marker once the database has been bound to a volume.
    const marker = join(this.config.storageDir, "blobs", ".replica-id");
    if (!existing) {
      await this.secrets.verifyStoredSecrets();
      if (!existsSync(marker)) writeFileSync(marker, randomBytes(32), { mode: 0o600, flag: "wx" });
    }
    const key = process.env.AIRALOGY_SECRET_KEY?.trim();
    if (!key || key.length < 32 || this.config.sandboxHmacSecret.trim().length < 32 ||
        !existsSync(marker)) throw Error("Missing shared storage or replica keys.");
    const volume = readFileSync(marker);
    const fingerprint = createHash("sha256").update(volume)
      .update(JSON.stringify([key, this.config.sandboxHmacSecret])).digest("hex");
    if (volume.length !== 32 || (existing && existing.fingerprint !== fingerprint)) {
      throw Error("Replica storage or keys differ from the original deployment.");
    }
    if (!existing) {
      await this.db.execute("INSERT INTO core_replica_config(id,fingerprint) VALUES (1,:fingerprint)", { fingerprint });
    }
  }

  private async initializeStorage(): Promise<void> {
    await this.db.init();
    await this.checkReplicaConfig();
    await this.opStore.redactIssuedCredentials();
    await runPluginSchemaMigrations(this.db, this.host);
    await this.restorePersistedPluginStates();
    const existingOrg = await this.db.queryOne(
      "SELECT id FROM core_organizations WHERE id = :id",
      { id: this.config.defaultOrgId },
    );
    if (!existingOrg) {
      await this.db.execute(
        `INSERT INTO core_organizations (id, slug, name, created_at)
         VALUES (:id, :slug, :name, :created_at)`,
        {
          id: this.config.defaultOrgId,
          slug: "demo-lab",
          name: this.config.defaultOrgName,
          created_at: utcNowIso(),
        },
      );
    }
    if (!this.config.authRequired) {
      // Embedded, offline evaluations need an actor, never a shared login password.
      const existing = await this.db.queryOne("SELECT user_id FROM core_users WHERE email = 'admin@demo.lab'");
      if (!existing) await this.auth.createUserByAdmin({
        email: "admin@demo.lab", displayName: "Lab Admin", password: randomBytes(32).toString("hex"), role: "admin",
      });
    }
    await this.auth.migrateMemberships();
  }

  private async restorePersistedPluginStates(): Promise<void> {
    // Upgrade the previous global settings only into the original organization.
    await this.db.execute(
      `INSERT INTO core_org_plugin_states (org_id, plugin_id, enabled, updated_by, updated_at)
       SELECT :org, plugin_id, enabled, updated_by, updated_at FROM core_plugin_states WHERE 1 = 1
       ON CONFLICT (org_id, plugin_id) DO NOTHING`,
      { org: this.config.defaultOrgId },
    );
    await this.reloadPluginStates();
  }

  async syncPluginStates(): Promise<void> {
    const row = await this.db.queryOne("SELECT revision FROM core_plugin_generation WHERE id=1");
    if (BigInt(String(row?.revision)) > this.pluginRevision) await this.reloadPluginStates();
  }

  private async reloadPluginStates(): Promise<void> {
    // One snapshot covers both the watermark and the activation flags.
    const rows = await this.db.queryAll<{
      revision: string | number; org_id: string | null; plugin_id: string; enabled: boolean | number;
    }>(
      `SELECT g.revision,p.org_id,p.plugin_id,p.enabled FROM core_plugin_generation g
       LEFT JOIN core_org_plugin_states p ON TRUE WHERE g.id=1`,
    );
    const revision = BigInt(rows[0]!.revision);
    if (revision <= this.pluginRevision) return;
    this.pluginStates.clear();
    for (const row of rows) {
      if (!row.org_id) continue;
      const states = this.pluginStates.get(row.org_id) ?? new Map<string, boolean>();
      states.set(row.plugin_id, Boolean(row.enabled));
      this.pluginStates.set(row.org_id, states);
    }
    for (const [orgId, { host }] of this.labs) this.applyPluginStates(host, orgId);
    this.pluginRevision = revision;
  }

  private applyPluginStates(host: ExtensionHost, orgId: string, states = this.pluginStates.get(orgId)): void {
    if (!states) return;
    const topo = host.topologicalOrder();

    for (const pid of [...topo].reverse()) {
      if (pid === "airalogy.core") continue;
      if (states.get(pid) === false && host.isEnabled(pid)) {
        host.disablePlugin(pid, { cascade: true });
      }
    }
    for (const pid of topo) {
      if (states.get(pid) === true && !host.isEnabled(pid)) {
        try {
          host.enablePlugin(pid);
        } catch {
          // ignore if prerequisite still disabled
        }
      }
    }
  }

  /** Apply the historical lab configuration without ever enabling a currently
   * disabled plugin or changing the shared extension host. */
  async routerAt(orgId: string, asOf: OperationContext["asOf"]) {
    const live = this.forOrg(orgId);
    if (!asOf) return live.router;
    const changes = await this.db.queryAll<{ entity_id: string; document_json: string }>(
      "SELECT entity_id,document_json FROM core_history_frames WHERE org_id=:org AND kind='plugin' AND logged_at>:stamp ORDER BY seq DESC",
      { org: orgId, stamp: asOf.until },
    );
    if (!changes.length) return live.router;
    const past = new Map<string, boolean>();
    for (const row of changes) past.set(row.entity_id, JSON.parse(row.document_json).previous === true);
    const host = live.host.fork();
    for (const [id, on] of past) if (!on && host.isEnabled(id)) host.disablePlugin(id, { cascade: true });
    return this.createRouter(host, orgId);
  }

  async setPluginEnabled(
    pluginId: string,
    options: { enabled: boolean; actorId?: string; cascade?: boolean; orgId?: string },
  ): Promise<string[]> {
    // Stage against a copy so failed writes and concurrent requests never expose a partial cascade.
    const write = this.pluginWrites.then(async () => {
      const orgId = options.orgId ?? this.config.defaultOrgId;
      const { host } = this.forOrg(orgId);
      const actorId = options.actorId ?? "system";
      const changedIds = await this.db.transaction(async (tx) => {
        // Serialize concurrent cascades on different servers, then rebase
        // on committed state without exposing uncommitted flags to readers.
        await tx.execute("UPDATE core_plugin_generation SET revision=revision+1 WHERE id=1");
        const rows = await tx.queryAll<{ plugin_id: string; enabled: number | boolean }>(
          "SELECT plugin_id,enabled FROM core_org_plugin_states WHERE org_id=:org", { org: orgId });
        const before = host.fork();
        this.applyPluginStates(before, orgId, new Map(rows.map(r => [r.plugin_id, Boolean(r.enabled)])));
        const staged = before.fork();
        const changes = options.enabled
          ? (staged.enablePlugin(pluginId), [pluginId])
          : staged.disablePlugin(pluginId, { cascade: options.cascade ?? false });
        const nowIso = utcNowIso();
        for (const pid of changes) {
          const previous = before.isEnabled(pid);
          if (previous !== options.enabled) {
            await tx.execute(
              `INSERT INTO core_history_frames
              (org_id,project_id,kind,entity_id,action,occurred_at,logged_at,document_json)
              VALUES (:org,NULL,'plugin',:id,'update',:stamp,:stamp,:doc)`,
              {
                org: orgId,
                id: pid,
                stamp: new Date().toISOString(),
                doc: JSON.stringify({ previous, enabled: options.enabled }),
              },
            );
          }
          await tx.execute(
            `INSERT INTO core_org_plugin_states (org_id, plugin_id, enabled, updated_by, updated_at)
             VALUES (:org_id, :plugin_id, :enabled, :updated_by, :updated_at)
             ON CONFLICT (org_id, plugin_id) DO UPDATE
             SET enabled = EXCLUDED.enabled,
                 updated_by = EXCLUDED.updated_by,
                 updated_at = EXCLUDED.updated_at`,
            {
              org_id: orgId,
              plugin_id: pid,
              enabled: options.enabled,
              updated_by: actorId,
              updated_at: nowIso,
            },
          );
        }
        await publishWorkspaceEvent(this.db, { orgId, type: "workspace.mutated", payload: { reason: "plugins" } });
        return changes;
      });
      await this.reloadPluginStates();
      return changedIds;
    });
    this.pluginWrites = write.then(() => {}, () => {});
    return write;
  }

  async shutdown(): Promise<void> {
    await this.pluginWrites;
    await Promise.all([...this.labs.values()].map((lab) => lab.remoteJobs.shutdown()));
    for (const { host } of this.workers.values()) host.close();
    await this.db.close();
  }

  async authenticateBearer(authorization: string | null | undefined): Promise<{
    actorId: string;
    tokenId: string;
    name: string;
    commitsUsed: number;
    voucherKind: string;
    grant: Record<string, unknown>;
  }> {
    if (!authorization || !authorization.startsWith("Bearer ")) {
      throw new OperationError("missing_bearer_token", "Missing Bearer token.", {
        statusCode: 401,
      });
    }
    const rawSecret = authorization.slice("Bearer ".length).trim();
    const secretHash = `sha256:${createHash("sha256").update(rawSecret, "utf8").digest("hex")}`;
    return this.lookupToken({ hash: secretHash });
  }

  // A share URL is a one-account invitation. Its hash is namespaced separately from API keys.
  async redeemWebPass(code: string, user: AuthenticatedUser) {
    const digest = createHash("sha256").update(code).digest("hex");
    const hash = (code.startsWith("invite_") ? "invite:" : "sha256:") + digest;
    const pass = await this.lookupToken({ hash });
    if (pass.voucherKind !== "handoff") {
      throw new OperationError("invalid_invitation", "This is not a project invitation.", { statusCode: 403 });
    }
    // The issuer may preview without consuming the recipient's link.
    await this.db.execute(
      `UPDATE core_scoped_tokens SET web_user_id = :uid WHERE token_id = :id
       AND web_user_id IS NULL AND revoked_at IS NULL AND created_by <> :email`,
      { id: pass.tokenId, uid: user.user_id, email: user.email },
    );
    return this.webPass(pass.tokenId, user);
  }

  async webPass(tokenId: string, user: AuthenticatedUser) {
    return this.lookupToken({ tokenId, user });
  }

  private async lookupToken(lookup: { hash: string } | { tokenId: string; user: AuthenticatedUser }) {
    const row = await this.db.queryOne<{
      token_id: string;
      name: string;
      created_by: string;
      grant_json: string;
      voucher_kind: string | null;
      commits_used: number | null;
      revoked_at: string | null;
    }>(
      `SELECT token_id, name, created_by, grant_json, voucher_kind, commits_used, revoked_at FROM core_scoped_tokens WHERE ` +
      ("hash" in lookup ? "secret_sha256 = :h" :
        "token_id = :id AND voucher_kind = 'handoff' AND (web_user_id = :uid OR created_by = :email)"),
      "hash" in lookup ? { h: lookup.hash } : { id: lookup.tokenId, uid: lookup.user.user_id, email: lookup.user.email },
    );
    if (!row || row.revoked_at) {
      throw new OperationError(
        "invalid_or_revoked_token",
        "Access pass or Bearer token is invalid or has been revoked.",
        { statusCode: 401 },
      );
    }
    const grant = JSON.parse(row.grant_json) as Record<string, unknown>;
    const expiresAtMs = Date.parse(String(grant.expires_at ?? ""));
    if (grant.expires_at != null && (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now())) {
      throw new OperationError(
        "token_expired",
        "Access pass or Bearer token has expired.",
        { statusCode: 401 },
      );
    }
    const voucherKind = row.voucher_kind ?? "api_token";
    const principalId =
      typeof grant.principal_id === "string" && grant.principal_id.trim()
        ? grant.principal_id.trim()
        : null;
    const actorId =
      principalId ??
      (voucherKind === "handoff" ? `voucher:${row.token_id}` : row.created_by);
    return {
      actorId,
      tokenId: row.token_id,
      name: row.name,
      commitsUsed: Number(row.commits_used ?? 0),
      voucherKind,
      grant,
    };
  }

  async getTokenCommitCount(tokenId: string): Promise<number> {
    if (!tokenId) return 0;
    const row = await this.db.queryOne<{ commits_used: number | null }>(
      "SELECT commits_used FROM core_scoped_tokens WHERE token_id = :id",
      { id: tokenId },
    );
    return Number(row?.commits_used ?? 0);
  }

  async incrementVoucherCommit(tokenId: string): Promise<void> {
    if (!tokenId) return;
    await this.db.transaction(async (tx) => {
      const row = await tx.queryOne<{ grant_json: string; commits_used: number }>(
        "SELECT grant_json, commits_used FROM core_scoped_tokens WHERE token_id = :id" +
          (tx.dialect === "postgresql" ? " FOR UPDATE" : ""),
        { id: tokenId },
      );
      if (!row) return; // Session grants have no scoped-token row.
      const { lifecycle } = JSON.parse(row.grant_json) as {
        lifecycle?: { max_commits?: number; auto_revoke_on_exhaustion?: boolean };
      };
      const max = lifecycle?.max_commits;
      if (max !== undefined && row.commits_used >= max) {
        throw new OperationError("voucher_exhausted", "Voucher commit quota has been exhausted.", { statusCode: 403 });
      }
      const revoke = max !== undefined && row.commits_used + 1 >= max && lifecycle?.auto_revoke_on_exhaustion !== false;
      await tx.execute(
        `UPDATE core_scoped_tokens SET commits_used = commits_used + 1,
           revoked_at = COALESCE(revoked_at, :revoke) WHERE token_id = :id`,
        { revoke: revoke ? utcNowIso() : null, id: tokenId },
      );
    });
  }

  buildRoleGrant(orgId: string, role: string, userId?: string): Record<string, unknown> {
    let access = "write_direct";
    let ceiling = "high";
    let canAttest: string[] = ["*"];
    if (role === "viewer") {
      access = "read";
      ceiling = "none";
      canAttest = [];
    } else if (role === "researcher") {
      access = "write_direct";
      ceiling = "medium";
      canAttest = [];
    }
    const domainGrants: Record<string, string> = {};
    for (const d of this.forOrg(orgId).host.activeDomains()) {
      domainGrants[String(d.domain_id)] = access;
    }
    const lineageRoot = userId ? `lin_user_${userId}` : `lin_role_${role}`;
    return {
      grant_version: 2,
      token_id: "tok_00000000000000000000000001",
      organization_id: orgId,
      organization_access: access,
      project_scope: { mode: "all_in_org" },
      domain_grants: domainGrants,
      direct_risk_ceiling: ceiling,
      expires_at: "2099-01-01T00:00:00Z",
      ...(userId ? { principal_id: userId } : {}),
      lineage_root: lineageRoot,
      actor_kind: "human",
      ...(canAttest.length > 0 ? { can_attest_facts: canAttest } : {}),
    };
  }

  /**
   * Dynamically resolve a workspace user's effective ACVG CapabilityEnvelope,
   * respecting flat project visibility (`open` | `restricted`) and actor-symmetric
   * `core_project_principals` stewardship/participation (ADR-009).
   */
  async resolveUserGrant(
    user: AuthenticatedUser,
    projectId?: string | null,
  ): Promise<Record<string, unknown>> {
    return (await this.userGrantResolver(user))(projectId);
  }

  // Request-local snapshot, never cached between requests or permission changes.
  async userGrantResolver(user: AuthenticatedUser) {
    if (user.role === "admin") {
      return (_projectId?: string | null) => this.buildRoleGrant(user.org_id, "admin", user.user_id);
    }

    const [projects, memberships] = await Promise.all([
      this.db.queryAll<{ id: string; visibility: string | null }>(
        "SELECT id, visibility FROM core_projects WHERE org_id = :org_id",
        { org_id: user.org_id },
      ),
      this.db.queryAll<{
        project_id: string;
        stewardship: string;
        lineage_root: string;
        can_attest_facts_json: string;
        domain_overrides_json: string;
        direct_risk_ceiling: string;
      }>(
        `SELECT project_id, stewardship, lineage_root, can_attest_facts_json, domain_overrides_json, direct_risk_ceiling
         FROM core_project_principals
         WHERE org_id = :org_id AND (principal_id = :uid OR principal_id = :email)`,
        { org_id: user.org_id, uid: user.user_id, email: user.email },
      ),
    ]);

    const membershipByProj = new Map(memberships.map((m) => [m.project_id, m]));
    const hasRestricted = projects.some((p) => (p.visibility || "open") === "restricted");
    const visibleProjectIds = projects
      .filter((p) => (p.visibility || "open") !== "restricted" || membershipByProj.has(p.id))
      .map((p) => p.id);

    const projectScope:
      | { mode: "none" | "all_in_org" }
      | { mode: "selected"; project_ids: string[] } = !hasRestricted
      ? { mode: "all_in_org" }
      : visibleProjectIds.length > 0
        ? { mode: "selected", project_ids: visibleProjectIds }
        : { mode: "none" };

    return (projectId?: string | null): Record<string, unknown> => {
      const activeEntry = projectId ? membershipByProj.get(projectId) : undefined;
      let baseAccess = user.role === "viewer" ? "read" : "write_verified";
      let orgAccess = user.role === "viewer" ? "read" : "write_direct";
      let ceiling = user.role === "viewer" ? "none" : "medium";
      let canAttest: string[] = [];
      let domainOverrides: Record<string, string> = {};

      if (activeEntry) {
        try {
          canAttest = JSON.parse(activeEntry.can_attest_facts_json || "[]") as string[];
        } catch {
          canAttest = [];
        }
        try {
          domainOverrides = JSON.parse(activeEntry.domain_overrides_json || "{}") as Record<
            string,
            string
          >;
        } catch {
          domainOverrides = {};
        }
        if (activeEntry.stewardship === "steward") {
          baseAccess = "write_direct";
          orgAccess = "write_direct";
          ceiling = activeEntry.direct_risk_ceiling || "high";
          if (canAttest.length === 0) canAttest = ["*"];
        } else {
          baseAccess = user.role === "viewer" ? "read" : "write_verified";
          ceiling = activeEntry.direct_risk_ceiling || (user.role === "viewer" ? "none" : "medium");
        }
      } else if (projectId && user.role !== "viewer") {
        // Open project non-member default: safe non-destructive proposals on protocols + verified records
        domainOverrides = { protocols: "write_review" };
      }

      const domainGrants: Record<string, string> = {};
      for (const d of this.forOrg(user.org_id).host.activeDomains()) {
        const domId = String(d.domain_id);
        domainGrants[domId] = domainOverrides[domId] ?? baseAccess;
      }

      return {
        grant_version: 2,
        token_id: "tok_00000000000000000000000001",
        organization_id: user.org_id,
        organization_access: orgAccess,
        project_scope: projectScope,
        domain_grants: domainGrants,
        direct_risk_ceiling: ceiling,
        expires_at: "2099-01-01T00:00:00Z",
        principal_id: user.user_id,
        lineage_root: activeEntry?.lineage_root || `lin_user_${user.user_id}`,
        actor_kind: "human",
        ...(canAttest.length > 0 ? { can_attest_facts: canAttest } : {}),
      };
    };
  }

  async isProjectVisibleToGrant(
    orgId: string,
    projectId: string | null,
    grant: Record<string, unknown>,
  ): Promise<boolean> {
    if (!projectId) return true;
    const scope = grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
    if (!scope || scope.mode === "none") return false;
    if (scope.mode === "selected") {
      return (scope.project_ids ?? []).includes(projectId);
    }
    const proj = await this.db.queryOne<{ org_id: string }>(
      "SELECT org_id FROM core_projects WHERE id = :id",
      { id: projectId },
    );
    return Boolean(proj && proj.org_id === orgId);
  }

  async resolveSessionUser(rawCookie: string | null | undefined): Promise<AuthenticatedUser | null> {
    return this.auth.resolveSession(rawCookie);
  }

  async resolveProjectCeiling(projectId: string | null): Promise<string> {
    if (!projectId) return "medium";
    const proj = await this.coreRead.getProject(projectId);
    return proj ? String(proj.direct_risk_ceiling) : "medium";
  }
}
