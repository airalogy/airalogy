import type { CopilotStageTarget } from "../components/copilot/types.js";

// Only opt-in landmarks are shared. No input values, HTML, selectors, page text or URLs.
export interface HumanFocus {
  view_id: string;
  target_ref: string;
  label?: string;
  protocol_id?: string;
  protocol_version?: string;
  record_id?: string;
}
interface FollowGrid {
  columns: () => Array<{ id: string; label: string }>;
  reveal: (column: string, record: string | undefined, signal: AbortSignal) => boolean;
}
const grids = new WeakMap<HTMLElement, FollowGrid>();
export function registerFollowGrid(root: HTMLElement, grid: FollowGrid) {
  grids.set(root, grid);
  return () => { grids.delete(root); };
}
const recordCell = '.ag-records-shell [row-id] [col-id^="var_"],.ag-records-shell [row-id] [col-id="sample_identity"]';
const recordHeader = '.ag-records-shell .ag-header-cell[col-id^="var_"]';
const annotations = "[data-follow-ref],[data-field-id],[data-step-id],[data-canvas-entry-id]";
const landmarks = [annotations, recordCell, recordHeader].join(",");
const sensitive = 'input[type=password],input[type=file],[autocomplete*="password"],[data-private],[data-aira-private],[role=dialog],dialog,[data-sensitive],[inert],[aria-hidden=true]';
const safeRef = (ref: string) => /^[\p{L}\p{N}_.:@/-]{1,170}$/u.test(ref) &&
  !/password|secret|api[-_]?key|token|credential|aira2_|(?:^|:)sk-/i.test(ref);

function gridOf(el: HTMLElement) {
  const root = el.closest<HTMLElement>(".ag-records-shell");
  return root && grids.get(root);
}

function refOf(el: HTMLElement) {
  const d = el.dataset;
  if (el.matches(recordHeader)) return "column:" + el.getAttribute("col-id")!.slice(4);
  if (el.matches(recordCell)) {
    const row = el.closest("[row-id]")?.getAttribute("row-id");
    const column = el.getAttribute("col-id");
    return column === "sample_identity" ? "record:" + row : "cell:" + row + ":" + column?.slice(4);
  }
  return d.followRef || (d.fieldId ? "field:" + d.fieldId : d.canvasEntryId ? "field:" + d.canvasEntryId
    : d.stepId ? "step:" + d.stepId : "");
}

function activeDrawer() {
  const record = document.querySelector<HTMLElement>("main.page-container [data-aira-record-id]")?.dataset.airaRecordId;
  if (record) return [...document.querySelectorAll<HTMLElement>(".drawer-panel[data-follow-record]")]
    .find(node => node.dataset.followRecord === record);
}

export function focusAt(event: Event, view: string): HumanFocus | undefined {
  const path = event.composedPath().filter((e): e is HTMLElement => e instanceof HTMLElement);
  const drawer = view === "project_records" ? activeDrawer() : undefined;
  if (!(drawer ? path.includes(drawer) : path.some(e => e.matches("main.page-container"))) ||
      path.some(e => e.matches(sensitive))) return;
  const node = path.find(el => el.matches(landmarks));
  if (!node) return;
  const target_ref = refOf(node);
  if (!safeRef(target_ref)) return;
  const column = node.getAttribute("col-id")?.slice(4);
  const label = path.find(el => el.dataset.followLabel && refOf(el) === target_ref)?.dataset.followLabel
    || (column && gridOf(node)?.columns().find(c => c.id === column)?.label);
  const stage = path.find(el => el.dataset.airaProtocolId || el.dataset.airaRecordId)?.dataset;
  const record = target_ref.startsWith("record:") ? target_ref.slice(7) :
    target_ref.startsWith("cell:") && node.closest(".ag-records-shell") ? target_ref.split(":")[1] : undefined;
  return { view_id: view, target_ref, label: label?.slice(0, 88),
    protocol_id: target_ref.startsWith("protocol:") ? target_ref.slice(9) : stage?.airaProtocolId,
    protocol_version: stage?.airaProtocolVersion, record_id: record ?? stage?.airaRecordId };
}

