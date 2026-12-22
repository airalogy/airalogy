/**
 * Unified Command & Query Router (ADR-005 Two-Phase Prepare / Commit + ADR-007 Inter-Plugin Bridge).
 * Drives Web UI, CLI, and Streamable HTTP MCP through one policy, approval, and audit state machine.
 */

import {
  Ajv2020 as Ajv2020Class,
  type Options as AjvOptions,
  type ValidateFunction,
} from "ajv/dist/2020.js";
import addFormatsPlugin, { type FormatsPlugin } from "ajv-formats";
import {
  newUlidId,
  OperationError,
  utcNowIso,
  type CommitEffect,
  type HostAdapter,
  type OperationContext,
  type PrepareResult,
  type PreviewResult,
} from "@airalogy/plugin-sdk";
import {
  sha256Jcs,
  type FactAttestation,
  type PrepareVerificationReport,
  type ResourceConstraints,
} from "@airalogy/spec";
import {
  canPrincipalAttest,
  evaluateCommitGates,
  evaluateTokenAccess,
  evaluateVerificationSignals,
  resolveLineageRoot,
} from "./policy.js";
import type { ExtensionHost } from "./registry.js";
import { GuardedHostAdapter } from "./sandboxAdapter.js";

type Ajv2020Ctor = new (opts?: AjvOptions) => Ajv2020Class;
const Ajv2020: Ajv2020Ctor =
  (Ajv2020Class as unknown as { default?: Ajv2020Ctor }).default ?? Ajv2020Class;
const addFormats: FormatsPlugin =
  (addFormatsPlugin as unknown as { default?: FormatsPlugin }).default ??
  (addFormatsPlugin as unknown as FormatsPlugin);

export interface RequestScope {
  orgId: string;
  projectId: string | null;
  operationSpecId: string;
  requestKey: string;
  actorId: string;
  tokenId: string;
}

export interface OperationStore {
  transaction<T>(run: () => Promise<T>): Promise<T>;
  afterCommit(effect: () => void | Promise<void>): void;
  findRequest(scope: RequestScope): Promise<{ ticket: Record<string, unknown>; inputDigest: string } | null>;
  /** Reserve before any command writes. A rollback releases the key. */
  claimRequest(scope: RequestScope, inputDigest: string, operationId: string): Promise<boolean>;
  saveOperation(record: Record<string, unknown>): Promise<Record<string, unknown>>;
  getOperation(operationId: string, forUpdate?: boolean): Promise<Record<string, unknown> | null>;
  updateOperation(
    operationId: string,
    patch: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  listOperations(filters?: {
    status?: string | null;
    orgId?: string | null;
    projectId?: string | null;
  }): Promise<Array<Record<string, unknown>>>;
}

function redactInputPayload(
  payload: Record<string, unknown>,
  redactPaths?: string[],
): Record<string, unknown> {
  if (!redactPaths || redactPaths.length === 0) return payload;
  const cloned = structuredClone(payload);
  for (const dotted of redactPaths) {
    const parts = dotted.split(".").filter(Boolean);
    if (parts.length === 0) continue;
    let cur: unknown = cloned;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (cur && typeof cur === "object" && !Array.isArray(cur) && parts[i]! in cur) {
        cur = (cur as Record<string, unknown>)[parts[i]!];
      } else {
        cur = null;
        break;
      }
    }
    const leaf = parts[parts.length - 1]!;
    if (cur && typeof cur === "object" && !Array.isArray(cur)) {
      const rec = cur as Record<string, unknown>;
      if (leaf in rec && rec[leaf] !== null && rec[leaf] !== undefined && rec[leaf] !== "") {
        rec[leaf] = "••••••••";
      }
    }
  }
  return cloned;
}

export interface InvokeOptions {
  asOf?: OperationContext["asOf"];
  agentTurn?: OperationContext["agentTurn"];
  sessionUserId?: string;
  grant: Record<string, unknown>;
  actorId: string;
  orgId: string;
  projectId?: string | null;
  sourceChannel?: string;
  projectDirectCeiling?: string;
  approvedOperationId?: string | null;
  commitCount?: number;
  onVoucherCommit?: (tokenId: string) => Promise<void> | void;
}

export interface ApproveOperationOptions {
  approverId: string;
  note?: string | null;
  grant?: Record<string, unknown> | null;
  lineageRoot?: string | null;
  principalId?: string | null;
  actorKind?: string | null;
  attestation?: Partial<FactAttestation> | null;
  enforceCausalIndependence?: boolean;
}

export interface RefreshOperationPreviewOptions {
  actorId: string;
  orgId: string;
  grant: Record<string, unknown>;
  sourceChannel?: string;
  projectDirectCeiling?: string;
}

export interface HistoricalRead {
  time: NonNullable<OperationContext["asOf"]>;
  operation: string;
  actorId: string;
  sessionUserId?: string;
  orgId: string;
  projectId: string | null;
  grant: Record<string, unknown>;
}

export class CommandRouter {
  private readonly validatorCache = new WeakMap<object, ValidateFunction>();
  private readonly preparing = new Map<string, Promise<void>>();

  constructor(
    public readonly host: ExtensionHost,
    public readonly store: OperationStore,
    private readonly adapterFactory: (pluginId: string) => HostAdapter,
    private readonly historicalFactory?: (pluginId: string, read: HistoricalRead) => HostAdapter,
  ) {}

  private async replay(scope: RequestScope, inputDigest: string): Promise<Record<string, unknown> | null> {
    const prior = await this.store.findRequest(scope);
    if (!prior) return null;
    if (inputDigest !== prior.inputDigest) {
      throw new OperationError("idempotency_conflict", "This request key was used with different input.", {
        statusCode: 409,
      });
    }
    const { ticket } = prior;
    const response = {
      status: ticket.status, operation_id: ticket.operation_id,
      bound_digest: ticket.bound_digest, idempotent_replay: true,
    };
    if (ticket.status === "executed") return { ...response, result: this.checkedOutput(this.host.resolveOperationEntry(scope.operationSpecId).spec, ticket.result_payload) };
    if (ticket.status === "pending_approval" || ticket.status === "approved") {
      const saved = ticket.preview_details as Record<string, unknown>;
      const details = Object.fromEntries(Object.entries(saved).filter(([key]) => !key.startsWith("_")));
      return {
        ...response, requires_approval: ticket.status === "pending_approval",
        preview: { summary: ticket.preview_summary, diff: ticket.preview_diff, details },
        governance: saved._governance, expires_at: ticket.expires_at, inbox_route: "/approvals",
      };
    }
    throw new OperationError("invalid_state", "This request has already been closed.", { statusCode: 409 });
  }

