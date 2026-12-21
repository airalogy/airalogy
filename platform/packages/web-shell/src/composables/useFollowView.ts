import { onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";
import { sessionFetch } from "../api.js";
import type { CopilotStageTarget } from "../components/copilot/types.js";
import { clearPoint, followDirectory, focusAt, sandboxFrame, type HumanFocus } from "../utils/followTargets.js";

interface Pair {
  state: "pending" | "following" | "paused";
  name: string;
  id: string;
  seq?: number;
  target_view?: string;
  target?: CopilotStageTarget;
}
interface Scope { project: string; user: string; org: string }
export function useFollowView(opts: {
  scope: Ref<Scope | null>;
  view: Ref<string>;
  run: Ref<string>;
  enabled: Ref<boolean>;
  show: (target: CopilotStageTarget) => Promise<"busy" | "not_found" | "shown">;
  cancel: () => void;
}) {
  const tab = globalThis.crypto?.randomUUID?.();
  const pair = ref<Pair>();
  const focus = ref<HumanFocus>();
  const hint = ref("");
  const selectHint = "Click a field to share your focus. Option/Alt-click to point without opening.";
  let epoch = 0;
  let lastSeq = 0;
  let chain = Promise.resolve();
  let timer: ReturnType<typeof setInterval>;
  let delayed: ReturnType<typeof setTimeout>;
  let refreshTimer: ReturnType<typeof setTimeout>;
  const projectView = () => !["account", "admin", "approvals", "plugins", "tokens", "projects", "agent_chat"].includes(opts.view.value);

  function clearPair() {
    pair.value = undefined;
    lastSeq = 0;
    hint.value = "";
    opts.cancel();
    clearPoint();
  }
  function request(project: string, id: string | undefined, action: string, data: object = {}) {
    return sessionFetch("/api/visual/follow", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_id: project, tab, id, action, view_id: opts.view.value, ...data }),
    });
  }
  function send(action = "sync", data: object = {}, run = "") {
    const scope = opts.scope.value;
    if (!scope || !tab) return;
    const generation = epoch;
    const id = pair.value?.id;
    chain = chain.then(async () => {
      if (generation !== epoch || (run && opts.run.value !== run && action !== "pause")) return;
      if (!run && id !== pair.value?.id) return;
      const share = projectView() && !document.hidden && action !== "pause" &&
        (run ? opts.enabled.value : pair.value?.state === "following" || action === "accept" || action === "resume");
      const res = await request(scope.project, run ? undefined : id, action, {
        ...data, run_id: run || undefined, targets: share ? followDirectory(opts.view.value) : undefined,
      });
      if (!res.ok) throw new Error();
      const next = await res.json() as Pair | {state: "disconnected"};
      if (run || generation !== epoch) return;
      if (next.state === "disconnected") {
        if (id) clearPair();
        return;
      }
      const prev = pair.value;
      pair.value = next;
      if (next.state === "pending") return;
      if (prev?.state !== next.state) {
        hint.value = next.state === "following" ? selectHint : "Focus sharing is off";
        focus.value = undefined;
      }
      if (!next.target || !next.seq || next.seq <= lastSeq || next.state !== "following") return;
      lastSeq = next.seq;
      const target = next.target;
      if (target.project_id !== scope.project) return;
      const matchesView = target.view_id !== "current" || next.target_view === opts.view.value;
      const attempt = matchesView && projectView() && !document.hidden && !opts.run.value
        ? opts.show(target) : Promise.resolve("busy" as const);
      void attempt.catch(() => "not_found" as const).then(outcome => {
        if (generation !== epoch || pair.value?.state !== "following" || next.seq !== lastSeq) return;
        hint.value = outcome === "busy" ? "Kept your current view" : outcome === "not_found"
          ? "Couldn’t locate that item" : target.cue?.message || selectHint;
        send("ack", { seq: next.seq, outcome, view_id: opts.view.value });
      });
    }).catch(() => {
      if (!run && generation === epoch && pair.value) clearPair();
    });
  }
  function acknowledge(target: CopilotStageTarget, outcome: "shown" | "busy" | "not_found") {
    if (target.follow && target.follow.run_id === opts.run.value && opts.enabled.value) {
      send("ack", { seq: target.follow.seq, outcome }, target.follow.run_id);
    }
  }
  function toggle() {
    if (!pair.value) return;
    const paused = pair.value.state === "paused";
    if (!paused) {
      clearTimeout(delayed);
      epoch++;
      opts.cancel();
      clearPoint();
      hint.value = "Focus sharing is off";
      pair.value.state = "paused";
    }
    send(paused ? "resume" : "pause");
  }
  function stop() {
    const p = pair.value;
    epoch++;
    clearPair();
    if (p && opts.scope.value) void request(opts.scope.value.project, p.id, "stop").catch(() => {});
  }
  function transmit() {
    if (!opts.scope.value || document.hidden) return;
    const state = focus.value || {};
    if (pair.value?.state === "following") {
      if (focus.value) hint.value = "You selected " + (focus.value.label || "an item");
      send("focus", state);
    }
    if (opts.run.value && opts.enabled.value) send("focus", state, opts.run.value);
  }
  function clearFocus() {
    clearTimeout(delayed);
    focus.value = undefined;
    if (pair.value?.state === "following") hint.value = selectHint;
    transmit();
  }
  // A normal click opens the archive. Keep pointing at that exact field when
  // its record opens, but discard the pointer on revision or dataset changes.
  function stageChanged(next: HumanFocus, stage: HTMLElement) {
    const d = stage.dataset;
    const cell = /^cell:([^:]+):([^:]+)$/.exec(next.target_ref);
    if (cell && next.view_id === "project_records" && d.airaRecordId === cell[1] &&
        d.airaProtocolId === next.protocol_id && d.airaProtocolVersion === next.protocol_version &&
        d.airaSubMode === "notebook") {
      focus.value = { ...next, target_ref: "field:" + cell[2] };
      clearTimeout(delayed);
      delayed = setTimeout(transmit, 90);
    } else clearFocus();
  }
  // An item never follows the user to a different protocol, revision or drawer.
  watch(focus, (next, _, cleanup) => {
    if (!next) return;
    const timeout = setTimeout(clearFocus, 120_000);
    const stage = document.querySelector<HTMLElement>("main.page-container [data-aira-sub-mode]");
    const observer = new MutationObserver(() => { if (stage) stageChanged(next, stage); });
    if (stage) observer.observe(stage, {
      attributes: true, attributeFilter: ["data-aira-sub-mode", "data-aira-protocol-id", "data-aira-protocol-version", "data-aira-record-id", "data-follow-revision"],
    });
    cleanup(() => { clearTimeout(timeout); observer.disconnect(); });
  });
  function framePoint(event: MessageEvent) {
    const msg = event.data;
    if (msg?.channel !== "airalogy-sandbox-v1" || msg.type !== "focus" || !projectView() ||
        !event.isTrusted || !event.source || event.source !== sandboxFrame()?.contentWindow ||
        !opts.scope.value || (!opts.enabled.value && pair.value?.state !== "following") ||
        typeof msg.ref !== "string" || !/^[\w.:/-]{1,120}$/.test(msg.ref) ||
        /password|secret|token|credential|api[-_]?key/i.test(msg.ref)) return;
    focus.value = { view_id: opts.view.value, target_ref: msg.ref,
      label: typeof msg.label === "string" ? msg.label.slice(0, 88) : undefined };
    clearTimeout(delayed);
    delayed = setTimeout(transmit, 90);
  }
  function onPoint(event: Event) {
    if (!opts.scope.value || !projectView() || !event.isTrusted ||
        (!opts.enabled.value && pair.value?.state !== "following")) return;
    const hit = focusAt(event, opts.view.value);
    if (!hit) return;
    if (event.type === "click") clearPoint();
    if (event instanceof MouseEvent && event.altKey && event.type === "click") {
      event.preventDefault();
      event.stopPropagation();
    }
    focus.value = hit;
    clearTimeout(delayed);
    delayed = setTimeout(transmit, 90);
  }
  watch(opts.scope, (now, previous) => {
    if (previous && now && previous.user === now.user && previous.org === now.org && previous.project === now.project) return;
    const p = pair.value;
    if (p && previous && p.state !== "pending") void request(previous.project, p.id, "stop").catch(() => {});
    epoch++;
    clearPair();
    focus.value = undefined;
    if (now) send();
  }, { immediate: true });
  watch(opts.view, () => {
    focus.value = undefined;
    clearPoint();
    clearTimeout(delayed);
    if (pair.value?.state === "following" && !projectView()) toggle();
    else transmit();
  });
  watch([opts.run, opts.enabled], ([run, enabled], [previous]) => {
    if (previous && run !== previous) send("pause", {}, previous);
    if (!enabled) focus.value = undefined;
    if (!run) return;
    send(enabled ? "resume" : "pause", {}, run);
    if (enabled) transmit();
  });
  function sync() {
    if (document.hidden) return;
    send();
    if (opts.run.value && opts.enabled.value) send("sync", {}, opts.run.value);
  }
  // Re-publish structural IDs on in-page transitions, including a late
  // notebook mount or a user switching dataset. The regular sync is a fallback.
  const directoryObserver = new MutationObserver(() => {
    if (!opts.run.value && pair.value?.state !== "following") return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(sync, 220);
  });
  onMounted(() => {
    const main = document.querySelector("main.page-container");
    if (main) directoryObserver.observe(main, {subtree:true, attributes:true,
      attributeFilter:["data-follow-ready", "data-aira-sub-mode", "data-aira-protocol-version","data-aira-protocol-id","data-aira-record-id"]});
    timer = setInterval(() => { if (pair.value || opts.run.value || !window.EventSource) sync(); }, 8000);
    window.addEventListener("message", framePoint);
    document.addEventListener("click", onPoint, true);
    document.addEventListener("focusin", onPoint, true);
    document.addEventListener("visibilitychange", sync);
  });
  onBeforeUnmount(() => {
    directoryObserver.disconnect();
    clearTimeout(refreshTimer);
    clearInterval(timer);
    clearTimeout(delayed);
    window.removeEventListener("message", framePoint);
    document.removeEventListener("click", onPoint, true);
    document.removeEventListener("focusin", onPoint, true);
    document.removeEventListener("visibilitychange", sync);
    if (pair.value?.state !== "pending") stop();
  });
  return { pair, focus, hint, sync, acknowledge, clearFocus, accept: () => send("accept"), toggle, stop };
}