export function editingOnPage() {
  if (document.querySelector('dialog[open],[role=dialog][aria-modal=true]')) return true;
  let active = document.activeElement;
  if (!active?.closest("main.page-container")) return false;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return !!active?.matches(".domain-plugin-sandbox-iframe") || !!active?.matches('input,textarea,[contenteditable=true],[role=textbox]');
}

function surface() { return activeDrawer() || document.querySelector<HTMLElement>("main.page-container"); }

function scanRoots(root: Element | ShadowRoot, visit: (root: Element | ShadowRoot) => void) {
  visit(root);
  for (const el of root.querySelectorAll("*")) {
    if (el.shadowRoot && !el.closest(sensitive)) scanRoots(el.shadowRoot, visit);
  }
}

// A bounded directory of structural IDs, independent of Visual Lens snapshots.
// Record IDs are obtained via the authorized records tool or an explicit user pick.
export function followDirectory(view: string) {
  const refs = new Set<string>();
  const root = surface();
  const stage = document.querySelector<HTMLElement>("main.page-container .view-stage");
  if (!root || !stage || stage.dataset.followView !== view || stage.querySelector('[data-follow-ready="false"]')) return [];
  scanRoots(root, part => {
    for (const grid of part.querySelectorAll<HTMLElement>(".ag-records-shell")) {
      if (grid.closest(sensitive) || !grid.getClientRects().length) continue;
      for (const col of grids.get(grid)?.columns() || []) {
        const ref = "column:" + col.id;
        if (safeRef(ref)) refs.add(ref);
      }
    }
    for (const node of part.querySelectorAll<HTMLElement>(annotations)) {
      if (refs.size >= 80) break;
      const ref = refOf(node);
      if (/^(field|step|protocol|action|section|tab):/.test(ref) && safeRef(ref) &&
          !node.closest(sensitive) && node.getClientRects().length) refs.add(ref);
    }
  });
  return [...refs].slice(0, 80);
}

const normalized = (s?: string) => s?.trim().replace(/\s+/g, " ").toLowerCase();
function gridAddress(ref: string, label?: string) {
  const root = surface()?.querySelector<HTMLElement>(".ag-records-shell");
  const grid = root && grids.get(root);
  if (!grid) return ref;
  const header = /^(?:column|field):([^:]+)$/.exec(ref);
  if (!ref && label) {
    const columns = grid.columns().filter(col => normalized(col.label) === normalized(label));
    if (columns.length === 1) return "column:" + columns[0]!.id;
  }
  if (header) return "column:" + header[1];
  return ref;
}
function revealGridTarget(ref: string, signal: AbortSignal) {
  const grid = surface()?.querySelector<HTMLElement>(".ag-records-shell");
  const adapter = grid && grids.get(grid);
  const match = /^(?:cell:([^:]+):([^:]+)|column:([^:]+)|record:([^:]+))$/.exec(ref);
  return !adapter || !match || adapter.reveal(match[2] || match[3] || "", match[1] || match[4], signal);
}

// References are compared as strings, never interpolated into CSS. Recursively
// search open shadow roots. Never guess between two visible, unrelated fields.
export function findLandmark(ref: string, label?: string): HTMLElement | undefined {
  const matches: HTMLElement[] = [];
  const main = surface();
  if (!main || (!ref && !label) || (ref && !safeRef(ref))) return;
  scanRoots(main, root => {
    for (const el of root.querySelectorAll<HTMLElement>(landmarks)) {
      const key = refOf(el);
      if (ref ? key !== ref : !safeRef(key) || normalized(el.dataset.followLabel) !== normalized(label)) continue;
      if (el.closest(sensitive) || el.hidden || !el.getClientRects().length) continue;
      if (!matches.some(m => m.contains(el))) matches.push(el);
    }
  });
  return matches.length === 1 ? matches[0] : undefined;
}

