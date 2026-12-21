/**
 * Official L1 `airalogy.llm` Foundation Plugin (ADR-007 + ADR-008).
 *
 * Domain-neutral multimodal LLM runtime & remote-job framework:
 * - Manages Project Secret injection (`LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`) and OpenAI-compatible vision/text dispatch via native `fetch`
 * - Loads & verifies declared artifact attachments via `RemoteJobContext.artifacts`
 * - Exposes `airalogy.llm/report-jobs` extension point so domain plugins register vertical synthesis jobs without re-implementing HTTP clients or secret plumbing
 * - Contains ZERO domain-specific scientific prompts or hardcoded experiment fields
 */

import { translateText, translateTextSpec } from "./translation.js";
import {
  commandsManifest,
  definePlugin,
  extensionPoint,
  isKeylessGatewayToken,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  refreshDiscoveredAiBackends,
  resolveAiGatewayRuntime,
  strSchema,
  type ExtensionEntry,
  type OperationContext,
  type PluginDefinition,
  type RemoteJobContext,
  type RemoteJobHandler,
} from "@airalogy/plugin-sdk";

const PLUGIN_ID = "airalogy.llm";
const RESOURCE_DOMAIN = `plugin:${PLUGIN_ID}`;
const REPORT_JOBS_POINT = "airalogy.llm/report-jobs";

function nonBlankStr(maxLength = 128, minLength = 1): Record<string, unknown> {
  return { type: "string", minLength, maxLength, pattern: "\\S" };
}

export const REPORT_JOB_EXT_SCHEMA: Record<string, unknown> = objSchema(
  {
    job_type: {
      type: "string",
      pattern: "^[a-z][a-z0-9_-]*(?:\\.[a-z][a-z0-9_-]*)+/[a-z][a-z0-9-]*$",
    },
    title: nonBlankStr(160),
    system_prompt: nonBlankStr(8000),
    artifact_fields: {
      type: "array",
      items: objSchema({ field_id: nonBlankStr(128), label: nonBlankStr(200) }, [
        "field_id",
        "label",
      ]),
    },
    summary_fields: {
      type: "array",
      items: objSchema(
        { field_id: nonBlankStr(128), label: nonBlankStr(160), unit: nonBlankStr(32) },
        ["field_id", "label"],
      ),
    },
    output_field: nonBlankStr(64),
    default_model: nonBlankStr(128),
    offline_renderer: {
      type: "string",
      pattern: "^[a-zA-Z0-9_./@-]+:[a-zA-Z_][a-zA-Z0-9_]*$",
    },
  },
  ["job_type", "title", "system_prompt"],
);

export interface LoadedArtifactEntry {
  readonly label: string;
  readonly base64: string;
  readonly sizeBytes: number;
  readonly mediaType: string;
}

const SUPPORTED_VISION_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const MAX_VISION_ARTIFACT_BYTES = 10 * 1024 * 1024;

export interface OfflineReportRenderInput {
  readonly ctx: RemoteJobContext;
  readonly getField: (key: string, defaultValue?: unknown) => unknown;
  readonly loadedArtifacts: ReadonlyArray<LoadedArtifactEntry>;
  readonly totalArtifacts: number;
  readonly modelName: string;
  readonly jobType: string;
  readonly contributorId: string;
}

export type OfflineReportRenderer = (input: OfflineReportRenderInput) => string | Promise<string>;

const offlineRendererRegistry = new Map<string, OfflineReportRenderer>();

export function registerOfflineRenderer(entrypoint: string, fn: OfflineReportRenderer): void {
  offlineRendererRegistry.set(entrypoint, fn);
}

function getEnvVar(name: string): string {
  const proc = (
    globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }
  ).process;
  return proc?.env?.[name] ?? "";
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function sleepMs(ms: number, signal?: { readonly aborted: boolean }): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) throw new Error("CANCELLED");
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
  if (signal?.aborted) throw new Error("CANCELLED");
}

async function tryImportRenderer(
  specifier: string,
  exportName: string,
): Promise<OfflineReportRenderer | null> {
  try {
    const mod = (await import(specifier)) as Record<string, unknown>;
    const candidate = mod[exportName];
    return typeof candidate === "function" ? (candidate as OfflineReportRenderer) : null;
  } catch {
    return null;
  }
}

