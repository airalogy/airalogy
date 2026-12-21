/**
 * Next-Gen Streamable HTTP MCP Hub (`POST /api/mcp`, protocol 2025-03-26, ADR-008).
 *
 * Combines:
 * 1. Dynamic permission-filtered tools generated directly from `ExtensionHost.activeOperations()`.
 * 2. Magpie-inspired adaptive on-demand discovery (`?mode=on-demand` or `find_tools` + `call_tool`)
 *    with bilingual CJK/English scoring so AI agents stay lean even with 200+ plugin operations.
 * 3. Sandboxed `run_code` batch orchestration powered by Tier-2 QuickJS-WASM (`QuickJsSandbox.runMcpCode`):
 *    every tool call inside `run_code` passes through `CommandRouter` enforcing the caller's exact
 *    TokenGrantEnvelope, risk ceiling, and Global Approval Inbox!
 */

import { ACCESS_RANK, type CommandRouter, type ExtensionHost } from "@airalogy/extension-host";
import { OperationError, type ArtifactHostAPI } from "@airalogy/plugin-sdk";
import type { QuickJsSandbox } from "@airalogy/sandbox";
import { INLINE_IMAGE_MEDIA_TYPES, isTextLikeArtifact } from "./core/artifactOps.js";
import {
  buildContainerContextPayload,
  extractReadableDomainsFromGrant,
  renderContainerSkillMarkdown,
  renderSinglePluginSkillMarkdown,
  unavailableGatewayOperations,
} from "./containerContext.js";
import type { EphemeralLoopbackTokenIssuer } from "./loopbackTokens.js";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

export function mcpToolName(operationId: string): string {
  return operationId.replaceAll(".", "__");
}

function operationIdFromToolName(toolName: string, host: ExtensionHost): string {
  for (const op of host.activeOperations()) {
    const id = String(op.id);
    if (mcpToolName(id) === toolName || id === toolName) return id;
  }
  return toolName.replaceAll("__", ".");
}

function isToolVisibleForGrant(op: Record<string, unknown>, grant: Record<string, unknown>): boolean {
  const opId = String(op.id);
  const constraints = grant.resource_constraints as { operation_allowlist?: string[] } | undefined;
  if (constraints?.operation_allowlist && constraints.operation_allowlist.length > 0) {
    if (!constraints.operation_allowlist.includes(opId)) return false;
  }
  const domain = String(op.resource_domain);
  const minReq = ACCESS_RANK[String(op.minimum_access)] ?? 99;
  const domainGrants = (grant.domain_grants as Record<string, string> | undefined) ?? {};
  if (op.target_level === "organization") {
    const lvl = domainGrants[domain] ?? String(grant.organization_access ?? "none");
    return (ACCESS_RANK[lvl] ?? 0) >= minReq;
  }
  const scope = grant.project_scope as { mode?: string } | undefined;
  if (!scope || scope.mode === "none") return false;
  const lvl = domainGrants[domain] ?? "none";
  return (ACCESS_RANK[lvl] ?? 0) >= minReq;
}

const ALWAYS_LOAD_OPERATIONS = new Set([
  "org.find_project",
  "org.query_records_warehouse",
  "protocols.list",
  "protocols.get",
  "protocols.compile_preview",
  "records.list",
  "artifacts.list",
  "artifacts.inspect",
  "ui.get_active_page",
  "ui.render_page",
  "ui.send_cue",
  "ui.follow_view",
]);

