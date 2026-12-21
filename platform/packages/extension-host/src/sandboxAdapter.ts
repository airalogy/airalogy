/**
 * Declarative Capability, Grant, and Tenant Sandbox Proxies for HostAdapter.
 * Enforces Manifest Capability + Caller Token Grant + Tenant Scope on every plugin -> Host call.
 */

import {
  OperationError,
  type ArtifactHostAPI,
  type ArtifactListParams,
  type ArtifactPutParams,
  type AuditEventEmitParams,
  type AuditEventHostAPI,
  type CoreReadHostAPI,
  type ExtensionEntry,
  type ExtensionRegistryAPI,
  type HostAdapter,
  type IsolatedPluginStorageAPI,
  type LoopbackMcpIssueParams,
  type LoopbackMcpIssuerAPI,
  type LoopbackMcpTokenHandle,
  type PluginBridgeAPI,
  type PluginStorageTx,
  type ProjectSecretsReadAPI,
} from "@airalogy/plugin-sdk";
import type {
  PythonWorkerExecuteParams,
  PythonWorkerExecutor,
  TsSandboxExecutor,
  TypeRegistry,
} from "@airalogy/protocol-kernel";

class ScopeGuard {
  constructor(
    public readonly pluginId: string,
    public readonly allowedCapabilities: ReadonlySet<string>,
    public readonly hasStorageSchema: boolean,
    public readonly orgId: string,
    public readonly projectId: string | null,
    public readonly grant: Record<string, unknown> | null,
    public readonly readableDomains: ReadonlySet<string>,
    public readonly historical=false,
  ) {}

  requireCapability(...accepted: string[]): void {
    if (accepted.some((cap) => this.allowedCapabilities.has(cap))) return;
    throw new OperationError(
      "capability_denied",
      `Plugin '${this.pluginId}' did not declare required host_adapter capability ${accepted.map((c) => `'${c}'`).join(" or ")}.`,
      { statusCode: 403, details: { plugin_id: this.pluginId, required_capabilities: accepted } },
    );
  }

  requireStorageConfigured(): void {
    if (!this.hasStorageSchema) {
      throw new OperationError(
        "capability_denied",
        `Plugin '${this.pluginId}' does not declare an isolated storage schema in its manifest.`,
        { statusCode: 403, details: { plugin_id: this.pluginId } },
      );
    }
  }

  verifyOrg(targetOrgId?: string | null): string {
    if (targetOrgId === null || targetOrgId === undefined) return this.orgId;
    if (targetOrgId !== this.orgId) {
      throw new OperationError(
        "insufficient_scope",
        `Cross-organization access to '${targetOrgId}' denied inside organization '${this.orgId}'.`,
        { statusCode: 403 },
      );
    }
    return this.orgId;
  }

  verifyProject(targetProjectId?: string | null): void {
    if (targetProjectId === null || targetProjectId === undefined) return;
    if (this.projectId !== null && targetProjectId !== this.projectId) {
      throw new OperationError(
        "insufficient_scope",
        `Cross-project access to '${targetProjectId}' denied inside project '${this.projectId}' context.`,
        { statusCode: 403 },
      );
    }
    if (this.grant) {
      const scope = (this.grant.project_scope as { mode?: string; project_ids?: string[] }) ?? {};
      if (scope.mode === "none") {
        throw new OperationError("insufficient_scope", "Caller token has no project-level scope.", {
          statusCode: 403,
        });
      }
      if (scope.mode === "selected" && !(scope.project_ids ?? []).includes(targetProjectId)) {
        throw new OperationError(
          "insufficient_scope",
          `Caller token is not authorized for project '${targetProjectId}'.`,
          { statusCode: 403 },
        );
      }
    }
  }

  verifyProtocol(protocolId?: string | null): void {
    if (!protocolId || !this.grant) return;
    const cons = this.grant.resource_constraints as { protocol_ids?: string[] } | undefined;
    if (cons?.protocol_ids && cons.protocol_ids.length > 0 && !cons.protocol_ids.includes(protocolId)) {
      throw new OperationError(
        "insufficient_scope",
        `Caller capability is not authorized for protocol '${protocolId}'.`,
        { statusCode: 403, details: { protocol_id: protocolId, allowed_protocols: cons.protocol_ids } },
      );
    }
  }

