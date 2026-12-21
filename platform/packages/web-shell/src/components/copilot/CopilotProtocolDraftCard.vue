<script lang="ts">
import { parseMarkdownReport } from "../../utils/markdownReport.js";
import type { CopilotActivityEvent } from "./types.js";

export interface ExtractedProtocolDraft {
  files: Record<string, string>;
  fromCompilerActivity: boolean;
}

const AIMD_HINT_RE = /\{#(?:step|check|table):|\{\{\s*[a-zA-Z_][a-zA-Z0-9_.]*/;

export function extractProtocolDraftFromMessage(msg: {
  content_markdown?: string;
  activities?: ReadonlyArray<CopilotActivityEvent>;
}): ExtractedProtocolDraft | null {
  const activities = msg.activities ?? [];
  for (let i = activities.length - 1; i >= 0; i -= 1) {
    const act = activities[i];
    if (!act) continue;
    if (
      (act.operation_id === "protocols.compile_preview" || act.operation_id === "protocols.publish") &&
      act.status !== "error" &&
      act.draft_files &&
      typeof act.draft_files["protocol.aimd"] === "string" &&
      act.draft_files["protocol.aimd"].trim().length > 0
    ) {
      return {
        files: { ...act.draft_files },
        fromCompilerActivity: true,
      };
    }
  }

  const text = msg.content_markdown ?? "";
  if (!text) return null;

  let aimdCandidate = "";
  let tomlCandidate = "";
  for (const blk of parseMarkdownReport(text)) {
    if (blk.kind !== "code") continue;
    const lang = blk.lang.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    const body = blk.code.trim();
    if (!body) continue;
    if ((lang === "aimd" || lang === "markdown" || lang === "md" || lang === "") && AIMD_HINT_RE.test(body)) {
      if (!aimdCandidate || lang === "aimd") aimdCandidate = body;
    } else if (lang === "toml" && /^\s*\[protocol\]\s*$/m.test(body)) {
      if (!tomlCandidate) tomlCandidate = body;
    }
  }

  if (aimdCandidate && (tomlCandidate || /\{#step:/.test(aimdCandidate))) {
    return {
      files: {
        "protocol.aimd": aimdCandidate,
        ...(tomlCandidate ? { "protocol.toml": tomlCandidate } : {}),
      },
      fromCompilerActivity: false,
    };
  }
  return null;
}

/**
 * Extracts in-flight AIMD/TOML blocks from live streaming Markdown (including an unclosed ```aimd fence)
 * so the Protocol Editor can enter and preview the protocol live while the agent is still writing.
 */
export function extractStreamingProtocolDraft(rawMarkdown: string): Record<string, string> | null {
  if (!rawMarkdown || rawMarkdown.length < 18) return null;
  const completed = extractProtocolDraftFromMessage({ content_markdown: rawMarkdown });
  if (completed) return completed.files;

  const lines = rawMarkdown.replace(/\r\n/g, "\n").split("\n");
  let inAimd = false;
  let aimdFenceLen = 3;
  let innerDepth = 0;
  const aimdLines: string[] = [];
  let inToml = false;
  let tomlFenceLen = 3;
  const tomlLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const fence = trimmed.match(/^(`{3,})(.*)$/);
    if (!inAimd && !inToml && fence) {
      const len = fence[1]!.length;
      const lang = (fence[2] ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      if (lang === "aimd") {
        inAimd = true;
        aimdFenceLen = len;
        innerDepth = 0;
        aimdLines.length = 0;
        continue;
      }
      if (lang === "toml") {
        inToml = true;
        tomlFenceLen = len;
        tomlLines.length = 0;
        continue;
      }
    } else if (inAimd) {
      if (fence) {
        const len = fence[1]!.length;
        const rest = (fence[2] ?? "").trim();
        if (rest.length > 0 && len === aimdFenceLen) {
          innerDepth += 1;
          aimdLines.push(line);
          continue;
        }
        if (rest.length === 0 && len >= aimdFenceLen) {
          if (innerDepth > 0 && len === aimdFenceLen) {
            innerDepth -= 1;
            aimdLines.push(line);
            continue;
          }
          inAimd = false;
          continue;
        }
      }
      aimdLines.push(line);
    } else if (inToml) {
      if (fence && (fence[2] ?? "").trim().length === 0 && fence[1]!.length >= tomlFenceLen) {
        inToml = false;
        continue;
      }
      tomlLines.push(line);
    }
  }

  const aimd = aimdLines.join("\n").trim();
  const toml = tomlLines.join("\n").trim();
  if (aimd && (/^#\s+\S+/m.test(aimd) || AIMD_HINT_RE.test(aimd))) {
    return {
      "protocol.aimd": aimd,
      ...(toml ? { "protocol.toml": toml } : {}),
    };
  }
  return null;
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AlertTriangle, ArrowUpRight, CheckCircle2, Clock, Code2, FileCode2, Send, Wrench } from "@lucide/vue";
import { invokeCommand, type ProtocolSummary } from "../../api.js";
import { buildDraftPreviewIr } from "../../utils/isomorphicKernel.js";
import { humanizeIdentifier, humanizeTitle } from "../../utils/humanize.js";

const props = withDefaults(
  defineProps<{
    files: Record<string, string>;
    projectId?: string;
    fromCompilerActivity?: boolean;
    canPublish?: boolean;
    publishing?: boolean;
    repairBusy?: boolean;
    repairDisabled?: boolean;
    publishedProtocols?: ReadonlyArray<Pick<ProtocolSummary, "protocol_id" | "version">>;
    pendingPublishApproval?: boolean;
  }>(),
  {
    projectId: "",
    fromCompilerActivity: false,
    canPublish: true,
    publishing: false,
    repairBusy: false,
    repairDisabled: false,
    publishedProtocols: () => [],
    pendingPublishApproval: false,
  },
);

const emit = defineEmits<{
  (e: "openEditor", files: Record<string, string>): void;
  (e: "openPublished", payload: { protocolId: string; version: string }): void;
  (e: "queuePublish", files: Record<string, string>): void;
  (e: "fixDraft", payload: { files: Record<string, string>; compileError: string }): void;
}>();

const showSource = ref(false);
const serverCompileIr = ref<Record<string, any> | null>(null);
const serverCompileError = ref<string | null>(null);
let serverCheckSeq = 0;

watch(
  [
    () => props.projectId,
    () => props.fromCompilerActivity,
    () => props.files["protocol.aimd"] ?? "",
    () => props.files["protocol.toml"] ?? "",
  ],
  async ([projectId, fromCompilerActivity, aimd, toml]) => {
    const seq = ++serverCheckSeq;
    if (!projectId || fromCompilerActivity) {
      serverCompileIr.value = null;
      serverCompileError.value = null;
      return;
    }
    const localIr = buildDraftPreviewIr(aimd, toml);
    if (localIr._compile_error) {
      serverCompileIr.value = null;
      serverCompileError.value = null;
      return;
    }
    try {
      const res = await invokeCommand<{ ir: Record<string, any> }>("protocols.compile_preview", {
        project_id: projectId,
        files: props.files,
      });
      if (seq !== serverCheckSeq) return;
      if (res.result?.ir) {
        serverCompileIr.value = res.result.ir;
        serverCompileError.value = null;
      }
    } catch (err) {
      if (seq === serverCheckSeq) {
        serverCompileIr.value = null;
        serverCompileError.value = err instanceof Error ? err.message : String(err);
      }
    }
  },
  { immediate: true },
);

const compiled = computed(
  () =>
    serverCompileIr.value ??
    buildDraftPreviewIr(props.files["protocol.aimd"] ?? "", props.files["protocol.toml"] ?? ""),
);

const compileError = computed<string>(() => {
  const localErr = compiled.value._compile_error ? String(compiled.value._compile_error) : "";
  return localErr || serverCompileError.value || "";
});

const isVerified = computed(() => !compileError.value);

const draftProtocolId = computed(() => String(compiled.value.protocol?.id ?? "").trim());
const draftProtocolVersion = computed(() => String(compiled.value.protocol?.version ?? "").trim());

const isAlreadyPublished = computed(() => {
  const pid = draftProtocolId.value;
  const ver = draftProtocolVersion.value;
  if (!pid || !ver) return false;
  return props.publishedProtocols.some((p) => p.protocol_id === pid && p.version === ver);
});

const statusToneClass = computed(() => {
  if (isAlreadyPublished.value) return "is-verified";
  if (!isVerified.value || props.pendingPublishApproval) return "is-draft";
  return "is-verified";
});

const statusLabel = computed(() => {
  if (isAlreadyPublished.value) return "Published";
  if (!isVerified.value) return "Needs Compiler Fix";
  if (props.pendingPublishApproval) return "Pending Approval";
  return props.fromCompilerActivity || serverCompileIr.value ? "Compiler Verified" : "AIMD 2.0 Ready";
});

const displayTitle = computed(() => {
  const raw = String(compiled.value.protocol?.title ?? "Protocol Draft");
  return humanizeTitle(raw, false);
});

const displayVersion = computed(() => {
  const v = String(compiled.value.protocol?.version ?? "1.0.0");
  return v === "0.0.0-draft" ? "Draft" : `v${v}`;
});

const stepCount = computed(() => {
  const irSteps = compiled.value.fields?.steps ?? [];
  if (irSteps.length > 0 || isVerified.value) return irSteps.length;
  const aimd = props.files["protocol.aimd"] ?? "";
  const ids = new Set<string>();
  for (const m of aimd.matchAll(/\{#step:([a-zA-Z_][a-zA-Z0-9_-]*)/g)) {
    if (m[1]) ids.add(m[1]);
  }
  return ids.size;
});

const varList = computed<Array<{ id: string; label: string }>>(() => {
  const irVars = compiled.value.fields?.vars ?? [];
  if (irVars.length > 0 || isVerified.value) {
    return irVars.map((v: Record<string, unknown>) => ({
      id: String(v.id ?? ""),
      label: v.label ? humanizeTitle(String(v.label), false) : humanizeIdentifier(String(v.id ?? "")),
    }));
  }
  const aimd = props.files["protocol.aimd"] ?? "";
  const toml = props.files["protocol.toml"] ?? "";
  const tomlLabels = new Map<string, string>();
  const fieldBlocks = toml.split(/^\s*\[fields\.([a-zA-Z_][a-zA-Z0-9_]*)\]\s*$/m);
  for (let i = 1; i + 1 < fieldBlocks.length; i += 2) {
    const fid = fieldBlocks[i]!;
    const body = fieldBlocks[i + 1] ?? "";
    const lm = body.match(/^\s*label\s*=\s*"([^"]+)"/m);
    if (lm?.[1]) tomlLabels.set(fid, lm[1]);
  }
  const ids = new Set<string>();
  const out: Array<{ id: string; label: string }> = [];
  for (const m of aimd.matchAll(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g)) {
    const fid = m[1];
    if (!fid || ids.has(fid)) continue;
    ids.add(fid);
    const rawLbl = tomlLabels.get(fid);
    out.push({
      id: fid,
      label: rawLbl ? humanizeTitle(rawLbl, false) : humanizeIdentifier(fid),
    });
  }
  return out;
});

const formulaCount = computed(() => {
  const irNodes = compiled.value.assigners?.nodes ?? [];
  if (irNodes.length > 0 || isVerified.value) return irNodes.length;
  const toml = props.files["protocol.toml"] ?? "";
  return [...toml.matchAll(/^\s*\[\[assigners\]\]\s*$/gm)].length;
});

const checkCount = computed(() => {
  const irChecks = compiled.value.fields?.checks ?? [];
  if (irChecks.length > 0 || isVerified.value) return irChecks.length;
  const aimd = props.files["protocol.aimd"] ?? "";
  const ids = new Set<string>();
  for (const m of aimd.matchAll(/\{#check:([a-zA-Z_][a-zA-Z0-9_-]*)/g)) {
    if (m[1]) ids.add(m[1]);
  }
  return ids.size;
});

const previewFieldLabels = computed(() => varList.value.slice(0, 6).map((v) => v.label));
const extraFieldCount = computed(() => Math.max(0, varList.value.length - 6));
</script>

<template>
  <div class="dsh-proto-draft-card" data-testid="copilot-protocol-draft-card">
    <div class="dsh-proto-draft-head">
      <div class="dsh-proto-draft-title-row">
        <FileCode2 :size="15" class="dsh-proto-draft-icon" />
        <strong class="dsh-proto-draft-title">{{ displayTitle }}</strong>
        <span class="dsh-proto-draft-ver tabular">{{ displayVersion }}</span>
      </div>
      <span
        class="dsh-proto-draft-status"
        :class="statusToneClass"
      >
        <CheckCircle2 v-if="isAlreadyPublished || (isVerified && !pendingPublishApproval)" :size="11" />
        <Clock v-else-if="isVerified && pendingPublishApproval" :size="11" />
        <AlertTriangle v-else :size="11" />
        <span>{{ statusLabel }}</span>
      </span>
    </div>

    <div
      v-if="compileError && !isAlreadyPublished"
      class="dsh-proto-compile-issue"
      data-testid="copilot-draft-compile-issue"
    >
      <strong>Compiler check:</strong>
      <span>{{ compileError }}</span>
    </div>

    <div class="dsh-proto-draft-stats tabular">
      <span>{{ stepCount }} {{ stepCount === 1 ? "step" : "steps" }}</span>
      <span aria-hidden="true">·</span>
      <span>{{ varList.length }} {{ varList.length === 1 ? "field" : "fields" }}</span>
      <template v-if="formulaCount > 0">
        <span aria-hidden="true">·</span>
        <span>{{ formulaCount }} {{ formulaCount === 1 ? "auto-formula" : "auto-formulas" }}</span>
      </template>
      <template v-if="checkCount > 0">
        <span aria-hidden="true">·</span>
        <span>{{ checkCount }} {{ checkCount === 1 ? "check" : "checks" }}</span>
      </template>
    </div>

    <div v-if="previewFieldLabels.length > 0" class="dsh-proto-draft-fields">
      <span v-for="(lbl, idx) in previewFieldLabels" :key="idx" class="dsh-proto-field-chip">
        {{ lbl }}
      </span>
      <span v-if="extraFieldCount > 0" class="dsh-proto-field-more tabular">
        +{{ extraFieldCount }} more
      </span>
    </div>

    <div class="dsh-proto-draft-actions">
      <button
        v-if="compileError && !isAlreadyPublished"
        type="button"
        class="dsh-proto-btn is-fix"
        :disabled="repairBusy || repairDisabled"
        data-testid="copilot-fix-draft-btn"
        @click="emit('fixDraft', { files, compileError })"
      >
        <Wrench :size="12" />
        <span>{{ repairBusy ? "Fixing…" : "Fix with Co-Pilot" }}</span>
      </button>

      <button
        v-if="isAlreadyPublished"
        type="button"
        class="dsh-proto-btn is-primary"
        data-testid="copilot-open-published-protocol-btn"
        @click="
          emit('openPublished', {
            protocolId: draftProtocolId,
            version: draftProtocolVersion,
          })
        "
      >
        <span>Open Protocol</span>
        <ArrowUpRight :size="13" />
      </button>

      <button
        v-else
        type="button"
        class="dsh-proto-btn"
        :class="compileError ? 'is-secondary' : 'is-primary'"
        data-testid="copilot-open-draft-editor-btn"
        @click="emit('openEditor', files)"
      >
        <span>Open in Protocol Editor</span>
        <ArrowUpRight :size="13" />
      </button>

      <button
        v-if="canPublish && isVerified && !isAlreadyPublished && !pendingPublishApproval"
        type="button"
        class="dsh-proto-btn is-secondary"
        :disabled="publishing"
        data-testid="copilot-publish-draft-btn"
        @click="emit('queuePublish', files)"
      >
        <Send :size="12" />
        <span>{{ publishing ? "Submitting…" : "Queue for Approval" }}</span>
      </button>

      <button
        type="button"
        class="dsh-proto-btn is-ghost"
        data-testid="copilot-toggle-draft-source-btn"
        @click="showSource = !showSource"
      >
        <Code2 :size="12" />
        <span>{{ showSource ? "Hide Source" : "View AIMD & TOML" }}</span>
      </button>
    </div>

    <div v-if="showSource" class="dsh-proto-source-drawer" data-testid="copilot-draft-source-drawer">
      <div class="dsh-proto-source-label">protocol.aimd</div>
      <pre class="dsh-proto-source-pre">{{ files["protocol.aimd"] }}</pre>
      <template v-if="files['protocol.toml']">
        <div class="dsh-proto-source-label">protocol.toml</div>
        <pre class="dsh-proto-source-pre">{{ files["protocol.toml"] }}</pre>
      </template>
    </div>
  </div>
</template>

<style scoped>
.dsh-proto-draft-card {
  margin-top: 12px;
  padding: 13px 15px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dsh-proto-draft-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.dsh-proto-draft-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.dsh-proto-draft-icon {
  color: var(--accent-teal);
  flex-shrink: 0;
}
.dsh-proto-draft-title {
  font-size: 14px;
  font-weight: 620;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-proto-draft-ver {
  font-size: 11px;
  font-weight: 560;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--paper-anodized);
  color: var(--text-secondary);
  flex-shrink: 0;
}
.dsh-proto-draft-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  flex-shrink: 0;
}
.dsh-proto-draft-status.is-verified {
  background: var(--success-soft);
  color: var(--success);
}
.dsh-proto-draft-status.is-draft {
  background: var(--warn-soft);
  color: var(--warn);
}
.dsh-proto-compile-issue {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid rgba(217, 119, 6, 0.28);
  background: var(--warn-soft);
  color: var(--text-primary);
  font-size: 12px;
  line-height: 1.45;
}
.dsh-proto-compile-issue strong {
  color: var(--warn);
  font-weight: 600;
}
.dsh-proto-btn.is-fix {
  background: var(--accent);
  border: 1px solid var(--accent);
  color: #ffffff;
}
.dsh-proto-btn.is-fix:hover:not(:disabled) {
  background: var(--accent-hover);
}
.dsh-proto-btn.is-fix:disabled {
  opacity: 0.55;
  cursor: default;
}
.dsh-proto-draft-stats {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}
.dsh-proto-draft-fields {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.dsh-proto-field-chip {
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--paper-warm);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}
.dsh-proto-field-more {
  font-size: 11.5px;
  color: var(--text-muted);
  padding-left: 2px;
}
.dsh-proto-draft-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  padding-top: 2px;
}
.dsh-proto-btn {
  appearance: none;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 550;
  height: 30px;
  padding: 0 11px;
  border-radius: var(--radius-sm);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
.dsh-proto-btn.is-primary {
  background: var(--accent);
  border: 1px solid var(--accent);
  color: #ffffff;
}
.dsh-proto-btn.is-primary:hover {
  background: var(--accent-hover);
}
.dsh-proto-btn.is-secondary {
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  color: var(--text-primary);
}
.dsh-proto-btn.is-secondary:hover:not(:disabled) {
  background: var(--paper-anodized);
  border-color: var(--border-strong);
}
.dsh-proto-btn.is-secondary:disabled {
  opacity: 0.55;
  cursor: default;
}
.dsh-proto-btn.is-ghost {
  background: transparent;
  border: 1px solid transparent;
  color: var(--text-secondary);
  margin-left: auto;
}
.dsh-proto-btn.is-ghost:hover {
  background: var(--paper-anodized);
  color: var(--text-primary);
}
.dsh-proto-source-drawer {
  border-top: 1px solid var(--border-subtle);
  padding-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dsh-proto-source-label {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}
.dsh-proto-source-pre {
  margin: 0;
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-primary);
  max-height: 220px;
  overflow: auto;
  white-space: pre-wrap;
}
</style>