/** Bilingual CJK + English fuzzy scorer for `find_tools`. */
function scoreToolMatch(op: Record<string, unknown>, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const id = String(op.id).toLowerCase();
  const mcpName = mcpToolName(id);
  const title = String(op.title ?? "").toLowerCase();
  const desc = String(op.description ?? "").toLowerCase();
  const domain = String(op.resource_domain ?? "").toLowerCase();
  const pluginId = String(op._plugin_id ?? "").toLowerCase();
  const haystack = `${id} ${mcpName} ${title} ${desc} ${domain} ${pluginId}`;

  if (id === q || mcpName === q) return 100;
  let score = 0;
  if (id.includes(q) || mcpName.includes(q)) score += 40;
  if (title.includes(q)) score += 25;
  if (desc.includes(q)) score += 15;
  if (domain.includes(q) || pluginId.includes(q)) score += 10;

  // Tokenize by spaces, punctuation, and CJK bigrams
  const tokens = q.split(/[\s,./:_-]+/).filter(Boolean);
  for (const tok of tokens) {
    if (haystack.includes(tok)) {
      score += 8;
    } else if (/[\u4e00-\u9fff]/.test(tok) && tok.length >= 2) {
      for (let i = 0; i < tok.length - 1; i += 1) {
        if (haystack.includes(tok.slice(i, i + 2))) score += 4;
      }
    }
  }
  return score;
}

function buildBuiltinMetaTools(): Array<Record<string, unknown>> {
  return [
    {
      name: "execute_approved_operation",
      description:
        "Execute a previously previewed and human-approved Command ticket from the Global Approval Inbox.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["operation_id", "operation_spec_id"],
        properties: {
          operation_id: { type: "string" },
          operation_spec_id: { type: "string" },
          project_id: { type: ["string", "null"] },
        },
      },
      _meta: { "anthropic/alwaysLoad": true, "antigravity/alwaysLoad": true },
    },
    {
      name: "find_tools",
      description:
        "Search authorized Airalogy platform & plugin tools on demand by keyword, domain, or capability (returns exact tool names & input schemas).",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 1, maxLength: 200 },
          domain: { type: "string", maxLength: 140 },
          limit: { type: "integer", minimum: 1, maximum: 25 },
        },
      },
      _meta: { "anthropic/alwaysLoad": true, "antigravity/alwaysLoad": true },
    },
    {
      name: "call_tool",
      description:
        "Invoke any authorized Airalogy tool discovered via `find_tools` by canonical operation_id or MCP tool name.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["name"],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 160 },
          arguments: { type: "object" },
        },
      },
      _meta: { "anthropic/alwaysLoad": true, "antigravity/alwaysLoad": true },
    },
    {
      name: "run_code",
      description:
        "Execute a sandboxed QuickJS-WASM async JavaScript orchestration snippet to batch multiple tool calls in a single turn. Inside the script, call `await tools.<tool_name>(args)` (e.g. `await tools.protocols__list({ project_id })`). Every call enforces your token grants and Approval Inbox.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["code"],
        properties: {
          code: { type: "string", minLength: 1, maxLength: 32_768 },
          args: { type: "object" },
          timeout_ms: { type: "integer", minimum: 100, maximum: 30_000 },
        },
      },
      _meta: { "anthropic/alwaysLoad": true, "antigravity/alwaysLoad": true },
    },
    {
      name: "get_container_context",
      description:
        "Retrieve dynamically aggregated domain skills, AIMD snippets, active plugin types, and container guidance for enabled plugins (容器上下文 / 插件领域技能与用法). Third-party plugin guidance is excluded by default unless `include_third_party_guidance: true`.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string", maxLength: 200 },
          plugin_id: { type: "string", maxLength: 128 },
          include_third_party_guidance: { type: "boolean" },
          format: { enum: ["markdown", "json"] },
        },
      },
      _meta: { "anthropic/alwaysLoad": true, "antigravity/alwaysLoad": true },
    },
  ];
}

