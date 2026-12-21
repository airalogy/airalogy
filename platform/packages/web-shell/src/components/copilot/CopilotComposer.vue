<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Loader2,
  Mail,
  Paperclip,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Slash,
  SlidersHorizontal,
  Sparkles,
  Square,
  Table2,
  TrendingUp,
  Upload,
  X,
  Zap,
} from "@lucide/vue";
import { choiceFilter } from "@airalogy/plugin-sdk-web";
import type { ProtocolSummary } from "../../api.js";
import VoiceNote from "./VoiceNote.vue";
import { vCopilotPopover } from "./popover.js";
import {
  COPILOT_SLASH_COMMANDS,
  formatBytesCompact,
  type ResearchTools,
  type CopilotAttachmentItem,
  type CopilotGatewayProvider,
  type CopilotMentionCandidate,
  type CopilotModelGroup,
  type CopilotPermissionMode,
  type CopilotReasoningEffort,
  type CopilotSkillItem,
  type CopilotSlashCommand,
  type DetectedDriverInfo,
} from "./types.js";

const props = defineProps<{
  modelValue: string;
  phase: "hero" | "active";
  layoutMode: "center" | "docked";
  permissionMode: CopilotPermissionMode;
  attachLiveScreen: boolean;
  pinnedProtocolId: string;
  protocols: ProtocolSummary[];
  attachments?: CopilotAttachmentItem[];
  uploadingAttachments?: boolean;
  mentionCandidates?: CopilotMentionCandidate[];
  loadingMentions?: boolean;
  skills?: CopilotSkillItem[];
  selectedSkillKey?: string;
  selectedDriver: DetectedDriverInfo | null;
  driverAvatarUrl: string | null;
  gatewayModel: string | null;
  selectedModel?: string;
  availableModels?: string[];
  modelGroups?: CopilotModelGroup[];
  gatewayBackendId?: string;
  voice?: ResearchTools | null;
  orgId?: string;
  voiceScope?: string;
  gatewayBackendTitle?: string;
  gatewayProviders?: CopilotGatewayProvider[];
  switchingProvider?: boolean;
  reasoningEffort?: CopilotReasoningEffort;
  isRunning: boolean;
  hasActiveRun: boolean;
  cancelling: boolean;
  sending: boolean;
  turnCount: number;
  followStageEnabled: boolean;
  focusLabel?: string;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", val: string): void;
  (e: "update:permissionMode", val: CopilotPermissionMode): void;
  (e: "update:attachLiveScreen", val: boolean): void;
  (e: "clearFocus"): void;
  (e: "update:pinnedProtocolId", val: string): void;
  (e: "update:selectedSkillKey", val: string): void;
  (e: "update:selectedModel", val: string): void;
  (e: "update:reasoningEffort", val: CopilotReasoningEffort): void;
  (e: "attachFiles", files: File[]): void;
  (e: "removeAttachment", artifactId: string): void;
  (e: "searchMentions", query: string): void;
  (e: "selectMention", item: CopilotMentionCandidate): void;
  (e: "send"): void;
  (e: "stop"): void;
  (e: "openDriverPicker"): void;
  (e: "switchProvider", backendId: string): void;
  (e: "openGatewayConfig"): void;
  (e: "dictating"): void;
}>();

const rootEl = ref<HTMLElement | null>(null);
const textareaEl = ref<HTMLTextAreaElement | null>(null);
const fileInputEl = ref<HTMLInputElement | null>(null);
const mic = ref<InstanceType<typeof VoiceNote>>();
const dictating = ref(false);
const voiceStatus = ref("");
const voiceError = ref("");
watch([() => props.voiceScope, () => props.isRunning], () => {
  dictating.value = false;
  voiceStatus.value = voiceError.value = "";
});
function onDictating(busy: boolean) {
  dictating.value = busy;
  if (busy) {
    voiceError.value = "";
    closeAllMenus();
    emit("dictating");
  }
}
function insertTranscript(text: string) {
  const draft = props.modelValue;
  const caret = textareaEl.value?.selectionEnd ?? draft.length;
  const before = draft.slice(0, caret);
  const after = draft.slice(caret);
  const prefix = /[a-z0-9]$/i.test(before) && /^[a-z0-9]/i.test(text) ? " " : "";
  const suffix = /[a-z0-9]$/i.test(text) && /^[a-z0-9]/i.test(after) ? " " : "";
  const spoken = before + prefix + text;
  emit("update:modelValue", spoken + suffix + after);
  void nextTick(() => {
    textareaEl.value?.focus();
    textareaEl.value?.setSelectionRange(spoken.length, spoken.length);
    syncCursorPos();
  });
}
const focused = ref(false);
const dragOver = ref(false);
const showPlusMenu = ref(false);
const plusMenuView = ref<"root" | "protocol" | "skill">("root");
const showPermissionMenu = ref(false);
const protocolSearch = ref("");
const skillSearch = ref("");
const showModelMenu = ref(false);
const modelSearch = ref("");
const modelSearchEl = ref<HTMLInputElement | null>(null);

const EFFORT_OPTIONS: ReadonlyArray<{ value: CopilotReasoningEffort; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "off", label: "Off" },
  { value: "low", label: "Low" },
  { value: "high", label: "High" },
  { value: "max", label: "Max" },
];

const activeModelId = computed<string>(
  () => (props.selectedModel ?? "").trim() || (props.gatewayModel ?? "").trim(),
);

const isDeepSeekMode = computed<boolean>(
  () =>
    props.gatewayBackendId === "deepseek" ||
    props.selectedDriver?.driver_id === "deepseek-harness",
);

function prettyModelName(id: string, explicitLabel?: string): string {
  if (explicitLabel && explicitLabel.trim()) return explicitLabel.trim();
  if (id === "deepseek-flash") return "DeepSeek-V4.1-Flash";
  if (id === "deepseek-v4-pro") return "DeepSeek-V4-Pro";
  return id;
}

const resolvedModelGroups = computed<
  Array<{
    provider_id: string;
    provider_title: string;
    models: Array<{ id: string; label: string; badge: string }>;
  }>