  requireDomainRead(domain: string, label: string): void {
    if (!this.readableDomains.has(domain)) {
      throw new OperationError("insufficient_scope", `${label} read access required.`, {
        statusCode: 403,
        details: { required_domain: domain },
      });
    }
  }
}

export class GuardedArtifactAdapter implements ArtifactHostAPI {
  constructor(
    private readonly raw: ArtifactHostAPI,
    private readonly guard: ScopeGuard,
  ) {}

  async putBytes(data: Uint8Array, params: ArtifactPutParams): Promise<Record<string, unknown>> {
    this.guard.requireCapability("artifacts:write");
    const verifiedOrg = this.guard.verifyOrg(params.orgId);
    this.guard.verifyProject(params.projectId);
    return this.raw.putBytes(data, { ...params, orgId: verifiedOrg });
  }

  async getMeta(artifactId: string): Promise<Record<string, unknown> | null> {
    this.guard.requireCapability("artifacts:read");
    const meta = await this.raw.getMeta(artifactId);
    if (!meta || meta.org_id !== this.guard.orgId) return null;
    if (meta.project_id !== null && meta.project_id !== undefined) {
      this.guard.verifyProject(String(meta.project_id));
    }
    return meta;
  }

  async readBytes(artifactId: string): Promise<Uint8Array> {
    this.guard.requireCapability("artifacts:read");
    const meta = await this.raw.getMeta(artifactId);
    if (!meta || meta.org_id !== this.guard.orgId) {
      throw new OperationError(
        "artifact_not_found",
        `Artifact '${artifactId}' not found in current organization.`,
        { statusCode: 404 },
      );
    }
    if (meta.project_id !== null && meta.project_id !== undefined) {
      this.guard.verifyProject(String(meta.project_id));
    }
    return this.raw.readBytes(artifactId);
  }

  async list(params: ArtifactListParams): Promise<Array<Record<string, unknown>>> {
    this.guard.requireCapability("artifacts:read");
    const verifiedOrg = this.guard.verifyOrg(params.orgId);
    if (params.projectId !== null && params.projectId !== undefined && params.projectId !== "") {
      this.guard.verifyProject(params.projectId);
    } else if (this.guard.projectId !== null) {
      throw new OperationError(
        "insufficient_scope",
        "Listing organization-wide artifacts is denied inside a project-scoped context.",
        { statusCode: 403 },
      );
    } else if (this.guard.grant) {
      const scope = (this.guard.grant.project_scope as { mode?: string } | undefined) ?? {};
      if (scope.mode === "none" || scope.mode === "selected") {
        throw new OperationError(
          "insufficient_scope",
          "Project-scoped caller must supply a projectId when listing artifacts.",
          { statusCode: 403 },
        );
      }
    }
    return this.raw.list({ ...params, orgId: verifiedOrg });
  }
}

class GuardedEventAdapter implements AuditEventHostAPI {
  constructor(
    private readonly raw: AuditEventHostAPI,
    private readonly guard: ScopeGuard,
  ) {}

  async emit(params: AuditEventEmitParams): Promise<Record<string, unknown>> {
    this.guard.requireCapability("events:publish");
    const verifiedOrg = this.guard.verifyOrg(params.orgId);
    this.guard.verifyProject(params.projectId);
    return this.raw.emit({ ...params, orgId: verifiedOrg });
  }
}

class GuardedPluginStorage implements IsolatedPluginStorageAPI {
  constructor(
    private readonly raw: IsolatedPluginStorageAPI,
    private readonly guard: ScopeGuard,
  ) {}

  async putDocument(
    collection: string,
    docId: string,
    document: Record<string, unknown>,
    scope?: { orgId?: string | null; projectId?: string | null; expectedRevision?: number },
  ): Promise<Record<string, unknown>> {
    this.guard.requireStorageConfigured();
    this.guard.requireCapability("storage:plugin:write");
    const verifiedOrg = this.guard.verifyOrg(scope?.orgId);
    this.guard.verifyProject(scope?.projectId);
    return this.raw.putDocument(collection, docId, document, {
      expectedRevision: scope?.expectedRevision,
      orgId: verifiedOrg,
      projectId: scope?.projectId ?? null,
    });
  }