async function resolveOfflineRenderer(entrypoint: string): Promise<OfflineReportRenderer | null> {
  const registered = offlineRendererRegistry.get(entrypoint);
  if (registered) return registered;

  const sepIdx = entrypoint.indexOf(":");
  if (sepIdx <= 0 || sepIdx === entrypoint.length - 1) return null;
  const modName = entrypoint.slice(0, sepIdx);
  const exportName = entrypoint.slice(sepIdx + 1);

  const direct = await tryImportRenderer(modName, exportName);
  if (direct) return direct;

  // Under strict pnpm isolation, L1 foundation does not declare L2 plugins in package.json;
  // resolve sibling official workspace packages cleanly without hardcoding any domain slug.
  const siblingMatch = /^@airalogy\/plugin-([a-z0-9-]+)$/.exec(modName);
  if (siblingMatch) {
    const slug = siblingMatch[1]!;
    for (const relPath of [`../../${slug}/dist/server.js`, `../../${slug}/src/server.ts`]) {
      const sibling = await tryImportRenderer(new URL(relPath, import.meta.url).href, exportName);
      if (sibling) return sibling;
    }
  }
  return null;
}

interface ArtifactFieldSpec {
  field_id: string;
  label: string;
}

interface SummaryFieldSpec {
  field_id: string;
  label: string;
  unit?: string;
}

/**
 * Compose a runnable async RemoteJobHandler from a schema-validated `airalogy.llm/report-jobs` extension.
 */