>(() => {
  if (props.modelGroups && props.modelGroups.length > 0) {
    return props.modelGroups
      .map((grp) => ({
        provider_id: grp.provider_id,
        provider_title: grp.provider_title,
        models: grp.models.map((m) => ({
          id: m.id,
          label: prettyModelName(m.id, m.label),
          badge: m.badge || (m.id === props.gatewayModel ? "Default" : ""),
        })),
      }))
      .filter((grp) => grp.models.length > 0);
  }

  const models: Array<{ id: string; label: string; badge: string }> = [];
  const seen = new Set<string>();
  const add = (id: string, badge: string) => {
    const clean = id.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    models.push({
      id: clean,
      label: prettyModelName(clean),
      badge,
    });
  };
  if (props.gatewayBackendId === "deepseek") {
    add("deepseek-flash", "1M");
    add("deepseek-v4-pro", "1M");
  }
  if (props.gatewayModel) {
    add(props.gatewayModel, "Default");
  }
  for (const m of props.availableModels ?? []) {
    add(m, "");
  }
  if (models.length === 0) return [];
  return [
    {
      provider_id: props.gatewayBackendId || "workspace",
      provider_title:
        props.gatewayBackendTitle ||
        (props.gatewayBackendId === "deepseek" ? "DeepSeek" : "Workspace Models"),
      models,
    },
  ];
});

const filteredModelGroups = computed(() => {
  if (!modelSearch.value.trim()) return resolvedModelGroups.value;
  const match = choiceFilter(modelSearch.value);
  return resolvedModelGroups.value
    .map((grp) => ({
      ...grp,
      models: grp.models.filter((m) => match(m.id, m.label, m.badge, grp.provider_title)),
    }))
    .filter((grp) => grp.models.length > 0);
});

const activeModelLabel = computed<string>(() => {
  const id = activeModelId.value;
  if (!id) return props.layoutMode === "docked" ? "Model" : props.selectedDriver?.short_name || "DSH";
  for (const grp of resolvedModelGroups.value) {
    const found = grp.models.find((m) => m.id === id);
    if (found) return found.label;
  }
  return prettyModelName(id);
});

const compactModelLabel = computed(() => activeModelLabel.value.replace(/^DeepSeek-(V[\d.]+)-(Flash|Pro)$/i, "$1 $2"));
const showModelSearch = computed(() => props.layoutMode === "center"
  || resolvedModelGroups.value.reduce((sum, group) => sum + group.models.length, 0) > 6);

function closeAllMenus() {
  showPlusMenu.value = false;
  plusMenuView.value = "root";
  showPermissionMenu.value = false;
  showModelMenu.value = false;
}

function togglePlusMenu() {
  if (props.isRunning) return;
  slashMenuForced.value = false;
  showPermissionMenu.value = false;
  showModelMenu.value = false;
  if (showPlusMenu.value) {
    showPlusMenu.value = false;
    plusMenuView.value = "root";
  } else {
    plusMenuView.value = "root";
    showPlusMenu.value = true;
  }
}

function togglePermissionMenu() {
  slashMenuForced.value = false;
  showPlusMenu.value = false;
  plusMenuView.value = "root";
  showModelMenu.value = false;
  showPermissionMenu.value = !showPermissionMenu.value;
}

const readyProviders = computed<CopilotGatewayProvider[]>(() =>
  (props.gatewayProviders ?? []).filter((p) => p.ready),
);

const unconfiguredProviderCount = computed<number>(
  () => (props.gatewayProviders ?? []).filter((p) => !p.ready).length,
);

const showProviderSwitcher = computed<boolean>(
  () => readyProviders.value.length > 1,
);

function onSelectProvider(prov: CopilotGatewayProvider) {
  if (props.switchingProvider) return;
  if (prov.backend_id === props.gatewayBackendId && prov.active) return;
  modelSearch.value = "";
  emit("switchProvider", prov.backend_id);
}

function onOpenGatewayConfig() {
  showModelMenu.value = false;
  modelSearch.value = "";
  emit("openGatewayConfig");
}

function toggleModelMenu() {
  slashMenuForced.value = false;
  showPlusMenu.value = false;
  plusMenuView.value = "root";
  showPermissionMenu.value = false;
  showModelMenu.value = !showModelMenu.value;
  if (showModelMenu.value) {
    modelSearch.value = "";
    void nextTick(() => modelSearchEl.value?.focus());
  }
}

function selectModelOption(modelId: string) {
  emit("update:selectedModel", modelId);
  showModelMenu.value = false;
  modelSearch.value = "";
}

function selectReasoningEffort(effort: CopilotReasoningEffort) {
  emit("update:reasoningEffort", effort);
}

const PERMISSION_OPTIONS: ReadonlyArray<{
  value: CopilotPermissionMode;
  label: string;
  description: string;
  className: string;
}> = [
  {
    value: "read-only",
    label: "Read-only",
    description: "Inspect and analyze only; all writes blocked",
    className: "is-readonly",
  },
  {
    value: "workspace-write",
    label: "Guarded Write",
    description: "Writes pause for Approval Inbox review",
    className: "is-write",
  },
  {
    value: "full-access",
    label: "Full Access",
    description: "Auto-execute writes within your risk ceiling",
    className: "is-full-access",
  },
];

const activePermissionOption = computed(
  () => PERMISSION_OPTIONS.find((o) => o.value === props.permissionMode) ?? PERMISSION_OPTIONS[1]!,
);

function selectPermissionMode(mode: CopilotPermissionMode) {
  emit("update:permissionMode", mode);
  showPermissionMenu.value = false;
}
const slashMenuForced = ref(false);
const slashDismissed = ref(false);
const slashActiveIdx = ref(0);
const cursorPos = ref(0);
const mentionDismissed = ref(false);
const mentionActiveIdx = ref(0);

const activeAttachments = computed(() => props.attachments ?? []);
const availableSkills = computed(() => props.skills ?? []);
const selectedSkill = computed(
  () => availableSkills.value.find((s) => s.key === (props.selectedSkillKey ?? "")) ?? null,
);

const filteredSkills = computed(() => {
  if (!skillSearch.value.trim()) return availableSkills.value;
  const match = choiceFilter(skillSearch.value);
  return availableSkills.value.filter((s) => match(s.title, s.summary, s.id, s.plugin_name));
});

