import {artifactContentUrl} from "../world.js";
import {
  computed,
  inject,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
  type ComputedRef,
  type InjectionKey,
} from "vue";
import type { ActiveExtensionEntry, ResolvedRefSummary } from "@airalogy/spec";
import {
  formatArtifactBytes,
  inferArtifactFormatBadge,
  type FrontendHostAdapter,
  type PluginArtifactMeta,
} from "@airalogy/plugin-sdk-web";
import { invokeCommand, uploadArtifactApi } from "../api.js";
import type { NotebookNode } from "../utils/aimdNotebook.js";
import type { RecordEvaluationState } from "./useRecordEvaluation.js";
import type { RunSessionState } from "./useRunSession.js";

export const ACTIVE_EXTENSIONS_KEY: InjectionKey<
  ComputedRef<Record<string, ActiveExtensionEntry[]>>
> = Symbol("airalogy.activeExtensions");

export const RESOLVED_REFS_KEY: InjectionKey<
  ComputedRef<Record<string, ResolvedRefSummary>>
> = Symbol("airalogy.resolvedRefs");

const CROCKFORD_32 = "0123456789abcdefghjkmnpqrstvwxyz";

function makeSandboxArtifactId(): string {
  let out = "art_";
  for (let i = 0; i < 26; i += 1) {
    out += CROCKFORD_32[Math.floor(Math.random() * CROCKFORD_32.length)];
  }
  return out;
}

function guessMediaTypeFromName(file: File): string {
  if (file.type && file.type.trim()) return file.type.trim();
  const low = file.name.toLowerCase();
  if (low.endsWith(".png")) return "image/png";
  if (low.endsWith(".jpg") || low.endsWith(".jpeg")) return "image/jpeg";
  if (low.endsWith(".webp")) return "image/webp";
  if (low.endsWith(".gif")) return "image/gif";
  if (low.endsWith(".svg")) return "image/svg+xml";
  if (low.endsWith(".csv")) return "text/csv";
  if (low.endsWith(".tsv")) return "text/tab-separated-values";
  if (low.endsWith(".json")) return "application/json";
  if (low.endsWith(".pdf")) return "application/pdf";
  if (/\.(fasta|fa|fna|fastq|fq|gb|gbk|txt|md|aimd|toml|yaml|yml|py|r|sql)$/i.test(low)) return "text/plain";
  return "application/octet-stream";
}

function isPreviewableTextFile(filename: string, mediaType: string): boolean {
  const mt = mediaType.toLowerCase();
  if (mt.startsWith("text/") || mt === "application/json" || mt === "application/xml") return true;
  return /\.(csv|tsv|fasta|fa|fna|fastq|fq|gb|gbk|gff|bed|vcf|txt|md|aimd|json|jsonl|toml|yaml|yml|py|r|sh|sql|xml)$/i.test(
    filename,
  );
}

async function readLocalSnippet(file: File, mediaType: string): Promise<string | undefined> {
  if (!isPreviewableTextFile(file.name, mediaType)) return undefined;
  try {
    return await file.slice(0, 4096).text();
  } catch {
    return undefined;
  }
}

async function computeLocalSha256(file: File): Promise<string> {
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", buf);
      const hex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      return `sha256:${hex}`;
    }
  } catch {
    // Fallback below in restricted / mock environments
  }
  return `sha256:${"0".repeat(64)}`;
}