  async compareAndSet(
    collection: string,
    docId: string,
    document: Record<string, unknown>,
    options: { expectedRevision: number; orgId: string; projectId: string | null },
  ): Promise<void> {
    this.guard.requireStorageConfigured();
    this.guard.requireCapability("storage:plugin:write");
    const verifiedOrg = this.guard.verifyOrg(options.orgId);
    this.guard.verifyProject(options.projectId);
    return this.raw.compareAndSet(collection, docId, document, {
      ...options,
      orgId: verifiedOrg,
    });
  }

  async getDocument(collection: string, docId: string): Promise<Record<string, unknown> | null> {
    this.guard.requireStorageConfigured();
    this.guard.requireCapability("storage:plugin:read");
    return this.raw.getDocument(collection, docId);
  }

  async listDocuments(
    collection: string,
    options?: { projectId?: string | null; limit?: number },
  ): Promise<Array<Record<string, unknown>>> {
    this.guard.requireStorageConfigured();
    this.guard.requireCapability("storage:plugin:read");
    this.guard.verifyProject(options?.projectId);
    return this.raw.listDocuments(collection, options);
  }

  async queryRows(
    sql: string,
    params?: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>> {
    this.guard.requireStorageConfigured();
    this.guard.requireCapability("storage:plugin:read");
    if(this.guard.historical && !/^\s*(SELECT|WITH)\s/i.test(sql))
      throw new OperationError("history_read_only","Historical storage requires a read query.",{statusCode:403});
    return this.raw.queryRows(sql, params);
  }

  async executeSql(sql: string, params?: Record<string, unknown>): Promise<number> {
    this.guard.requireStorageConfigured();
    this.guard.requireCapability("storage:plugin:write");
    return this.raw.executeSql(sql, params);
  }

  async transaction<T>(fn: (tx: PluginStorageTx) => Promise<T>): Promise<T> {
    this.guard.requireStorageConfigured();
    if (this.guard.historical) {
      this.guard.requireCapability("storage:plugin:read");
      return fn({ queryRows: this.queryRows.bind(this), executeSql: this.executeSql.bind(this) });
    }
    this.guard.requireCapability("storage:plugin:write");
    return this.raw.transaction(async (rawTx) => {
      const guardedTx: PluginStorageTx = {
        queryRows: async (sql, params) => {
          this.guard.requireCapability("storage:plugin:read");
          return rawTx.queryRows(sql, params);
        },
        executeSql: async (sql, params) => {
          this.guard.requireCapability("storage:plugin:write");
          return rawTx.executeSql(sql, params);
        },
      };
      return fn(guardedTx);
    });
  }
}

class GuardedCoreReadAdapter implements CoreReadHostAPI {
  constructor(
    private readonly raw: CoreReadHostAPI,
    private readonly guard: ScopeGuard,
  ) {}

  private async ensureProjectInOrg(projectId: string): Promise<Record<string, unknown> | null> {
    const proj = await this.raw.getProject(projectId);
    if (!proj || proj.org_id !== this.guard.orgId) return null;
    return proj;
  }

  async getRole(orgId: string, actorId: string): Promise<string | null> {
    this.guard.requireCapability("org:read");
    return this.raw.getRole(this.guard.verifyOrg(orgId), actorId);
  }

  async getProject(projectId: string): Promise<Record<string, unknown> | null> {
    this.guard.requireCapability("org:read", "projects:read");
    this.guard.verifyProject(projectId);
    return this.ensureProjectInOrg(projectId);
  }

  async getProtocol(
    projectId: string,
    protocolId: string,
    version: string,
  ): Promise<Record<string, unknown> | null> {
    this.guard.requireCapability("protocols:read");
    this.guard.verifyProject(projectId);
    this.guard.verifyProtocol(protocolId);
    this.guard.requireDomainRead("protocols", "Protocol");
    if (!(await this.ensureProjectInOrg(projectId))) return null;
    return this.raw.getProtocol(projectId, protocolId, version);
  }

  async getRecord(
    projectId: string,
    recordId: string,
    revision?: number | null,
  ): Promise<Record<string, unknown> | null> {
    this.guard.requireCapability("records:read");
    this.guard.verifyProject(projectId);
    this.guard.requireDomainRead("records", "Record");
    if (!(await this.ensureProjectInOrg(projectId))) return null;
    return this.raw.getRecord(projectId, recordId, revision);
  }