export function buildReportJobHandler(ext: ExtensionEntry): [string, RemoteJobHandler] | null {
  const data = ext.data;
  if (typeof data.job_type !== "string" || !data.job_type) return null;

  const jobType = String(data.job_type);
  const title = String(data.title ?? jobType);
  const systemPrompt = String(data.system_prompt ?? "");
  const artifactFields = Array.isArray(data.artifact_fields)
    ? (data.artifact_fields as ArtifactFieldSpec[])
    : [];
  const summaryFields = Array.isArray(data.summary_fields)
    ? (data.summary_fields as SummaryFieldSpec[])
    : [];
  const outputField = String(data.output_field ?? "report");
  const defaultModel = String(data.default_model ?? "qwen-3.5-flash");
  const offlineEp = typeof data.offline_renderer === "string" ? data.offline_renderer : null;
  const contributorId = String(ext.plugin_id);

  const handleReportJob: RemoteJobHandler = async (
    ctx: RemoteJobContext,
  ): Promise<Record<string, unknown>> => {
    const stageDelaySec = Number(ctx.params.stage_delay_seconds ?? 0.08);
    const stageDelayMs = Number.isFinite(stageDelaySec) && stageDelaySec > 0 ? stageDelaySec * 1000 : 0;

    await ctx.updateProgress(
      15,
      `Loading and verifying ${artifactFields.length} attached artifact(s) for ${title}...`,
    );
    await sleepMs(stageDelayMs, ctx.signal);

    const getField = (key: string, defaultValue: unknown = null): unknown => {
      if (key in ctx.inputs && ctx.inputs[key] !== null && ctx.inputs[key] !== undefined) {
        return ctx.inputs[key];
      }
      if (
        key in ctx.extraContext &&
        ctx.extraContext[key] !== null &&
        ctx.extraContext[key] !== undefined
      ) {
        return ctx.extraContext[key];
      }
      return defaultValue;
    };

    const loadedArtifacts: LoadedArtifactEntry[] = [];
    for (const spec of artifactFields) {
      if (ctx.signal?.aborted) throw new Error("CANCELLED");
      const ref = getField(spec.field_id);
      if (ref && typeof ref === "object" && !Array.isArray(ref)) {
        const artifactId = (ref as Record<string, unknown>).artifact_id;
        if (typeof artifactId === "string" && artifactId.length > 0) {
          const [rawBytes, meta] = await Promise.all([
            ctx.artifacts.readBytes(artifactId),
            ctx.artifacts.getMeta(artifactId).catch(() => null),
          ]);
          const metaMime =
            typeof meta?.media_type === "string"
              ? meta.media_type.split(";")[0]!.trim().toLowerCase()
              : typeof (ref as Record<string, unknown>).media_type === "string"
                ? String((ref as Record<string, unknown>).media_type).split(";")[0]!.trim().toLowerCase()
                : "";
          const mediaType = metaMime.startsWith("image/") ? metaMime : "image/png";
          loadedArtifacts.push({
            label: spec.label,
            base64: uint8ToBase64(rawBytes),
            sizeBytes: rawBytes.byteLength,
            mediaType,
          });
        }
      }
    }

    await ctx.updateProgress(
      45,
      `Verified ${loadedArtifacts.length}/${artifactFields.length} artifact(s); preparing multimodal synthesis...`,
    );
    await sleepMs(stageDelayMs, ctx.signal);

    // Credentials resolve dynamically through the Unified AI Gateway (org secrets, active gateway plugins, or project overrides) — NEVER from scientific record.data!
    await refreshDiscoveredAiBackends(ctx.extensions);
    const resolvedGateway = resolveAiGatewayRuntime({
      secrets: ctx.secrets,
      extensions: ctx.extensions,
      fallbackModel: defaultModel,
    });
    const baseUrl = resolvedGateway.baseUrl;
    const apiKey = resolvedGateway.apiKey;
    const modelName = resolvedGateway.model || defaultModel;
    const forceOffline = Boolean(ctx.params.offline_only ?? false);

    const summaryLines = summaryFields.map((sf) => {
      const val = getField(sf.field_id, "N/A");
      const unitSuffix = sf.unit ? ` ${sf.unit}` : "";
      return `- ${sf.label}: ${String(val)}${unitSuffix}`;
    });
    let summaryText =
      summaryLines.join("\n") || "Structured experimental record inputs provided.";
    if (loadedArtifacts.length > 0) {
      summaryText +=
        "\nAttached verified figures: " + loadedArtifacts.map((a) => a.label).join(", ") + ".";
    }

    if (baseUrl && apiKey && !forceOffline) {
      await ctx.updateProgress(
        70,
        `Calling OpenAI-compatible multimodal endpoint (${modelName})...`,
      );
      const contentParts: Array<Record<string, unknown>> = [{ type: "text", text: summaryText }];
      for (const art of loadedArtifacts) {
        contentParts.push({
          type: "image_url",
          image_url: { url: `data:${art.mediaType};base64,${art.base64}` },
        });
      }

      const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
      const runtimeCfg =
        (ctx.assignerNode.runtime as Record<string, unknown> | undefined) ?? {};
      const timeoutMs = Math.max(Number(runtimeCfg.timeout_ms ?? 10_000), 10_000);

      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      let reportMd: string;
      try {
        if (ctx.signal?.aborted) {
          ac.abort();
          throw new Error("CANCELLED");
        }
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          "User-Agent": "Airalogy/2.1",
          "X-Magpie-Session": `airalogy:${ctx.projectId}:${ctx.recordId ?? ctx.jobId}`,
          "X-Airalogy-Job-Id": ctx.jobId,
        };
        if (apiKey && !isKeylessGatewayToken(apiKey)) {
          headers.Authorization = `Bearer ${apiKey}`;
        }
        const resp = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: modelName,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: contentParts },
            ],
          }),
          signal: ac.signal,
        });
        if (resp.status >= 400) {
          const errBody = (await resp.text()).slice(0, 300);
          throw new Error(`Upstream LLM endpoint returned HTTP ${resp.status}: ${errBody}`);
        }
        const payload = (await resp.json()) as {
          choices?: Array<{ message?: { content?: unknown } }>;
        };
        reportMd = String(payload.choices?.[0]?.message?.content ?? "");
      } finally {
        clearTimeout(timer);
      }

      await ctx.updateProgress(95, `Finalizing live multimodal LLM report (${modelName})...`);
      return { [outputField]: reportMd };
    }

    await ctx.updateProgress(
      75,
      `Synthesizing deterministic diagnostics for ${title} (air-gapped mode)...`,
    );
    await sleepMs(stageDelayMs, ctx.signal);

    let reportMd: string;
    const renderer = offlineEp ? await resolveOfflineRenderer(offlineEp) : null;
    if (renderer) {
      reportMd = await renderer({
        ctx,
        getField,
        loadedArtifacts,
        totalArtifacts: artifactFields.length,
        modelName,
        jobType,
        contributorId,
      });
    } else {
      const secretNote = ctx.secrets.LLM_MODEL
        ? `configured project secret model \`${modelName}\` (air-gapped fallback)`
        : "air-gapped synthesis mode — configure Project Secrets `LLM_API_KEY` + `LLM_BASE_URL` for live multimodal dispatch";
      reportMd =
        `# ${title}\n\n` +
        `> **Execution Provenance**: Generated via \`airalogy.llm\` (\`${jobType}\`, contributed by \`${contributorId}\`, job \`${ctx.jobId}\`, ${secretNote}). ` +
        `Verified **${loadedArtifacts.length}/${artifactFields.length}** artifacts.\n\n` +
        `## Summary\n\n${summaryText}\n`;
    }

    await ctx.updateProgress(95, `Completed ${title} synthesis.`);
    return { [outputField]: reportMd.trim() };
  };

  return [jobType, handleReportJob];
}