export function useArtifactManager(
  session: RunSessionState,
  evaluation: RecordEvaluationState,
  options: {
    mode: () => "preview" | "entry" | "archive";
    orgId: () => string | undefined;
    projectId: () => string | undefined;
    initialDerived: () => Record<string, any> | undefined;
    notebookNodes: ComputedRef<NotebookNode[]>;
    notify: (level: "info" | "success" | "error", msg: string) => void;
  },
) {
  const { varsById, autoReadonlyTopIds, formData, workerDerived, workerArtifacts, onSessionReset } = session;

  const lightboxIndex = ref<number | null>(null);
  const artifactMetaById = reactive<Record<string, Record<string, any>>>({});
  const sandboxBlobUrls = new Set<string>();

  function revokeSandboxUrls() {
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      for (const u of sandboxBlobUrls) {
        try {
          URL.revokeObjectURL(u);
        } catch {
          // ignore
        }
      }
    }
    sandboxBlobUrls.clear();
  }

  onSessionReset(() => {
    lightboxIndex.value = null;
    revokeSandboxUrls();
    for (const k of Object.keys(artifactMetaById)) {
      if (artifactMetaById[k]?.is_sandbox) delete artifactMetaById[k];
    }
  });

  watch(
    () => workerArtifacts.value,
    (list) => {
      for (const a of list ?? []) {
        if (a && typeof a.artifact_id === "string") {
          artifactMetaById[a.artifact_id] = {
            ...(artifactMetaById[a.artifact_id] ?? {}),
            ...a,
          };
        }
      }
    },
    { immediate: true, deep: true },
  );

  const activeExtensions = inject(ACTIVE_EXTENSIONS_KEY, null);
  const resolvedRefs = inject(RESOLVED_REFS_KEY, null);

  function artifactUrlFor(artifactId: string): string {
    const cached = artifactMetaById[artifactId];
    if (cached && typeof cached.preview_url === "string" && cached.preview_url) {
      return cached.preview_url;
    }
    return artifactContentUrl(artifactId);
  }

  async function stageOrUploadFile(file: File): Promise<PluginArtifactMeta> {
    const mode = options.mode();
    const orgId = options.orgId();
    const guessedType = guessMediaTypeFromName(file);
    const textSnippet = await readLocalSnippet(file, guessedType);

    if (mode === "preview") {
      const artifactId = makeSandboxArtifactId();
      const sha256 = await computeLocalSha256(file);
      const previewUrl =
        typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
          ? URL.createObjectURL(file)
          : "";
      if (previewUrl) sandboxBlobUrls.add(previewUrl);
      const meta: PluginArtifactMeta = {
        artifact_id: artifactId,
        filename: file.name,
        media_type: guessedType,
        size_bytes: file.size,
        sha256,
      };
      artifactMetaById[artifactId] = {
        ...meta,
        is_sandbox: true,
        preview_url: previewUrl,
        ...(textSnippet !== undefined ? { text_snippet: textSnippet } : {}),
      };
      options.notify("info", `Sandbox preview attached: ${file.name} (${formatArtifactBytes(file.size)})`);
      return meta;
    }

    if (!orgId) {
      throw new Error("Select a workspace before uploading experimental files.");
    }
    const uploaded = await uploadArtifactApi(file, orgId, options.projectId());
    const meta: PluginArtifactMeta = {
      artifact_id: uploaded.artifact_id,
      filename: uploaded.filename || file.name,
      media_type: uploaded.media_type || guessedType,
      size_bytes: uploaded.size_bytes ?? file.size,
      sha256: uploaded.sha256,
    };
    artifactMetaById[meta.artifact_id] = {
      ...(artifactMetaById[meta.artifact_id] ?? {}),
      ...meta,
      ...(textSnippet !== undefined ? { text_snippet: textSnippet } : {}),
    };
    const existingIdx = workerArtifacts.value.findIndex((a) => a.artifact_id === meta.artifact_id);
    const recordEntry = {
      artifact_id: meta.artifact_id,
      filename: meta.filename,
      sha256: meta.sha256,
      media_type: meta.media_type,
      size_bytes: meta.size_bytes,
      role: "input",
    };
    if (existingIdx >= 0) {
      const copy = [...workerArtifacts.value];
      copy[existingIdx] = { ...copy[existingIdx], ...recordEntry };
      workerArtifacts.value = copy;
    } else {
      workerArtifacts.value = [...workerArtifacts.value, recordEntry];
    }
    options.notify("success", `Attached ${meta.filename} (${formatArtifactBytes(meta.size_bytes)})`);
    return meta;
  }

  async function readArtifactTextPreview(artifactId: string): Promise<string | null> {
    const cached = artifactMetaById[artifactId];
    if (cached && typeof cached.text_snippet === "string") return cached.text_snippet;
    if (typeof fetch === "undefined") return null;
    try {
      const resp = await fetch(artifactUrlFor(artifactId), {
        headers: { Range: "bytes=0-4095" },
      });
      if (!resp.ok) return null;
      const buf = await resp.arrayBuffer();
      const text = new TextDecoder("utf-8", { fatal: false }).decode(buf.slice(0, 4096));
      if (text.includes("\u0000")) return null;
      artifactMetaById[artifactId] = {
        ...(artifactMetaById[artifactId] ?? { artifact_id: artifactId }),
        text_snippet: text,
      };
      return text;
    } catch {
      return null;
    }
  }

  function resolvedFileArtifact(refId: string): Record<string, any> | null {
    const val =
      formData[refId] ??
      workerDerived.value[refId] ??
      evaluation.liveDerived.value[refId] ??
      options.initialDerived()?.[refId];
    if (val && typeof val === "object" && typeof val.artifact_id === "string") {
      const artId = val.artifact_id;
      const fromWorker = workerArtifacts.value.find((a) => a.artifact_id === artId);
      const fromCache = artifactMetaById[artId];
      return {
        ...(fromWorker ?? {}),
        ...(fromCache ?? {}),
        ...val,
      };
    }
    return null;
  }

  const figureCatalog = computed(() => {
    const numByField = new Map<string, string>();
    const allItems: Array<{
      figNo: string;
      refId: string;
      caption: string;
      artifact: Record<string, any> | null;
    }> = [];
    let seq = 0;

    const registerFig = (refId: string, caption?: string) => {
      const v = varsById.value.get(refId);
      if (v?.type_uri !== "airalogy.core/file-ref") return;
      const artifact = resolvedFileArtifact(refId);
      const acceptImg =
        Array.isArray(v.params?.accept) && v.params.accept.some((a: string) => a.startsWith("image/"));
      const isImg = artifact
        ? String(artifact.media_type ?? "").startsWith("image/") ||
          /\.(png|jpe?g|gif|webp|svg)$/i.test(String(artifact.filename ?? ""))
        : acceptImg;
      if (!isImg) return;
      seq += 1;
      const figNo = String(seq).padStart(2, "0");
      numByField.set(refId, figNo);
      allItems.push({
        figNo,
        refId,
        caption: caption || v.label || refId,
        artifact,
      });
    };

    const visitNodes = (list: NotebookNode[]) => {
      for (const node of list) {
        if (node.kind === "media_grid") {
          for (const m of node.items) registerFig(m.refId, m.caption);
        } else if (node.kind === "rich_var") {
          registerFig(node.refId, node.caption);
        } else if (node.kind === "widget_grid") {
          for (const item of node.items) registerFig(item.refId, item.caption);
        } else if (node.kind === "layout_grid" || node.kind === "layout_card" || node.kind === "layout_callout") {
          visitNodes(node.nodes);
        }
      }
    };
    visitNodes(options.notebookNodes.value);

    const viewable = allItems.filter((it) => it.artifact !== null);
    return { numByField, viewable };
  });

  function openLightboxByField(refId: string) {
    const idx = figureCatalog.value.viewable.findIndex((f) => f.refId === refId);
    if (idx >= 0) lightboxIndex.value = idx;
  }

  function openLightboxByArtifactId(artifactId: string) {
    const idx = figureCatalog.value.viewable.findIndex((f) => f.artifact?.artifact_id === artifactId);
    if (idx >= 0) lightboxIndex.value = idx;
  }

  const widgetHostAdapter = computed<FrontendHostAdapter>(() => ({
    orgId: options.orgId(),
    projectId: options.projectId(),
    uploadArtifact:
      options.mode() === "preview" || (options.mode() === "entry" && Boolean(options.orgId()))
        ? (file: File) => stageOrUploadFile(file)
        : undefined,
    getArtifactUrl: (artifactId: string) => artifactUrlFor(artifactId),
    openArtifactLightbox: (artifactId: string) => openLightboxByArtifactId(artifactId),
    readArtifactTextPreview: (artifactId: string) => readArtifactTextPreview(artifactId),
    invokeCommand,
    getExtensions: <T = Record<string, unknown>>(pointId: string) =>
      ((activeExtensions?.value?.[pointId] ?? []) as ActiveExtensionEntry<T>[]),
    resolveRef: (key: string) => resolvedRefs?.value?.[key],
  }));

  const activeLightboxFigure = computed(() =>
    lightboxIndex.value !== null ? figureCatalog.value.viewable[lightboxIndex.value] ?? null : null,
  );

  function scrollToFirstFigure() {
    const first = figureCatalog.value.viewable[0];
    if (!first || typeof document === "undefined") return;
    const el = document.querySelector(`[data-field-id="${first.refId}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function mediaCardMeta(m: { refId: string; caption?: string }) {
    const v = varsById.value.get(m.refId);
    const art = resolvedFileArtifact(m.refId);
    const derived = autoReadonlyTopIds.value.has(m.refId);
    const filename = String(art?.filename ?? "").trim();
    const mediaType = String(art?.media_type ?? "");
    const sizeText = art ? formatArtifactBytes(art.size_bytes) : "";
    const formatBadge = art
      ? inferArtifactFormatBadge(filename, mediaType)
      : derived
        ? "worker"
        : (v?.params?.accept?.[0] ?? "file");
    return {
      figNo: figureCatalog.value.numByField.get(m.refId) || "",
      title: m.caption || v?.label || m.refId,
      badge: formatBadge,
      derived,
      art,
      filename,
      sizeText,
      isSandbox: Boolean(art?.is_sandbox),
      isImg: Boolean(
        art &&
          (mediaType.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg)$/i.test(filename)),
      ),
      url: art ? artifactUrlFor(String(art.artifact_id)) : "",
      digest: art ? String(art.sha256 || art.artifact_id || "").slice(0, 19) : "",
    };
  }

  async function attachFileToField(fieldId: string, file: File) {
    try {
      const meta = await stageOrUploadFile(file);
      formData[fieldId] = {
        type_uri: "airalogy.core/file-ref",
        artifact_id: meta.artifact_id,
        media_type: meta.media_type,
        sha256: meta.sha256,
      };
      evaluation.markFieldOverridden(fieldId);
    } catch (err) {
      options.notify("error", err instanceof Error ? err.message : String(err));
    }
  }

  async function onFileUpload(fieldId: string, event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    await attachFileToField(fieldId, file);
  }

  async function onFileDrop(fieldId: string, event: DragEvent) {
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    await attachFileToField(fieldId, file);
  }

  function clearFileField(fieldId: string) {
    formData[fieldId] = null;
    evaluation.markFieldOverridden(fieldId);
  }

  function onLightboxKeydown(ev: KeyboardEvent) {
    if (lightboxIndex.value === null) return;
    const len = figureCatalog.value.viewable.length;
    if (ev.key === "Escape") lightboxIndex.value = null;
    else if (ev.key === "ArrowLeft" && len > 1) lightboxIndex.value = (lightboxIndex.value - 1 + len) % len;
    else if (ev.key === "ArrowRight" && len > 1) lightboxIndex.value = (lightboxIndex.value + 1) % len;
  }

  onMounted(() => {
    if (typeof window !== "undefined") window.addEventListener("keydown", onLightboxKeydown);
  });
  onBeforeUnmount(() => {
    if (typeof window !== "undefined") window.removeEventListener("keydown", onLightboxKeydown);
    revokeSandboxUrls();
  });

  return {
    lightboxIndex,
    widgetHostAdapter,
    artifactUrlFor,
    resolvedFileArtifact,
    figureCatalog,
    openLightboxByField,
    activeLightboxFigure,
    scrollToFirstFigure,
    mediaCardMeta,
    onFileUpload,
    onFileDrop,
    clearFileField,
  };
}

export type ArtifactManagerState = ReturnType<typeof useArtifactManager>;
