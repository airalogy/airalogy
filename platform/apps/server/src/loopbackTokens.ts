/**
 * Ephemeral Loopback Scoped Token Issuer for In-Container Resident Agents (M2, ADR-009).
 *
 * Security invariants (Fail-Closed):
 *   1. Strictly scoped to a single `project_id` (`project_scope: { mode: "selected", project_ids: [projectId] }`).
 *   2. Privilege ceiling:
 *      - `read-only` -> all granted domains capped at `"read"`, `direct_risk_ceiling = "none"`.
 *      - `workspace-write` -> project/plugin domains capped at `"write_review"` (mutations route to
 *        Global Approval Inbox for human review; never `"write_direct"`).
 *      - `full-access` -> monotonically attenuated from `callerGrant` (fail-closed if missing) up
 *        to `"write_direct"` within the caller's and project's `direct_risk_ceiling`, still jailed
 *        to the single `project_id`, stripped of `can_attest_facts`, and preserving independent
 *        attestation commit gates.
 *   3. Recursive Hop Guard (`MAX_AGENT_HOP_DEPTH = 2`):
 *      - Blocks spawning when `(callerHopDepth + 1) > MAX_AGENT_HOP_DEPTH`.
 *      - At `hop_depth >= MAX_AGENT_HOP_DEPTH`, strips `plugin:airalogy.agents` execution access so
 *        nested agents cannot trigger unbounded recursive agent storms.
 *   4. Short TTL (`<= 15 min`) + explicit `revoke()` called unconditionally in `finally`.
 */

import { createHash, randomBytes } from "node:crypto";
import { attenuateCapability, type ExtensionHost } from "@airalogy/extension-host";
import {
  newUlidId,
  OperationError,
  utcNowIso,
  type AgentTurnTool,
  type LoopbackActionCardPayload,
  type LoopbackApprovalPreview,
  type LoopbackApprovalPreviewRow,
  type LoopbackMcpActivityEvent,
  type LoopbackMcpIssueParams,
  type LoopbackMcpIssuerAPI,
  type LoopbackMcpTokenHandle,
  type LoopbackSelectedSkill,
  type LoopbackStageTarget,
  type LoopbackVisualCueHint,
} from "@airalogy/plugin-sdk";
import { validateTokenGrant } from "@airalogy/spec";
import { buildContainerContextPayload, renderContainerSkillMarkdown, unavailableGatewayOperations } from "./containerContext.js";
import type { Database } from "./db.js";
import type { VisualContextService } from "./visual.js";

export const MAX_AGENT_HOP_DEPTH = 2;
const MAX_EPHEMERAL_TTL_MS = 15 * 60_000;
const MAX_TRACKED_RUNS = 200;
const MAX_ACTIVITIES_PER_RUN = 120;
const MIN_EPHEMERAL_TTL_MS = 30_000;

