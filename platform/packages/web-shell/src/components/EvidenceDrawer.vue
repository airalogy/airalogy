<script setup lang="ts">
import {artifactContentUrl} from "../world.js";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  ArrowUpRight,
  BookOpen,
  Download,
  FileText,
  Mail,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "@lucide/vue";
import { fetchArtifactMeta, invokeCommand } from "../api.js";

const props = defineProps<{
  evidenceRef: string | null;
  projectId: string;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "openRef", refId: string): void;
  (e: "navigate", view: string): void;
  (e: "askCopilot", opts: { prompt?: string; artifactIds?: string[]; refs?: string[]; autoSend?: boolean }): void;
}>();

const loading = ref(false);
const errorMsg = ref("");
const zoomed = ref(false);

const kind = computed<"artifact" | "mail" | "note" | "extraction" | "unknown">(() => {
  const r = (props.evidenceRef ?? "").trim();
  if (r.startsWith("art_")) return "artifact";
  if (r.startsWith("msg_") || r.startsWith("thd_")) return "mail";
  if (r.startsWith("knw_") || r.startsWith("note_")) return "note";
  if (r.startsWith("ext_")) return "extraction";
  return "unknown";
});

const artifactMeta = ref<Record<string, unknown> | null>(null);
const artifactInspect = ref<Record<string, unknown> | null>(null);
const fileIndexItem = ref<Record<string, unknown> | null>(null);
const fileExtractions = ref<Array<Record<string, unknown>>>([]);
const mailData = ref<Record<string, unknown> | null>(null);
const noteData = ref<Record<string, unknown> | null>(null);
const extractionData = ref<Record<string, unknown> | null>(null);

const contentUrl = computed(() =>
  props.evidenceRef && kind.value === "artifact"
    ? artifactContentUrl(props.evidenceRef)
    : "",
);

const mediaType = computed(() =>
  String(artifactMeta.value?.media_type ?? "").split(";")[0]!.trim().toLowerCase(),
);
const filename = computed(() =>
  String(artifactMeta.value?.filename ?? props.evidenceRef ?? ""),
);

const isImage = computed(
  () => mediaType.value.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg)$/i.test(filename.value),
);
const isPdf = computed(
  () => mediaType.value === "application/pdf" || filename.value.toLowerCase().endsWith(".pdf"),
);
const isAudio = computed(() => mediaType.value.startsWith("audio/"));

const csvPreview = computed<{
  headers: string[];
  row_count: number;
  preview_rows: Array<Record<string, string>>;
} | null>(() => {
  const cp = artifactInspect.value?.csv_preview;
  return cp && typeof cp === "object"
    ? (cp as { headers: string[]; row_count: number; preview_rows: Array<Record<string, string>> })
    : null;
});