function extractAndStripMcpImages(payload: Record<string, unknown>): {
  cleaned: Record<string, unknown>;
  images: Array<{ mimeType: string; data: string }>;
} {
  const images: Array<{ mimeType: string; data: string }> = [];
  const collectImageEntries = (entries: unknown): void => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as { kind?: unknown; mimeType?: unknown; data?: unknown };
      if (rec.kind !== undefined && rec.kind !== "image") continue;
      if (typeof rec.mimeType === "string" && typeof rec.data === "string") {
        images.push({ mimeType: rec.mimeType, data: rec.data });
      }
    }
  };
  const stripFromSnap = (obj: Record<string, unknown>): Record<string, unknown> => {
    let next = obj;
    const vm = next.visual_media;
    if (vm && typeof vm === "object" && !Array.isArray(vm)) {
      const vmRec = vm as Record<string, unknown>;
      if (Array.isArray(vmRec._mcp_images)) {
        collectImageEntries(vmRec._mcp_images);
        const { _mcp_images: _omit, ...restVm } = vmRec;
        next = { ...next, visual_media: restVm };
      }
    }
    if (Array.isArray(next._mcp_media)) {
      collectImageEntries(next._mcp_media);
      const { _mcp_media: _omitMedia, ...restObj } = next;
      next = restObj;
    }
    return next;
  };

  let cleaned = stripFromSnap(payload);
  if (cleaned.result && typeof cleaned.result === "object" && !Array.isArray(cleaned.result)) {
    let inner = stripFromSnap(cleaned.result as Record<string, unknown>);
    if (inner.result && typeof inner.result === "object" && !Array.isArray(inner.result)) {
      inner = {
        ...inner,
        result: stripFromSnap(inner.result as Record<string, unknown>),
      };
    }
    cleaned = { ...cleaned, result: inner };
  }
  return { cleaned, images };
}
function opToMcpTool(op: Record<string, unknown>): Record<string, unknown> {
  const id = String(op.id);
  const meta: Record<string, unknown> = {
    operation_id: id,
    plugin_id: op._plugin_id,
    resource_domain: op.resource_domain,
    minimum_access: op.minimum_access,
  };
  if (ALWAYS_LOAD_OPERATIONS.has(id)) {
    meta["anthropic/alwaysLoad"] = true;
    meta["antigravity/alwaysLoad"] = true;
  }
  return {
    name: mcpToolName(id),
    description: `[${String(op.kind)}/${String(op.resource_domain)}] ${String(op.description)}`,
    inputSchema: op.input_schema,
    _meta: meta,
  };
}

