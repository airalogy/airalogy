import { onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { buildDraftPreviewIr } from "../utils/isomorphicKernel.js";
import { importProtocolToGuide, type Guide } from "../utils/protocolBuilder.js";

export type DraftContent =
  | { kind: "builder"; guide: Guide; base?: string }
  | { kind: "source"; files: Record<string, string>; template: string };

export interface Draft {
  id: string;
  stamp: string;
  saved: number;
  content: DraftContent;
}

export function draftTitle({ content }: Draft) {
  return (content.kind === "builder" ? content.guide.title :
    content.files["protocol.aimd"]?.match(/^#\s+(.+)$/m)?.[1])?.trim() || "Untitled protocol";
}

export function draftScope(org: string, project: string, user?: string) {
  return "airalogy:protocol-draft:v1:" + JSON.stringify([org, project, user || null]) + ":";
}

export interface ExternalDraftUpdateEvent {
  scope: string;
  draft: Draft;
}

const externalDraftListeners = new Set<(ev: ExternalDraftUpdateEvent) => void>();

export function onExternalDraftUpdated(listener: (ev: ExternalDraftUpdateEvent) => void): () => void {
  externalDraftListeners.add(listener);
  return () => {
    externalDraftListeners.delete(listener);
  };
}

export function upsertExternalProtocolDraft(
  scope: string,
  files: Record<string, string>,
  options?: { draftId?: string; template?: string },
): Draft {
  const template = options?.template ?? "pcr_qc";
  const id =
    options?.draftId?.trim() ||
    (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `draft_${Date.now()}`);
  const stamp = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `stamp_${Date.now()}`;
  const aimd = files["protocol.aimd"] ?? "";
  const toml = files["protocol.toml"] ?? "";
  const previewIr = buildDraftPreviewIr(aimd, toml);
  let content: DraftContent;
  if (!previewIr._compile_error && aimd.trim()) {
    try {
      content = {
        kind: "builder",
        guide: importProtocolToGuide(previewIr, files),
      };
    } catch {
      content = { kind: "source", files: { ...files }, template };
    }
  } else {
    content = { kind: "source", files: { ...files }, template };
  }
  const draft: Draft = {
    id,
    stamp,
    saved: Date.now(),
    content,
  };
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(scope + draft.id, JSON.stringify(draft));
  }
  for (const listener of externalDraftListeners) {
    try {
      listener({ scope, draft });
    } catch {
      // isolate listener error
    }
  }
  return draft;
}

export function stageExternalProtocolDraft(
  scope: string,
  files: Record<string, string>,
  template = "pcr_qc",
): Draft {
  return upsertExternalProtocolDraft(scope, files, { template });
}

export function useProtocolDrafts(scope: string, content: () => DraftContent) {
  const drafts = shallowRef<Draft[]>([]);
  const current = shallowRef<Draft>();
  const failed = ref(false);
  const warning = ref("");
  const pending = ref(false);
  let baseline: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function refresh() {
    const items: Draft[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(scope)) continue;
        try {
          const d = JSON.parse(localStorage.getItem(key)!) as Draft;
          if (scope + d.id !== key || !d.stamp || !d.content ||
              !(d.content.kind === "builder" ? Array.isArray(d.content.guide?.steps) :
                d.content.kind === "source" && typeof d.content.files?.["protocol.aimd"] === "string"))
            throw new Error();
          items.push(d);
        } catch { warning.value = "Some local drafts could not be read."; }
      }
      drafts.value = items.sort((a, b) => b.saved - a.saved);
    } catch { warning.value = "Browser storage unavailable. Drafts cannot be loaded."; }
  }

  function stop() {
    clearTimeout(timer);
    pending.value = false;
    failed.value = false;
    baseline = undefined;
    current.value = undefined;
  }

  function begin(draft?: Draft) {
    stop();
    current.value = draft;
    baseline = JSON.stringify(content());
  }

  function save(force = false) {
    if (baseline === undefined) return true;
    clearTimeout(timer);
    pending.value = false;
    const json = JSON.stringify(content());
    if (!force && baseline === json) {
      failed.value = false;
      return true;
    }
    try {
      let id = current.value?.id;
      if (id && !matches(current.value!)) {
        id = undefined;
        warning.value = "This draft changed in another tab. Your edits were saved separately.";
      }
      const draft: Draft = {
        id: id ?? crypto.randomUUID(), stamp: crypto.randomUUID(), saved: Date.now(), content: JSON.parse(json),
      };
      localStorage.setItem(scope + draft.id, JSON.stringify(draft));
      current.value = draft;
      baseline = json;
      failed.value = false;
      drafts.value = [draft, ...drafts.value.filter(item => item.id !== draft.id)];
      return true;
    } catch {
      failed.value = true;
      return false;
    }
  }

  function matches(draft: Draft) {
    return JSON.parse(localStorage.getItem(scope + draft.id) ?? "null")?.stamp === draft.stamp;
  }

  function remove(draft: Draft) {
    try {
      if (matches(draft)) localStorage.removeItem(scope + draft.id);
      else warning.value = "Draft changed in another tab. The newer copy was kept.";
      refresh();
    } catch { warning.value = "Could not remove the local draft."; }
  }

  watch(content, () => {
    if (baseline === undefined || baseline === JSON.stringify(content())) return;
    pending.value = true;
    clearTimeout(timer);
    timer = setTimeout(() => save(), 350);
  }, { deep: true });

  function flush() { save(); }
  function beforeLeave(event: BeforeUnloadEvent) {
    if (!save()) {
      event.preventDefault();
      event.returnValue = true;
    }
  }
  function sync(event: StorageEvent) {
    if (!event.key || event.key.startsWith(scope)) refresh();
  }
  refresh();
  window.addEventListener("storage", sync);
  window.addEventListener("pagehide", flush);
  window.addEventListener("beforeunload", beforeLeave);
  onBeforeUnmount(() => {
    flush();
    stop();
    window.removeEventListener("storage", sync);
    window.removeEventListener("pagehide", flush);
    window.removeEventListener("beforeunload", beforeLeave);
  });
  return { drafts, current, failed, pending, warning, begin, stop, save, remove, refresh };
}
