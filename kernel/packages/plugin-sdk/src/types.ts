/**
 * Core errors, ULID generator, HostAdapter interfaces, and PluginDefinition types
 * for the unified Airalogy TypeScript Plugin SDK (ADR-008).
 */

import type {
  BlockValidatorFn,
  CoreTypeDescriptor,
  PythonWorkerExecutor,
  TsSandboxExecutor,
  TypeRegistry,
} from "@airalogy/protocol-kernel";
import type {
  PrepareVerificationReport,
  ResourceConstraints,
} from "@airalogy/spec";

const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";
let lastUlidTime = 0;
let lastUlidRand: number[] = [];

export function newUlidId(prefix?: string): string {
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
  const ulid = chars.join("");
  return prefix ? `${prefix}_${ulid}` : ulid;
}

export function utcNowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

export class OperationError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    options?: { statusCode?: number; details?: Record<string, unknown> },
  ) {
    super(message);
    this.name = "OperationError";
    this.code = code;
    this.statusCode = options?.statusCode ?? 400;
    this.details = options?.details ?? {};
  }

  toDict(): Record<string, unknown> {
    return {
      error: {
        code: this.code,
        message: this.message,
        details: this.details,
      },
    };
  }
}

export interface ArtifactPutParams {
  filename: string;
  mediaType: string;
  orgId: string;
  projectId: string | null;
  uploadedBy: string;
  artifactId?: string;
}

export interface ArtifactListParams {
  orgId: string;
  projectId?: string | null;
  mediaTypePrefix?: string | null;
  limit?: number;
  offset?: number;
}

export interface ArtifactHostAPI {
  putBytes(data: Uint8Array, params: ArtifactPutParams): Promise<Record<string, unknown>>;
  getMeta(artifactId: string): Promise<Record<string, unknown> | null>;
  readBytes(artifactId: string): Promise<Uint8Array>;
  list(params: ArtifactListParams): Promise<Array<Record<string, unknown>>>;
}

export interface AuditEventEmitParams {
  eventType: string;
  actorId: string;
  resourceDomain: string;
  payload: Record<string, unknown>;
  orgId?: string | null;
  projectId?: string | null;
  operationId?: string | null;
}

export interface AuditEventHostAPI {
  emit(params: AuditEventEmitParams): Promise<Record<string, unknown>>;
}