const showFocus = computed(() => props.followStageEnabled && props.attachLiveScreen && !!props.focusLabel);
const hasAccessoryStrip = computed(
  () =>
    showFocus.value ||
    Boolean(selectedProtocol.value) ||
    Boolean(selectedSkill.value) ||
    activeAttachments.value.length > 0 ||
    Boolean(props.uploadingAttachments),
);

const selectedProtocol = computed(
  () => props.protocols.find((p) => p.protocol_id === props.pinnedProtocolId) ?? null,
);

const filteredProtocols = computed(() => {
  if (!protocolSearch.value.trim()) return props.protocols;
  const match = choiceFilter(protocolSearch.value);
  return props.protocols.filter((p) => match(p.protocol_id, p.title, p.version));
});

watch(plusMenuView, (view) => {
  if (view === "root") return;
  const menu = rootEl.value?.querySelector(".dsh-plus-menu");
  const selected = menu?.querySelector<HTMLElement>(".dsh-upward-option.active");
  const target = menu?.querySelector<HTMLInputElement>(".dsh-upward-search") ?? selected;
  target?.focus({ preventScroll: true });
  selected?.scrollIntoView?.({ block: "nearest" });
}, { flush: "post" });

const slashQuery = computed<string | null>(() => {
  if (slashDismissed.value) return null;
  const raw = props.modelValue;
  if (raw.startsWith("/") && !raw.includes("\n") && !raw.includes(" ")) {
    return raw.toLowerCase();
  }
  return slashMenuForced.value ? "/" : null;
});

const filteredSlashCommands = computed<CopilotSlashCommand[]>(() => {
  if (slashQuery.value === null) return [];
  const q = slashQuery.value;
  if (q === "/") return COPILOT_SLASH_COMMANDS;
  return COPILOT_SLASH_COMMANDS.filter(
    (c) => c.command.includes(q) || c.label.includes(q.slice(1)),
  );
});

const showSlashMenu = computed<boolean>(
  () => !props.isRunning && slashQuery.value !== null && filteredSlashCommands.value.length > 0,
);

watch(filteredSlashCommands, () => {
  slashActiveIdx.value = 0;
});

const mentionMatch = computed<{ start: number; end: number; query: string } | null>(() => {
  if (mentionDismissed.value || props.isRunning || showSlashMenu.value) return null;
  const end = Math.min(cursorPos.value, props.modelValue.length);
  if (end <= 0) return null;
  const before = props.modelValue.slice(0, end);
  const m = /(?:^|\s)@([^\s@]{0,60})$/.exec(before);
  if (!m) return null;
  const query = m[1] ?? "";
  return { start: end - query.length - 1, end, query };
});

const resolvedMentions = computed<CopilotMentionCandidate[]>(() => props.mentionCandidates ?? []);

const showMentionMenu = computed<boolean>(() => {
  if (!mentionMatch.value) return false;
  return (
    Boolean(props.loadingMentions) ||
    resolvedMentions.value.length > 0 ||
    mentionMatch.value.query.length > 0
  );
});

watch(
  () => mentionMatch.value?.query ?? null,
  (q) => {
    if (q !== null) {
      mentionActiveIdx.value = 0;
      emit("searchMentions", q);
    }
  },
);

watch(resolvedMentions, (list) => {
  if (mentionActiveIdx.value >= list.length) mentionActiveIdx.value = 0;
});

function syncCursorPos() {
  const el = textareaEl.value;
  if (!el) return;
  cursorPos.value = el.selectionStart ?? props.modelValue.length;
}

function applyMention(item: CopilotMentionCandidate) {
  const match = mentionMatch.value;
  if (!match) return;
  const before = props.modelValue.slice(0, match.start);
  const after = props.modelValue.slice(match.end);
  const inserted = `${item.ref_id} `;
  const nextVal = `${before}${inserted}${after}`;
  const nextCaret = before.length + inserted.length;
  mentionDismissed.value = false;
  cursorPos.value = nextCaret;
  emit("update:modelValue", nextVal);
  emit("selectMention", item);
  void nextTick(() => {
    syncTextareaHeight();
    const el = textareaEl.value;
    if (el) {
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    }
  });
}

function syncTextareaHeight() {
  const el = textareaEl.value;
  if (!el) return;
  el.style.height = "auto";
  const minH = props.phase === "hero" && props.layoutMode === "center" ? 56 : 38;
  const maxH = props.layoutMode === "docked" ? 168 : 240;
  const measured = el.scrollHeight || minH;
  el.style.height = `${Math.max(minH, Math.min(measured, maxH))}px`;
}

watch(
  () => [props.modelValue, props.phase, props.layoutMode],
  () => {
    void nextTick(syncTextareaHeight);
  },
);

function onInput(ev: Event) {
  const target = ev.target as HTMLTextAreaElement;
  const val = target.value;
  cursorPos.value = target.selectionStart ?? val.length;
  slashDismissed.value = false;
  mentionDismissed.value = false;
  if (!val.startsWith("/")) slashMenuForced.value = false;
  emit("update:modelValue", val);
}

function applySlashCommand(cmd: CopilotSlashCommand) {
  slashMenuForced.value = false;
  slashDismissed.value = false;
  emit("update:modelValue", cmd.prompt);
  void nextTick(() => {
    syncTextareaHeight();
    textareaEl.value?.focus();
  });
}

function toggleSlashButton() {
  if (props.isRunning) return;
  closeAllMenus();
  if (showSlashMenu.value) {
    slashMenuForced.value = false;
    slashDismissed.value = true;
  } else {
    slashDismissed.value = false;
    slashMenuForced.value = true;
    slashActiveIdx.value = 0;
    textareaEl.value?.focus();
  }
}

function selectProtocol(protocolId: string) {
  emit("update:pinnedProtocolId", protocolId);
  showPlusMenu.value = false;
  plusMenuView.value = "root";
  protocolSearch.value = "";
}

function selectSkill(skillKey: string) {
  emit("update:selectedSkillKey", skillKey);
  showPlusMenu.value = false;
  plusMenuView.value = "root";
  skillSearch.value = "";
}

function triggerFilePicker() {
  if (props.isRunning || props.uploadingAttachments) return;
  closeAllMenus();
  fileInputEl.value?.click();
}