let restore: (() => void) | undefined;
export function clearPoint() { restore?.(); }
// The center can be outside an inner scrollport even when the element is
// inside the window. Hit-test to catch pinned columns and sticky toolbars too.
function onScreen(node: HTMLElement) {
  if (!node.isConnected || !node.getClientRects().length || getComputedStyle(node).visibility === "hidden") return false;
  const r = node.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
  const hit = document.elementFromPoint(x, y);
  if (!hit) return false;
  let host: Element = node;
  while (host.getRootNode() instanceof ShadowRoot) host = (host.getRootNode() as ShadowRoot).host;
  return host.contains(hit) || (getComputedStyle(node).pointerEvents === "none" && hit.contains(host));
}

function mark(node: HTMLElement, signal: AbortSignal) {
  clearPoint();
  const scope = surface();
  const ref = refOf(node);
  const context = () => {
    const d = document.querySelector<HTMLElement>("main.page-container [data-aira-sub-mode]")?.dataset || scope?.dataset;
    return [d?.airaProtocolId, d?.airaProtocolVersion, d?.airaRecordId, d?.airaSubMode, d?.followRevision].join("|");
  };
  const original = context();
  let cleanup: () => void;
  function paint(el: HTMLElement) {
    node = el;
    const { outline, outlineOffset, boxShadow } = el.style;
    el.dataset.followPoint = "true";
    el.style.outline = "3px solid var(--accent-teal, #0f766e)";
    el.style.outlineOffset = el.matches(".ag-cell,.ag-header-cell") ? "-3px" : "3px";
    el.style.boxShadow = "inset 0 0 0 100vmax color-mix(in srgb, var(--accent-teal, #0f766e) 10%, transparent)";
    cleanup = () => {
      Object.assign(el.style, { outline, outlineOffset, boxShadow });
      delete el.dataset.followPoint;
    };
  }
  paint(node);
  // Vue and the grid may replace the node during a data refresh. Follow the
  // same semantic item, never an index, and never scroll against the user.
  const observer = new MutationObserver(() => {
    if (scope !== surface() || context() !== original) return clearPoint();
    if (node.isConnected && refOf(node) === ref) return;
    cleanup();
    const replacement = ref && findLandmark(ref);
    if (replacement) paint(replacement);
  });
  if (scope && ref) observer.observe(scope, { subtree: true, childList: true, attributes: true,
    attributeFilter: ["data-aira-protocol-id","data-aira-protocol-version","data-aira-record-id","data-aira-sub-mode","data-follow-revision","row-id","col-id"] });
  const timer = setTimeout(clearPoint, 8000);
  signal.addEventListener("abort", clearPoint, {once: true});
  restore = () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", clearPoint);
    observer.disconnect();
    cleanup();
    restore = undefined;
  };
}

export function sandboxFrame() {
  return document.querySelector<HTMLIFrameElement>("main.page-container iframe.domain-plugin-sandbox-iframe");
}
function pointInFrame(frame: HTMLIFrameElement, ref: string): Promise<boolean> {
  return new Promise(resolve => {
    const {port1, port2} = new MessageChannel();
    const timer = setTimeout(() => { port1.close(); resolve(false); }, 250);
    port1.onmessage = event => {
      clearTimeout(timer);
      port1.close();
      resolve(event.data?.found === true && frame.isConnected);
    };
    frame.contentWindow?.postMessage({ channel: "airalogy-sandbox-v1", type: "locate", ref }, "*", [port2]);
  });
}

// Rich links, internal activities and MCP guidance use the same addressing.
export function requestedRef(target: CopilotStageTarget) {
  if (target.cue?.target_ref) return target.cue.target_ref;
  const query = new URLSearchParams(target.deep_link?.split("?")[1] || "");
  return query.get("target_ref") || (query.get("field") ? "field:" + query.get("field")
    : query.get("step") ? "step:" + query.get("step") : "");
}