  async getSnapshot(projectId: string, snapshotId: string): Promise<Record<string, unknown> | null> {
    this.guard.requireCapability("snapshots:read", "records:read");
    this.guard.verifyProject(projectId);
    this.guard.requireDomainRead("records", "Snapshot and record");
    if (!(await this.ensureProjectInOrg(projectId))) return null;
    return this.raw.getSnapshot(projectId, snapshotId);
  }
}

class GuardedWorkerAdapter implements PythonWorkerExecutor {
  constructor(
    private readonly raw: PythonWorkerExecutor,
    private readonly guard: ScopeGuard,
  ) {}

  execute(params: PythonWorkerExecuteParams): Promise<Record<string, unknown>> | Record<string, unknown> {
    this.guard.requireCapability("runtime:python-worker");
    return this.raw.execute(params);
  }
}

class GuardedExtensionRegistry implements ExtensionRegistryAPI {
  private readonly allowedOwners: Set<string>;

  get allowHostDefaults(): boolean {
    return this.raw?.allowHostDefaults !== false;
  }

  constructor(
    private readonly raw: ExtensionRegistryAPI | null,
    private readonly pluginId: string,
    pluginManifest: Record<string, unknown>,
  ) {
    const deps =
      ((pluginManifest.dependencies as Record<string, unknown> | undefined)?.plugins as Array<
        Record<string, unknown>
      >) ?? [];
    this.allowedOwners = new Set([pluginId, "airalogy.core", ...deps.map((d) => String(d.id))]);
  }

  list(pointId: string): ExtensionEntry[] {
    const owner = pointId.split("/", 1)[0]!;
    if (!this.allowedOwners.has(owner)) {
      throw new OperationError(
        "capability_denied",
        `Plugin '${this.pluginId}' cannot inspect extension point '${pointId}' without declaring dependency on '${owner}'.`,
        { statusCode: 403 },
      );
    }
    return this.raw ? this.raw.list(pointId) : [];
  }
}

class GuardedPluginBridge implements PluginBridgeAPI {
  constructor(
    private readonly guard: ScopeGuard,
    private readonly invoker:
      | ((operationId: string, args: Record<string, unknown>, isMutation: boolean) => Promise<Record<string, unknown>>)
      | null,
  ) {}

  async query(operationId: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.guard.requireCapability("plugins:invoke");
    if (!this.invoker) {
      throw new OperationError("plugin_bridge_unavailable", "Inter-plugin bridge is unavailable.", {
        statusCode: 500,
      });
    }
    return this.invoker(operationId, args, false);
  }

  async execute(operationId: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.guard.requireCapability("plugins:invoke");
    if (!this.invoker) {
      throw new OperationError("plugin_bridge_unavailable", "Inter-plugin bridge is unavailable.", {
        statusCode: 500,
      });
    }
    return this.invoker(operationId, args, true);
  }
}

class GuardedProjectSecretsAdapter implements ProjectSecretsReadAPI {
  constructor(
    private readonly raw: ProjectSecretsReadAPI,
    private readonly guard: ScopeGuard,
  ) {}

  async resolve(orgId: string, projectId?: string | null): Promise<Record<string, string>> {
    this.guard.requireCapability("secrets:project:read");
    const verifiedOrg = this.guard.verifyOrg(orgId);
    if (projectId !== null && projectId !== undefined) {
      this.guard.verifyProject(projectId);
    }
    return this.raw.resolve(verifiedOrg, projectId);
  }
}

class GuardedLoopbackMcpAdapter implements LoopbackMcpIssuerAPI {
  constructor(
    private readonly raw: LoopbackMcpIssuerAPI,
    private readonly guard: ScopeGuard,
    private readonly trustTier: string,
  ) {}