function onFileInputChange(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const files = input.files ? Array.from(input.files) : [];
  input.value = "";
  if (files.length > 0) emit("attachFiles", files);
}

function onDragOver(ev: DragEvent) {
  if (props.isRunning) return;
  if (ev.dataTransfer?.types?.includes("Files")) {
    dragOver.value = true;
  }
}

function onDragLeave(ev: DragEvent) {
  const cur = ev.currentTarget as HTMLElement | null;
  if (cur && ev.relatedTarget && cur.contains(ev.relatedTarget as Node)) return;
  dragOver.value = false;
}

function onDropFiles(ev: DragEvent) {
  dragOver.value = false;
  if (props.isRunning) return;
  const files = ev.dataTransfer?.files ? Array.from(ev.dataTransfer.files) : [];
  if (files.length > 0) emit("attachFiles", files);
}

function revealSuggestion() {
  void nextTick(() => rootEl.value?.querySelector(".dsh-slash-item.is-active")?.scrollIntoView?.({ block: "nearest" }));
}

function onKeydown(ev: KeyboardEvent) {
  if (ev.isComposing) return;
  if (showSlashMenu.value) {
    const list = filteredSlashCommands.value;
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      slashActiveIdx.value = (slashActiveIdx.value + 1) % list.length;
      revealSuggestion();
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      slashActiveIdx.value = (slashActiveIdx.value - 1 + list.length) % list.length;
      revealSuggestion();
      return;
    }
    if ((ev.key === "Enter" || ev.key === "Tab") && !ev.shiftKey && !ev.isComposing) {
      const picked = list[slashActiveIdx.value];
      if (picked) {
        ev.preventDefault();
        applySlashCommand(picked);
        return;
      }
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      slashMenuForced.value = false;
      slashDismissed.value = true;
      return;
    }
  }

  if (showMentionMenu.value) {
    const list = resolvedMentions.value;
    if (ev.key === "ArrowDown" && list.length > 0) {
      ev.preventDefault();
      mentionActiveIdx.value = (mentionActiveIdx.value + 1) % list.length;
      revealSuggestion();
      return;
    }
    if (ev.key === "ArrowUp" && list.length > 0) {
      ev.preventDefault();
      mentionActiveIdx.value = (mentionActiveIdx.value - 1 + list.length) % list.length;
      revealSuggestion();
      return;
    }
    if ((ev.key === "Enter" || ev.key === "Tab") && !ev.shiftKey && !ev.isComposing && list.length > 0) {
      const picked = list[mentionActiveIdx.value];
      if (picked) {
        ev.preventDefault();
        applyMention(picked);
        return;
      }
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      mentionDismissed.value = true;
      return;
    }
  }

  if (
    ev.key === "Escape" &&
    (showPlusMenu.value || showPermissionMenu.value || showModelMenu.value)
  ) {
    ev.preventDefault();
    closeAllMenus();
    return;
  }

  if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault();
    if (!dictating.value) emit("send");
  }
}

function onDocumentPointerDown(ev: MouseEvent) {
  const root = rootEl.value;
  if (!root || root.contains(ev.target as Node)) return;
  closeAllMenus();
  slashMenuForced.value = false;
  slashDismissed.value = true;
  mentionDismissed.value = true;
}

function onWindowKeydown(ev: KeyboardEvent) {
  if (ev.isComposing || ev.key !== "Escape") return;
  if (
    showPlusMenu.value ||
    showPermissionMenu.value ||
    showModelMenu.value ||
    slashMenuForced.value ||
    showMentionMenu.value
  ) {
    closeAllMenus();
    slashMenuForced.value = false;
    slashDismissed.value = true;
    mentionDismissed.value = true;
  }
}

onMounted(() => {
  void nextTick(syncTextareaHeight);
  if (typeof document !== "undefined") {
    document.addEventListener("pointerdown", onDocumentPointerDown);
    window.addEventListener("keydown", onWindowKeydown);
  }
});

onBeforeUnmount(() => {
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onDocumentPointerDown);
    window.removeEventListener("keydown", onWindowKeydown);
  }
});

defineExpose({
  focus: () => textareaEl.value?.focus(),
});
</script>