export async function locateTarget(target: CopilotStageTarget, signal: AbortSignal) {
  const requested = requestedRef(target);
  if (requested && !safeRef(requested)) return false;
  const label = target.cue?.target_label || "";
  const main = document.querySelector("main.page-container");
  if (!main || signal.aborted) return false;
  // Vue transitions, async protocol fetches and lazy plugin mounts finish at
  // different times. Wait for the requested entity, not an arbitrary timeout.
  const expectedView = target.view_id === "current"
    ? main.closest<HTMLElement>("[data-aira-view]")?.dataset.airaView
    : target.view_id;
  const deadline = Date.now() + 5000;
  do {
    await new Promise(resolve => setTimeout(resolve, 75));
    if (signal.aborted || !main.isConnected) return false;
    const shell = main.closest<HTMLElement>("[data-aira-view]");
    if (shell?.dataset.airaView !== expectedView) {
      if (target.view_id === "current") return false;
      continue;
    }
    if (target.project_id && target.project_id !== shell?.dataset.airaProjectId) continue;
    const stage = main.querySelector<HTMLElement>(".view-stage");
    if (!stage || (stage.dataset.followView && stage.dataset.followView !== shell?.dataset.airaView) ||
        stage.querySelector('[data-follow-ready="false"],[data-testid="domain-plugin-fallback"]')) continue;
    const stages = [...main.querySelectorAll<HTMLElement>("[data-aira-protocol-id],[data-aira-record-id]")];
    if ((target.protocol_id || target.record_id) && !stages.some(el =>
      (!target.protocol_id || el.dataset.airaProtocolId === target.protocol_id) &&
      (!target.record_id || el.dataset.airaRecordId === target.record_id) &&
      (!target.protocol_version || el.dataset.airaProtocolVersion === target.protocol_version))) continue;
    let ref = requested;
    if (!ref && !label) {
      if (target.cue?.kind === "highlight") return false;
      const anchor = target.cue?.kind === "suggest_values" ? undefined :
        surface()?.querySelector<HTMLElement>("[data-follow-default]");
      if (anchor) ref = refOf(anchor);
      else if (stage.querySelector(":scope > :not(.view-skeleton)")) return true;
      else continue;
    }
    let node: HTMLElement | undefined;
    if (ref.startsWith("@")) {
      const lens = await import("./agentVisualLens.js");
      if (signal.aborted) return false;
      const el = lens.resolveVisualRef(ref);
      if (el?.isConnected && el instanceof HTMLElement && !el.closest(sensitive) && el.getClientRects().length) {
        let host = el;
        while (host.getRootNode() instanceof ShadowRoot) host = (host.getRootNode() as ShadowRoot).host as HTMLElement;
        if ((activeDrawer() || main).contains(host) && !host.closest(sensitive)) node = el;
      }
      if (!node && label) ref = "";
    }
    if (!node && !ref.startsWith("@")) {
      ref = gridAddress(ref, label);
      if (!revealGridTarget(ref, signal)) continue;
      node = findLandmark(ref, label);
    }
    if (node) {
      if (!onScreen(node)) {
        node.scrollIntoView?.({ block: "center", inline: "nearest", behavior: "instant" });
      }
      await new Promise(resolve => setTimeout(resolve, 48));
      if (signal.aborted) return false;
      if (!onScreen(node) || (ref && !ref.startsWith("@") && refOf(node) !== ref)) continue;
      mark(node, signal);
      return true;
    }
    if (!ref.startsWith("@")) {
      const frame = sandboxFrame();
      if (frame && ref && await pointInFrame(frame, ref)) {
        const reset = () => frame.contentWindow?.postMessage({ channel: "airalogy-sandbox-v1", type: "clearPoint" }, "*");
        if (signal.aborted) { reset(); return false; }
        restore = () => { reset(); restore = undefined; };
        const bounds = frame.getBoundingClientRect();
        if (bounds.top < 100 || bounds.bottom > innerHeight) frame.scrollIntoView({ block: "center" });
        return true;
      }
    }
  } while (Date.now() < deadline);
  return false;
}