function formatBytes(raw: unknown): string {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

let loadSeq = 0;

async function loadEvidence() {
  const refId = (props.evidenceRef ?? "").trim();
  const seq = ++loadSeq;
  zoomed.value = false;
  errorMsg.value = "";
  artifactMeta.value = null;
  artifactInspect.value = null;
  fileIndexItem.value = null;
  fileExtractions.value = [];
  mailData.value = null;
  noteData.value = null;
  extractionData.value = null;

  if (!refId) return;
  loading.value = true;
  try {
    if (refId.startsWith("art_")) {
      const meta = await fetchArtifactMeta(refId);
      if (seq !== loadSeq) return;
      artifactMeta.value = meta as unknown as Record<string, unknown>;
      const pid = String(meta.project_id ?? props.projectId ?? "");
      const mt = String(meta.media_type ?? "").toLowerCase();
      const fn = String(meta.filename ?? "");
      const needsTextInspect =
        pid &&
        !(mt.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg)$/i.test(fn)) &&
        !mt.startsWith("audio/");

      await Promise.all([
        pid
          ? invokeCommand<{ item?: Record<string, unknown>; extractions?: Array<Record<string, unknown>> }>(
              "files.get_item",
              { project_id: pid, artifact_id: refId },
            )
              .then((res) => {
                if (seq !== loadSeq) return;
                fileIndexItem.value = res.result?.item ?? null;
                fileExtractions.value = res.result?.extractions ?? [];
              })
              .catch(() => {})
          : Promise.resolve(),
        needsTextInspect
          ? invokeCommand<Record<string, unknown>>("artifacts.inspect", {
              project_id: pid,
              artifact_id: refId,
              include_image: false,
              max_text_bytes: 32768,
            })
              .then((res) => {
                if (seq !== loadSeq) return;
                artifactInspect.value = res.result ?? null;
              })
              .catch(() => {})
          : Promise.resolve(),
      ]);
    } else if (refId.startsWith("thd_") && props.projectId) {
      const res = await invokeCommand<Record<string, unknown>>("correspondence.get_thread", {
        project_id: props.projectId,
        thread_id: refId,
      });
      if (seq !== loadSeq) return;
      mailData.value = { mode: "thread", ...(res.result ?? {}) };
    } else if (refId.startsWith("msg_") && props.projectId) {
      const res = await invokeCommand<Record<string, unknown>>("correspondence.get_message", {
        project_id: props.projectId,
        message_id: refId,
      });
      if (seq !== loadSeq) return;
      mailData.value = { mode: "message", ...(res.result ?? {}) };
    } else if ((refId.startsWith("knw_") || refId.startsWith("note_")) && props.projectId) {
      const res = await invokeCommand<Record<string, unknown>>("knowledge.get_note", {
        project_id: props.projectId,
        note_id: refId,
      });
      if (seq !== loadSeq) return;
      noteData.value = (res.result?.note as Record<string, unknown>) ?? res.result ?? null;
    } else if (refId.startsWith("ext_") && props.projectId) {
      const res = await invokeCommand<Record<string, unknown>>("files.get_extraction", {
        project_id: props.projectId,
        extraction_id: refId,
      });
      if (seq !== loadSeq) return;
      extractionData.value =
        (res.result?.extraction as Record<string, unknown>) ?? res.result ?? null;
    } else {
      errorMsg.value = `Unsupported reference '${refId}'.`;
    }
  } catch (err) {
    if (seq === loadSeq) {
      errorMsg.value = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(() => [props.evidenceRef, props.projectId], () => void loadEvidence(), { immediate: true });

function onKeydown(ev: KeyboardEvent) {
  if (ev.key === "Escape" && props.evidenceRef) {
    emit("close");
  }
}

onMounted(() => {
  if (typeof window !== "undefined") window.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  if (typeof window !== "undefined") window.removeEventListener("keydown", onKeydown);
});

function inspectWithAgent() {
  if (!props.evidenceRef) return;
  if (kind.value === "artifact") {
    emit("askCopilot", {
      prompt: `Inspect ${filename.value} (${props.evidenceRef}), report key observations with confidence and ambiguities, and cross-check against existing records.`,
      artifactIds: [props.evidenceRef],
      autoSend: false,
    });
  } else {
    emit("askCopilot", {
      prompt: `Review ${props.evidenceRef} and cross-check its claims against the current project records and files.`,
      refs: [props.evidenceRef],
      autoSend: false,
    });
  }
  emit("close");
}

function openSourceModule() {
  if (kind.value === "artifact" || kind.value === "extraction") emit("navigate", "project_files");
  else if (kind.value === "mail") emit("navigate", "project_correspondence");
  else if (kind.value === "note") emit("navigate", "project_knowledge");
  emit("close");
}
</script>

<template>
  <div
    v-if="evidenceRef"
    class="ev-backdrop"
    data-testid="evidence-drawer"
    role="dialog"
    aria-modal="true"
    :aria-label="`Evidence preview ${evidenceRef}`"
    @click.self="emit('close')"
  >
    <aside class="ev-drawer" :class="{ 'is-wide': zoomed || isPdf || Boolean(csvPreview) }">
      <header class="ev-head">
        <div class="ev-head-title">
          <div class="ev-kicker">
            <Mail v-if="kind === 'mail'" :size="13" />
            <BookOpen v-else-if="kind === 'note'" :size="13" />
            <Sparkles v-else-if="kind === 'extraction'" :size="13" />
            <FileText v-else :size="13" />
            <span>{{ kind.toUpperCase() }}</span>
          </div>
          <h3>
            {{
              kind === "artifact"
                ? filename
                : kind === "mail"
                  ? String((mailData?.thread as any)?.subject ?? mailData?.thread_subject ?? (mailData?.message as any)?.subject ?? evidenceRef)
                  : kind === "note"
                    ? String(noteData?.title ?? evidenceRef)
                    : kind === "extraction"
                      ? String(extractionData?.title ?? evidenceRef)
                      : evidenceRef
            }}
          </h3>
          <code class="ev-id">{{ evidenceRef }}</code>
        </div>
        <button type="button" class="ev-icon-btn" title="Close drawer" data-testid="evidence-drawer-close" @click="emit('close')">
          <X :size="16" />
        </button>
      </header>

      <div class="ev-body">
        <p v-if="loading" class="muted">Loading source evidence…</p>
        <div v-else-if="errorMsg" class="ev-alert">{{ errorMsg }}</div>

        <!-- Artifact Preview -->
        <template v-else-if="kind === 'artifact' && artifactMeta">
          <div v-if="isImage" class="ev-media-box">
            <img :src="contentUrl" :alt="filename" class="ev-img" :class="{ 'is-zoomed': zoomed }" />
            <button type="button" class="btn btn-secondary btn-sm ev-zoom-btn" @click="zoomed = !zoomed">
              <ZoomOut v-if="zoomed" :size="13" />
              <ZoomIn v-else :size="13" />
              <span>{{ zoomed ? "Fit width" : "Expand" }}</span>
            </button>
          </div>
          <iframe v-else-if="isPdf" :src="contentUrl" :title="filename" class="ev-pdf-frame" />
          <audio v-else-if="isAudio" controls :src="contentUrl" class="ev-audio" />

          <div v-if="csvPreview" class="ev-table-wrap">
            <div class="ev-subhead">
              CSV Preview ({{ csvPreview.preview_rows.length }} of {{ csvPreview.row_count }} rows)
            </div>
            <table class="ev-table">
              <thead>
                <tr>
                  <th v-for="h in csvPreview.headers" :key="h">{{ h }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(r, idx) in csvPreview.preview_rows" :key="idx">
                  <td v-for="h in csvPreview.headers" :key="h">{{ r[h] }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else-if="artifactInspect?.text && !isPdf" class="ev-block">
            <div class="ev-subhead">
              Text Content {{ artifactInspect.truncated ? "(truncated)" : "" }}
            </div>
            <pre class="ev-pre">{{ String(artifactInspect.text) }}</pre>
          </div>
          <div v-else-if="isPdf && artifactInspect?.needs_vision_ocr" class="ev-warn">
            No readable text layer detected in this PDF. Run vision OCR or ask Co-Pilot to inspect visually.
          </div>

          <dl class="ev-meta-grid">
            <div><dt>Media type</dt><dd class="mono">{{ mediaType }}</dd></div>
            <div><dt>Size</dt><dd class="tabular">{{ formatBytes(artifactMeta.size_bytes) }}</dd></div>
            <div v-if="fileIndexItem?.source_kind"><dt>Kind</dt><dd>{{ String(fileIndexItem.source_kind) }}</dd></div>
            <div v-if="fileIndexItem?.triage_status"><dt>Triage</dt><dd>{{ String(fileIndexItem.triage_status) }}</dd></div>
            <div v-if="fileIndexItem?.captured_at"><dt>Captured</dt><dd class="mono">{{ String(fileIndexItem.captured_at).slice(0, 16) }}</dd></div>
            <div v-if="artifactMeta.uploaded_by"><dt>Uploaded by</dt><dd>{{ String(artifactMeta.uploaded_by) }}</dd></div>
            <div class="ev-span-full"><dt>SHA-256</dt><dd class="mono ev-break">{{ String(artifactMeta.sha256) }}</dd></div>
          </dl>

          <div v-if="fileIndexItem?.caption" class="ev-block">
            <div class="ev-subhead">Caption</div>
            <p>{{ String(fileIndexItem.caption) }}</p>
          </div>
          <div v-if="fileIndexItem?.ocr_text" class="ev-block">
            <div class="ev-subhead">OCR / Transcription</div>
            <pre class="ev-pre">{{ String(fileIndexItem.ocr_text) }}</pre>
          </div>
          <div v-if="fileExtractions.length > 0" class="ev-block">
            <div class="ev-subhead">Linked Extractions</div>
            <div class="ev-chips">
              <button
                v-for="ext in fileExtractions"
                :key="String(ext.extraction_id)"
                type="button"
                class="ev-chip-btn"
                @click="emit('openRef', String(ext.extraction_id))"
              >
                {{ String(ext.title) }} ({{ String(ext.status) }})
              </button>
            </div>
          </div>
        </template>

        <!-- Mail Preview -->
        <template v-else-if="kind === 'mail' && mailData">
          <div
            v-for="m in (mailData.mode === 'thread' ? (mailData.messages as Array<Record<string, unknown>>) : [mailData.message as Record<string, unknown>])"
            :key="String(m?.message_id)"
            class="ev-mail-msg"
          >
            <div class="ev-mail-meta">
              <strong>{{ String(m?.from_addr ?? "") }}</strong>
              <span class="mono muted">{{ String(m?.sent_at ?? m?.created_at ?? "").slice(0, 16) }}</span>
            </div>
            <div class="ev-mail-to muted">
              To: {{ Array.isArray(m?.to_addrs) ? (m.to_addrs as string[]).join(", ") : "" }}
              <span class="badge badge-neutral" style="margin-left: 6px">{{ String(m?.status ?? "") }}</span>
            </div>
            <pre class="ev-pre" style="margin-top: 8px">{{ String(m?.body_text ?? "") }}</pre>
            <div v-if="Array.isArray(m?.attachment_artifact_ids) && (m.attachment_artifact_ids as string[]).length > 0" class="ev-chips" style="margin-top: 8px">
              <button
                v-for="aid in (m.attachment_artifact_ids as string[])"
                :key="aid"
                type="button"
                class="ev-chip-btn mono"
                @click="emit('openRef', aid)"
              >
                {{ aid }}
              </button>
            </div>
          </div>
        </template>

        <!-- Knowledge Note Preview -->
        <template v-else-if="kind === 'note' && noteData">
          <div class="ev-chips">
            <span class="badge badge-neutral">{{ String(noteData.maturity ?? "curated") }}</span>
            <span class="badge badge-info">{{ String(noteData.category ?? "methodology") }}</span>
            <span v-if="noteData.epistemic_status" class="badge badge-warn">{{ String(noteData.epistemic_status) }}</span>
          </div>
          <pre class="ev-pre">{{ String(noteData.body ?? "") }}</pre>
          <div v-if="Array.isArray(noteData.materials) && (noteData.materials as Array<Record<string, unknown>>).length > 0" class="ev-block">
            <div class="ev-subhead">Attachments</div>
            <div class="ev-chips">
              <button
                v-for="mat in (noteData.materials as Array<Record<string, unknown>>)"
                :key="String(mat.artifact_id)"
                type="button"
                class="ev-chip-btn"
                @click="emit('openRef', String(mat.artifact_id))"
              >
                {{ String(mat.filename ?? mat.artifact_id) }}
              </button>
            </div>
          </div>
        </template>

        <!-- Extraction Proposal Preview -->
        <template v-else-if="kind === 'extraction' && extractionData">
          <div class="ev-chips">
            <span class="badge badge-warn">{{ String(extractionData.status ?? "pending") }}</span>
            <span class="muted" style="font-size: 12px">by {{ String(extractionData.created_by ?? "") }}</span>
          </div>
          <p v-if="extractionData.summary">{{ String(extractionData.summary) }}</p>
          <div class="ev-block">
            <div class="ev-subhead">Sources</div>
            <div class="ev-chips">
              <button
                v-for="sr in ((extractionData.source_refs as string[]) ?? [])"
                :key="sr"
                type="button"
                class="ev-chip-btn mono"
                @click="emit('openRef', sr)"
              >
                {{ sr }}
              </button>
            </div>
          </div>
          <div class="ev-block">
            <div class="ev-subhead">Findings</div>
            <div
              v-for="(f, idx) in ((extractionData.findings as Array<Record<string, unknown>>) ?? [])"
              :key="idx"
              class="ev-finding"
            >
              <span class="badge" :class="f.confidence === 'high' ? 'badge-success' : f.confidence === 'low' ? 'badge-danger' : 'badge-warn'">
                {{ String(f.confidence) }}
              </span>
              <p>{{ String(f.statement) }}</p>
              <div v-if="f.ambiguity_flag" class="ev-warn">Ambiguity: {{ String(f.ambiguity_flag) }}</div>
            </div>
          </div>
        </template>
      </div>

      <footer class="ev-foot">
        <a v-if="kind === 'artifact'" :href="contentUrl" :download="filename" class="btn btn-secondary btn-sm">
          <Download :size="13" />
          <span>Download</span>
        </a>
        <button type="button" class="btn btn-secondary btn-sm" @click="openSourceModule">
          <span>Open in {{ kind === "mail" ? "Mail" : kind === "note" ? "Knowledge" : "Files" }}</span>
          <ArrowUpRight :size="13" />
        </button>
        <button type="button" class="btn btn-primary btn-sm" data-testid="evidence-ask-agent-btn" @click="inspectWithAgent">
          <Sparkles :size="13" />
          <span>Inspect with Agent</span>
        </button>
      </footer>
    </aside>
  </div>
</template>

<style scoped>
.ev-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(24, 24, 27, 0.36);
  backdrop-filter: blur(2px);
  display: flex;
  justify-content: flex-end;
}
.ev-drawer {
  width: min(520px, 95vw);
  height: 100%;
  background: var(--bg-surface, #ffffff);
  border-left: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
  box-shadow: var(--shadow-md, 0 14px 34px rgba(24, 24, 27, 0.13));
  display: flex;
  flex-direction: column;
  transition: width 0.18s ease;
}
.ev-drawer.is-wide {
  width: min(780px, 96vw);
}
.ev-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  background: var(--paper-warm, #fcfbf9);
  border-bottom: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
}
.ev-head-title {
  min-width: 0;
}
.ev-head-title h3 {
  margin: 4px 0 2px;
  font-size: 16px;
  font-weight: 640;
  overflow-wrap: anywhere;
}
.ev-kicker {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--accent-teal, #0f766e);
}
.ev-id {
  font-size: 11.5px;
  color: var(--text-muted, #71717a);
}
.ev-icon-btn {
  border: 1px solid var(--border-default, rgba(24, 24, 27, 0.15));
  background: var(--bg-surface, #ffffff);
  border-radius: var(--radius-control, 8px);
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.ev-body {
  flex: 1;
  overflow-y: auto;
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.ev-foot {
  padding: 12px 20px;
  border-top: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
  background: var(--paper-warm, #fcfbf9);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.ev-media-box {
  position: relative;
  background: var(--paper-warm, #fcfbf9);
  border: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
  border-radius: var(--radius-sm, 7px);
  padding: 8px;
  text-align: center;
}
.ev-img {
  max-width: 100%;
  max-height: 340px;
  display: block;
  margin-inline: auto;
  border-radius: 4px;
}
.ev-img.is-zoomed {
  max-height: 75vh;
}
.ev-zoom-btn {
  margin-top: 8px;
}
.ev-pdf-frame {
  width: 100%;
  height: 440px;
  border: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
  border-radius: var(--radius-sm, 7px);
}
.ev-audio {
  width: 100%;
}
.ev-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 14px;
  margin: 0;
  padding: 12px 0;
  border-top: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
  border-bottom: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
  font-size: 12.5px;
}
.ev-meta-grid dt {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted, #71717a);
}
.ev-meta-grid dd {
  margin: 2px 0 0;
  color: var(--text-primary, #18181b);
}
.ev-span-full {
  grid-column: 1 / -1;
}
.ev-break {
  overflow-wrap: anywhere;
}
.ev-subhead {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted, #71717a);
  margin-bottom: 6px;
}
.ev-block p {
  margin: 0;
  font-size: 13px;
}
.ev-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius-sm, 7px);
  background: var(--bg-subtle, #f7f6f4);
  border: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
  font: 12px/1.5 var(--font-mono, ui-monospace, monospace);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 280px;
  overflow: auto;
}
.ev-table-wrap {
  overflow-x: auto;
  border: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
  border-radius: var(--radius-sm, 7px);
  padding: 8px;
}
.ev-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.ev-table th,
.ev-table td {
  padding: 5px 8px;
  border-bottom: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
  text-align: left;
  white-space: nowrap;
}
.ev-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ev-chip-btn {
  border: 1px solid var(--border-default, rgba(24, 24, 27, 0.15));
  background: var(--paper-anodized, #f4f3ef);
  color: var(--text-primary, #18181b);
  border-radius: 999px;
  padding: 3px 9px;
  font-size: 11.5px;
  cursor: pointer;
}
.ev-alert {
  padding: 10px 12px;
  border-radius: var(--radius-sm, 7px);
  background: var(--danger-soft, #fef2f2);
  color: var(--danger, #b91c1c);
  font-size: 13px;
}
.ev-warn {
  padding: 7px 10px;
  border-radius: var(--radius-sm, 7px);
  background: var(--warn-soft, #fffbeb);
  color: var(--warn, #b45309);
  font-size: 12.5px;
}
.ev-mail-msg {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
}
.ev-mail-msg:last-child {
  border-bottom: 0;
}
.ev-mail-meta {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}
.ev-mail-to {
  font-size: 12px;
  margin-top: 2px;
}
.ev-finding {
  padding: 8px 0;
  border-bottom: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: flex-start;
}
.ev-finding p {
  margin: 0;
  font-size: 13px;
}
</style>