<template>
  <div
    ref="rootEl"
    class="dsh-composer-wrap"
    :class="[`is-${phase}`, `is-${layoutMode}`]"
  >
    <div
      class="dsh-composer-card"
      :class="{ 'is-focused': focused, 'is-running': isRunning, 'is-dragover': dragOver }"
      @dragenter.prevent="onDragOver"
      @dragover.prevent="onDragOver"
      @dragleave="onDragLeave"
      @drop.prevent="onDropFiles"
    >
      <input
        ref="fileInputEl"
        type="file"
        multiple
        class="dsh-sr-file-input"
        accept=".csv,.tsv,.xlsx,.xls,.json,.jsonl,.pdf,.doc,.docx,.ppt,.pptx,.md,.txt,.png,.jpg,.jpeg,.webp,.gif,.tif,.tiff,.bmp,.svg,.eml,.mp3,.wav,.ogg,.opus"
        data-testid="copilot-file-input"
        @change="onFileInputChange"
      />

      <div v-if="dragOver" class="dsh-drop-overlay" aria-hidden="true">
        <Upload :size="15" />
        <span>Drop files to attach them to your message</span>
      </div>
      <!-- Floating Slash Command Palette (DSH overlayAnchor pattern) -->
      <div
        v-if="showSlashMenu"
        v-copilot-popover="{ width: 380 }"
        class="dsh-slash-menu"
        role="listbox"
        data-testid="copilot-slash-menu"
      >
        <div class="dsh-slash-menu-head">
          <span>Quick Commands</span>
          <span class="dsh-slash-kbd">↑↓ Select · ↵ Insert · Esc Close</span>
        </div>
        <button
          v-for="(cmd, idx) in filteredSlashCommands"
          :key="cmd.command"
          type="button"
          role="option"
          :aria-selected="idx === slashActiveIdx"
          class="dsh-slash-item"
          :class="{ 'is-active': idx === slashActiveIdx }"
          :data-testid="`copilot-slash-${cmd.command.slice(1)}`"
          @pointermove="slashActiveIdx = idx"
          @mousedown.prevent
          @click="applySlashCommand(cmd)"
        >
          <span class="dsh-slash-icon">
            <TrendingUp v-if="cmd.icon === 'chart'" :size="14" />
            <Upload v-else-if="cmd.icon === 'upload'" :size="14" />
            <FileCode2 v-else-if="cmd.icon === 'file'" :size="14" />
            <Table2 v-else-if="cmd.icon === 'table'" :size="14" />
            <Eye v-else-if="cmd.icon === 'eye'" :size="14" />
            <ShieldAlert v-else-if="cmd.icon === 'shield'" :size="14" />
            <Compass v-else :size="14" />
          </span>
          <span class="dsh-slash-body">
            <span class="dsh-slash-title">
              <code>{{ cmd.command }}</code>
              <strong>{{ cmd.label }}</strong>
            </span>
            <span class="dsh-slash-desc">{{ cmd.description }}</span>
          </span>
        </button>
      </div>

      <!-- Floating @ Mention Picker (Files, Correspondence, Notes) -->
      <div
        v-else-if="showMentionMenu"
        v-copilot-popover="{ width: 380 }"
        class="dsh-slash-menu"
        role="listbox"
        data-testid="copilot-mention-menu"
      >
        <div class="dsh-slash-menu-head">
          <span>Reference Project Evidence</span>
          <span class="dsh-slash-kbd">↑↓ Select · ↵ Insert · Esc Close</span>
        </div>
        <div
          v-if="loadingMentions && resolvedMentions.length === 0"
          class="dsh-slash-item"
          style="cursor: default"
        >
          <span class="dsh-slash-desc">Searching files, correspondence, and notes…</span>
        </div>
        <div
          v-else-if="resolvedMentions.length === 0"
          class="dsh-slash-item"
          style="cursor: default"
        >
          <span class="dsh-slash-desc">No matching files, correspondence, or notes.</span>
        </div>
        <button
          v-for="(item, idx) in resolvedMentions"
          :key="item.ref_id"
          type="button"
          role="option"
          :aria-selected="idx === mentionActiveIdx"
          class="dsh-slash-item"
          :class="{ 'is-active': idx === mentionActiveIdx }"
          data-testid="copilot-mention-item"
          @pointermove="mentionActiveIdx = idx"
          @mousedown.prevent
          @click="applyMention(item)"
        >
          <span class="dsh-slash-icon">
            <Mail v-if="item.kind === 'mail'" :size="14" />
            <BookOpen v-else-if="item.kind === 'note'" :size="14" />
            <FileText v-else :size="14" />
          </span>
          <span class="dsh-slash-body">
            <span class="dsh-slash-title">
              <strong>{{ item.label }}</strong>
              <code>{{ item.ref_id.slice(0, 4) }}…{{ item.ref_id.slice(-6) }}</code>
            </span>
            <span class="dsh-slash-desc">{{ item.subtitle }}</span>
          </span>
        </button>
      </div>

      <!-- Active Context, Skill & Attached Benchtop Files Strip inside card -->
      <div v-if="hasAccessoryStrip" class="dsh-composer-accessory" data-testid="copilot-composer-accessory">
        <span v-if="showFocus" class="dsh-context-chip" data-testid="copilot-human-focus">
          <Eye :size="12" />
          <span class="dsh-context-chip-label" :title="focusLabel">{{ focusLabel }}</span>
          <button type="button" class="dsh-context-chip-x" aria-label="Clear selected item" @click="emit('clearFocus')">
            <X :size="11" />
          </button>
        </span>
        <span v-if="selectedProtocol" class="dsh-context-chip">
          <FileCode2 :size="12" />
          <span class="dsh-context-chip-label">{{ selectedProtocol.title || selectedProtocol.protocol_id }}</span>
          <button
            type="button"
            class="dsh-context-chip-x"
            title="Clear pinned protocol"
            @click="selectProtocol('')"
          >
            <X :size="11" />
          </button>
        </span>

        <span v-if="selectedSkill" class="dsh-context-chip is-skill" data-testid="copilot-active-skill-chip">
          <Sparkles :size="12" />
          <span class="dsh-context-chip-label">{{ selectedSkill.title }}</span>
          <button
            type="button"
            class="dsh-context-chip-x"
            title="Clear active skill"
            @click="selectSkill('')"
          >
            <X :size="11" />
          </button>
        </span>

        <span
          v-for="att in activeAttachments"
          :key="att.artifact_id"
          class="dsh-attach-chip"
          data-testid="copilot-attachment-chip"
        >
          <FileSpreadsheet :size="12" />
          <span class="dsh-attach-chip-name">{{ att.filename }}</span>
          <span class="dsh-attach-chip-size tabular">{{ formatBytesCompact(att.size_bytes) }}</span>
          <button
            type="button"
            class="dsh-context-chip-x"
            :title="`Remove ${att.filename}`"
            data-testid="copilot-attachment-remove-btn"
            @click="emit('removeAttachment', att.artifact_id)"
          >
            <X :size="11" />
          </button>
        </span>

        <span v-if="uploadingAttachments" class="dsh-attach-chip is-uploading">
          <Loader2 :size="12" class="copilot-spin" />
          <span>Uploading file…</span>
        </span>
      </div>

      <!-- Auto-growing Draft Input -->
      <div class="dsh-composer-input-scroll">
        <textarea
          ref="textareaEl"
          :value="modelValue"
          class="dsh-composer-textarea"
          :rows="phase === 'hero' && layoutMode === 'center' ? 2 : 1"
          :disabled="isRunning"
          aria-label="Message Co-Pilot"
          :placeholder="
            layoutMode === 'docked'
              ? 'Ask about this project…'
              : `Ask ${selectedDriver?.short_name ?? 'DSH'} about protocols or records, type @ to cite evidence or / for commands…`
          "
          data-testid="copilot-prompt-input"
          @input="onInput"
          @keydown="onKeydown"
          @click="syncCursorPos"
          @keyup="syncCursorPos"
          @focus="focused = true"
          @blur="focused = false"
        />
      </div>

      <div v-if="voiceStatus || voiceError" class="dsh-voice-status tabular" role="status">
        {{ voiceError || voiceStatus }}
        <button type="button" class="dsh-icon-action-btn"
          :aria-label="voiceError ? 'Dismiss' : 'Cancel dictation'"
          @click="voiceError ? voiceError = '' : mic?.cancel()"><X :size="13" /></button>
      </div>

      <!-- Integrated Single-Row Bottom Control Bar -->
      <div class="dsh-composer-row">
        <div class="dsh-composer-tools">
          <!-- Unified Add Context & Tools (+) Popover -->
          <div class="dsh-proto-picker-wrap">
            <button
              type="button"
              class="dsh-tool-circle-btn"
              :class="{ 'is-active': showPlusMenu || hasAccessoryStrip }"
              :disabled="isRunning"
              :aria-expanded="showPlusMenu"
              title="Attach files, context, skills, or commands"
              data-testid="copilot-plus-menu-btn"
              @click="togglePlusMenu"
            >
              <Loader2 v-if="uploadingAttachments" :size="14" class="copilot-spin" />
              <Plus v-else :size="15" :stroke-width="2" />
            </button>

            <div
              v-if="showPlusMenu"
              v-copilot-popover="{ width: 284 }"
              class="dsh-upward-menu dsh-plus-menu is-left-anchored"
              :data-testid="
                plusMenuView === 'protocol'
                  ? 'copilot-protocol-menu'
                  : plusMenuView === 'skill'
                    ? 'copilot-skill-menu'
                    : 'copilot-plus-menu'
              "
            >
              <!-- Root Progressive-Disclosure Menu -->
              <template v-if="plusMenuView === 'root'">
                <button
                  type="button"
                  class="dsh-plus-row"
                  :disabled="isRunning || uploadingAttachments"
                  data-testid="copilot-attach-file-btn"
                  @click="triggerFilePicker"
                >
                  <Paperclip :size="14" class="dsh-plus-icon" />
                  <span class="dsh-plus-body">
                    <strong>Attach files…</strong>
                    <span>Documents, images, data or audio</span>
                  </span>
                </button>

                <button
                  type="button"
                  class="dsh-plus-row"
                  :disabled="isRunning"
                  data-testid="copilot-slash-trigger-btn"
                  @click="toggleSlashButton"
                >
                  <Slash :size="14" class="dsh-plus-icon" />
                  <span class="dsh-plus-body">
                    <strong>Quick commands</strong>
                  </span>
                  <kbd class="dsh-plus-kbd">/</kbd>
                </button>

                <div class="dsh-plus-divider" role="separator" />

                <button
                  v-if="protocols.length > 0"
                  type="button"
                  class="dsh-plus-row"
                  data-testid="copilot-pin-protocol-select"
                  @click="
                    protocolSearch = '';
                    plusMenuView = 'protocol';
                  "
                >
                  <FileCode2 :size="14" class="dsh-plus-icon" />
                  <span class="dsh-plus-body">
                    <strong>Pin protocol</strong>
                  </span>
                  <span class="dsh-plus-meta">
                    {{ selectedProtocol ? selectedProtocol.title || selectedProtocol.protocol_id : "Auto" }}
                  </span>
                  <ChevronRight :size="13" class="dsh-plus-chevron" />
                </button>

                <button
                  v-if="availableSkills.length > 0"
                  type="button"
                  class="dsh-plus-row"
                  data-testid="copilot-skill-picker-btn"
                  @click="
                    skillSearch = '';
                    plusMenuView = 'skill';
                  "
                >
                  <Sparkles :size="14" class="dsh-plus-icon" />
                  <span class="dsh-plus-body">
                    <strong>Agent skill</strong>
                  </span>
                  <span class="dsh-plus-meta">
                    {{ selectedSkill ? selectedSkill.title : "Auto" }}
                  </span>
                  <ChevronRight :size="13" class="dsh-plus-chevron" />
                </button>

                <button
                  type="button"
                  class="dsh-plus-row"
                  role="switch"
                  :aria-checked="attachLiveScreen"
                  data-testid="copilot-attach-screen-toggle"
                  @click="emit('update:attachLiveScreen', !attachLiveScreen)"
                >
                  <Eye :size="14" class="dsh-plus-icon" />
                  <span class="dsh-plus-body">
                    <strong>Attach live screen</strong>
                    <span>Share active view via Visual Lens</span>
                  </span>
                  <span class="dsh-switch-track" :class="{ 'is-on': attachLiveScreen }" aria-hidden="true">
                    <span class="dsh-switch-thumb" />
                  </span>
                </button>
              </template>

              <!-- Subview: Pin Protocol Context -->
              <template v-else-if="plusMenuView === 'protocol'">
                <div class="dsh-upward-menu-head">
                  <button
                    type="button"
                    class="dsh-plus-back-btn"
                    @click="plusMenuView = 'root'"
                  >
                    <ChevronLeft :size="13" />
                    <span>Pin Protocol</span>
                  </button>
                  <button
                    v-if="pinnedProtocolId"
                    type="button"
                    class="dsh-mini-link"
                    @click="selectProtocol('')"
                  >
                    Reset auto
                  </button>
                </div>
                <input
                  v-if="protocols.length > 5 || protocolSearch"
                  v-model="protocolSearch"
                  type="text"
                  class="dsh-upward-search"
                  aria-label="Filter protocols"
                  placeholder="Filter protocols…"
                />
                <div class="dsh-upward-list">
                  <div v-if="protocolSearch.trim() && !filteredProtocols.length" class="dsh-model-empty" role="status">
                    No matching protocols
                  </div>
                  <button
                    v-if="!protocolSearch.trim()"
                    type="button"
                    class="dsh-upward-option"
                    :class="{ active: !pinnedProtocolId }"
                    @click="selectProtocol('')"
                  >
                    <span>Auto-detect active protocol</span>
                    <Check v-if="!pinnedProtocolId" :size="13" />
                  </button>
                  <button
                    v-for="pr in filteredProtocols"
                    :key="pr.protocol_id"
                    type="button"
                    class="dsh-upward-option"
                    :class="{ active: pinnedProtocolId === pr.protocol_id }"
                    @click="selectProtocol(pr.protocol_id)"
                  >
                    <div class="dsh-upward-opt-text">
                      <strong>{{ pr.title || pr.protocol_id }}</strong>
                      <span class="mono">{{ pr.protocol_id }}<template v-if="pr.version"> · {{ pr.version }}</template></span>
                    </div>
                    <Check v-if="pinnedProtocolId === pr.protocol_id" :size="13" />
                  </button>
                </div>
              </template>

              <!-- Subview: Container Agent Skills -->
              <template v-else>
                <div class="dsh-upward-menu-head">
                  <button
                    type="button"
                    class="dsh-plus-back-btn"
                    @click="plusMenuView = 'root'"
                  >
                    <ChevronLeft :size="13" />
                    <span>Agent Skills ({{ availableSkills.length }})</span>
                  </button>
                  <button
                    v-if="selectedSkillKey"
                    type="button"
                    class="dsh-mini-link"
                    @click="selectSkill('')"
                  >
                    Auto
                  </button>
                </div>
                <input
                  v-if="availableSkills.length > 5 || skillSearch"
                  v-model="skillSearch"
                  type="text"
                  class="dsh-upward-search"
                  aria-label="Filter skills"
                  placeholder="Filter skills…"
                />
                <div class="dsh-upward-list">
                  <div v-if="skillSearch.trim() && !filteredSkills.length" class="dsh-model-empty" role="status">
                    No matching skills
                  </div>
                  <button
                    v-if="!skillSearch.trim()"
                    type="button"
                    class="dsh-upward-option"
                    :class="{ active: !selectedSkillKey }"
                    @click="selectSkill('')"
                  >
                    <div class="dsh-upward-opt-text">
                      <strong>Choose automatically</strong>
                      <span>Co-Pilot picks the skills your request needs.</span>
                    </div>
                    <Check v-if="!selectedSkillKey" :size="13" />
                  </button>
                  <button
                    v-for="sk in filteredSkills"
                    :key="sk.key"
                    type="button"
                    class="dsh-upward-option"
                    :class="{ active: selectedSkillKey === sk.key }"
                    :data-testid="`copilot-skill-option-${sk.id}`"
                    @click="selectSkill(sk.key)"
                  >
                    <div class="dsh-upward-opt-text">
                      <strong>{{ sk.title }}</strong>
                      <span>{{ sk.plugin_name }} · {{ sk.summary }}</span>
                    </div>
                    <Check v-if="selectedSkillKey === sk.key" :size="13" />
                  </button>
                </div>
              </template>
            </div>
          </div>

          <!-- Guardrail Permission Mode Picker (Quiet Ghost Control) -->
          <div class="dsh-proto-picker-wrap">
            <button
              type="button"
              class="dsh-mode-chip"
              :class="activePermissionOption.className"
              :aria-label="activePermissionOption.label"
              :aria-expanded="showPermissionMenu"
              data-testid="copilot-permission-toggle"
              :title="activePermissionOption.description"
              @click="togglePermissionMenu"
            >
              <Zap v-if="permissionMode === 'full-access'" :size="13" />
              <ShieldAlert v-else-if="permissionMode === 'workspace-write'" :size="13" />
              <ShieldCheck v-else :size="13" />
              <span class="dsh-mode-chip-label">{{ activePermissionOption.label }}</span>
              <span v-if="permissionMode === 'workspace-write' && layoutMode === 'docked'" class="dsh-compact-permission">Guarded</span>
              <ChevronDown :size="11" />
            </button>

            <div
              v-if="showPermissionMenu"
              v-copilot-popover="{ width: 284 }"
              class="dsh-upward-menu is-left-anchored"
              data-testid="copilot-permission-menu"
            >
              <div class="dsh-upward-menu-head">
                <span>Permission Mode</span>
              </div>
              <div class="dsh-upward-list">
                <button
                  v-for="opt in PERMISSION_OPTIONS"
                  :key="opt.value"
                  type="button"
                  class="dsh-upward-option"
                  :class="{ active: permissionMode === opt.value }"
                  :data-testid="`copilot-permission-opt-${opt.value}`"
                  @click="selectPermissionMode(opt.value)"
                >
                  <div class="dsh-upward-opt-text">
                    <strong>{{ opt.label }}</strong>
                    <span>{{ opt.description }}</span>
                  </div>
                  <Check v-if="permissionMode === opt.value" :size="13" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="dsh-composer-trailing">
          <!-- Interactive Model & Thinking Switcher -->
          <div v-if="selectedDriver" class="dsh-proto-picker-wrap">
            <button
              type="button"
              class="dsh-composer-driver-pill"
              :aria-label="activeModelLabel"
              data-testid="copilot-model-picker-btn"
              :aria-expanded="showModelMenu"
              :title="
                `${gatewayBackendTitle ? `Provider: ${gatewayBackendTitle} · ` : ''}Model: ${activeModelLabel}${reasoningEffort && reasoningEffort !== 'auto' ? ` · Thinking: ${reasoningEffort}` : ''} (click to switch provider or model)`
              "
              @click="toggleModelMenu"
            >
              <img
                v-if="driverAvatarUrl"
                :src="driverAvatarUrl"
                alt=""
                class="dsh-composer-driver-icon"
              />
              <span class="dsh-composer-driver-label">
                {{ activeModelLabel }}
              </span>
              <span v-if="layoutMode === 'docked'" class="dsh-compact-model">{{ compactModelLabel }}</span>
              <span
                v-if="reasoningEffort && reasoningEffort !== 'auto'"
                class="dsh-effort-badge"
              >
                {{ reasoningEffort }}
              </span>
              <ChevronDown :size="11" />
            </button>

            <div
              v-if="showModelMenu"
              v-copilot-popover="{ width: 304, align: 'right' }"
              class="dsh-upward-menu dsh-model-menu"
              data-testid="copilot-model-menu"
            >
              <div v-if="showModelSearch" class="dsh-model-search-row">
                <input
                  ref="modelSearchEl"
                  v-model="modelSearch"
                  type="text"
                  class="dsh-model-search-input"
                  aria-label="Search models"
                  placeholder="Search models…"
                  data-testid="copilot-model-search"
                  @keydown.esc.stop="!$event.isComposing && (showModelMenu = false)"
                />
              </div>

              <!-- Direct Inline Provider Switcher -->
              <div
                v-if="showProviderSwitcher"
                class="dsh-provider-section"
                data-testid="copilot-provider-switcher"
              >
                <div class="dsh-provider-head">
                  <span>Provider</span>
                  <span v-if="switchingProvider" class="dsh-provider-status">
                    <Loader2 :size="11" class="copilot-spin" />
                    <span>Switching…</span>
                  </span>
                  <span v-else class="dsh-provider-status tabular">
                    {{ readyProviders.length }} ready
                  </span>
                </div>
                <div class="dsh-provider-strip" role="radiogroup" aria-label="AI Provider">
                  <button
                    v-for="prov in readyProviders"
                    :key="prov.backend_id"
                    type="button"
                    class="dsh-provider-chip"
                    :class="{ active: prov.backend_id === gatewayBackendId || prov.active }"
                    :disabled="switchingProvider"
                    :data-testid="`copilot-provider-chip-${prov.backend_id}`"
                    :title="`Switch active AI provider to ${prov.title}`"
                    @click="onSelectProvider(prov)"
                  >
                    <span class="dsh-provider-dot" />
                    <span>{{ prov.title }}</span>
                  </button>
                  <button
                    v-if="unconfiguredProviderCount > 0 || readyProviders.length <= 1"
                    type="button"
                    class="dsh-provider-chip is-setup"
                    :disabled="switchingProvider"
                    data-testid="copilot-provider-add-btn"
                    title="Configure another AI provider in AI Gateway"
                    @click="onOpenGatewayConfig"
                  >
                    <Plus :size="11" />
                    <span>Configure</span>
                  </button>
                </div>
              </div>

              <div v-if="filteredModelGroups.length > 0" class="dsh-upward-list dsh-model-scroll">
                <div
                  v-for="grp in filteredModelGroups"
                  :key="grp.provider_id"
                  class="dsh-model-group"
                >
                  <div class="dsh-model-group-label">
                    <span>{{ grp.provider_title }}</span>
                    <span v-if="grp.models.length > 2" class="dsh-model-group-count tabular">
                      {{ grp.models.length }}
                    </span>
                  </div>
                  <button
                    v-for="opt in grp.models"
                    :key="opt.id"
                    type="button"
                    class="dsh-model-row"
                    :class="{ active: activeModelId === opt.id }"
                    :data-testid="`copilot-model-option-${opt.id}`"
                    @click="selectModelOption(opt.id)"
                  >
                    <span class="dsh-model-row-main">
                      <span class="dsh-model-row-name">{{ opt.label }}</span>
                      <span v-if="opt.badge" class="dsh-model-row-badge">{{ opt.badge }}</span>
                    </span>
                    <Check v-if="activeModelId === opt.id" :size="14" class="dsh-model-row-check" />
                  </button>
                </div>
              </div>
              <div v-else-if="modelSearch.trim()" class="dsh-model-empty">
                No models matching "{{ modelSearch.trim() }}"
              </div>
              <div v-else class="dsh-model-empty">
                No models configured yet
              </div>
              <div v-if="isDeepSeekMode" class="dsh-effort-section">
                <div class="dsh-effort-label">Thinking Effort</div>
                <div class="dsh-effort-row" role="radiogroup" aria-label="Thinking effort">
                  <button
                    v-for="ef in EFFORT_OPTIONS"
                    :key="ef.value"
                    type="button"
                    class="dsh-effort-pill"
                    :class="{ active: (reasoningEffort ?? 'auto') === ef.value }"
                    :data-testid="`copilot-effort-${ef.value}`"
                    @click="selectReasoningEffort(ef.value)"
                  >
                    {{ ef.label }}
                  </button>
                </div>
              </div>
              <div class="dsh-model-footer">
                <button
                  type="button"
                  class="dsh-model-footer-btn"
                  aria-haspopup="dialog"
                  data-testid="copilot-open-gateway-btn"
                  @click="onOpenGatewayConfig"
                >
                  <SlidersHorizontal :size="13" />
                  <span>AI settings</span>
                </button>
              </div>
            </div>
          </div>

          <VoiceNote v-if="voice && orgId && !isRunning" ref="mic" :key="voiceScope"
            :operation="voice.operation" :org-id="orgId" :rate="voice.rates.asr"
            @busy="onDictating" @status="voiceStatus = $event" @error="voiceError = $event"
            @transcript="insertTranscript" />

          <!-- Circular Send / Stop Action Button (DSH 32px round primary control) -->
          <button
            v-if="hasActiveRun"
            type="button"
            class="dsh-composer-primary is-stop"
            :disabled="cancelling"
            title="Stop active agent run"
            data-testid="copilot-stop-btn"
            @click="emit('stop')"
          >
            <Loader2 v-if="cancelling" :size="14" class="copilot-spin" />
            <Square v-else :size="12" fill="currentColor" />
          </button>
          <button
            v-else
            type="button"
            class="dsh-composer-primary"
            :data-sending="sending ? 'true' : undefined"
            :disabled="dictating || !modelValue.trim() || isRunning || Boolean(uploadingAttachments)"
            title="Send to external agent (Enter)"
            data-testid="copilot-send-btn"
            @click="emit('send')"
          >
            <Loader2 v-if="sending" :size="15" class="copilot-spin" />
            <ArrowUp v-else :size="16" :stroke-width="2.2" />
          </button>
        </div>
      </div>
    </div>

    <!-- DSH StatsPills Quiet Telemetry Dock below composer (Active phase) -->
    <div v-if="phase === 'active' && layoutMode === 'center'" class="dsh-composer-dock">
      <span class="dsh-stat-pill">
        <span
          class="dsh-stat-dot"
          :class="selectedDriver?.installed ? 'is-ready' : 'is-missing'"
        />
        <span>{{ selectedDriver?.short_name ?? "DSH" }}</span>
      </span>
      <span v-if="activeModelId" class="dsh-stat-sep" aria-hidden="true">·</span>
      <span v-if="activeModelId" class="dsh-stat-pill">{{ activeModelLabel }}</span>
      <span v-if="turnCount > 0" class="dsh-stat-sep" aria-hidden="true">·</span>
      <span v-if="turnCount > 0" class="dsh-stat-pill tabular">{{ turnCount }} turn{{ turnCount === 1 ? "" : "s" }}</span>
      <span class="dsh-stat-sep" aria-hidden="true">·</span>
      <span class="dsh-stat-pill">
        {{ followStageEnabled ? "Following View" : "Follow Paused" }}
      </span>
    </div>
  </div>
</template>