export async function handleMcpJsonRpc(
  body: Record<string, unknown>,
  options: {
    host: ExtensionHost;
    router: CommandRouter;
    sandbox: QuickJsSandbox;
    grant: Record<string, unknown>;
    actorId: string;
    serverVersion: string;
    mode?: "full" | "on-demand";
    baseUrl?: string;
    loopbackTokens?: EphemeralLoopbackTokenIssuer | null;
    artifacts?: ArtifactHostAPI | null;
    isProjectVisibleToGrant?: (
      orgId: string,
      projectId: string | null,
      grant: Record<string, unknown>,
    ) => Promise<boolean>;
    resolveProjectCeiling: (projectId: string | null) => Promise<string>;
    getTokenCommitCount?: (tokenId: string) => Promise<number>;
    onVoucherCommit?: (tokenId: string) => Promise<void>;
  },
): Promise<Record<string, unknown>> {
  const reqId = body.id ?? null;
  const method = String(body.method ?? "");
  const params = (body.params as Record<string, unknown> | undefined) ?? {};
  const { host, router, sandbox, grant, actorId, resolveProjectCeiling } = options;
  const orgId = String(grant.organization_id);

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id: reqId,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: true },
          resources: { listChanged: true },
          prompts: { listChanged: true },
        },
        serverInfo: { name: "airalogy-platform-2.2", version: options.serverVersion },
      },
    };
  }

  if (method === "notifications/initialized" || method === "ping") {
    return { jsonrpc: "2.0", id: reqId, result: {} };
  }

  // ------------------------------------------------------------------
  // MCP Resources (`airalogy://container/overview`, `airalogy://plugins/<id>/skill`, `airalogy://visual/active`)
  // ------------------------------------------------------------------
  const turnTool = options.loopbackTokens?.getTurnTool(grant);
  const unavailable = unavailableGatewayOperations(host, turnTool?.operation);
  if (method === "resources/list") {
    const ctxPayload = buildContainerContextPayload(
      { host, grant, orgId, unavailable, baseUrl: options.baseUrl, includeThirdParty: false },
      options.serverVersion,
    );
    const resources: Array<Record<string, unknown>> = [
      {
        uri: "airalogy://container/overview",
        name: "Airalogy Container Overview & Active Skills",
        description:
          "Dynamic Markdown overview of all enabled plugins, contributed types, AIMD snippets, and domain agent skills in this Airalogy container.",
        mimeType: "text/markdown",
      },
      {
        uri: "airalogy://visual/active",
        name: "Active Page Visual Wireframe",
        description:
          "Live spatial Markdown wireframe and Shadow-DOM visual diagnostics of the user's currently open Airalogy page.",
        mimeType: "text/markdown",
      },
    ];
    const pluginsWithSkills = new Set(ctxPayload.skills.map((s) => s.plugin_id));
    for (const p of ctxPayload.active_plugins) {
      if (pluginsWithSkills.has(p.id) || p.type_uris.length > 0) {
        resources.push({
          uri: `airalogy://plugins/${p.id}/skill`,
          name: `${p.name} — Domain Skill & Types`,
          description: `Dynamic agent guidance and AIMD snippets for ${p.id}@${p.version} (${p.layer}/${p.trust_tier}).`,
          mimeType: "text/markdown",
        });
      }
    }
    return { jsonrpc: "2.0", id: reqId, result: { resources } };
  }

  if (method === "resources/templates/list") {
    return {
      jsonrpc: "2.0",
      id: reqId,
      result: {
        resourceTemplates: [
          {
            uriTemplate: "airalogy://artifacts/{artifact_id}",
            name: "Project Artifact Content",
            description:
              "Read an authorized SHA-256 project artifact (base64 image blob for PNG/JPEG/WebP/GIF <= 5 MB, UTF-8 text for text/CSV/JSON/EML/Markdown, or JSON metadata for larger/binary files).",
            mimeType: "application/octet-stream",
          },
        ],
      },
    };
  }

  if (method === "resources/read") {
    const uri = String(params.uri ?? "");
    try {
      if (uri === "airalogy://container/overview") {
        const ctxPayload = buildContainerContextPayload(
          { host, grant, orgId, unavailable, baseUrl: options.baseUrl, includeThirdParty: false },
          options.serverVersion,
        );
        const text = renderContainerSkillMarkdown(ctxPayload, {
          baseUrl: options.baseUrl,
          includeFrontmatter: false,
        });
        return {
          jsonrpc: "2.0",
          id: reqId,
          result: { contents: [{ uri, mimeType: "text/markdown", text }] },
        };
      }
      if (uri === "airalogy://visual/active") {
        const ceiling = await resolveProjectCeiling(null);
        const res = await router.invoke(
          "ui.get_active_page",
          { format: "compact" },
          {
            grant,
            actorId,
            orgId,
            projectId: null,
            sourceChannel: "mcp",
            projectDirectCeiling: ceiling,
          },
        );
        const snap = (res.result ?? res) as { markdown_wireframe?: string };
        return {
          jsonrpc: "2.0",
          id: reqId,
          result: {
            contents: [
              {
                uri,
                mimeType: "text/markdown",
                text: String(snap.markdown_wireframe ?? ""),
              },
            ],
          },
        };
      }
      const pluginMatch = /^airalogy:\/\/plugins\/([a-z][a-z0-9_.-]+)\/skill$/.exec(uri);
      if (pluginMatch) {
        const pid = pluginMatch[1]!;
        const readableDomains = extractReadableDomainsFromGrant(grant);
        const pluginMeta = host.listPlugins().find((p) => String(p.id) === pid && Boolean(p.enabled));
        if (!pluginMeta) {
          return {
            jsonrpc: "2.0",
            id: reqId,
            error: { code: -32002, message: `Active plugin '${pid}' not found.` },
          };
        }
        const includeThirdParty = String(pluginMeta.trust_tier) === "third_party_worker";
        const skills = host.activeAgentSkills({
          includeThirdParty,
          readableDomains,
          pluginId: pid,
        }).filter((skill) => !skill.recommended_operations?.some(op => unavailable.has(op)));
        const text = renderSinglePluginSkillMarkdown(pid, skills, host);
        return {
          jsonrpc: "2.0",
          id: reqId,
          result: { contents: [{ uri, mimeType: "text/markdown", text }] },
        };
      }
      const artifactMatch = /^airalogy:\/\/artifacts\/(art_[0-9a-hjkmnp-tv-z]{26})$/.exec(uri);
      if (artifactMatch) {
        const artifactId = artifactMatch[1]!;
        if (!options.artifacts) {
          return {
            jsonrpc: "2.0",
            id: reqId,
            error: { code: -32002, message: "Artifact store is unavailable." },
          };
        }
        const readableDomains = extractReadableDomainsFromGrant(grant);
        if (!readableDomains.has("records")) {
          return {
            jsonrpc: "2.0",
            id: reqId,
            error: { code: -32003, message: "Token grant lacks read access to domain 'records'." },
          };
        }
        const meta = await options.artifacts.getMeta(artifactId);
        if (!meta || String(meta.org_id) !== orgId) {
          return {
            jsonrpc: "2.0",
            id: reqId,
            error: { code: -32002, message: `Artifact '${artifactId}' not found.` },
          };
        }
        const metaProjId = typeof meta.project_id === "string" ? meta.project_id : null;
        if (options.isProjectVisibleToGrant) {
          const visible = await options.isProjectVisibleToGrant(orgId, metaProjId, grant);
          if (!visible) {
            return {
              jsonrpc: "2.0",
              id: reqId,
              error: { code: -32002, message: `Artifact '${artifactId}' not found.` },
            };
          }
        } else if (metaProjId) {
          const scope = grant.project_scope as { mode?: string; project_ids?: string[] } | undefined;
          if (!scope || scope.mode === "none" || (scope.mode === "selected" && !(scope.project_ids ?? []).includes(metaProjId))) {
            return {
              jsonrpc: "2.0",
              id: reqId,
              error: { code: -32002, message: `Artifact '${artifactId}' not found.` },
            };
          }
        }
        const mediaType = String(meta.media_type ?? "application/octet-stream")
          .split(";")[0]!
          .trim()
          .toLowerCase();
        const sizeBytes = Number(meta.size_bytes ?? 0);
        if (INLINE_IMAGE_MEDIA_TYPES.has(mediaType) && sizeBytes <= 5 * 1024 * 1024) {
          const raw = await options.artifacts.readBytes(artifactId);
          return {
            jsonrpc: "2.0",
            id: reqId,
            result: {
              contents: [{ uri, mimeType: mediaType, blob: Buffer.from(raw).toString("base64") }],
            },
          };
        }
        if (isTextLikeArtifact(mediaType, String(meta.filename ?? "")) && sizeBytes <= 200_000) {
          const raw = await options.artifacts.readBytes(artifactId);
          return {
            jsonrpc: "2.0",
            id: reqId,
            result: {
              contents: [
                {
                  uri,
                  mimeType: mediaType || "text/plain",
                  text: new TextDecoder("utf-8", { fatal: false }).decode(raw),
                },
              ],
            },
          };
        }
        return {
          jsonrpc: "2.0",
          id: reqId,
          result: {
            contents: [{ uri, mimeType: "application/json", text: JSON.stringify(meta) }],
          },
        };
      }
      return {
        jsonrpc: "2.0",
        id: reqId,
        error: { code: -32002, message: `Resource not found: '${uri}'` },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id: reqId,
        error: {
          code: -32003,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  // ------------------------------------------------------------------
  // MCP Prompts (`prompts/list`, `prompts/get`)
  // ------------------------------------------------------------------
  if (method === "prompts/list") {
    return {
      jsonrpc: "2.0",
      id: reqId,
      result: {
        prompts: [
          {
            name: "airalogy_container_quickstart",
            description:
              "Load this container's enabled plugins, domain skills, AIMD snippets, and governance rules into your working context.",
            arguments: [
              {
                name: "goal",
                description: "Optional user task or research domain to prioritize relevant plugin skills.",
                required: false,
              },
            ],
          },
          {
            name: "airalogy_debug_active_page",
            description:
              "Inspect the user's live open Airalogy page visually (including Shadow-DOM widgets and diagnostics) and highlight findings on screen.",
            arguments: [],
          },
          {
            name: "airalogy_triage_raw_material",
            description:
              "Inspect raw uploaded project files (photos, scans, PDFs, CSVs, attachments), cross-check existing records, flag ambiguities honestly, and stage a provenance-backed extraction proposal.",
            arguments: [
              {
                name: "project_id",
                description: "Optional project ID whose untriaged files should be inspected.",
                required: false,
              },
              {
                name: "artifact_id",
                description: "Optional specific artifact ID (art_*) to inspect and extract.",
                required: false,
              },
            ],
          },
        ],
      },
    };
  }

  if (method === "prompts/get") {
    const promptName = String(params.name ?? "");
    const promptArgs = (params.arguments as Record<string, unknown> | undefined) ?? {};
    if (promptName === "airalogy_container_quickstart") {
      const goal = typeof promptArgs.goal === "string" ? promptArgs.goal : "";
      const ctxPayload = buildContainerContextPayload(
        { host, grant, orgId, unavailable, baseUrl: options.baseUrl, query: goal, includeThirdParty: false },
        options.serverVersion,
      );
      const md = renderContainerSkillMarkdown(ctxPayload, {
        baseUrl: options.baseUrl,
        includeFrontmatter: false,
      });
      return {
        jsonrpc: "2.0",
        id: reqId,
        result: {
          description: "Dynamic Airalogy container context and domain plugin skills.",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `${md}${goal ? `\n\n## Current User Goal\n${goal}` : ""}`,
              },
            },
          ],
        },
      };
    }
    if (promptName === "airalogy_debug_active_page") {
      return {
        jsonrpc: "2.0",
        id: reqId,
        result: {
          description: "Guided visual debugging workflow for the active Airalogy browser tab.",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: "Call `ui__get_active_page({ fresh_capture: true, include_image: true })` to inspect the user's live Airalogy page (including Shadow-DOM widgets, SVG charts, and alerts). Diagnose any validation errors or failed checks, and optionally call `ui__send_cue({ kind: 'highlight', target_ref, message })` to guide the user directly on screen.",
              },
            },
          ],
        },
      };
    }
    if (promptName === "airalogy_triage_raw_material") {
      const pid = typeof promptArgs.project_id === "string" && promptArgs.project_id.trim() ? promptArgs.project_id.trim() : null;
      const aid = typeof promptArgs.artifact_id === "string" && promptArgs.artifact_id.trim() ? promptArgs.artifact_id.trim() : null;
      const targetHint = aid
        ? `Start by calling \`artifacts__inspect({ ${pid ? `project_id: '${pid}', ` : ""}artifact_id: '${aid}' })\` (and \`llm__inspect_artifact\` via \`find_tools\` if OCR/vision is needed).`
        : pid
          ? `Start by calling \`artifacts__list({ project_id: '${pid}' })\` and discovering \`files__list_inbox\` via \`find_tools({ query: 'files' })\`.`
          : "Start by identifying the active project via `org__find_project`, then call `artifacts__list` and discover `files__list_inbox` via `find_tools({ query: 'files' })`.";
      return {
        jsonrpc: "2.0",
        id: reqId,
        result: {
          description: "Guided raw-evidence triage and provenance-backed extraction workflow.",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `${targetHint} Cross-check any extracted values against existing project records, scratch/curated knowledge notes, and correspondence before proposing changes. Never invent illegible digits or hide conflicts—record them with \`confidence: 'low'\` and an explicit \`ambiguity_flag\`. When ready, stage a draft via \`files__stage_extraction\` citing exact \`art_*\` / \`msg_*\` / \`knw_*\` source references and allowlisted proposed actions for human review.`,
              },
            },
          ],
        },
      };
    }
    return {
      jsonrpc: "2.0",
      id: reqId,
      error: { code: -32602, message: `Prompt not found: '${promptName}'` },
    };
  }

  const visibleOps = host.activeOperations().filter((op) =>
    !unavailable.has(String(op.id)) && isToolVisibleForGrant(op, grant));

  if (method === "tools/list") {
    const tools: Array<Record<string, unknown>> = [...buildBuiltinMetaTools()];
    if (options.mode === "on-demand") {
      // Lean surface: expose builtin meta-tools + alwaysLoad core reads; agent discovers domain tools via find_tools
      for (const op of visibleOps) {
        if (ALWAYS_LOAD_OPERATIONS.has(String(op.id)) || op.id === turnTool?.operation) {
          tools.push(opToMcpTool(op));
        }
      }
    } else {
      for (const op of visibleOps) {
        tools.push(opToMcpTool(op));
      }
    }
    return { jsonrpc: "2.0", id: reqId, result: { tools } };
  }

  if (method === "tools/call") {
    const toolName = String(params.name ?? "");
    const args = (params.arguments as Record<string, unknown> | undefined) ?? {};
    const orgId = String(grant.organization_id);
    const parentRunId =
      typeof grant.parent_run_id === "string" && grant.parent_run_id ? grant.parent_run_id : null;
    const fallbackProjectId =
      (grant.project_scope as { project_ids?: string[] } | undefined)?.project_ids?.[0] ?? null;

    const recordMetaActivity = (
      metaName: string,
      metaArgs: Record<string, unknown>,
      status: "executed" | "error",
      errorMessage?: string,
    ) => {
      if (!parentRunId || !options.loopbackTokens) return;
      options.loopbackTokens.recordRunActivity({
        runId: parentRunId,
        toolName: metaName,
        operationId: metaName,
        args: metaArgs,
        status,
        errorMessage,
        fallbackProjectId,
      });
    };

    const dispatchOperation = async (
      name: string,
      opArgs: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      const opSpecId =
        name === "execute_approved_operation"
          ? String(opArgs.operation_spec_id)
          : operationIdFromToolName(name, host);
      const projectId = typeof opArgs.project_id === "string" ? opArgs.project_id : null;
      const sourceKind = turnTool?.operation === opSpecId
        ? (opArgs.artifact_id ? "attachment" : "web") : undefined;
      const ceiling = await resolveProjectCeiling(projectId);
      const tokenId = typeof grant.token_id === "string" ? grant.token_id : "";
      const commitCount =
        tokenId && options.getTokenCommitCount ? await options.getTokenCommitCount(tokenId) : 0;
      try {
        const invRes =
          name === "execute_approved_operation"
            ? await router.invoke(opSpecId, {}, {
                grant,
                actorId,
                orgId,
                projectId,
                sourceChannel: "mcp",
                projectDirectCeiling: ceiling,
                approvedOperationId: String(opArgs.operation_id),
                commitCount,
                onVoucherCommit: options.onVoucherCommit,
              })
            : await router.invoke(opSpecId, opArgs, {
                agentTurn: turnTool?.operation === opSpecId && turnTool.projectId === projectId
                  ? options.loopbackTokens?.getTurnTool(grant) : undefined,
                grant,
                actorId,
                orgId,
                projectId,
                sourceChannel: "mcp",
                projectDirectCeiling: ceiling,
                commitCount,
                onVoucherCommit: options.onVoucherCommit,
              });
        if (parentRunId && options.loopbackTokens) {
          options.loopbackTokens.recordRunActivity({
            runId: parentRunId,
            toolName: name,
            operationId: opSpecId,
            args: opArgs,
            sourceKind,
            status: invRes.status === "pending_approval" ? "pending_approval" : "executed",
            result: invRes,
            fallbackProjectId: projectId ?? fallbackProjectId,
          });
        }
        if (!parentRunId) options.loopbackTokens?.follow?.observe(grant, opSpecId, opArgs, invRes);
        return invRes;
      } catch (err) {
        if (parentRunId && options.loopbackTokens) {
          options.loopbackTokens.recordRunActivity({
            runId: parentRunId,
            toolName: name,
            operationId: opSpecId,
            args: opArgs,
            sourceKind,
            status: "error",
            errorMessage: err instanceof Error ? err.message : String(err),
            fallbackProjectId: projectId ?? fallbackProjectId,
          });
        }
        throw err;
      }
    };

    try {
      let result: Record<string, unknown>;

      if (toolName === "find_tools") {
        const query = String(args.query ?? "");
        const domainFilter = typeof args.domain === "string" ? args.domain : null;
        const limit = Math.min(25, Math.max(1, Number(args.limit ?? 10)));
        const scored = visibleOps
          .filter((op) => !domainFilter || String(op.resource_domain) === domainFilter)
          .map((op) => ({ op, score: scoreToolMatch(op, query) }))
          .filter((entry) => entry.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);
        result = {
          query,
          total_authorized_tools: visibleOps.length,
          matches: scored.map(({ op, score }) => ({
            ...opToMcpTool(op),
            relevance_score: score,
          })),
        };
        recordMetaActivity("find_tools", args, "executed");
      } else if (toolName === "call_tool") {
        const targetName = String(args.name ?? "");
        const targetArgs = (args.arguments as Record<string, unknown> | undefined) ?? {};
        result = await dispatchOperation(targetName, targetArgs);
      } else if (toolName === "run_code") {
        const code = String(args.code ?? "");
        const scriptArgs = (args.args as Record<string, unknown> | undefined) ?? {};
        const timeoutMs = Math.min(30_000, Math.max(100, Number(args.timeout_ms ?? 25_000)));
        const allowedToolNames = visibleOps.map((op) => mcpToolName(String(op.id)));
        const runRes = await sandbox.runMcpCode(
          code,
          allowedToolNames,
          async (calledName, calledArgs) => dispatchOperation(calledName, calledArgs),
          {
            args: scriptArgs,
            timeoutMs,
            maxCalls: 50,
            maxConcurrency: 8,
            memoryMb: 64,
            maxOutputBytes: 40_000,
          },
        );
        result = {
          logs: runRes.logs,
          result: runRes.result,
          call_count: runRes.callCount,
          truncated: runRes.truncated,
        };
      } else if (toolName === "get_container_context") {
        const ctxPayload = buildContainerContextPayload(
          {
            host,
            grant,
            orgId,
            baseUrl: options.baseUrl,
            unavailable,
            query: typeof args.query === "string" ? args.query : undefined,
            pluginId: typeof args.plugin_id === "string" ? args.plugin_id : undefined,
            includeThirdParty: Boolean(args.include_third_party_guidance ?? false),
          },
          options.serverVersion,
        );
        result =
          args.format === "json"
            ? (ctxPayload as unknown as Record<string, unknown>)
            : {
                ...(ctxPayload as unknown as Record<string, unknown>),
                markdown: renderContainerSkillMarkdown(ctxPayload, {
                  baseUrl: options.baseUrl,
                  includeFrontmatter: false,
                }),
              };
        recordMetaActivity("get_container_context", args, "executed");
      } else {
        result = await dispatchOperation(toolName, args);
      }

      const { cleaned, images } = extractAndStripMcpImages(result);
      const contentBlocks: Array<Record<string, unknown>> = [
        ...images.map((img) => ({
          type: "image",
          data: img.data,
          mimeType: img.mimeType,
        })),
        { type: "text", text: JSON.stringify(cleaned) },
      ];

      return {
        jsonrpc: "2.0",
        id: reqId,
        result: {
          isError: false,
          structuredContent: cleaned,
          content: contentBlocks,
        },
      };
    } catch (err) {
      const errPayload =
        err instanceof OperationError
          ? err.toDict()
          : {
              error: {
                code: "mcp_execution_error",
                message: err instanceof Error ? err.message : String(err),
                details: {},
              },
            };
      return {
        jsonrpc: "2.0",
        id: reqId,
        result: {
          isError: true,
          structuredContent: errPayload,
          content: [{ type: "text", text: JSON.stringify(errPayload) }],
        },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id: reqId,
    error: { code: -32601, message: `Method not found: '${method}'` },
  };
}