export interface PluginStorageTx {
  queryRows(sql: string, params?: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
  executeSql(sql: string, params?: Record<string, unknown>): Promise<number>;
}

export interface IsolatedPluginStorageAPI {
  putDocument(
    collection: string,
    docId: string,
    document: Record<string, unknown>,
    scope?: { orgId?: string | null; projectId?: string | null; expectedRevision?: number },
  ): Promise<Record<string, unknown>>;
  compareAndSet(
    collection: string,
    docId: string,
    document: Record<string, unknown>,
    options: { expectedRevision: number; orgId: string; projectId: string | null },
  ): Promise<void>;
  getDocument(collection: string, docId: string): Promise<Record<string, unknown> | null>;
  listDocuments(
    collection: string,
    options?: { projectId?: string | null; limit?: number },
  ): Promise<Array<Record<string, unknown>>>;
  queryRows(sql: string, params?: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
  executeSql(sql: string, params?: Record<string, unknown>): Promise<number>;
  transaction<T>(fn: (tx: PluginStorageTx) => Promise<T>): Promise<T>;
}

export interface CoreReadHostAPI {
  getRole(orgId: string, actorId: string): Promise<string | null>;
  getProject(projectId: string): Promise<Record<string, unknown> | null>;
  getProtocol(
    projectId: string,
    protocolId: string,
    version: string,
  ): Promise<Record<string, unknown> | null>;
  getRecord(
    projectId: string,
    recordId: string,
    revision?: number | null,
  ): Promise<Record<string, unknown> | null>;
  getSnapshot(projectId: string, snapshotId: string): Promise<Record<string, unknown> | null>;
}

export interface ExtensionEntry {
  point: string;
  id: string;
  plugin_id: string;
  data: Record<string, unknown>;
}

export interface ExtensionRegistryAPI {
  /** Only the deployment's original lab may inherit machine-local integrations. */
  readonly allowHostDefaults?: boolean;
  list(pointId: string): ExtensionEntry[];
}

export interface PluginBridgeAPI {
  query(operationId: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  execute(operationId: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface ProjectSecretsReadAPI {
  resolve(orgId: string, projectId?: string | null): Promise<Record<string, string>>;
}

export interface AgentSkillAimdSnippet {
  readonly title: string;
  readonly aimd?: string;
  readonly toml?: string;
}

export interface AgentSkillContribution {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly when_to_use?: string;
  readonly recommended_operations?: ReadonlyArray<string>;
  readonly aimd_snippets?: ReadonlyArray<AgentSkillAimdSnippet>;
  readonly guidance_markdown: string;
}

export interface ActiveAgentSkillEntry extends AgentSkillContribution {
  readonly plugin_id: string;
  readonly plugin_name: string;
  readonly plugin_version: string;
  readonly layer: string;
  readonly trust_tier: string;
  readonly untrusted_third_party_hint: boolean;
}

export interface LoopbackVisualCueHint {
  readonly kind: "highlight" | "navigate" | "suggest_values";
  readonly tone: "info" | "warning" | "error";
  readonly message: string;
  readonly target_ref?: string | null;
  readonly target_label?: string | null;
  readonly suggested_values?: Record<string, unknown> | null;
}

export interface LoopbackStageTarget {
  readonly follow?: { run_id: string; seq: number };
  readonly view_id: string;
  readonly project_id?: string | null;
  readonly protocol_id?: string | null;
  readonly protocol_version?: string | null;
  readonly record_id?: string | null;
  readonly mode?: string | null;
  readonly deep_link: string;
  readonly label: string;
  readonly cue?: LoopbackVisualCueHint | null;
}

export interface LoopbackApprovalPreviewRow {
  readonly resource: string;
  readonly action: "create" | "update" | "import" | "execute";
  readonly count: number;
  readonly examples: string;
}

export interface LoopbackApprovalPreview {
  readonly headline: string;
  readonly irreversible_note?: string | null;
  readonly bound_digest?: string | null;
  readonly rows: ReadonlyArray<LoopbackApprovalPreviewRow>;
}

export type LoopbackActionCardKind =
  | "handoff_voucher"
  | "batch_import"
  | "research_draft"
  | "extraction_proposal";

export interface LoopbackActionCardPayload {
  readonly kind: LoopbackActionCardKind;
  readonly title: string;
  readonly payload: Record<string, unknown>;
}

export interface LoopbackMcpActivityEvent {
  readonly source_kind?: "web" | "attachment";
  readonly seq: number;
  readonly timestamp: string;
  readonly tool_name: string;
  readonly operation_id: string;
  readonly status: "running" | "executed" | "pending_approval" | "error";
  readonly summary: string;
  readonly approval_operation_id?: string | null;
  readonly approval_preview?: LoopbackApprovalPreview | null;
  readonly stage_target?: LoopbackStageTarget | null;
  readonly draft_files?: Record<string, string> | null;
  readonly action_card?: LoopbackActionCardPayload | null;
}

export interface LoopbackSelectedSkill {
  readonly id: string;
  readonly plugin_id: string;
  readonly title: string;
  readonly summary: string;
  readonly guidance_markdown: string;
  readonly recommended_operations?: ReadonlyArray<string>;
}

export interface LoopbackMcpTokenHandle {
  readonly tokenId: string;
  readonly bearerToken: string;
  readonly mcpUrl: string;
  readonly hopDepth: number;
  readonly expiresAt: string;
  readonly contextMarkdown?: string;
  readonly selectedSkill?: LoopbackSelectedSkill | null;
  readonly autoRoutedSkills?: ReadonlyArray<LoopbackSelectedSkill>;
  readonly turnSkills?: ReadonlyArray<LoopbackSelectedSkill>;
  getActivities?(): ReadonlyArray<LoopbackMcpActivityEvent>;
  revoke(): Promise<void>;
}

/** Server-held scope for an optional tool on a single signed-in Co-Pilot turn. */
export interface AgentTurnTool {
  readonly operation: string;
  readonly model: string;
  readonly artifactIds: readonly string[];
}

export interface LoopbackMcpIssueParams {
  readonly followView?: boolean;
  readonly turnTool?: AgentTurnTool;
  readonly orgId: string;
  readonly projectId: string;
  readonly actorId: string;
  readonly permissionMode: AgentPermissionMode;
  readonly runId: string;
  readonly ttlMs: number;
  readonly protocolId?: string | null;
  readonly protocolVersion?: string | null;
  readonly recordId?: string | null;
  readonly skillId?: string | null;
  readonly promptQuery?: string | null;
  readonly callerHopDepth?: number;
  readonly allowedDomains?: ReadonlyArray<string>;
  /** Caller's effective capability grant; required for `full-access` so monotonic attenuation is enforced fail-closed. */
  readonly callerGrant?: Record<string, unknown> | null;
}

export interface LoopbackMcpIssuerAPI {
  issue(params: LoopbackMcpIssueParams): Promise<LoopbackMcpTokenHandle>;
}

export interface HostAdapter {
  readonly artifacts: ArtifactHostAPI;
  readonly events: AuditEventHostAPI;
  readonly storage: IsolatedPluginStorageAPI;
  readonly coreRead: CoreReadHostAPI;
  readonly worker: PythonWorkerExecutor;
  readonly tsSandbox?: TsSandboxExecutor | null;
  readonly typeRegistry: TypeRegistry;
  readonly extensions: ExtensionRegistryAPI;
  readonly plugins: PluginBridgeAPI;
  /** Capability-gated (`secrets:project:read`) decrypted project secrets for official runtime plugins only. */
  readonly projectSecrets?: ProjectSecretsReadAPI | null;
  /** Capability-gated (`tokens:ephemeral:issue`) short-lived loopback MCP token issuer for official agent runtimes only. */
  readonly loopbackMcp?: LoopbackMcpIssuerAPI | null;
}

export type CommitEffect = () => void | Promise<void | Record<string, unknown>>;

export interface OperationContext {
  readonly asOf?: import("@airalogy/spec").WorldTime;
  /** Present only on the delegated query, never read from an operation payload. */
  readonly agentTurn?: AgentTurnTool & { readonly actorId: string };
  /** Set by the host only for direct requests from an authenticated browser session. */
  readonly sessionUserId?: string;
  readonly actorId: string;
  readonly orgId: string;
  readonly projectId: string | null;
  readonly sourceChannel: string;
  readonly operationId: string;
  readonly requestKey: string | null;
  readonly dryRun: boolean;
  /** Start work that needs the committed rows (e.g. a loopback agent).
   * A returned result replaces the initial receipt for a waiting caller. */
  readonly afterCommit?: (effect: CommitEffect) => void;
  readonly host: HostAdapter;
  readonly readableDomains: ReadonlySet<string>;
  readonly callChain: ReadonlyArray<string>;
  readonly hopDepth?: number;
  readonly actorKind?: string;
  readonly principalId?: string;
  readonly lineageRoot?: string;
  readonly resourceConstraints?: ResourceConstraints | null;
  readonly grant?: Record<string, unknown>;
}

export interface PreviewResult {
  summary: string;
  bound_digest: string;
  diff?: Record<string, unknown>;
  details?: Record<string, unknown>;
  verification?: PrepareVerificationReport;
}

export interface PrepareResult {
  summary: string;
  bound_digest: string;
  prepared_payload: Record<string, unknown>;
  diff?: Record<string, unknown>;
  details?: Record<string, unknown>;
  verification?: PrepareVerificationReport;
}

export interface RemoteJobContext {
  readonly jobId: string;
  readonly orgId: string;
  readonly projectId: string;
  readonly protocolId: string;
  readonly protocolVersion: string;
  readonly recordId: string | null;
  readonly assignerId: string;
  readonly assignerNode: Record<string, unknown>;
  readonly inputs: Record<string, unknown>;
  readonly extraContext: Record<string, unknown>;
  readonly params: Record<string, unknown>;
  readonly secrets: Record<string, string>;
  readonly artifacts: ArtifactHostAPI;
  readonly extensions?: ExtensionRegistryAPI | null;
  readonly loopbackMcp?: LoopbackMcpIssuerAPI | null;
  readonly callerHopDepth?: number;
  readonly signal?: { readonly aborted: boolean };
  updateProgress(progressPct: number, statusMessage: string): Promise<void>;
}

export type OperationHandler = (
  ctx: OperationContext,
  args: Record<string, unknown>,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

export type PreviewHandler = (
  ctx: OperationContext,
  args: Record<string, unknown>,
) => Promise<PreviewResult> | PreviewResult;

export type PrepareHandler = (
  ctx: OperationContext,
  args: Record<string, unknown>,
) => Promise<PrepareResult> | PrepareResult;

export type CommitHandler = (
  ctx: OperationContext,
  args: Record<string, unknown>,
  preparedPayload: Record<string, unknown>,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

export type CleanupHandler = (
  operationId: string,
  preparedPayload: Record<string, unknown> | null,
) => Promise<void> | void;

export type RemoteJobHandler = (
  ctx: RemoteJobContext,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

export type RemoteJobFactory = (
  ext: ExtensionEntry,
) => [string, RemoteJobHandler] | ReadonlyArray<[string, RemoteJobHandler]> | null;

export type AgentPermissionMode = "read-only" | "workspace-write" | "full-access";
export type AgentReasoningEffort = "off" | "low" | "high" | "max";

export interface AgentInvocationInput {
  readonly driverId: string;
  readonly binaryPath: string;
  readonly workDir: string;
  readonly scratchDir: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly permissionMode: AgentPermissionMode;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly backendId?: string;
  readonly reasoningEffort?: AgentReasoningEffort;
  readonly sessionId?: string | null;
  readonly persistentHomeDir?: string | null;
  readonly wireApi?: "responses" | "chat";
  readonly mcpUrl?: string;
  readonly mcpToken?: string;
  readonly baseEnv: Record<string, string>;
}

export interface PreparedAgentCommand {
  readonly command: string;
  readonly args: string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly outputFilePath?: string;
}

export interface RawAgentProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
}

export interface ParsedAgentOutput {
  readonly ok: boolean;
  readonly outputMarkdown: string;
  readonly sessionId: string | null;
  readonly numTurns: number | null;
  readonly costUsd: number | null;
  readonly usage: Record<string, unknown> | null;
  readonly errorSummary: string | null;
}

export interface ParsedAgentProgress {
  readonly markdown: string;
  readonly thinking?: string | null;
  readonly activeTool?: string | null;
  readonly sessionId?: string | null;
  readonly usage?: Record<string, unknown> | null;
}

export interface AgentProviderAdapter {
  prepareCommand(input: AgentInvocationInput): PreparedAgentCommand;
  parseOutput(raw: RawAgentProcessResult, prepared: PreparedAgentCommand): ParsedAgentOutput;
  parseProgress?(rawStdout: string): ParsedAgentProgress | null;
}

export interface PluginSqlMigration {
  readonly id: string;
  readonly statements: ReadonlyArray<string>;
}

export interface PluginProxyTarget {
  /** Base upstream HTTP(S) URL for the sidecar web console (e.g. `http://127.0.0.1:13430`). */
  readonly upstreamUrl: string;
  /** Optional headers injected strictly server-side (e.g. sidecar auth cookie). Never forwarded back to the browser. */
  readonly upstreamHeaders?: Record<string, string>;
  /** Airalogy org roles permitted to access this sidecar UI (defaults to `["admin"]` fail-closed). */
  readonly allowedRoles?: ReadonlyArray<"admin" | "researcher" | "viewer">;
}

export type PluginProxyResolver = (ctx: {
  readonly allowHostDefaults?: boolean;
  readonly orgId: string;
  readonly actorId: string;
  readonly role: string;
  readonly pluginId: string;
  readonly secrets?: Record<string, string>;
}) => Promise<PluginProxyTarget | null> | PluginProxyTarget | null;

export interface PluginDefinition {
  /** Optional event-date columns for backfilled observations. All normal reads
   * use system versions regardless of this metadata. "derived" is for trusted
   * reducers which date imported evidence from other versioned entities. */
  readonly occurrence?: Readonly<Record<string, readonly string[] | "derived">>;
  readonly pluginId: string;
  /** Initial activation when no administrator has chosen a state. Defaults to true. */
  readonly enabledByDefault?: boolean;
  readonly manifest: Record<string, unknown>;
  readonly commandManifest?: Record<string, unknown> | null;
  readonly typeDescriptors?: Record<string, CoreTypeDescriptor>;
  readonly blockValidators?: Record<string, BlockValidatorFn>;
  readonly handlers?: Record<string, OperationHandler>;
  readonly previewHandlers?: Record<string, PreviewHandler>;
  readonly prepareHandlers?: Record<string, PrepareHandler>;
  readonly commitHandlers?: Record<string, CommitHandler>;
  readonly cleanupHandlers?: Record<string, CleanupHandler>;
  readonly jobHandlers?: Record<string, RemoteJobHandler>;
  /** Trusted renderers may expose project pages from validated, data-only extensions.
   * The engine, never the pack, supplies the executable entry point and domain. */
  readonly projectPageFactories?: Record<
    string,
    {
      entry: string;
      domain: string;
      pages(extensions: ExtensionEntry[]): Array<{
        slug: string;
        label: string;
        label_zh?: string;
        icon: string;
        order: number;
      }>;
    }
  >;
  readonly jobFactories?: Record<string, RemoteJobFactory>;
  readonly sqlMigrations?: ReadonlyArray<PluginSqlMigration>;
  /** Optional raw JS source map for Tier-2 QuickJS sandboxed type validators (`type_uri -> source`). */
  readonly sandboxValidatorSources?: Record<string, string>;
  /** Pure synchronous functions evaluated in QuickJS, never imported into the host. */
  readonly sandboxCodecSources?: Record<string, { encode: string; decode: string }>;
  /** Optional path to a Tier-3 Bun worker entry script for `third_party_worker` plugins. */
  readonly workerEntryPath?: string;
  /** Additional read-only code files relative to the worker entry. */
  readonly workerFiles?: string[];
  /** Optional opaque-origin CSP iframe pages keyed by route/menu id (`routeId -> { title, inlineScript }`). */
  readonly sandboxPages?: Record<string, { title: string; inlineScript: string }>;
  /** Optional authenticated same-origin reverse proxy for an official sidecar web UI (`/_plugin_proxy/<pluginId>/*`). */
  readonly sidecarProxy?: PluginProxyResolver;
}

export function definePlugin(def: Omit<PluginDefinition, "pluginId"> & { pluginId?: string }): PluginDefinition {
  const pluginId = def.pluginId ?? String(def.manifest.id);
  return {
    ...def,
    pluginId,
  };
}