  // Avoid duplicate workers within a router. Across processes, the database
  // claim is authoritative. Always replay the persisted, redacted result.
  private async runCommand(
    scope: RequestScope,
    inputDigest: string,
    run: () => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    const key = sha256Jcs(scope);
    const prior = this.preparing.get(key);
    let release!: () => void;
    const done = new Promise<void>((resolve) => { release = resolve; });
    this.preparing.set(key, done);
    try {
      await prior;
      return (await this.replay(scope, inputDigest)) ?? await run();
    } finally {
      if (this.preparing.get(key) === done) this.preparing.delete(key);
      release();
    }
  }

  private async commit(
    resolved: ReturnType<ExtensionHost["resolveOperationEntry"]>, ctx: OperationContext,
    args: Record<string, unknown>, prepared: unknown, digest: unknown,
  ) {
    const op = resolved.spec;
    if (resolved.isTwoPhase) {
      if (!resolved.commitHandler || !prepared || typeof prepared !== "object" || Array.isArray(prepared) ||
          typeof digest !== "string" || !digest) {
        throw new OperationError("preview_digest_mismatch", "Missing prepared bundle. Preview again.", { statusCode: 409 });
      }
      return this.checkedOutput(op, await resolved.commitHandler(ctx, args, {
        ...prepared, _expected_bound_digest: digest,
      }));
    }
    const handler = resolved.handler!;
    // Long-running work that calls back into the server must start after
    // both the command receipt and any loopback token are visible.
    const effects: CommitEffect[] = [];
    const result = this.checkedOutput(op, await handler({ ...ctx, afterCommit: (effect) => effects.push(effect) }, args));
    for (const effect of effects) {
      this.store.afterCommit(async () => {
        const completion = await effect();
        if (!completion) return;
        Object.assign(result, this.checkedOutput(op, { ...result, ...completion }));
        if (ctx.callChain.length === 1) {
          await this.store.updateOperation(ctx.operationId, { result_payload: result });
        }
      });
    }
    return result;
  }

  private validator(schema: Record<string, unknown>) {
    let validate = this.validatorCache.get(schema);
    if (!validate) {
      const ajv = new Ajv2020({ allErrors: true, strict: false });
      addFormats(ajv);
      validate = ajv.compile(schema);
      this.validatorCache.set(schema, validate);
    }
    return validate;
  }

  // Check the result inside the write transaction, before recording success.
  // Preview envelopes are a different contract. Never echo private output values.
  private checkedOutput(op: Record<string, unknown>, result: unknown): Record<string, unknown> {
    const schema = op.output_schema as Record<string, unknown>;
    if (!result || typeof result !== "object" || Array.isArray(result) || !this.validator(schema)(result)) {
      throw new OperationError("invalid_operation_output", "Invalid result for " + String(op.id), { statusCode: 500 });
    }
    return result as Record<string, unknown>;
  }