function nonEmptyStr(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function buildShellDeepLink(
  viewId: string,
  params?: {
    project?: string | null;
    protocol?: string | null;
    version?: string | null;
    record?: string | null;
    mode?: string | null;
    target_ref?: string | null;
  },
): string {
  const slug = viewId === "current" ? "" : viewId.replace(/^project_/, "").replaceAll("_", "-");
  const sp = new URLSearchParams();
  if (params?.project) sp.set("project", params.project);
  if (params?.protocol) sp.set("protocol", params.protocol);
  if (params?.version) sp.set("version", params.version);
  if (params?.record) sp.set("record", params.record);
  if (params?.mode) sp.set("mode", params.mode);
  if (params?.target_ref) sp.set("target_ref", params.target_ref);
  const qs = sp.toString();
  return slug ? `#${slug}${qs ? `?${qs}` : ""}` : "";
}

function parseDeepLinkStageTarget(
  rawDeepLink: string,
  host: ExtensionHost,
  fallbackProjectId: string | null,
  fallbackLabel: string,
  cue?: LoopbackVisualCueHint | null,
): LoopbackStageTarget | null {
  const cleanHash = rawDeepLink.trim().replace(/^\/?#\/?/, "");
  if (!cleanHash) return null;
  const qIdx = cleanHash.indexOf("?");
  const slug = (qIdx === -1 ? cleanHash : cleanHash.slice(0, qIdx)).trim().toLowerCase();
  const query = qIdx === -1 ? "" : cleanHash.slice(qIdx + 1);
  const sp = new URLSearchParams(query);

  const boot = host.uiBootstrapPayload();
  const menusObj = (boot.menus as Record<string, unknown> | undefined) ?? {};
  const sidebarMenus = (menusObj.project_sidebar ?? []) as Array<{
    id: string;
    label: string;
    plugin_id: string;
  }>;
  const candidateViews: Array<{ id: string; label: string }> = [
    { id: "projects", label: "All Projects" },
    { id: "project_overview", label: "Project Overview" },
    { id: "project_protocols", label: "Protocols" },
    { id: "project_records", label: "Records" },
    ...sidebarMenus.map((m) => ({ id: m.id, label: m.label })),
    { id: "approvals", label: "Approval Inbox" },
    { id: "tokens", label: "External AI & Tokens" },
    { id: "plugins", label: "Plugin Manager" },
  ];

  let matchedView: { id: string; label: string } | null = null;
  for (const v of candidateViews) {
    const viewSlug = v.id.replace(/^project_/, "").replaceAll("_", "-").toLowerCase();
    if (slug === viewSlug || slug === v.id.toLowerCase()) {
      matchedView = v;
      break;
    }
  }
  if (!matchedView) return null;

  const projectId = nonEmptyStr(sp.get("project")) ?? fallbackProjectId;
  const protocolId = nonEmptyStr(sp.get("protocol"));
  const protocolVersion = nonEmptyStr(sp.get("version"));
  const recordId = nonEmptyStr(sp.get("record"));
  const mode = nonEmptyStr(sp.get("mode"));
  const field = nonEmptyStr(sp.get("field"));
  const step = nonEmptyStr(sp.get("step"));
  const ref = cue?.target_ref ?? (nonEmptyStr(sp.get("target_ref")) ||
    (field ? "field:" + field : step ? "step:" + step : null));
  return {
    view_id: matchedView.id,
    project_id: projectId,
    protocol_id: protocolId,
    protocol_version: protocolVersion,
    record_id: recordId,
    mode,
    deep_link: buildShellDeepLink(matchedView.id, {
      project: projectId,
      protocol: protocolId,
      version: protocolVersion,
      record: recordId,
      mode,
      target_ref: ref,
    }),
    label: fallbackLabel || matchedView.label,
    cue: cue && ref ? { ...cue, target_ref: ref } : cue ?? null,
  };
}

export function deriveStageTargetForOperation(params: {
  host: ExtensionHost;
  operationId: string;
  args: Record<string, unknown>;
  result?: Record<string, unknown> | null;
  status: "running" | "executed" | "pending_approval" | "error";
  fallbackProjectId?: string | null;
}): LoopbackStageTarget | null {
  const { host, operationId, args, result, status } = params;
  const unwrapped =
    result && typeof result.result === "object" && result.result !== null && !Array.isArray(result.result)
      ? (result.result as Record<string, unknown>)
      : (result ?? null);

  const projectId =
    nonEmptyStr(args.project_id) ??
    nonEmptyStr(unwrapped?.project_id) ??
    params.fallbackProjectId ??
    null;
  const irObj =
    unwrapped && typeof unwrapped.ir === "object" && unwrapped.ir !== null
      ? (unwrapped.ir as Record<string, unknown>)
      : null;
  const revision = operationId === "records.list_revisions" && Array.isArray(unwrapped?.revisions)
    ? asRecord(asRecord(unwrapped.revisions[0])?.protocol_ref) : null;
  const protocolId =
    nonEmptyStr(args.protocol_id) ??
    nonEmptyStr(revision?.id) ??
    nonEmptyStr(unwrapped?.protocol_id) ??
    nonEmptyStr(irObj?.protocol_id) ??
    null;
  const protocolVersion =
    nonEmptyStr(args.version) ??
    nonEmptyStr(args.protocol_version) ??
    nonEmptyStr(revision?.version) ??
    nonEmptyStr(unwrapped?.version) ??
    nonEmptyStr(unwrapped?.protocol_version) ??
    nonEmptyStr(irObj?.version) ??
    null;
  const recordId = nonEmptyStr(args.record_id) ?? nonEmptyStr(unwrapped?.record_id) ?? null;

  if (status === "pending_approval") {
    const ticketId = nonEmptyStr(result?.operation_id);
    return {
      view_id: "approvals",
      project_id: projectId,
      protocol_id: protocolId,
      protocol_version: protocolVersion,
      record_id: recordId,
      deep_link: buildShellDeepLink("approvals", { project: projectId }),
      label: ticketId
        ? `Approval · ${operationId} (#${ticketId.slice(-6)})`
        : `Approval · ${operationId}`,
    };
  }

  if (operationId === "ui.send_cue") {
    const kindRaw = nonEmptyStr(args.kind) ?? "highlight";
    const kind: "highlight" | "navigate" | "suggest_values" =
      kindRaw === "navigate" || kindRaw === "suggest_values" ? kindRaw : "highlight";
    const toneRaw = nonEmptyStr(args.tone) ?? "info";
    const tone: "info" | "warning" | "error" =
      toneRaw === "warning" || toneRaw === "error" ? toneRaw : "info";
    const message = nonEmptyStr(args.message) ?? "Agent visual guidance";
    const cue: LoopbackVisualCueHint = {
      kind,
      tone,
      message,
      target_ref: nonEmptyStr(args.target_ref),
      target_label: nonEmptyStr(args.target_label),
      suggested_values:
        args.suggested_values &&
        typeof args.suggested_values === "object" &&
        !Array.isArray(args.suggested_values)
          ? (args.suggested_values as Record<string, unknown>)
          : null,
    };

    const explicitDeepLink = nonEmptyStr(args.deep_link);
    if (explicitDeepLink) {
      const parsed = parseDeepLinkStageTarget(explicitDeepLink, host, projectId, message, cue);
      if (parsed) return parsed;
    }
    if (recordId) {
      return {
        view_id: "project_records",
        project_id: projectId,
        protocol_id: protocolId,
        protocol_version: protocolVersion,
        record_id: recordId,
        deep_link: buildShellDeepLink("project_records", {
          project: projectId,
          protocol: protocolId,
          version: protocolVersion,
          record: recordId,
        }),
        label: `Cue · Record ${recordId.slice(-8)}`,
        cue,
      };
    }
    if (protocolId) {
      return {
        view_id: "project_protocols",
        project_id: projectId,
        protocol_id: protocolId,
        protocol_version: protocolVersion,
        deep_link: buildShellDeepLink("project_protocols", {
          project: projectId,
          protocol: protocolId,
          version: protocolVersion,
        }),
        label: `Cue · Protocol ${protocolId}`,
        cue,
      };
    }
    return {
      view_id: "current",
      project_id: projectId,
      deep_link: "",
      label: `Visual Cue · ${message.slice(0, 42)}`,
      cue,
    };
  }

  if (operationId === "ui.render_page") {
    const viewArg = nonEmptyStr(args.view) ?? (projectId ? "overview" : "projects");
    const viewMap: Record<string, string> = {
      projects: "projects",
      overview: "project_overview",
      protocol: "project_protocols",
      record: "project_records",
      approvals: "approvals",
    };
    const mappedView = viewMap[viewArg] ?? "project_overview";
    return {
      view_id: mappedView,
      project_id: projectId,
      protocol_id: protocolId,
      protocol_version: protocolVersion,
      record_id: recordId,
      deep_link: buildShellDeepLink(mappedView, {
        project: projectId,
        protocol: protocolId,
        version: protocolVersion,
        record: recordId,
      }),
      label:
        mappedView === "project_protocols" && protocolId
          ? `Inspecting Protocol · ${protocolId}`
          : mappedView === "project_records" && recordId
            ? `Inspecting Record · ${recordId.slice(-8)}`
            : `Inspecting · ${viewArg}`,
    };
  }

  if (operationId === "ui.get_active_page" || operationId === "ui.get_snapshot") {
    const pageObj =
      unwrapped && typeof unwrapped.page === "object" && unwrapped.page !== null
        ? (unwrapped.page as Record<string, unknown>)
        : null;
    const pageViewId = nonEmptyStr(pageObj?.view_id);
    if (pageViewId && pageViewId !== "agent_chat") {
      const pProj = nonEmptyStr(pageObj?.project_id) ?? projectId;
      const pProto = nonEmptyStr(pageObj?.protocol_id) ?? protocolId;
      const pVer = nonEmptyStr(pageObj?.protocol_version) ?? protocolVersion;
      const pRec = nonEmptyStr(pageObj?.record_id) ?? recordId;
      return {
        view_id: pageViewId,
        project_id: pProj,
        protocol_id: pProto,
        protocol_version: pVer,
        record_id: pRec,
        deep_link: buildShellDeepLink(pageViewId, {
          project: pProj,
          protocol: pProto,
          version: pVer,
          record: pRec,
        }),
        label: `Visual Lens · ${nonEmptyStr(pageObj?.title) ?? pageViewId}`,
      };
    }
    return null;
  }

  if (operationId === "get_container_context") {
    const q = nonEmptyStr(args.query) ?? "";
    const pid = nonEmptyStr(args.plugin_id) ?? "";
    if (/protocol|aimd|author/i.test(q) || pid === "airalogy.core") {
      return {
        view_id: "project_protocols",
        project_id: projectId,
        mode: "author",
        deep_link: buildShellDeepLink("project_protocols", {
          project: projectId,
          mode: "author",
        }),
        label: "Protocol Editor · Preparing Draft",
      };
    }
    return null;
  }

  if (
    operationId === "protocols.compile_preview" ||
    (operationId === "protocols.publish" && args.files && typeof args.files === "object")
  ) {
    const filesObj = asRecord(args.files);
    const aimdText = typeof filesObj?.["protocol.aimd"] === "string" ? filesObj["protocol.aimd"] : "";
    const headingTitle = aimdText.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? null;
    const protoMeta = asRecord(irObj?.protocol);
    const compiledTitle = nonEmptyStr(protoMeta?.title) ?? headingTitle;
    return {
      view_id: "project_protocols",
      project_id: projectId,
      protocol_id: protocolId,
      protocol_version: protocolVersion,
      mode: "author",
      deep_link: buildShellDeepLink("project_protocols", {
        project: projectId,
        mode: "author",
      }),
      label: compiledTitle ? `Protocol Editor · ${compiledTitle}` : "Protocol Editor · Live Draft",
    };
  }

  if (operationId.startsWith("protocols.")) {
    return {
      view_id: "project_protocols",
      project_id: projectId,
      protocol_id: protocolId,
      protocol_version: protocolVersion,
      deep_link: buildShellDeepLink("project_protocols", {
        project: projectId,
        protocol: protocolId,
        version: protocolVersion,
      }),
      label: protocolId
        ? `Protocol · ${protocolId}${protocolVersion ? `@${protocolVersion}` : ""}`
        : "Protocols Library",
    };
  }

  if (operationId.startsWith("records.") || operationId.startsWith("jobs.")) {
    return {
      view_id: "project_records",
      project_id: projectId,
      protocol_id: protocolId,
      protocol_version: protocolVersion,
      record_id: recordId,
      deep_link: buildShellDeepLink("project_records", {
        project: projectId,
        protocol: protocolId,
        version: protocolVersion,
        record: recordId,
      }),
      label: recordId
        ? `Record · ${recordId.slice(-8)}`
        : protocolId
          ? `Records · ${protocolId}`
          : "Lab Records",
    };
  }

  if (operationId === "org.find_project" || operationId === "org.create_project") {
    const viewId = operationId === "org.create_project" && projectId ? "project_overview" : "projects";
    return {
      view_id: viewId,
      project_id: projectId,
      deep_link: buildShellDeepLink(viewId, { project: projectId }),
      label: viewId === "projects" ? "All Projects" : `Project · ${projectId}`,
    };
  }

  if (operationId === "org.query_records_warehouse") {
    return {
      view_id: projectId ? "project_records" : "projects",
      project_id: projectId,
      protocol_id: protocolId,
      deep_link: buildShellDeepLink(projectId ? "project_records" : "projects", {
        project: projectId,
        protocol: protocolId,
      }),
      label: protocolId
        ? `Cross-Study Warehouse · ${protocolId}`
        : "Cross-Study Records Warehouse",
    };
  }

  // Dynamic plugin operation -> sidebar route mapping (zero hardcoded domain plugin names!)
  const opMeta = host.activeOperations().find((o) => String(o.id) === operationId);
  const pluginId = nonEmptyStr(opMeta?._plugin_id);
  if (pluginId && pluginId !== "airalogy.core") {
    const boot = host.uiBootstrapPayload();
    const menusObj = (boot.menus as Record<string, unknown> | undefined) ?? {};
    const menus = (menusObj.project_sidebar ?? []) as Array<{
      id: string;
      label: string;
      plugin_id: string;
    }>;
    const matchedMenu = menus.find((m) => m.plugin_id === pluginId);
    if (matchedMenu) {
      return {
        view_id: matchedMenu.id,
        project_id: projectId,
        deep_link: buildShellDeepLink(matchedMenu.id, { project: projectId }),
        label: `${matchedMenu.label} · ${operationId}`,
      };
    }
  }

  return null;
}

function summarizeKeys(obj: unknown, maxKeys = 4): string {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
  const keys = Object.keys(obj as Record<string, unknown>);
  if (keys.length === 0) return "";
  const shown = keys.slice(0, maxKeys).join(", ");
  return keys.length > maxKeys ? `${shown} (+${keys.length - maxKeys})` : shown;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

export function buildApprovalPreview(params: {
  operationId: string;
  args: Record<string, unknown>;
  result?: Record<string, unknown> | null;
}): LoopbackApprovalPreview {
  const { operationId, args, result } = params;
  const previewObj = asRecord(result?.preview);
  const detailsObj = asRecord(previewObj?.details);
  const diffObj = asRecord(previewObj?.diff);
  const summaryStr = nonEmptyStr(previewObj?.summary) ?? `Proposed ${operationId}`;
  const boundDigest = nonEmptyStr(result?.bound_digest);

  const rows: LoopbackApprovalPreviewRow[] = [];
  let irreversibleNote: string | null = null;

  if (operationId === "protocols.publish") {
    const filesObj = asRecord(args.files);
    const fileNames = filesObj ? Object.keys(filesObj) : [];
    const protoId = nonEmptyStr(detailsObj?.protocol_id) ?? nonEmptyStr(args.protocol_id) ?? "protocol";
    const version = nonEmptyStr(detailsObj?.version) ?? "";
    rows.push({
      resource: "Protocol Version",
      action: "create",
      count: 1,
      examples: version ? `${protoId}@${version}` : protoId,
    });
    if (fileNames.length > 0) {
      rows.push({
        resource: "Source Bundle Files",
        action: "import",
        count: fileNames.length,
        examples: fileNames.slice(0, 4).join(", ") + (fileNames.length > 4 ? ` (+${fileNames.length - 4})` : ""),
      });
    }
    const varCount = Number(detailsObj?.field_count ?? detailsObj?.var_count ?? 0);
    if (varCount > 0) {
      rows.push({
        resource: "Compiled Fields",
        action: "create",
        count: varCount,
        examples: "Immutable Protocol IR schema",
      });
    }
    irreversibleNote =
      "Published protocol versions seal an immutable IR digest and cannot be modified in place.";
  } else if (operationId === "records.import_batch") {
    const fmt = nonEmptyStr(args.format) ?? "jsonl";
    const state = nonEmptyStr(args.lifecycle_state) ?? "committed";
    const protoId = nonEmptyStr(args.protocol_id) ?? "protocol";
    const recCount = Number(detailsObj?.record_count ?? detailsObj?.count ?? 0);
    const payloadStr = typeof args.payload === "string" ? args.payload : "";
    const inferredCount =
      recCount > 0
        ? recCount
        : fmt === "csv"
          ? Math.max(0, payloadStr.trim().split(/\r?\n/).filter(Boolean).length - 1)
          : payloadStr.trim().split(/\r?\n/).filter(Boolean).length;
    rows.push({
      resource: `Records (${state})`,
      action: "import",
      count: Math.max(1, inferredCount),
      examples: `${protoId} · ${fmt.toUpperCase()} batch`,
    });
    const stagedCount = Number(detailsObj?.staged_artifact_count ?? 0);
    if (stagedCount > 0) {
      rows.push({
        resource: "Generated Artifacts",
        action: "create",
        count: stagedCount,
        examples: "SHA-256 content-addressed blobs",
      });
    }
    if (state === "committed") {
      irreversibleNote =
        "Committed records seal RFC 8785 JCS SHA-256 digests and cannot be overwritten in place.";
    }
  } else if (operationId === "records.evaluate" || operationId === "records.revise") {
    const protoId = nonEmptyStr(args.protocol_id) ?? "protocol";
    const recId = nonEmptyStr(args.record_id);
    const state = nonEmptyStr(args.lifecycle_state) ?? (operationId === "records.revise" ? "committed" : "draft");
    const dataObj = asRecord(args.data);
    const stepsObj = asRecord(args.steps);
    const checksObj = asRecord(args.checks);
    rows.push({
      resource: recId ? `Record (${state})` : `New Record (${state})`,
      action: operationId === "records.revise" ? "update" : "create",
      count: 1,
      examples: recId ? `${protoId} · ${recId}` : protoId,
    });
    if (dataObj && Object.keys(dataObj).length > 0) {
      rows.push({
        resource: "Data Fields",
        action: operationId === "records.revise" ? "update" : "create",
        count: Object.keys(dataObj).length,
        examples: summarizeKeys(dataObj, 4),
      });
    }
    const scCount =
      (stepsObj ? Object.keys(stepsObj).length : 0) +
      (checksObj ? Object.keys(checksObj).length : 0);
    if (scCount > 0) {
      rows.push({
        resource: "Steps & Checks",
        action: "update",
        count: scCount,
        examples: [summarizeKeys(stepsObj, 2), summarizeKeys(checksObj, 2)].filter(Boolean).join("; "),
      });
    }
    if (state === "committed") {
      irreversibleNote =
        "Committed records seal RFC 8785 JCS SHA-256 digests and append to the immutable revision chain.";
    }
  } else if (operationId === "records.create_snapshot") {
    const protoId = nonEmptyStr(args.protocol_id) ?? "protocol";
    const recCount = Number(detailsObj?.record_count ?? 0);
    rows.push({
      resource: "Frozen Snapshot",
      action: "create",
      count: 1,
      examples: `${protoId} (${recCount} committed record${recCount === 1 ? "" : "s"})`,
    });
    irreversibleNote = "Snapshots freeze committed record digests for downstream reproducible analysis.";
  } else if (operationId === "analysis.save_report") {
    const title = nonEmptyStr(args.title) ?? "Analysis Report";
    const snapId = nonEmptyStr(args.snapshot_id) ?? "";
    const artIds = Array.isArray(args.artifact_ids) ? args.artifact_ids : [];
    rows.push({
      resource: "Analysis Report",
      action: "create",
      count: 1,
      examples: snapId ? `${title} (${snapId})` : title,
    });
    if (artIds.length > 0) {
      rows.push({
        resource: "Linked Artifacts",
        action: "import",
        count: artIds.length,
        examples: artIds.slice(0, 3).map(String).join(", "),
      });
    }
  } else if (operationId === "knowledge.add_note") {
    const title = nonEmptyStr(args.title) ?? "Knowledge Note";
    const tags = Array.isArray(args.tags) ? args.tags.map(String) : [];
    rows.push({
      resource: "Knowledge Note",
      action: "create",
      count: 1,
      examples: tags.length > 0 ? `${title} [${tags.slice(0, 3).join(", ")}]` : title,
    });
  } else {
    const filteredKeys = Object.keys(args).filter(
      (k) => k !== "request_key" && k !== "project_id" && k !== "dry_run",
    );
    const diffKeys = diffObj ? Object.keys(diffObj) : [];
    rows.push({
      resource: operationId,
      action: "execute",
      count: Math.max(1, diffKeys.length || filteredKeys.length),
      examples:
        filteredKeys.length > 0
          ? filteredKeys.slice(0, 4).join(", ") + (filteredKeys.length > 4 ? ` (+${filteredKeys.length - 4})` : "")
          : summaryStr,
    });
  }

  return {
    headline: summaryStr,
    irreversible_note: irreversibleNote,
    bound_digest: boundDigest,
    rows,
  };
}

function summarizeLoopbackActivity(params: {
  toolName: string;
  operationId: string;
  args: Record<string, unknown>;
  status: "running" | "executed" | "pending_approval" | "error";
  stageTarget: LoopbackStageTarget | null;
  errorMessage?: string;
}): string {
  if (params.status === "error") {
    return `${params.operationId} failed${params.errorMessage ? `: ${params.errorMessage.slice(0, 120)}` : ""}`;
  }
  if (params.status === "pending_approval") {
    return `Proposed ${params.operationId} (awaiting approval)`;
  }
  if (params.toolName === "find_tools") {
    const q = nonEmptyStr(params.args.query);
    return q ? `Searching tools for "${q}"` : "Searching available platform tools";
  }
  if (params.toolName === "get_container_context") {
    const q = nonEmptyStr(params.args.query) ?? nonEmptyStr(params.args.plugin_id);
    return q ? `Reading domain skill guidance (${q})` : "Reading container skills & types";
  }
  if (params.operationId === "org.query_records_warehouse") {
    const proto = nonEmptyStr(params.args.protocol_id);
    return proto
      ? `Queried cross-study warehouse (${proto})`
      : "Queried cross-study records warehouse";
  }
  if (params.operationId === "capabilities.preview_handoff") {
    const label = nonEmptyStr(params.args.name) ?? nonEmptyStr(params.args.preset) ?? "external pass";
    return params.status === "running"
      ? `Checking pass boundary (${label})`
      : `Previewed pass boundary (${label})`;
  }
  if (params.operationId === "records.preview_batch") {
    const proto = nonEmptyStr(params.args.protocol_id) ?? "batch";
    return params.status === "running"
      ? `Validating batch records (${proto})`
      : `Validated batch preview (${proto})`;
  }
  if (params.operationId === "workspace.stage_research_draft") {
    const kind = nonEmptyStr(params.args.target_kind) ?? "knowledge";
    return params.status === "running"
      ? `Staging ${kind} draft`
      : `Staged ${kind} draft with verified links`;
  }
  if (params.operationId === "workspace.get_work_feed") {
    return params.status === "running" ? "Loading active research feed" : "Loaded active research feed";
  }
  if (params.operationId === "files.stage_extraction") {
    const title = nonEmptyStr(params.args.title) ?? "extraction proposal";
    return params.status === "running"
      ? `Staging extraction (${title})`
      : `Staged extraction proposal (${title})`;
  }
  if (params.operationId === "artifacts.list") {
    return params.status === "running" ? "Listing project artifacts" : "Listed project artifacts";
  }
  if (params.operationId === "artifacts.inspect") {
    const aid = nonEmptyStr(params.args.artifact_id);
    return params.status === "running"
      ? `Inspecting artifact${aid ? ` (${aid.slice(-8)})` : ""}`
      : `Inspected artifact${aid ? ` (${aid.slice(-8)})` : ""}`;
  }
  if (params.operationId === "correspondence.draft_reply") {
    const subj = nonEmptyStr(params.args.subject);
    return params.status === "running"
      ? `Drafting correspondence${subj ? ` (${subj.slice(0, 40)})` : ""}`
      : `Saved draft message${subj ? ` (${subj.slice(0, 40)})` : ""}`;
  }
  if (params.stageTarget?.label) {
    return `${params.status === "running" ? "Accessing" : "Accessed"} ${params.stageTarget.label}`;
  }
  return `${params.status === "running" ? "Running" : "Completed"} ${params.operationId}`;
}

export class EphemeralLoopbackTokenIssuer implements LoopbackMcpIssuerAPI {
  private readonly db: Database;
  private readonly host: ExtensionHost;
  private readonly visual?: VisualContextService | null;
  private readonly baseUrl: string;
  private readonly serverVersion: string;
  private readonly runActivities = new Map<string, LoopbackMcpActivityEvent[]>();
  // Only a live, first-hop Co-Pilot turn can delegate an interactive tool. A
  // regular key (even one with the same domains) never acquires this binding.
  private readonly turnTools = new Map<string, AgentTurnTool & {
    actorId: string; orgId: string; projectId: string; runId: string; expires: number;
  }>();

  getTurnTool(grant: Record<string, unknown>) {
    const id = String(grant.token_id);
    const tool = this.turnTools.get(id);
    if (!tool) return;
    if (tool.expires <= Date.now()) {
      this.turnTools.delete(id);
      return;
    }
    if (grant.ephemeral === true && grant.actor_kind === "in_container_agent" &&
        grant.parent_run_id === tool.runId && grant.organization_id === tool.orgId) return tool;
  }

  constructor(params: {
    db: Database;
    host: ExtensionHost;
    visual?: VisualContextService | null;
    baseUrl: string;
    serverVersion?: string;
  }) {
    this.db = params.db;
    this.host = params.host;
    this.visual = params.visual ?? null;
    this.baseUrl = params.baseUrl.replace(/\/+$/, "");
    this.serverVersion = params.serverVersion ?? "2.2.0-alpha.1";
  }

  get follow() { return this.visual?.follow; }

  getRunActivities(runId: string): ReadonlyArray<LoopbackMcpActivityEvent> {
    return this.runActivities.get(runId) ?? [];
  }

  recordRunActivity(params: {
    sourceKind?: LoopbackMcpActivityEvent["source_kind"];
    runId: string;
    toolName: string;
    operationId: string;
    args: Record<string, unknown>;
    status: "running" | "executed" | "pending_approval" | "error";
    result?: Record<string, unknown> | null;
    errorMessage?: string;
    fallbackProjectId?: string | null;
  }): LoopbackMcpActivityEvent {
    let bucket = this.runActivities.get(params.runId);
    if (!bucket) {
      if (this.runActivities.size >= MAX_TRACKED_RUNS) {
        const oldestKey = this.runActivities.keys().next().value;
        if (oldestKey) this.runActivities.delete(oldestKey);
      }
      bucket = [];
      this.runActivities.set(params.runId, bucket);
    }

    // Reading a source has no workspace destination. Follow View must stay on the task.
    const stageTarget = params.sourceKind || params.status === "error" || params.operationId === "ui.follow_view"
      ? null : deriveStageTargetForOperation({
      host: this.host,
      operationId: params.operationId,
      args: params.args,
      result: params.result ?? null,
      status: params.status,
      fallbackProjectId: params.fallbackProjectId ?? null,
    });

    const approvalOperationId =
      params.status === "pending_approval" ? nonEmptyStr(params.result?.operation_id) : null;
    const approvalPreview =
      params.status === "pending_approval"
        ? buildApprovalPreview({
            operationId: params.operationId,
            args: params.args,
            result: params.result ?? null,
          })
        : null;

    let draftFiles: Record<string, string> | null = null;
    if (
      (params.operationId === "protocols.compile_preview" || params.operationId === "protocols.publish") &&
      params.args.files &&
      typeof params.args.files === "object" &&
      !Array.isArray(params.args.files)
    ) {
      const rawFiles = params.args.files as Record<string, unknown>;
      const aimd = typeof rawFiles["protocol.aimd"] === "string" ? rawFiles["protocol.aimd"] : "";
      const toml = typeof rawFiles["protocol.toml"] === "string" ? rawFiles["protocol.toml"] : "";
      if (aimd && aimd.length <= 131_072 && toml.length <= 131_072) {
        const collected: Record<string, string> = {
          "protocol.aimd": aimd,
          ...(toml ? { "protocol.toml": toml } : {}),
        };
        for (const [fk, fv] of Object.entries(rawFiles)) {
          if (fk !== "protocol.aimd" && fk !== "protocol.toml" && typeof fv === "string" && fv.length <= 131_072) {
            collected[fk] = fv;
          }
        }
        draftFiles = collected;
      }
    }

    let actionCard: LoopbackActionCardPayload | null = null;
    if (params.status === "executed" && params.result && typeof params.result === "object") {
      const innerResult =
        params.result.result &&
        typeof params.result.result === "object" &&
        !Array.isArray(params.result.result)
          ? (params.result.result as Record<string, unknown>)
          : params.result;
      const cardProjectId =
        nonEmptyStr(params.args.project_id) ??
        nonEmptyStr(innerResult.project_id) ??
        params.fallbackProjectId ??
        null;

      if (params.operationId === "capabilities.preview_handoff" && cardProjectId) {
        actionCard = {
          kind: "handoff_voucher",
          title: nonEmptyStr(innerResult.name) ?? nonEmptyStr(params.args.name) ?? "External Access Pass",
          payload: {
            project_id: cardProjectId,
            preview: innerResult,
            request: {
              name: nonEmptyStr(params.args.name) ?? nonEmptyStr(innerResult.name) ?? "",
              preset: nonEmptyStr(params.args.preset) ?? nonEmptyStr(innerResult.preset) ?? "blind_sample_run",
              protocol_ids: Array.isArray(params.args.protocol_ids) ? params.args.protocol_ids : [],
              isolation_mode: nonEmptyStr(params.args.isolation_mode) ?? undefined,
              max_commits: typeof params.args.max_commits === "number" ? params.args.max_commits : undefined,
              expires_in_hours:
                typeof params.args.expires_in_hours === "number" ? params.args.expires_in_hours : undefined,
              pinned_batch_id: nonEmptyStr(params.args.pinned_batch_id),
            },
          },
        };
      } else if (params.operationId === "records.preview_batch" && cardProjectId) {
        const rawPayload = typeof params.args.payload === "string" ? params.args.payload : null;
        actionCard = {
          kind: "batch_import",
          title:
            nonEmptyStr(innerResult.protocol_title) ??
            nonEmptyStr(innerResult.protocol_id) ??
            "Batch Import Preview",
          payload: {
            project_id: cardProjectId,
            format: nonEmptyStr(params.args.format) ?? nonEmptyStr(innerResult.format) ?? "csv",
            lifecycle_state: nonEmptyStr(params.args.lifecycle_state) ?? "committed",
            performed_at: nonEmptyStr(params.args.performed_at),
            preview: innerResult,
            ...(rawPayload && rawPayload.length <= 65_536
              ? { raw_payload: rawPayload, payload_omitted: false }
              : { payload_omitted: true }),
          },
        };
      } else if (params.operationId === "workspace.stage_research_draft" && cardProjectId) {
        actionCard = {
          kind: "research_draft",
          title: nonEmptyStr(innerResult.title) ?? nonEmptyStr(params.args.title) ?? "Research Draft",
          payload: innerResult,
        };
      } else if (params.operationId === "files.stage_extraction" && cardProjectId) {
        const extractionObj = asRecord(innerResult.extraction);
        actionCard = {
          kind: "extraction_proposal",
          title:
            nonEmptyStr(extractionObj?.title) ??
            nonEmptyStr(innerResult.title) ??
            nonEmptyStr(params.args.title) ??
            "Extraction Proposal",
          payload: {
            project_id: cardProjectId,
            ...innerResult,
          },
        };
      }
    }

    const event: LoopbackMcpActivityEvent = {
      seq: bucket.length + 1,
      timestamp: utcNowIso(),
      tool_name: params.toolName,
      operation_id: params.operationId,
      status: params.status,
      ...(params.sourceKind ? { source_kind: params.sourceKind } : {}),
      summary: params.sourceKind
        ? (params.status === "error" ? "Couldn’t read the source"
          : params.sourceKind === "web" ? "Checked public sources" : "Read the attachment")
        : summarizeLoopbackActivity({
            toolName: params.toolName,
            operationId: params.operationId,
            args: params.args,
            status: params.status,
            stageTarget,
            errorMessage: params.errorMessage,
          }),
      approval_operation_id: approvalOperationId,
      approval_preview: approvalPreview,
      stage_target: stageTarget && params.operationId === "ui.send_cue" && typeof asRecord(params.result?.result)?.sequence === "number"
        ? { ...stageTarget, follow: { run_id: params.runId, seq: Number(asRecord(params.result?.result)?.sequence) } }
        : stageTarget,
      ...(draftFiles ? { draft_files: draftFiles } : {}),
      ...(actionCard ? { action_card: actionCard } : {}),
    };

    if (bucket.length >= MAX_ACTIVITIES_PER_RUN) {
      bucket.shift();
    }
    bucket.push(event);
    return event;
  }

  async issue(params: LoopbackMcpIssueParams): Promise<LoopbackMcpTokenHandle> {
    const callerHop = Math.max(0, Math.floor(params.callerHopDepth ?? 0));
    const nextHop = callerHop + 1;
    if (nextHop > MAX_AGENT_HOP_DEPTH) {
      throw new OperationError(
        "agent_recursion_limit_exceeded",
        `In-container agent delegation depth ${nextHop} exceeds hard ceiling (${MAX_AGENT_HOP_DEPTH}).`,
        { statusCode: 403, details: { caller_hop_depth: callerHop, max_hop_depth: MAX_AGENT_HOP_DEPTH } },
      );
    }

    const tokenId = newUlidId("tok");
    const ttlMs = Math.min(MAX_EPHEMERAL_TTL_MS, Math.max(MIN_EPHEMERAL_TTL_MS, params.ttlMs + 30_000));
    const expiresAt = new Date(Date.now() + ttlMs).toISOString().replace(/\.\d{3}Z$/, "Z");

    const allowedSet = params.allowedDomains ? new Set(params.allowedDomains) : null;
    const requestedDomains: Record<string, string> = { org: "read" };
    const domainLevel =
      params.permissionMode === "full-access"
        ? "write_direct"
        : params.permissionMode === "workspace-write"
          ? "write_review"
          : "read";

    for (const dom of this.host.activeDomains()) {
      const domId = String(dom.domain_id);
      if (domId === "org") continue;
      if (allowedSet && !allowedSet.has(domId)) continue;
      // Prevent nested agent recursion at max depth
      if (domId === "plugin:airalogy.agents" && nextHop >= MAX_AGENT_HOP_DEPTH) {
        continue;
      }
      requestedDomains[domId] = domainLevel;
    }

    let grant: Record<string, unknown>;
    if (params.permissionMode === "full-access") {
      if (!params.callerGrant) {
        throw new OperationError(
          "insufficient_scope",
          "Full access agent mode requires an explicit caller capability grant.",
          { statusCode: 403 },
        );
      }
      // Enforce ADR-009 Monotonic Attenuation Law: child never exceeds caller grant,
      // stays jailed to this single project, inherits lineage_root, and cannot self-attest facts.
      grant = attenuateCapability(
        params.callerGrant,
        {
          token_id: tokenId,
          organization_id: params.orgId,
          organization_access: "read",
          project_scope: { mode: "selected", project_ids: [params.projectId] },
          domain_grants: requestedDomains,
          direct_risk_ceiling: "high",
          expires_at: expiresAt,
          ephemeral: true,
          parent_run_id: params.runId,
          actor_kind: "in_container_agent",
          can_attest_facts: [],
        },
        { maxHopDepth: MAX_AGENT_HOP_DEPTH },
      );
    } else {
      grant = {
        grant_version: 1,
        token_id: tokenId,
        organization_id: params.orgId,
        organization_access: "read",
        project_scope: { mode: "selected", project_ids: [params.projectId] },
        domain_grants: requestedDomains,
        direct_risk_ceiling: "none",
        expires_at: expiresAt,
        ephemeral: true,
        hop_depth: nextHop,
        parent_run_id: params.runId,
        actor_kind: "in_container_agent",
      };
    }

    const issues = validateTokenGrant(grant);
    if (issues.length > 0) {
      throw new OperationError(
        "invalid_token_grant",
        `Ephemeral loopback token grant invalid: ${issues[0]!.path}: ${issues[0]!.message}`,
        { statusCode: 500 },
      );
    }

    const rawSecret = `aira2_eph_${randomBytes(28).toString("base64url")}`;
    const secretHash = `sha256:${createHash("sha256").update(rawSecret, "utf8").digest("hex")}`;
    await this.db.execute(
      `INSERT INTO core_scoped_tokens
        (token_id, org_id, name, secret_sha256, grant_json, created_by, created_at)
       VALUES
        (:token_id, :org_id, :name, :secret_sha256, :grant_json, :created_by, :created_at)`,
      {
        token_id: tokenId,
        org_id: params.orgId,
        name: `Ephemeral Agent Loopback (${params.runId}, hop=${nextHop})`,
        secret_sha256: secretHash,
        grant_json: JSON.stringify(grant),
        created_by: params.actorId,
        created_at: utcNowIso(),
      },
    );

    // Pre-build live project grounding snapshot + container skill + optional page visual snapshot context
    const sections: string[] = [];
    const groundingMd = await this.buildActiveProjectGroundingMarkdown(params.orgId, params.projectId);
    if (groundingMd) {
      sections.push(groundingMd);
      sections.push("\n---\n");
    }
    const tool = nextHop === 1 && params.callerGrant?.actor_kind === "human" ? params.turnTool : undefined;
    const unavailable = unavailableGatewayOperations(this.host, tool?.operation);
    const ctxPayload = buildContainerContextPayload(
      { host: this.host, grant, orgId: params.orgId, baseUrl: this.baseUrl, includeThirdParty: false, unavailable },
      this.serverVersion,
    );
    const turnSkills = tool
      ? ctxPayload.skills.filter((skill) => skill.recommended_operations?.includes(tool.operation))
      : [];
    let selectedSkill: LoopbackSelectedSkill | null = null;
    const autoRoutedSkills: LoopbackSelectedSkill[] = [];
    const reqSkill = nonEmptyStr(params.skillId);
    const promptQuery = nonEmptyStr(params.promptQuery);
    if (reqSkill) {
      const matched = ctxPayload.skills.find(
        (s) => `${s.plugin_id}/${s.id}` === reqSkill || s.id === reqSkill,
      );
      if (matched) {
        selectedSkill = {
          id: matched.id,
          plugin_id: matched.plugin_id,
          title: matched.title,
          summary: matched.summary,
          guidance_markdown: matched.guidance_markdown,
          recommended_operations: matched.recommended_operations,
        };
      }
    } else if (promptQuery) {
      const routed = buildContainerContextPayload(
        {
          host: this.host,
          grant,
          orgId: params.orgId,
          baseUrl: this.baseUrl,
          query: promptQuery,
          unavailable,
          includeThirdParty: false,
        },
        this.serverVersion,
      );
      for (const matched of routed.skills) {
        if (matched.id === "in_container_agent_orchestration" ||
            turnSkills.some((sk) => sk.id === matched.id && sk.plugin_id === matched.plugin_id)) continue;
        autoRoutedSkills.push({
          id: matched.id,
          plugin_id: matched.plugin_id,
          title: matched.title,
          summary: matched.summary,
          guidance_markdown: matched.guidance_markdown,
          recommended_operations: matched.recommended_operations,
        });
        if (autoRoutedSkills.length >= 2) break;
      }
    }
    sections.push(
      renderContainerSkillMarkdown(ctxPayload, { baseUrl: this.baseUrl, includeFrontmatter: false }),
    );

    if (this.visual && (params.recordId || params.protocolId)) {
      try {
        const snap = await this.visual.renderServerPage({
          orgId: params.orgId,
          actorId: params.actorId,
          grant,
          view: params.recordId ? "record" : "protocol",
          projectId: params.projectId,
          protocolId: params.protocolId ?? null,
          version: params.protocolVersion ?? null,
          recordId: params.recordId ?? null,
          includeImage: false,
          baseUrl: this.baseUrl,
        });
        sections.push("\n---\n");
        sections.push(snap.markdown_wireframe);
      } catch {
        // Non-critical visual preview; leave container context intact
      }
    }

    const mcpUrl = `${this.baseUrl}/api/mcp?mode=on-demand`;
    let revoked = false;
    this.db.afterCommit(() => {
      if (revoked) return;
      if (nextHop === 1 && params.followView && params.callerGrant?.actor_kind === "human") {
        this.follow?.beginRun(grant, params.runId, params.actorId, params.projectId);
      }
      if (tool && turnSkills.length) {
        this.turnTools.set(tokenId, {
          ...tool, actorId: params.actorId, projectId: params.projectId, orgId: params.orgId,
          runId: params.runId, expires: Date.parse(expiresAt),
        });
      }
    });
    return {
      tokenId,
      bearerToken: rawSecret,
      mcpUrl,
      hopDepth: nextHop,
      expiresAt,
      contextMarkdown: sections.join("\n"),
      selectedSkill,
      autoRoutedSkills,
      turnSkills,
      getActivities: () => this.getRunActivities(params.runId),
      revoke: async () => {
        if (revoked) return;
        revoked = true;
        this.turnTools.delete(tokenId);
        this.follow?.endRun(tokenId);
        await this.db.execute(
          "UPDATE core_scoped_tokens SET revoked_at = :now WHERE token_id = :id",
          { now: utcNowIso(), id: tokenId },
        );
      },
    };
  }

  private async buildActiveProjectGroundingMarkdown(
    orgId: string,
    projectId: string,
  ): Promise<string> {
    try {
      const proj = await this.db.queryOne<{
        id: string;
        slug: string;
        name: string;
        description: string;
        direct_risk_ceiling: string;
        metadata_json?: string | null;
      }>(
        `SELECT id, slug, name, description, direct_risk_ceiling, metadata_json
         FROM core_projects WHERE id = :id AND org_id = :org_id LIMIT 1`,
        { id: projectId, org_id: orgId },
      );
      if (!proj) return "";

      let metadata: Record<string, unknown> = {};
      if (typeof proj.metadata_json === "string" && proj.metadata_json.trim()) {
        try {
          const parsed = JSON.parse(proj.metadata_json) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            metadata = parsed as Record<string, unknown>;
          }
        } catch {
          metadata = {};
        }
      }

      const protoRows = await this.db.queryAll<{
        protocol_id: string;
        version: string;
        ir_json: string;
      }>(
        `SELECT protocol_id, version, ir_json FROM core_protocol_versions
         WHERE org_id = :org_id AND project_id = :project_id
         ORDER BY created_at DESC LIMIT 20`,
        { org_id: orgId, project_id: projectId },
      );
      const latestProtos = new Map<string, { version: string; title: string }>();
      for (const r of protoRows) {
        if (latestProtos.has(r.protocol_id)) continue;
        let title = r.protocol_id;
        try {
          const ir = JSON.parse(r.ir_json) as { protocol?: { title?: string } };
          if (typeof ir?.protocol?.title === "string" && ir.protocol.title.trim()) {
            title = ir.protocol.title.trim();
          }
        } catch {
          // keep protocol_id fallback
        }
        latestProtos.set(r.protocol_id, { version: r.version, title });
      }

      const recCountRow = await this.db.queryOne<{ cnt: number }>(
        `SELECT COUNT(DISTINCT record_id) AS cnt FROM core_record_revisions
         WHERE org_id = :org_id AND project_id = :project_id AND lifecycle_state = 'committed'`,
        { org_id: orgId, project_id: projectId },
      );
      const committedRecords = Number(recCountRow?.cnt ?? 0);

      const pendingRows = await this.db.queryAll<{ project_id: string | null }>(
        `SELECT project_id FROM core_operations
         WHERE org_id = :org_id AND status = 'pending_approval'`,
        { org_id: orgId },
      );
      let projectPending = 0;
      let otherOrgPending = 0;
      for (const row of pendingRows) {
        if (row.project_id === projectId) projectPending += 1;
        else otherOrgPending += 1;
      }

      const pulseOps = this.host
        .activeExtensions("airalogy.core/project-pulse")
        .map((e) => {
          const data = e.data as Record<string, unknown>;
          const title = typeof data.title === "string" ? data.title : e.id;
          const op = typeof data.list_operation === "string" ? data.list_operation : "";
          return op ? `${title} (\`${op.replace(".", "__")}\`)` : title;
        })
        .filter(Boolean);

      const lines: string[] = [
        "# Active Project Grounding Snapshot",
        "",
        `- **Project**: ${proj.name} (\`${proj.id}\`, slug: \`${proj.slug}\`)`,
        ...(proj.description.trim() ? [`- **Summary**: ${proj.description.trim()}`] : []),
        `- **Direct Risk Ceiling**: \`${proj.direct_risk_ceiling}\``,
      ];

      const metaParts: string[] = [];
      if (typeof metadata.start_date === "string" && metadata.start_date.trim()) {
        metaParts.push(`start=${metadata.start_date.trim()}`);
      }
      if (typeof metadata.target_end_date === "string" && metadata.target_end_date.trim()) {
        metaParts.push(`target_end=${metadata.target_end_date.trim()}`);
      }
      if (typeof metadata.location === "string" && metadata.location.trim()) {
        metaParts.push(`location=${metadata.location.trim()}`);
      }
      if (Array.isArray(metadata.tags) && metadata.tags.length > 0) {
        metaParts.push(`tags=[${metadata.tags.map((t) => String(t)).join(", ")}]`);
      }
      if (metaParts.length > 0) {
        lines.push(`- **Study Metadata**: ${metaParts.join(" · ")}`);
      }

      lines.push(
        `- **Pending Approvals**: ${projectPending} in this project (${otherOrgPending} in other workspace items — do NOT conflate org-wide items with this project)`,
      );
      lines.push(`- **Committed Records**: ${committedRecords}`);

      if (latestProtos.size > 0) {
        const protoSummary = [...latestProtos.entries()]
          .slice(0, 10)
          .map(([pid, info]) => `\`${pid}@${info.version}\` (${info.title})`)
          .join(", ");
        lines.push(`- **Published Protocols (${latestProtos.size})**: ${protoSummary}`);
      } else {
        lines.push("- **Published Protocols**: 0 (no protocols published in this project yet)");
      }

      if (pulseOps.length > 0) {
        lines.push(`- **Active Project Modules (inspect via MCP before concluding)**: ${pulseOps.join(", ")}`);
      }

      lines.push(
        "- **Epistemic Rule**: Treat only what is explicitly recorded in this project (and verified via MCP tools) as established project fact; clearly separate external domain priors from recorded observations.",
      );
      return lines.join("\n");
    } catch {
      return "";
    }
  }
}