  async issue(params: LoopbackMcpIssueParams): Promise<LoopbackMcpTokenHandle> {
    if (this.trustTier === "third_party_worker") {
      throw new OperationError(
        "capability_denied",
        `Third-party plugin '${this.guard.pluginId}' is forbidden from issuing loopback ephemeral tokens.`,
        { statusCode: 403 },
      );
    }
    this.guard.requireCapability("tokens:ephemeral:issue");
    const verifiedOrg = this.guard.verifyOrg(params.orgId);
    this.guard.verifyProject(params.projectId);
    return this.raw.issue({
      ...params,
      orgId: verifiedOrg,
    });
  }
}

export class GuardedHostAdapter implements HostAdapter {
  public readonly artifacts: ArtifactHostAPI;
  public readonly events: AuditEventHostAPI;
  public readonly storage: IsolatedPluginStorageAPI;
  public readonly coreRead: CoreReadHostAPI;
  public readonly worker: PythonWorkerExecutor;
  public readonly tsSandbox: TsSandboxExecutor | null;
  public readonly typeRegistry: TypeRegistry;
  public readonly extensions: ExtensionRegistryAPI;
  public readonly plugins: PluginBridgeAPI;
  public readonly projectSecrets: ProjectSecretsReadAPI | null;
  public readonly loopbackMcp: LoopbackMcpIssuerAPI | null;

  constructor(
    raw: HostAdapter,
    options: {
      historical?:boolean;
      pluginId: string;
      pluginManifest: Record<string, unknown>;
      orgId: string;
      projectId: string | null;
      grant: Record<string, unknown> | null;
      readableDomains: ReadonlySet<string>;
      extensionsView?: ExtensionRegistryAPI | null;
      pluginInvoker?:
        | ((opId: string, args: Record<string, unknown>, isMutation: boolean) => Promise<Record<string, unknown>>)
        | null;
    },
  ) {
    const perms = (options.pluginManifest.permissions as Record<string, unknown> | undefined) ?? {};
    const declaredCaps = new Set(((perms.host_adapter as string[] | undefined) ?? []).map(String));
    if(options.historical) {
      // A query that accidentally calls a write adapter must still fail closed.
      // These read capabilities are backed by the historical host adapter.
      const allowed = new Set([
        "storage:plugin:read", "projects:read", "org:read", "plugins:invoke", "artifacts:read",
        "protocols:read", "snapshots:read", "records:read",
      ]);
      for (const cap of declaredCaps) if (!allowed.has(cap)) declaredCaps.delete(cap);
    }
    const hasStorage = Boolean(
      (options.pluginManifest.storage as Record<string, unknown> | undefined)?.postgres_schema,
    );
    const guard = new ScopeGuard(
      options.pluginId,
      declaredCaps,
      hasStorage,
      options.orgId,
      options.projectId,
      options.grant,
      options.readableDomains,
      options.historical,
    );
    this.artifacts = new GuardedArtifactAdapter(raw.artifacts, guard);
    this.events = new GuardedEventAdapter(raw.events, guard);
    this.storage = new GuardedPluginStorage(raw.storage, guard);
    this.coreRead = new GuardedCoreReadAdapter(raw.coreRead, guard);
    this.worker = new GuardedWorkerAdapter(raw.worker, guard);
    this.tsSandbox = options.historical ? null : raw.tsSandbox ?? null;
    this.typeRegistry = raw.typeRegistry;
    this.extensions = new GuardedExtensionRegistry(
      options.extensionsView ?? raw.extensions ?? null,
      options.pluginId,
      options.pluginManifest,
    );
    this.plugins = new GuardedPluginBridge(guard, options.pluginInvoker ?? null);
    const trustTier = String(options.pluginManifest.trust_tier ?? "third_party_worker");
    this.projectSecrets = !options.historical && raw.projectSecrets
      ? new GuardedProjectSecretsAdapter(raw.projectSecrets, guard)
      : null;
    this.loopbackMcp =
      !options.historical && raw.loopbackMcp && trustTier !== "third_party_worker"
        ? new GuardedLoopbackMcpAdapter(raw.loopbackMcp, guard, trustTier)
        : null;
  }
}

export function buildGuardedJobArtifacts(
  rawArtifacts: ArtifactHostAPI,
  options: {
    pluginId: string;
    pluginManifest?: Record<string, unknown> | null;
    orgId: string;
    projectId: string;
  },
): ArtifactHostAPI {
  const perms = (options.pluginManifest?.permissions as Record<string, unknown> | undefined) ?? {};
  const declaredCaps = options.pluginManifest
    ? new Set(((perms.host_adapter as string[] | undefined) ?? []).map(String))
    : new Set(["artifacts:read", "artifacts:write"]);
  const guard = new ScopeGuard(
    options.pluginId,
    declaredCaps,
    false,
    options.orgId,
    options.projectId,
    null,
    new Set(["records"]),
  );
  return new GuardedArtifactAdapter(rawArtifacts, guard);
}