  private validateInput(op: Record<string, unknown>, args: Record<string, unknown>): void {
    const validate = this.validator(op.input_schema as Record<string, unknown>);
    if (!validate(args) && validate.errors && validate.errors.length > 0) {
      const errors = [...validate.errors].sort((a, b) =>
        `${a.instancePath}:${a.message}`.localeCompare(`${b.instancePath}:${b.message}`),
      );
      throw new OperationError(
        "schema_validation_failed",
        `Invalid input for ${String(op.id)}: ${errors[0]!.message ?? "validation failed"}`,
        {
          statusCode: 422,
          details: {
            errors: errors.map((e) => ({
              path: e.instancePath ? e.instancePath.replace(/^\//, "").replaceAll("/", ".") : "$",
              message: e.message ?? "validation failed",
            })),
          },
        },
      );
    }
  }

  // An all_in_org grant alone cannot tell which lab owns a supplied project ID.
  private async checkProjectOrg(adapter: HostAdapter, projectId: string | null, orgId: string) {
    if (!projectId) return;
    const project = await adapter.coreRead.getProject(projectId);
    if (project && project.org_id !== orgId) {
      throw new OperationError("insufficient_scope", "Project outside the active lab.", { statusCode: 403 });
    }
  }

  private checkHistoricalQuery(kind: unknown, mutating: boolean) {
    if (mutating || kind !== "query" || !this.historicalFactory) {
      throw new OperationError("history_unavailable", "This operation is unavailable in a historical workspace.", {
        statusCode: 403,
      });
    }
  }

  async invoke(
    operationSpecId: string,
    args: Record<string, unknown>,
    options: InvokeOptions,
  ): Promise<Record<string, unknown>> {
    const run = () => this.route(operationSpecId, args, options);
    return options.approvedOperationId ? this.store.transaction(run) : run();
  }

  private async route(
    operationSpecId: string,
    args: Record<string, unknown>,
    options: InvokeOptions,
  ): Promise<Record<string, unknown>> {
    const resolved = this.host.resolveOperationEntry(operationSpecId);
    const { pluginId, spec: op, handler, previewHandler } = resolved;
    if (options.asOf) this.checkHistoricalQuery(op.kind, Boolean(options.approvedOperationId));
    const sourceChannel = options.sourceChannel ?? "mcp";
    const projectDirectCeiling = options.projectDirectCeiling ?? "medium";
    const resolvedProjectId =
      options.projectId ?? (typeof args.project_id === "string" ? args.project_id : null);
    const resolvedProtocolId =
      typeof args.protocol_id === "string" && args.protocol_id.trim()
        ? args.protocol_id.trim()
        : null;

    const decision = evaluateTokenAccess(options.grant, op, {
      orgId: options.orgId,
      projectId: resolvedProjectId,
      protocolId: resolvedProtocolId,
      projectDirectCeiling,
      commitCount: options.commitCount,
    });

    const current = this.adapterFactory(pluginId);
    await this.checkProjectOrg(current, resolvedProjectId, options.orgId);
    const rawAdapter = options.asOf
      ? this.historicalFactory!(pluginId, {
          time: options.asOf, operation: operationSpecId, actorId: options.actorId,
          sessionUserId: options.sessionUserId, orgId: options.orgId,
          projectId: resolvedProjectId, grant: options.grant,
        })
      : current;
    const domainGrants = (options.grant.domain_grants as Record<string, string> | undefined) ?? {};
    const readable = new Set(
      Object.entries(domainGrants)
        .filter(([, v]) => v !== "none")
        .map(([k]) => k),
    );
    const regPlugin = this.host.getPlugin(pluginId);
    const pluginManifest = regPlugin?.definition.manifest ?? { permissions: { host_adapter: [] } };
    const hopDepth = Number(options.grant.hop_depth ?? 0);
    const isEphemeral = Boolean(options.grant.ephemeral ?? false);
    const actorKind =
      typeof options.grant.actor_kind === "string"
        ? options.grant.actor_kind
        : isEphemeral
          ? "in_container_agent"
          : sourceChannel === "mcp"
            ? "external_agent"
            : "human";
    const principalId =
      typeof options.grant.principal_id === "string" && options.grant.principal_id.trim()
        ? options.grant.principal_id.trim()
        : options.actorId;
    const lineageRoot = resolveLineageRoot(options.grant, options.actorId);
    const resourceConstraints =
      (options.grant.resource_constraints as ResourceConstraints | undefined) ?? null;
    const parentRunId =
      typeof options.grant.parent_run_id === "string" ? options.grant.parent_run_id : null;
    const provenanceMeta: Record<string, unknown> = {
      actor_kind: actorKind,
      principal_id: principalId,
      lineage_root: lineageRoot,
      hop_depth: hopDepth,
      token_id: String(options.grant.token_id ?? ""),
      ephemeral: isEphemeral,
      ...(parentRunId ? { parent_run_id: parentRunId } : {}),
    };

    const makeAdapter = (callerDryRun: boolean, callChain: string[]): HostAdapter =>
      new GuardedHostAdapter(rawAdapter, {
        historical: !!options.asOf,
        pluginId,
        pluginManifest,
        orgId: options.orgId,
        projectId: resolvedProjectId,
        grant: options.grant,
        readableDomains: readable,
        extensionsView: this.host.extensionRegistryView(),
        pluginInvoker: (targetOpId, targetArgs, isMutation) =>
          this.invokeFromPlugin({
            asOf: options.asOf,
            sessionUserId: options.asOf ? options.sessionUserId : undefined,
            callerPluginId: pluginId,
            callerDryRun,
            callChain,
            operationSpecId: targetOpId,
            args: targetArgs,
            isMutation,
            grant: options.grant,
            actorId: options.actorId,
            orgId: options.orgId,
            projectId: resolvedProjectId,
            sourceChannel,
            projectDirectCeiling,
          }),
      });

    const adapter = makeAdapter(false, [pluginId]);

    // 1. Execute a previously approved operation ticket
    if (options.approvedOperationId) {
      if (op.kind !== "command") {
        throw new OperationError("invalid_operation_kind", "Only commands use approved_operation_id.");
      }
      const ticket = await this.store.getOperation(options.approvedOperationId, true);
      if (!ticket || ticket.operation_spec_id !== operationSpecId) {
        throw new OperationError(
          "operation_not_found",
          `Operation '${options.approvedOperationId}' not found.`,
          { statusCode: 404 },
        );
      }
      if (ticket.org_id !== options.orgId || ticket.project_id !== resolvedProjectId) {
        throw new OperationError(
          "insufficient_scope",
          "Operation belongs to a different org/project.",
          { statusCode: 403 },
        );
      }
      if (ticket.status === "executed") {
        return {
          status: "executed",
          idempotent_replay: true,
          operation_id: ticket.operation_id,
          result: this.checkedOutput(op, ticket.result_payload),
        };
      }
      if (ticket.status !== "approved") {
        throw new OperationError(
          "approval_required",
          `Operation '${options.approvedOperationId}' is in state '${String(ticket.status)}', not 'approved'.`,
          {
            statusCode: 409,
            details: { operation_id: options.approvedOperationId, state: ticket.status },
          },
        );
      }
      if (new Date(String(ticket.expires_at)).getTime() <= Date.now()) {
        throw new OperationError("preview_expired", "Approved operation preview has expired.", {
          statusCode: 409,
        });
      }

      const savedArgs = (ticket.input_payload as Record<string, unknown>) ?? {};
      const ctx: OperationContext = {
        actorId: options.actorId,
        orgId: options.orgId,
        projectId: resolvedProjectId,
        sourceChannel,
        operationId: String(ticket.operation_id),
        requestKey: (ticket.request_key as string | null) ?? null,
        dryRun: false,
        host: adapter,
        readableDomains: readable,
        callChain: [pluginId],
        hopDepth,
        actorKind,
        principalId,
        lineageRoot,
        resourceConstraints,
        grant: options.grant,
      };

      if (!resolved.isTwoPhase && previewHandler) {
        const rechecked = await previewHandler(ctx, savedArgs);
        if (rechecked.bound_digest !== ticket.bound_digest) {
          throw new OperationError(
            "preview_digest_mismatch",
            "Canonical preview digest changed before execution; please preview again.",
            {
              statusCode: 409,
              details: {
                expected_digest: ticket.bound_digest,
                actual_digest: rechecked.bound_digest,
              },
            },
          );
        }
      }
      const result = await this.commit(resolved, ctx, savedArgs, ticket.prepared_payload, ticket.bound_digest);

      await this.store.updateOperation(String(ticket.operation_id), {
        status: "executed",
        result_payload: result,
        executed_at: utcNowIso(),
      });
      await rawAdapter.events.emit({
        eventType: String((op.audit as Record<string, unknown>).event_type),
        actorId: options.actorId,
        resourceDomain: String(op.resource_domain),
        payload: {
          operation_spec_id: operationSpecId,
          payload_digest: ticket.bound_digest,
          attestations:
            ((ticket.preview_details as Record<string, unknown> | undefined)?._attestations as unknown[]) ?? [],
        },
        orgId: options.orgId,
        projectId: resolvedProjectId,
        operationId: String(ticket.operation_id),
      });
      const proposerTokenId = String(
        ((ticket.preview_details as Record<string, unknown> | undefined)?._provenance as
          | Record<string, unknown>
          | undefined)?.token_id ?? "",
      );
      if (options.onVoucherCommit && proposerTokenId) {
        await options.onVoucherCommit(proposerTokenId);
      }
      return {
        status: "executed",
        idempotent_replay: false,
        operation_id: ticket.operation_id,
        result,
      };
    }

    // 2. Validate input schema
    this.validateInput(op, args);

    // 3. Query path
    if (op.kind === "query") {
      const ctx: OperationContext = {
        asOf: options.asOf,
        agentTurn: options.agentTurn?.operation === operationSpecId ? options.agentTurn : undefined,
        sessionUserId: options.sessionUserId,
        actorId: options.actorId,
        orgId: options.orgId,
        projectId: resolvedProjectId,
        sourceChannel,
        operationId: newUlidId("op"),
        requestKey: null,
        dryRun: false,
        host: adapter,
        readableDomains: readable,
        callChain: [pluginId],
        hopDepth,
        actorKind,
        principalId,
        lineageRoot,
        resourceConstraints,
        grant: options.grant,
      };
      const result = await handler!(ctx, args);
      return { status: "ok", result: this.checkedOutput(op, result) };
    }

    // 4. Prepare outside the write transaction. A concurrent server may
    // finish the same request here, so recheck at the commit boundary.
    const policy = op.mutation_policy as {
      risk_level: string;
      idempotency: { key_field: string };
      preview: { supported: boolean; ttl_seconds: number };
    };
    const requestKey = args[policy.idempotency.key_field];
    if (typeof requestKey !== "string" || !requestKey) {
      throw new OperationError("schema_validation_failed", "A request key is required.", { statusCode: 422 });
    }
    const scope: RequestScope = {
      orgId: options.orgId, projectId: resolvedProjectId, operationSpecId,
      requestKey, actorId: options.actorId, tokenId: String(options.grant.token_id ?? ""),
    };
    const inputDigest = sha256Jcs(args);
    return this.runCommand(scope, inputDigest, async () => {
      const opId = newUlidId("op");
      const dryRun = Boolean(args.dry_run) || decision.mode === "review";
      const ctx: OperationContext = {
        sessionUserId: dryRun ? undefined : options.sessionUserId,
        actorId: options.actorId, orgId: options.orgId, projectId: resolvedProjectId,
        sourceChannel, operationId: opId, requestKey, dryRun,
        host: makeAdapter(dryRun, [pluginId]), readableDomains: readable, callChain: [pluginId],
        hopDepth, actorKind, principalId, lineageRoot, resourceConstraints, grant: options.grant,
      };
      const redactPaths = ((op.audit as Record<string, unknown>)?.redact_input_paths as string[]) ?? [];
      if (dryRun && redactPaths.length && !policy.preview.supported) {
        throw new OperationError(
          "direct_execution_required",
          `Operation '${operationSpecId}' handles redacted secret inputs and requires direct execution.`,
          { statusCode: 403 },
        );
      }
      const storedArgs = redactInputPayload(args, redactPaths);
      let preview: PreviewResult;
      let prepared: Record<string, unknown> | null = null;
      const cleanup = async () => {
        try {
          await resolved.cleanupHandler?.(opId, prepared);
        } catch {
          // An orphaned staging file must not mask the original error.
        }
      };
      try {
        if (resolved.isTwoPhase && resolved.prepareHandler) {
          const bundle = await resolved.prepareHandler(
            { ...ctx, dryRun: true, host: makeAdapter(true, [pluginId]) }, args,
          );
          preview = bundle;
          prepared = bundle.prepared_payload;
        } else if (previewHandler) {
          preview = await previewHandler(ctx, args);
        } else {
          preview = {
            summary: dryRun ? `Preview ${operationSpecId}` :
              `${decision.mode === "verified_auto" ? "Verified auto-commit" : "Direct execution"}: ${operationSpecId}`,
            bound_digest: sha256Jcs(storedArgs),
          };
        }
      } catch (error) {
        await cleanup();
        // A parallel publish/revision may already have committed, making
        // the original precondition false for this second preparation.
        const replay = await this.replay(scope, inputDigest);
        if (replay) return replay;
        throw error;
      }

      const verification = preview.verification ?? null;
      const signals = evaluateVerificationSignals(verification);
      const gates = evaluateCommitGates(this.host.extensionRegistryView().list("airalogy.core/commit-gates"), {
        operationId: operationSpecId, resourceDomain: String(op.resource_domain), riskLevel: policy.risk_level,
        signalCodes: signals.signalCodes, protocolTags: signals.protocolTags,
      });
      const pending = dryRun || gates.requiresReview || (decision.mode === "verified_auto" && signals.hasEscalations);
      const ticket = {
        operation_id: opId, operation_spec_id: operationSpecId, plugin_id: pluginId,
        resource_domain: op.resource_domain, risk_level: policy.risk_level,
        org_id: options.orgId, project_id: resolvedProjectId, actor_id: options.actorId,
        source_channel: sourceChannel, request_key: requestKey, input_payload: storedArgs,
        bound_digest: preview.bound_digest, preview_summary: preview.summary, preview_diff: preview.diff ?? {},
      };

      // 5. Claim, domain writes, ticket, audit and voucher all commit together.
      let pendingSaved = false;
      try {
        return await this.store.transaction(async () => {
          if (!await this.store.claimRequest(scope, inputDigest, opId)) {
            await cleanup();
            const winner = await this.replay(scope, inputDigest);
            if (!winner) throw new OperationError("invalid_state", "Request has no matching ticket.", { statusCode: 409 });
            return winner;
          }
          if (pending) {
            const governance = {
              proposer_principal_id: principalId, proposer_lineage_root: lineageRoot, proposer_actor_kind: actorKind,
              escalation_reasons: [...new Set([
                ...(dryRun ? decision.escalationReasons : []), ...signals.reasons,
                ...gates.matchedGates.map((gate) => `commit_gate:${gate.id}`),
              ])],
              verification, matched_gates: gates.matchedGates,
              requires_independent_attestation: decision.requiresIndependentAttestation ||
                gates.requiresIndependentAttestation || signals.hasEscalations,
              required_attestation_scopes: [...new Set([
                ...(decision.requiredAttestationScope ? [decision.requiredAttestationScope] : []),
                ...gates.requiredAttestationScopes,
              ])],
              require_evidence_refs: decision.requireEvidenceRefs || gates.requireEvidenceRefs,
              require_natural_person_legal_sig: gates.requireNaturalPersonLegalSig,
            };
            const expiresAt = new Date(Date.now() + policy.preview.ttl_seconds * 1000)
              .toISOString().replace(/\.\d{3}Z$/, "Z");
            await this.store.saveOperation({
              ...ticket, status: "pending_approval",
              preview_details: { ...preview.details, _provenance: provenanceMeta, _governance: governance },
              prepared_payload: prepared, result_payload: null, created_at: utcNowIso(), expires_at: expiresAt,
              decided_by: null, decided_at: null, decision_note: null, executed_at: null,
            });
            pendingSaved = true;
            return {
              status: "pending_approval", requires_approval: true, operation_id: opId,
              bound_digest: preview.bound_digest,
              preview: { summary: preview.summary, diff: preview.diff ?? {}, details: preview.details ?? {} },
              governance, expires_at: expiresAt, inbox_route: "/approvals",
            };
          }

          const result = await this.commit(resolved, ctx, args, prepared, preview.bound_digest);
          const now = utcNowIso();
          await this.store.saveOperation({
            ...ticket, status: "executed",
            preview_details: {
              ...preview.details, _provenance: provenanceMeta, ...(verification ? { _verification: verification } : {}),
            },
            prepared_payload: null, result_payload: result, created_at: now, expires_at: now,
            decided_by: options.actorId, decided_at: now, executed_at: now,
            decision_note: decision.mode === "verified_auto" ? "verified_auto_commit" : "direct_execution",
          });
          await rawAdapter.events.emit({
            eventType: String((op.audit as Record<string, unknown>).event_type),
            actorId: options.actorId, resourceDomain: String(op.resource_domain),
            payload: {
              operation_spec_id: operationSpecId, payload_digest: preview.bound_digest,
              commit_mode: decision.mode, ...provenanceMeta,
            },
            orgId: options.orgId, projectId: resolvedProjectId, operationId: opId,
          });
          if (scope.tokenId) await options.onVoucherCommit?.(scope.tokenId);
          return {
            status: "executed", idempotent_replay: false, operation_id: opId,
            bound_digest: preview.bound_digest, commit_mode: decision.mode, result,
          };
        });
      } catch (error) {
        // After saving the preview a lost COMMIT reply is ambiguous. A
        // committed approval may still need the staged files for execution.
        if (!pendingSaved) await cleanup();
        throw error;
      }
    });
  }

  private async invokeFromPlugin(params: {
    asOf?: OperationContext["asOf"];
    sessionUserId?:string;
    callerPluginId: string;
    callerDryRun: boolean;
    callChain: string[];
    operationSpecId: string;
    args: Record<string, unknown>;
    isMutation: boolean;
    grant: Record<string, unknown>;
    actorId: string;
    orgId: string;
    projectId: string | null;
    sourceChannel: string;
    projectDirectCeiling: string;
  }): Promise<Record<string, unknown>> {
    const resolved = this.host.resolveOperationEntry(params.operationSpecId);
    const { pluginId: targetPluginId, spec: op } = resolved;

    if (params.asOf)
      this.checkHistoricalQuery(
        op.kind,
        params.isMutation || (params.args.project_id !== undefined && params.args.project_id !== params.projectId),
      );
    if (!this.host.canPluginInvoke(params.callerPluginId, targetPluginId)) {
      throw new OperationError(
        "plugin_relationship_denied",
        `Plugin '${params.callerPluginId}' cannot invoke '${params.operationSpecId}' on '${targetPluginId}': no declared dependency or active extension-point relationship.`,
        { statusCode: 403 },
      );
    }
    if (params.callChain.includes(targetPluginId)) {
      throw new OperationError(
        "plugin_call_cycle",
        `Circular inter-plugin call detected: ${[...params.callChain, targetPluginId].join(" -> ")}`,
        { statusCode: 409 },
      );
    }
    if (params.callChain.length >= 4) {
      throw new OperationError(
        "plugin_call_depth_exceeded",
        `Maximum inter-plugin call depth (4) exceeded at '${params.operationSpecId}'.`,
        { statusCode: 409 },
      );
    }

    if (!params.isMutation && op.kind !== "query") {
      throw new OperationError(
        "invalid_operation_kind",
        `plugins.query() cannot invoke mutating command '${params.operationSpecId}'; use plugins.execute().`,
        { statusCode: 400 },
      );
    }
    if (params.isMutation) {
      if (op.kind !== "command") {
        throw new OperationError(
          "invalid_operation_kind",
          `plugins.execute() requires a command operation, got query '${params.operationSpecId}'.`,
          { statusCode: 400 },
        );
      }
      if (params.callerDryRun) {
        throw new OperationError(
          "dry_run_mutation_forbidden",
          `Cannot execute mutating sub-command '${params.operationSpecId}' while caller is in dry_run/prepare phase.`,
          { statusCode: 409 },
        );
      }
    }

    let targetProjectId = params.projectId;
    if (typeof params.args.project_id === "string") {
      if (params.projectId !== null && params.args.project_id !== params.projectId) {
        throw new OperationError(
          "insufficient_scope",
          `Cross-project sub-call to '${params.args.project_id}' denied inside project '${params.projectId}'.`,
          { statusCode: 403 },
        );
      }
      targetProjectId = params.args.project_id;
    }

    const decision = evaluateTokenAccess(params.grant, op, {
      orgId: params.orgId,
      projectId: targetProjectId,
      projectDirectCeiling: params.projectDirectCeiling,
    });
    if (params.isMutation && decision.mode !== "direct" && decision.mode !== "verified_auto") {
      throw new OperationError(
        "approval_required",
        `Sub-command '${params.operationSpecId}' requires direct execution authorization.`,
        { statusCode: 403 },
      );
    }

    this.validateInput(op, params.args);

    const current = this.adapterFactory(targetPluginId);
    if (targetProjectId !== params.projectId) {
      await this.checkProjectOrg(current, targetProjectId, params.orgId);
    }
    const rawTargetAdapter = params.asOf
      ? this.historicalFactory!(targetPluginId, {
          time: params.asOf, operation: params.operationSpecId, actorId: params.actorId,
          sessionUserId: params.sessionUserId, orgId: params.orgId,
          projectId: targetProjectId, grant: params.grant,
        })
      : current;
    const domainGrants = (params.grant.domain_grants as Record<string, string> | undefined) ?? {};
    const readable = new Set(
      Object.entries(domainGrants)
        .filter(([, v]) => v !== "none")
        .map(([k]) => k),
    );
    const targetReg = this.host.getPlugin(targetPluginId);
    const targetManifest = targetReg?.definition.manifest ?? { permissions: { host_adapter: [] } };
    const nextChain = [...params.callChain, targetPluginId];

    const targetAdapter = new GuardedHostAdapter(rawTargetAdapter, {
      historical: !!params.asOf,
      pluginId: targetPluginId,
      pluginManifest: targetManifest,
      orgId: params.orgId,
      projectId: targetProjectId,
      grant: params.grant,
      readableDomains: readable,
      extensionsView: this.host.extensionRegistryView(),
      pluginInvoker: (subOp, subArgs, subMut) =>
        this.invokeFromPlugin({
          asOf: params.asOf,
          sessionUserId: params.sessionUserId,
          callerPluginId: targetPluginId,
          callerDryRun: params.callerDryRun,
          callChain: nextChain,
          operationSpecId: subOp,
          args: subArgs,
          isMutation: subMut,
          grant: params.grant,
          actorId: params.actorId,
          orgId: params.orgId,
          projectId: targetProjectId,
          sourceChannel: params.sourceChannel,
          projectDirectCeiling: params.projectDirectCeiling,
        }),
    });

    const opId = newUlidId("op");
    const subCtx: OperationContext = {
      asOf: params.asOf,
      sessionUserId: params.sessionUserId,
      actorId: params.actorId,
      orgId: params.orgId,
      projectId: targetProjectId,
      sourceChannel: params.sourceChannel,
      operationId: opId,
      requestKey:
        params.isMutation && params.args.request_key ? String(params.args.request_key) : null,
      dryRun: false,
      host: targetAdapter,
      readableDomains: readable,
      callChain: nextChain,
    };

    if (!params.isMutation) {
      return this.checkedOutput(op, await resolved.handler!(subCtx, params.args));
    }

    const prepared = resolved.isTwoPhase
      ? await resolved.prepareHandler!({ ...subCtx, dryRun: true }, params.args)
      : null;
    const boundDigest = prepared?.bound_digest ?? sha256Jcs(params.args);
    const result = await this.commit(resolved, subCtx, params.args, prepared?.prepared_payload, boundDigest);

    await rawTargetAdapter.events.emit({
      eventType: String((op.audit as Record<string, unknown>).event_type),
      actorId: params.actorId,
      resourceDomain: String(op.resource_domain),
      payload: {
        operation_spec_id: params.operationSpecId,
        payload_digest: boundDigest,
        caller_plugin_id: params.callerPluginId,
      },
      orgId: params.orgId,
      projectId: targetProjectId,
      operationId: opId,
    });
    return result;
  }

  /**
   * Actor-Symmetric, Fact-Driven Verification Approval (ADR-009).
   * Humans and independent Agents stand on identical footing: approval is gated by
   * capability scope (`can_attest_facts`), causal lineage orthogonality
   * (`verifier.lineage_root !== proposer.lineage_root`), optional plugin legal-statute gates,
   * and cryptographically bound `FactAttestation` evidence.
   */
  async approveOperation(
    operationId: string,
    options: ApproveOperationOptions,
  ): Promise<Record<string, unknown>> {
    return this.store.transaction(() => this.approveOperationLocked(operationId, options));
  }

  private async approveOperationLocked(
    operationId: string,
    options: ApproveOperationOptions,
  ): Promise<Record<string, unknown>> {
    const ticket = await this.store.getOperation(operationId, true);
    if (!ticket) {
      throw new OperationError("operation_not_found", `Operation '${operationId}' not found.`, {
        statusCode: 404,
      });
    }
    if (ticket.status !== "pending_approval") {
      throw new OperationError(
        "invalid_state",
        `Cannot approve operation in state '${String(ticket.status)}'.`,
        { statusCode: 409 },
      );
    }

    const details =
      ticket.preview_details && typeof ticket.preview_details === "object"
        ? (structuredClone(ticket.preview_details) as Record<string, unknown>)
        : {};
    const prov = (details._provenance as Record<string, unknown> | undefined) ?? {};
    const gov = (details._governance as Record<string, unknown> | undefined) ?? {};

    const proposerLineage =
      typeof gov.proposer_lineage_root === "string" && gov.proposer_lineage_root
        ? gov.proposer_lineage_root
        : typeof prov.lineage_root === "string" && prov.lineage_root
          ? prov.lineage_root
          : null;
    const verifierLineage =
      options.lineageRoot ??
      (options.grant ? resolveLineageRoot(options.grant, options.approverId) : null);
    const verifierActorKind =
      options.actorKind ??
      (typeof options.grant?.actor_kind === "string" ? options.grant.actor_kind : "human");

    const requiredScopes = Array.isArray(gov.required_attestation_scopes)
      ? (gov.required_attestation_scopes as string[])
      : [];
    if (options.grant && requiredScopes.length > 0 && !canPrincipalAttest(options.grant, requiredScopes)) {
      throw new OperationError(
        "insufficient_attestation_scope",
        `Verifier '${options.approverId}' lacks required fact attestation scope(s): ${JSON.stringify(requiredScopes)}.`,
        {
          statusCode: 403,
          details: {
            required_attestation_scopes: requiredScopes,
            granted_attestation_scopes: options.grant.can_attest_facts ?? [],
          },
        },
      );
    }

    const requireIndependent =
      Boolean(gov.requires_independent_attestation) ||
      Boolean(options.enforceCausalIndependence) ||
      Boolean(options.grant?.ephemeral) ||
      verifierActorKind !== "human";
    if (requireIndependent && proposerLineage && verifierLineage && proposerLineage === verifierLineage) {
      throw new OperationError(
        "causal_independence_violation",
        `Self-lineage attestation denied: verifier lineage '${verifierLineage}' matches proposer lineage '${proposerLineage}'. An independent principal (human or orthogonal agent) must attest this commit.`,
        {
          statusCode: 403,
          details: {
            proposer_lineage_root: proposerLineage,
            verifier_lineage_root: verifierLineage,
          },
        },
      );
    }

    if (Boolean(gov.require_natural_person_legal_sig) && verifierActorKind !== "human") {
      throw new OperationError(
        "legal_natural_person_signature_required",
        "An active compliance commit-gate requires a legal natural-person signature for this operation.",
        {
          statusCode: 403,
          details: { verifier_actor_kind: verifierActorKind },
        },
      );
    }

    const evidenceRefs = options.attestation?.evidence_refs ?? [];
    if (Boolean(gov.require_evidence_refs) && evidenceRefs.length === 0) {
      throw new OperationError(
        "evidence_refs_required",
        "This verification gate requires at least one structured evidence reference in FactAttestation.evidence_refs.",
        { statusCode: 422 },
      );
    }

    const attestedAt = utcNowIso();
    const baseAttestation: FactAttestation = {
      verdict: "verified",
      summary:
        options.attestation?.summary?.trim() ||
        options.note?.trim() ||
        "Verified against bound preview digest",
      evidence_refs: evidenceRefs,
      checked_signals:
        options.attestation?.checked_signals ??
        (Array.isArray(gov.escalation_reasons) ? (gov.escalation_reasons as string[]) : []),
      principal_id: options.principalId ?? options.approverId,
      actor_kind: verifierActorKind,
      lineage_root: verifierLineage ?? undefined,
      attested_at: attestedAt,
      bound_digest: String(ticket.bound_digest),
    };
    const sealedAttestation: FactAttestation = {
      ...baseAttestation,
      attestation_digest: sha256Jcs(baseAttestation),
    };

    const existingAttestations = Array.isArray(details._attestations)
      ? (details._attestations as unknown[])
      : [];
    details._attestations = [...existingAttestations, sealedAttestation];

    return this.store.updateOperation(operationId, {
      status: "approved",
      decided_by: options.approverId,
      decided_at: attestedAt,
      decision_note: options.note ?? sealedAttestation.summary,
      preview_details: details,
    });
  }

  async rejectOperation(
    operationId: string,
    options: { approverId: string; note?: string | null },
  ): Promise<Record<string, unknown>> {
    return this.store.transaction(() => this.rejectOperationLocked(operationId, options));
  }

  private async rejectOperationLocked(
    operationId: string,
    options: { approverId: string; note?: string | null },
  ): Promise<Record<string, unknown>> {
    const ticket = await this.store.getOperation(operationId, true);
    if (!ticket) {
      throw new OperationError("operation_not_found", `Operation '${operationId}' not found.`, {
        statusCode: 404,
      });
    }
    if (ticket.status !== "pending_approval") {
      throw new OperationError(
        "invalid_state",
        `Cannot reject operation in state '${String(ticket.status)}'.`,
        { statusCode: 409 },
      );
    }
    const updated = await this.store.updateOperation(operationId, {
      status: "rejected",
      decided_by: options.approverId,
      decided_at: utcNowIso(),
      decision_note: options.note ?? null,
    });
    this.store.afterCommit(async () => {
      try {
        const resolved = this.host.resolveOperationEntry(String(ticket.operation_spec_id));
        if (resolved.cleanupHandler) {
          await resolved.cleanupHandler(
            operationId,
            (ticket.prepared_payload as Record<string, unknown> | null) ?? null,
          );
        }
      } catch {
        // Fail-open cleanup if plugin was disabled before rejection
      }
    });
    return updated;
  }

  /**
   * Re-run dry-run preview on an expired `pending_approval` or `approved` ADR-005 ticket.
   * - If `bound_digest` is unchanged: preserves status & attestations and extends `expires_at`.
   * - If `bound_digest` changed: resets status to `pending_approval`, clears decision fields,
   *   moves prior attestations to `_superseded_attestations`, and recomputes governance signals.
   */
  async refreshOperationPreview(
    operationId: string,
    options: RefreshOperationPreviewOptions,
  ): Promise<Record<string, unknown>> {
    return this.store.transaction(() => this.refreshOperationPreviewLocked(operationId, options));
  }

  private async refreshOperationPreviewLocked(
    operationId: string,
    options: RefreshOperationPreviewOptions,
  ): Promise<Record<string, unknown>> {
    const ticket = await this.store.getOperation(operationId, true);
    if (!ticket || ticket.org_id !== options.orgId) {
      throw new OperationError("operation_not_found", `Operation '${operationId}' not found.`, {
        statusCode: 404,
      });
    }
    const prevStatus = String(ticket.status ?? "");
    if (prevStatus !== "pending_approval" && prevStatus !== "approved") {
      throw new OperationError(
        "invalid_state",
        `Cannot refresh preview for operation in state '${prevStatus}'.`,
        { statusCode: 409 },
      );
    }
    const prevExpiresAt = String(ticket.expires_at ?? "");
    const expMs = Date.parse(prevExpiresAt);
    if (Number.isFinite(expMs) && expMs > Date.now()) {
      throw new OperationError(
        "preview_not_expired",
        "Operation preview has not expired yet and does not need refreshing.",
        { statusCode: 409, details: { expires_at: prevExpiresAt } },
      );
    }

    const resolvedProjectId = typeof ticket.project_id === "string" ? ticket.project_id : null;
    if (resolvedProjectId) {
      const scope = options.grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
      if (
        !scope ||
        scope.mode === "none" ||
        (scope.mode === "selected" && !(scope.project_ids ?? []).includes(resolvedProjectId))
      ) {
        throw new OperationError(
          "insufficient_scope",
          "Operation belongs to a project outside caller scope.",
          { statusCode: 403 },
        );
      }
    }

    const operationSpecId = String(ticket.operation_spec_id);
    const resolved = this.host.resolveOperationEntry(operationSpecId);
    const { pluginId, spec: op, previewHandler } = resolved;
    if (op.kind !== "command") {
      throw new OperationError("invalid_state", "Only command operations have refreshable previews.", {
        statusCode: 409,
      });
    }
    const redactPaths =
      ((op.audit as Record<string, unknown> | undefined)?.redact_input_paths as string[] | undefined) ??
      [];
    if (redactPaths.length > 0) {
      throw new OperationError(
        "cannot_refresh_redacted_preview",
        `Operation '${operationSpecId}' redacts secret input fields and cannot be refreshed automatically; please submit a new preview.`,
        { statusCode: 409 },
      );
    }

    const sourceChannel = options.sourceChannel ?? "web";
    const projectDirectCeiling = options.projectDirectCeiling ?? "medium";
    const rawAdapter = this.adapterFactory(pluginId);
    const domainGrants = (options.grant.domain_grants as Record<string, string> | undefined) ?? {};
    const readable = new Set(
      Object.entries(domainGrants)
        .filter(([, v]) => v !== "none")
        .map(([k]) => k),
    );
    const regPlugin = this.host.getPlugin(pluginId);
    const pluginManifest = regPlugin?.definition.manifest ?? { permissions: { host_adapter: [] } };
    const hopDepth = Number(options.grant.hop_depth ?? 0);
    const isEphemeral = Boolean(options.grant.ephemeral ?? false);
    const actorKind =
      typeof options.grant.actor_kind === "string"
        ? options.grant.actor_kind
        : isEphemeral
          ? "in_container_agent"
          : sourceChannel === "mcp"
            ? "external_agent"
            : "human";
    const principalId =
      typeof options.grant.principal_id === "string" && options.grant.principal_id.trim()
        ? options.grant.principal_id.trim()
        : options.actorId;
    const lineageRoot = resolveLineageRoot(options.grant, options.actorId);
    const resourceConstraints =
      (options.grant.resource_constraints as ResourceConstraints | undefined) ?? null;

    const adapter = new GuardedHostAdapter(rawAdapter, {
      pluginId,
      pluginManifest,
      orgId: options.orgId,
      projectId: resolvedProjectId,
      grant: options.grant,
      readableDomains: readable,
      extensionsView: this.host.extensionRegistryView(),
      pluginInvoker: (targetOpId, targetArgs, isMutation) =>
        this.invokeFromPlugin({
          callerPluginId: pluginId,
          callerDryRun: true,
          callChain: [pluginId],
          operationSpecId: targetOpId,
          args: targetArgs,
          isMutation,
          grant: options.grant,
          actorId: options.actorId,
          orgId: options.orgId,
          projectId: resolvedProjectId,
          sourceChannel,
          projectDirectCeiling,
        }),
    });

    const savedArgs = (ticket.input_payload as Record<string, unknown>) ?? {};
    const ctx: OperationContext = {
      actorId: options.actorId,
      orgId: options.orgId,
      projectId: resolvedProjectId,
      sourceChannel,
      operationId,
      requestKey: (ticket.request_key as string | null) ?? null,
      dryRun: true,
      host: adapter,
      readableDomains: readable,
      callChain: [pluginId],
      hopDepth,
      actorKind,
      principalId,
      lineageRoot,
      resourceConstraints,
      grant: options.grant,
    };

    let preview: PreviewResult;
    let nextPreparedPayload: Record<string, unknown> | null =
      (ticket.prepared_payload as Record<string, unknown> | null) ?? null;
    let verification: PrepareVerificationReport | null = null;
    if (resolved.isTwoPhase && resolved.prepareHandler) {
      const prepRes: PrepareResult = await resolved.prepareHandler(ctx, savedArgs);
      preview = {
        summary: prepRes.summary,
        bound_digest: prepRes.bound_digest,
        diff: prepRes.diff ?? {},
        details: prepRes.details ?? {},
        verification: prepRes.verification,
      };
      nextPreparedPayload = prepRes.prepared_payload;
      verification = prepRes.verification ?? null;
    } else if (previewHandler) {
      preview = await previewHandler(ctx, savedArgs);
      verification = preview.verification ?? null;
      nextPreparedPayload = null;
    } else {
      preview = {
        summary: String(ticket.preview_summary ?? `Preview ${operationSpecId}`),
        bound_digest: sha256Jcs(savedArgs),
        diff: (ticket.preview_diff as Record<string, unknown> | undefined) ?? {},
        details: {},
      };
      nextPreparedPayload = null;
    }

    const policy = op.mutation_policy as
      | { risk_level?: string; preview?: { ttl_seconds?: number } }
      | undefined;
    const ttlSeconds = Math.max(60, Number(policy?.preview?.ttl_seconds ?? 900));
    const now = new Date();
    const nowIso = now.toISOString().replace(/\.\d{3}Z$/, "Z");
    const newExpiresAt = new Date(now.getTime() + ttlSeconds * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");

    const prevDigest = String(ticket.bound_digest ?? "");
    const newDigest = preview.bound_digest;
    const digestChanged = newDigest !== prevDigest;

    const existingDetails =
      ticket.preview_details && typeof ticket.preview_details === "object"
        ? (structuredClone(ticket.preview_details) as Record<string, unknown>)
        : {};
    const prevHistory = Array.isArray(existingDetails._refresh_history)
      ? (existingDetails._refresh_history as unknown[])
      : [];
    const historyEntry = {
      previous_digest: prevDigest,
      new_digest: newDigest,
      digest_changed: digestChanged,
      previous_status: prevStatus,
      previous_expires_at: prevExpiresAt,
      new_expires_at: newExpiresAt,
      refreshed_by: options.actorId,
      refreshed_at: nowIso,
    };

    let patch: Record<string, unknown>;
    if (!digestChanged) {
      existingDetails._refresh_history = [...prevHistory, historyEntry];
      patch = {
        expires_at: newExpiresAt,
        preview_details: existingDetails,
        ...(resolved.isTwoPhase ? { prepared_payload: nextPreparedPayload } : {}),
      };
    } else {
      const prevAttestations = Array.isArray(existingDetails._attestations)
        ? (existingDetails._attestations as unknown[])
        : [];
      const prevSuperseded = Array.isArray(existingDetails._superseded_attestations)
        ? (existingDetails._superseded_attestations as unknown[])
        : [];
      const supersededBatch = prevAttestations.map((att) =>
        att && typeof att === "object" && !Array.isArray(att)
          ? {
              ...(att as Record<string, unknown>),
              superseded_at: nowIso,
              superseded_by: options.actorId,
              superseded_reason: "preview_digest_changed",
            }
          : {
              attestation: att,
              superseded_at: nowIso,
              superseded_by: options.actorId,
              superseded_reason: "preview_digest_changed",
            },
      );

      const sigSummary = evaluateVerificationSignals(verification);
      const activeCommitGates = this.host.extensionRegistryView().list("airalogy.core/commit-gates");
      const gateEval = evaluateCommitGates(activeCommitGates, {
        operationId: operationSpecId,
        resourceDomain: String(op.resource_domain),
        riskLevel: String(policy?.risk_level ?? ticket.risk_level ?? "medium"),
        signalCodes: sigSummary.signalCodes,
        protocolTags: sigSummary.protocolTags,
      });
      const prevGov =
        existingDetails._governance && typeof existingDetails._governance === "object"
          ? (existingDetails._governance as Record<string, unknown>)
          : {};
      const prevReasons = Array.isArray(prevGov.escalation_reasons)
        ? (prevGov.escalation_reasons as unknown[]).map(String)
        : [];
      const baseReasons = prevReasons.filter(
        (r) => !r.startsWith("commit_gate:") && !r.startsWith("signal:"),
      );
      const prevScopes = Array.isArray(prevGov.required_attestation_scopes)
        ? (prevGov.required_attestation_scopes as unknown[]).map(String)
        : [];
      const nextGov = {
        ...prevGov,
        escalation_reasons: [
          ...new Set([
            ...baseReasons,
            ...sigSummary.reasons,
            ...gateEval.matchedGates.map((g) => `commit_gate:${g.id}`),
          ]),
        ],
        verification,
        matched_gates: gateEval.matchedGates,
        requires_independent_attestation:
          Boolean(prevGov.requires_independent_attestation) ||
          gateEval.requiresIndependentAttestation ||
          sigSummary.hasEscalations,
        required_attestation_scopes: [
          ...new Set([...prevScopes, ...gateEval.requiredAttestationScopes]),
        ],
        require_evidence_refs: Boolean(prevGov.require_evidence_refs) || gateEval.requireEvidenceRefs,
        require_natural_person_legal_sig:
          Boolean(prevGov.require_natural_person_legal_sig) || gateEval.requireNaturalPersonLegalSig,
      };

      const nextDetails: Record<string, unknown> = {
        ...(preview.details ?? {}),
        ...(existingDetails._provenance ? { _provenance: existingDetails._provenance } : {}),
        _governance: nextGov,
        _attestations: [],
        _superseded_attestations: [...prevSuperseded, ...supersededBatch],
        _refresh_history: [...prevHistory, historyEntry],
      };

      patch = {
        status: "pending_approval",
        decided_by: null,
        decided_at: null,
        decision_note: null,
        bound_digest: newDigest,
        preview_summary: preview.summary,
        preview_diff: preview.diff ?? {},
        preview_details: nextDetails,
        prepared_payload: nextPreparedPayload,
        expires_at: newExpiresAt,
      };
    }

    const updated = await this.store.updateOperation(operationId, patch);
    await rawAdapter.events.emit({
      eventType: "approvals.preview_refreshed",
      actorId: options.actorId,
      resourceDomain: String(op.resource_domain ?? "org"),
      payload: {
        operation_id: operationId,
        operation_spec_id: operationSpecId,
        previous_digest: prevDigest,
        bound_digest: newDigest,
        digest_changed: digestChanged,
        status: String(updated.status),
        previous_expires_at: prevExpiresAt,
        expires_at: newExpiresAt,
      },
      orgId: options.orgId,
      projectId: resolvedProjectId,
      operationId,
    });

    return {
      operation_id: operationId,
      status: String(updated.status),
      previous_digest: prevDigest,
      bound_digest: newDigest,
      unchanged: !digestChanged,
      digest_changed: digestChanged,
      previous_expires_at: prevExpiresAt,
      expires_at: newExpiresAt,
      preview_summary: updated.preview_summary,
      preview_diff: updated.preview_diff ?? {},
      ticket: updated,
    };
  }
}