async function handleListReportJobs(
  ctx: OperationContext,
  _args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const entries = ctx.host.extensions.list(REPORT_JOBS_POINT);
  return {
    jobs: entries.map((e) => ({
      plugin_id: e.plugin_id,
      id: e.id,
      job_type: e.data.job_type,
      title: e.data.title,
      artifact_count: Array.isArray(e.data.artifact_fields) ? e.data.artifact_fields.length : 0,
    })),
  };
}

async function handleInspectArtifact(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id ?? "").trim();
  const artifactId = String(args.artifact_id ?? "").trim();
  const modeRaw = typeof args.mode === "string" ? args.mode.trim() : "describe";
  const mode: "ocr" | "describe" | "structured_extract" =
    modeRaw === "ocr" || modeRaw === "structured_extract" ? modeRaw : "describe";
  const instruction =
    typeof args.instruction === "string" && args.instruction.trim()
      ? args.instruction.trim()
      : "";
  const requestedModel =
    typeof args.model === "string" && args.model.trim() ? args.model.trim() : "";
  const forceOffline = Boolean(args.offline_only ?? false);

  const meta = await ctx.host.artifacts.getMeta(artifactId);
  if (!meta || String(meta.org_id) !== ctx.orgId || String(meta.project_id ?? "") !== projectId) {
    throw new OperationError("artifact_not_found", `Artifact '${artifactId}' not found in project.`, {
      statusCode: 404,
    });
  }
  const filename = String(meta.filename ?? artifactId);
  const mediaType = String(meta.media_type ?? "application/octet-stream")
    .split(";")[0]!
    .trim()
    .toLowerCase();
  const sizeBytes = Number(meta.size_bytes ?? 0);

  if (!SUPPORTED_VISION_MEDIA_TYPES.has(mediaType)) {
    return {
      artifact_id: artifactId,
      project_id: projectId,
      filename,
      media_type: mediaType,
      size_bytes: sizeBytes,
      mode,
      status: "unsupported_media_type",
      offline_fallback: true,
      model: null,
      text: "",
      notes:
        "llm.inspect_artifact supports PNG, JPEG, WebP, and GIF images. Use artifacts.inspect for PDFs, CSVs, and text files (or render scanned PDF pages to images first).",
    };
  }

  if (sizeBytes > MAX_VISION_ARTIFACT_BYTES) {
    return {
      artifact_id: artifactId,
      project_id: projectId,
      filename,
      media_type: mediaType,
      size_bytes: sizeBytes,
      mode,
      status: "offline_fallback",
      offline_fallback: true,
      model: null,
      text: "",
      notes: `Image (${sizeBytes} bytes) exceeds the ${MAX_VISION_ARTIFACT_BYTES} byte vision inspection limit.`,
    };
  }

  let secrets: Record<string, string> = {};
  if (ctx.host.projectSecrets) {
    secrets = await ctx.host.projectSecrets.resolve(ctx.orgId, projectId).catch(() => ({}));
  }
  await refreshDiscoveredAiBackends(ctx.host.extensions);
  const resolved = resolveAiGatewayRuntime({
    secrets,
    extensions: ctx.host.extensions,
    fallbackModel: "deepseek-flash",
  });

  let baseUrl = resolved.baseUrl;
  let apiKey = resolved.apiKey;
  let modelName = requestedModel || resolved.model;
  let backendId = resolved.backendId;

  if (!requestedModel && resolved.source !== "project_secrets" && resolved.source !== "override") {
    const readyCandidates = resolved.candidates.filter((c) => c.ready);
    const ordered = [
      ...readyCandidates.filter((c) => c.backendId === resolved.backendId),
      ...readyCandidates.filter((c) => c.backendId !== resolved.backendId),
    ];
    for (const cand of ordered) {
      const visionModel = cand.catalogModels.find((m) => m.vision === true);
      if (visionModel) {
        baseUrl = cand.baseUrl;
        apiKey = cand.apiKey;
        modelName = visionModel.id;
        backendId = cand.backendId;
        break;
      }
    }
  }

  if (forceOffline || !baseUrl || !apiKey || !modelName) {
    return {
      artifact_id: artifactId,
      project_id: projectId,
      filename,
      media_type: mediaType,
      size_bytes: sizeBytes,
      mode,
      status: "offline_fallback",
      offline_fallback: true,
      model: modelName || null,
      backend_id: backendId || null,
      text: "",
      notes: forceOffline
        ? "Offline mode requested (offline_only=true); skipped remote vision model call."
        : "No configured AI Gateway vision endpoint or API key is available. Configure a provider in AI Gateway or transcribe manually.",
    };
  }

  const rawBytes = await ctx.host.artifacts.readBytes(artifactId);
  const dataUrl = `data:${mediaType};base64,${uint8ToBase64(rawBytes)}`;

  const systemPrompt =
    mode === "ocr"
      ? "You are a meticulous archival and laboratory OCR transcriber. Transcribe visible text, tables, units, and handwritten annotations faithfully. Never fabricate or guess illegible digits or words—mark uncertain characters with `[?]` and smudged/unreadable spans with `[illegible]`. Preserve original units, dates, and line breaks."
      : mode === "structured_extract"
        ? "You are a careful scientific evidence extractor. Extract observable fields, labels, counts, dates, units, and anomalies from the image into clear structured notes. Never invent values that are not visibly present; explicitly flag smudges, contradictions, or ambiguous marks."
        : "You are a rigorous laboratory visual observer. Describe what is directly visible in the image (objects, labels, measurements, layout, defects, or anomalies) concisely and accurately. Clearly separate direct observation from uncertain interpretation, and note any illegible or occluded areas.";

  const userPrompt = instruction
    ? `File: ${filename} (${mediaType})\nTask (${mode}): ${instruction}`
    : `File: ${filename} (${mediaType})\nInspect this image in '${mode}' mode and report all legible details and any ambiguities.`;

  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 45_000);
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "Airalogy/2.1",
      "X-Airalogy-Artifact-Id": artifactId,
    };
    if (apiKey && !isKeylessGatewayToken(apiKey)) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    const resp = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: modelName,
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: [
              { type: "text", text: userPrompt },
              { type: "image_url", image_url: { url: dataUrl } },
            ],
          },
        ],
      }),
      signal: ac.signal,
    });
    if (resp.status >= 400) {
      const errBody = (await resp.text()).slice(0, 300);
      return {
        artifact_id: artifactId,
        project_id: projectId,
        filename,
        media_type: mediaType,
        size_bytes: sizeBytes,
        mode,
        status: "degraded",
        offline_fallback: true,
        model: modelName,
        backend_id: backendId,
        text: "",
        error: `HTTP ${resp.status}: ${errBody}`,
        notes: "Upstream vision endpoint returned an error; inspect the image manually or retry later.",
      };
    }
    const payload = (await resp.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: Record<string, unknown>;
    };
    const rawContent = payload.choices?.[0]?.message?.content;
    const text =
      typeof rawContent === "string"
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent
              .map((part) =>
                part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
                  ? String((part as { text: string }).text)
                  : "",
              )
              .filter(Boolean)
              .join("\n")
          : String(rawContent ?? "");
    return {
      artifact_id: artifactId,
      project_id: projectId,
      filename,
      media_type: mediaType,
      size_bytes: sizeBytes,
      mode,
      status: "ok",
      offline_fallback: false,
      model: modelName,
      backend_id: backendId,
      text: text.trim(),
      ...(payload.usage ? { usage: payload.usage } : {}),
    };
  } catch (err) {
    return {
      artifact_id: artifactId,
      project_id: projectId,
      filename,
      media_type: mediaType,
      size_bytes: sizeBytes,
      mode,
      status: "degraded",
      offline_fallback: true,
      model: modelName,
      backend_id: backendId,
      text: "",
      error: err instanceof Error ? err.message : String(err),
      notes: "Upstream vision request failed or timed out; inspect the image manually or retry later.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createPlugin(): PluginDefinition {
  const description =
    "L1 foundation providing Project-Secret-backed multimodal LLM dispatch and extensible `airalogy.llm/report-jobs` templates.";

  const manifest = officialManifest({
    slug: "llm",
    name: "Multimodal AI Runtime",
    description,
    version: "1.0.0",
    kind: "domain",
    layer: "foundation",
    trustTier: "official_isolated",
    deps: [
      pluginDep("airalogy.core"),
      pluginDep("airalogy.ai-gateway", { optional: true }),
    ],
    hostCaps: ["artifacts:read", "events:publish", "secrets:project:read"],
    domains: [
      {
        domain_id: RESOURCE_DOMAIN,
        title: "Multimodal AI Runtime",
        description,
      },
    ],
    extensionPoints: [
      extensionPoint(
        REPORT_JOBS_POINT,
        "Multimodal AI Report Job Templates",
        REPORT_JOB_EXT_SCHEMA,
        "Register domain-specific multimodal report synthesis jobs executed by the airalogy.llm foundation runtime.",
      ),
    ],
    hasCommands: true,
  });

  const listOp = operationSpec({
    id: "llm.list_report_jobs",
    kind: "query",
    title: "List active AI report job templates contributed by enabled plugins",
    description: "List active AI report job templates contributed by enabled plugins",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    minimumAccess: "read",
    inputSchema: objSchema({}, []),
    outputSchema: { type: "object" },
    eventType: "llm.list_report_jobs",
    recordPayloadDigest: false,
    errorCodes: ["insufficient_scope", "invalid_input", "revision_conflict"],
  });

  const inspectOp = operationSpec({
    id: "llm.inspect_artifact",
    kind: "query",
    title: "Inspect Image Artifact via Vision Model (OCR / Describe / Extract)",
    description:
      "Run a configured AI Gateway vision model (or graceful offline fallback) on an authorized project image artifact for faithful OCR transcription, visual description, or structured evidence extraction.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "project",
    minimumAccess: "read",
    requiredDomainReads: ["records"],
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        artifact_id: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
        mode: { enum: ["ocr", "describe", "structured_extract"] },
        instruction: strSchema(4000, 0),
        model: strSchema(160, 0),
        offline_only: { type: "boolean" },
      },
      ["project_id", "artifact_id"],
    ),
    outputSchema: {
      type: "object",
      required: ["artifact_id", "project_id", "status", "offline_fallback", "text"],
    },
    eventType: "llm.artifact_inspected",
    recordPayloadDigest: false,
    errorCodes: ["artifact_not_found", "insufficient_scope", "invalid_input"],
  });

  return definePlugin({
    manifest,
    commandManifest: commandsManifest(PLUGIN_ID, [listOp, inspectOp, translateTextSpec(RESOURCE_DOMAIN)]),
    handlers: {
      "llm.translate_text": translateText,
      "llm.list_report_jobs": handleListReportJobs,
      "llm.inspect_artifact": handleInspectArtifact,
    },
    jobFactories: {
      [REPORT_JOBS_POINT]: buildReportJobHandler,
    },
  });
}

export { createPlugin as createLlmReportsPlugin };
export default createPlugin;
