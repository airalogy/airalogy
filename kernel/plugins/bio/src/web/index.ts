import {
  mountInShadowDom,
  type DomWidgetDefinition,
  type ExtendedWidgetContext,
} from "@airalogy/plugin-sdk-web";

export interface DnaAnnotation {
  name: string;
  start: number;
  end: number;
  strand?: 1 | -1;
  feature_type?: string;
}

export interface DnaSequenceValue {
  type_uri: "airalogy.bio/dna-sequence";
  sequence: string;
  topology: "linear" | "circular";
  annotations?: DnaAnnotation[];
}
export function computeGcPercent(sequence: string): number {
  const upper = sequence.toUpperCase();
  if (upper.length === 0) return 0;
  let gc = 0;
  for (let i = 0; i < upper.length; i += 1) {
    if (upper[i] === "G" || upper[i] === "C") gc += 1;
  }
  return Math.round((gc / upper.length) * 1000) / 10;
}

import { genBank, readSequence } from "./formats.js";
import { panel, styles } from "./panel.js";

const palette = ["#117e75", "#5764bd", "#be6327", "#a64778", "#23759c"];
import { capacity, inks, ringLayout } from "./ring.js";
const color = (i: number) => palette[i % palette.length]!;
type Context = ExtendedWidgetContext<DnaSequenceValue | null>;

export const dnaSequenceWidget: DomWidgetDefinition<DnaSequenceValue | null> = {
  typeUri: "airalogy.bio/dna-sequence",
  modes: ["editor", "compact", "readonly", "diff"],
  mount(container, initialCtx) {
    const { mountPoint: root, shadowRoot } = mountInShadowDom(container, styles, el => { el.innerHTML = panel; });
    const doc = container.ownerDocument;
    const get = <T extends Element = HTMLElement>(id: string) => root.querySelector<T>("#" + id)!;
    const input = (id: string) => get<HTMLInputElement>(id);
    const raw = get<HTMLTextAreaElement>("raw");
    const topology = get<HTMLSelectElement>("topology");
    const map = get<SVGSVGElement>("map");
    const form = get<HTMLFormElement>("form");
    const empty = (): DnaSequenceValue => ({
      type_uri: "airalogy.bio/dna-sequence", sequence: "", topology: "linear", annotations: [],
    });
    let ctx = initialCtx;
    let value = ctx.value ?? empty();
    let offset = 0;
    let zoomed = false;
    const circular = () => value.topology === "circular";
    const pageSize = () => circular() ? capacity : 60;
    const pageOf = (index: number) => Math.floor(index / pageSize()) * pageSize();
    function jumpTo(index: number) {
      if (circular() && value.sequence.length > capacity) zoomed = true;
      offset = pageOf(index);
      drawPage();
    }
    let start = 0, end = 0, anchor = 0;
    let editing = -1;
    let disposed = false;
    const locked = () => ctx.mode !== "editor" || ctx.readonly || ctx.disabled;
    const annotations = () => value.annotations ?? [];
    const error = (text: string) => { get("error").textContent = text; };

    function commit(next: DnaSequenceValue) {
      if (locked()) return;
      value = next;
      render();
      ctx.onChange?.(value.sequence || annotations().length ? value : null);
    }

    function drawMap() {
      map.replaceChildren();
      const n = value.sequence.length;
      map.style.display = n ? "block" : "none";
      if (!n) return;
      const ring = circular();
      const detail = ring && (n <= capacity || zoomed);
      const layout = ringLayout(n, offset);
      const radius = detail ? 52 : 68;
      const origin = n <= capacity ? -180 / n : 0;
      map.classList.toggle("ring", ring);
      map.setAttribute("viewBox", ring ? "0 0 180 180" : "0 0 380 54");
      function track(from: number, to: number, ink: string, width: number, index?: number) {
        if (from < 1 || to > n || to < from) return;
        const element = doc.createElementNS("http://www.w3.org/2000/svg", ring ? "circle" : "line");
        const attrs = ring ? { cx: 90, cy: 90, r: radius, transform: `rotate(${origin - 90} 90 90)` }
          : { x1: 8, y1: 21, x2: 372, y2: 21 };
        for (const [k, v] of Object.entries(attrs)) element.setAttribute(k, String(v));
        element.setAttribute("fill", "none");
        element.setAttribute("stroke", ink);
        element.setAttribute("stroke-width", String(width));
        element.setAttribute("pathLength", String(n));
        element.setAttribute("stroke-dasharray", (to - from + 1) + " " + n);
        element.setAttribute("stroke-dashoffset", String(1 - from));
        if (index !== undefined) {
          element.dataset.index = String(index);
          const title = doc.createElementNS("http://www.w3.org/2000/svg", "title");
          title.textContent = annotations()[index]!.name;
          element.appendChild(title);
          element.addEventListener("click", () => select(from, to));
        }
        if (ring && !detail && index === undefined) {
          element.classList.add("overview");
          element.addEventListener("click", e => {
            if (!(e instanceof MouseEvent)) return;
            const bounds = map.getBoundingClientRect();
            const angle = Math.atan2(e.clientX - bounds.left - bounds.width / 2, bounds.top + bounds.height / 2 - e.clientY);
            jumpTo(Math.floor(((angle / (2 * Math.PI) + 1) % 1) * n));
          });
        }
        map.appendChild(element);
      }
      track(1, n, "#dbe6e9", detail ? 3 : 10);
      if (detail && n > capacity) track(offset + 1, offset + layout.count, "#148579", 5);
      annotations().forEach((a, i) => track(a.start, a.end, color(i), detail ? 7 : 16, i));
      if (start) track(start, end, "#162e3c", 4);
      function text(x: number, y: number, label: string, align: string) {
        const node = doc.createElementNS("http://www.w3.org/2000/svg", "text");
        node.setAttribute("x", String(x)); node.setAttribute("y", String(y));
        node.setAttribute("text-anchor", align); node.setAttribute("fill", "#405868");
        node.textContent = label;
        map.appendChild(node);
        return node;
      }
      if (ring) {
        text(90, 89, n.toLocaleString() + " bp", "middle").classList.add("length");
        text(90, 102, detail && n > capacity ? `${offset + 1}–${offset + layout.count}` : "Circular", "middle").classList.add("caption");
        if (!detail) return;
        if (n <= capacity) text(90, 6, "1", "middle").classList.add("origin");
        for (let i = 0; i < layout.count; i++) {
          const pos = offset + i + 1;
          const letter = value.sequence[pos - 1]!.toUpperCase();
          const [fill, ink] = inks[letter] ?? inks.N!;
          const sector = doc.createElementNS("http://www.w3.org/2000/svg", "path");
          sector.setAttribute("d", layout.sector(i));
          sector.setAttribute("fill", fill);
          sector.setAttribute("role", "button");
          sector.setAttribute("tabindex", "0");
          sector.setAttribute("aria-label", `${letter} at position ${pos}`);
          sector.setAttribute("aria-pressed", String(pos >= start && pos <= end));
          sector.dataset.pos = String(pos);
          const title = doc.createElementNS("http://www.w3.org/2000/svg", "title");
          title.textContent = `${letter} · ${pos}`;
          sector.appendChild(title);
          sector.onkeydown = e => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            pick(pos, e.shiftKey);
            map.querySelector<SVGPathElement>(`[data-pos="${pos}"]`)?.focus();
          };
          map.appendChild(sector);
          const [x, y] = layout.center(i);
          const label = text(x!, y!, letter, "middle");
          label.setAttribute("dominant-baseline", "central");
          label.setAttribute("fill", ink);
          label.classList.add("base");
        }
      } else {
        text(8, 48, "1", "start");
        text(372, 48, n.toLocaleString() + " bp", "end");
      }
    }

    function pick(pos: number, extend: boolean) {
      if (!extend || !anchor) anchor = pos;
      select(Math.min(anchor, pos), Math.max(anchor, pos), false);
    }
    let drag: number | null = null;
    map.onpointerdown = e => {
      const pos = Number((e.target as SVGElement).dataset.pos);
      if (!pos || e.button !== 0) return;
      e.preventDefault();
      map.setPointerCapture(e.pointerId);
      drag = e.pointerId;
      pick(pos, e.shiftKey);
    };
    map.onpointermove = e => {
      if (drag !== e.pointerId) return;
      const pos = Number(shadowRoot.elementFromPoint(e.clientX, e.clientY)?.getAttribute("data-pos"));
      if (pos && pos !== (anchor === start ? end : start)) pick(pos, true);
    };
    map.onlostpointercapture = () => { drag = null; };
    map.onclick = e => {
      const pos = Number((e.target as SVGElement).dataset.pos);
      if (pos && e.detail === 0) pick(pos, e.shiftKey);
    };

    function highlight() {
      get("selection").textContent = start ? `Selected ${start}–${end} · ${end - start + 1} bp` : "";
      for (const b of get("bases").children) {
        const pos = Number(b.getAttribute("data-pos"));
        b.classList.toggle("selected", pos >= start && pos <= end);
      }
      drawMap();
    }

    function drawPage() {
      const n = value.sequence.length;
      const ring = circular();
      const size = pageSize();
      const long = ring && n > capacity;
      get("plot").classList.toggle("circular", ring && n > 0);
      get("zoom").hidden = !long;
      get("zoom").textContent = zoomed ? "Full circle" : "Zoom in to bases";
      get("visual").hidden = !n || (ring && !(long && zoomed));
      root.querySelector("nav")!.hidden = n <= size;
      offset = Math.min(offset, Math.max(0, pageOf(n - 1)));
      input("prev").disabled = !offset;
      input("next").disabled = offset + size >= n;
      get("page").textContent = `${offset + 1}–${Math.min(n, offset + size)} of ${n} bp`;
      const bases = get("bases");
      bases.replaceChildren();
      bases.hidden = ring;
      if (ring) { highlight(); return; }
      for (const [i, letter] of [...value.sequence.slice(offset, offset + size)].entries()) {
        const b = doc.createElement("button");
        const pos = offset + i + 1;
        b.type = "button";
        b.dataset.b = letter;
        b.dataset.pos = String(pos);
        b.title = letter + " · " + pos;
        b.textContent = letter;
        b.onclick = e => {
          pick(pos, e.shiftKey);
        };
        bases.appendChild(b);
      }
      highlight();
    }
    function select(from: number, to: number, jump = true) {
      if (from < 1 || to > value.sequence.length || to < from) return;
      start = from; end = to;
      if (jump) {
        anchor = start;
        jumpTo(start - 1);
      } else highlight();
      if (!locked()) raw.setSelectionRange(start - 1, end);
    }
    get("prev").onclick = () => { offset -= pageSize(); drawPage(); };
    get("next").onclick = () => { offset += pageSize(); drawPage(); };
    get("zoom").onclick = () => {
      zoomed = !zoomed;
      if (zoomed) offset = start ? pageOf(start - 1) : 0;
      drawPage();
    };
    raw.onselect = () => {
      if (raw.selectionEnd <= raw.selectionStart) return;
      if (start === raw.selectionStart + 1 && end === raw.selectionEnd) return;
      start = raw.selectionStart + 1; end = raw.selectionEnd; anchor = start;
      jumpTo(start - 1);
    };

    function syncStrandSeg() {
      const sv = get<HTMLSelectElement>("strand").value;
      root.querySelectorAll<HTMLButtonElement>("#strandSeg button").forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.val === sv));
      });
    }
    root.querySelectorAll<HTMLButtonElement>("#strandSeg button").forEach((b) => {
      b.onclick = () => {
        get<HTMLSelectElement>("strand").value = b.dataset.val || "1";
        syncStrandSeg();
      };
    });

    function openForm(index: number) {
      editing = index;
      const a = annotations()[index];
      input("name").value = a?.name ?? "";
      input("kind").value = a?.feature_type ?? "";
      input("start").value = String(a?.start ?? (start || 1));
      input("end").value = String(a?.end ?? (end || value.sequence.length));
      get<HTMLSelectElement>("strand").value = String(a?.strand ?? 1);
      syncStrandSeg();
      form.hidden = false;
      input("pin").disabled = true;
      input("name").focus();
    }
    get("annotate").onclick = () => openForm(-1);
    get("cancel").onclick = () => { form.hidden = true; render(); };
    form.onsubmit = event => {
      event.preventDefault();
      const name = input("name").value.trim();
      const from = Number(input("start").value), to = Number(input("end").value);
      if (!name || from < 1 || from > to || to > value.sequence.length) {
        error("Enter a name and an inclusive range within the sequence. Start must not exceed end.");
        return;
      }
      const kind = input("kind").value.trim();
      const next = [...annotations()];
      next[editing < 0 ? next.length : editing] = {
        name, start: from, end: to, strand: get<HTMLSelectElement>("strand").value === "-1" ? -1 : 1,
        ...(kind ? { feature_type: kind } : {}),
      };
      form.hidden = true;
      commit({ ...value, annotations: next });
      select(from, to);
    };

    function renderFeatures() {
      const list = get("features");
      list.replaceChildren();
      annotations().forEach((a, i) => {
        const row = doc.createElement("div");
        row.className = "row";
        const action = (label: string, click: () => void) => {
          const btn = doc.createElement("button");
          btn.type = "button"; btn.textContent = label; btn.onclick = click;
          row.appendChild(btn);
          return btn;
        };
        const jump = action(`${a.name} · ${a.start}–${a.end} ${a.strand === -1 ? "←" : "→"} ${a.feature_type ?? ""}`, () => select(a.start, a.end));
        jump.className = "jump"; jump.style.setProperty("--ink", color(i));
        if (!locked()) {
          action("Edit", () => openForm(i));
          action("Remove", () => {
            form.hidden = true;
            commit({ ...value, annotations: annotations().filter((_, j) => i !== j) });
          });
        }
        list.appendChild(row);
      });
    }

    function issue() {
      const max = Number(ctx.params.max_length_bp);
      if (/[^ACGTN]/i.test(value.sequence)) return "Only A, C, G, T and N are accepted. Check the highlighted input.";
      if (max && value.sequence.length > max) return `Length exceeds this field’s limit of ${max} bp.`;
      if (ctx.params.allow_circular === false && value.topology === "circular") return "Only linear sequences are allowed.";
      if (annotations().some(a => a.end > value.sequence.length)) return "An annotation extends beyond the sequence. Edit or remove it.";
      return "";
    }
    function render() {
      const n = value.sequence.length;
      const stats = n ? `${n.toLocaleString()} bp · GC ${computeGcPercent(value.sequence).toFixed(1)}%` : "No sequence";
      const compact = ctx.mode === "compact";
      get("compact").hidden = !compact;
      root.querySelector("section")!.hidden = compact;
      get("compact").textContent = value.topology + " · " + stats;
      if (compact) return;
      const ro = locked();
      get("stats").textContent = stats;
      topology.value = value.topology;
      topology.disabled = ro || (ctx.params.allow_circular === false && value.topology === "linear");
      topology.options[1]!.disabled = ctx.params.allow_circular === false;
      root.querySelectorAll<HTMLButtonElement>("#topologySeg button").forEach((b) => {
        const isCirc = b.dataset.val === "circular";
        b.setAttribute("aria-pressed", String(b.dataset.val === value.topology));
        b.disabled = topology.disabled || (isCirc && ctx.params.allow_circular === false);
      });
      get("import").hidden = ro;
      raw.hidden = ro;
      raw.disabled = ro;
      if (raw.value !== value.sequence) raw.value = value.sequence;
      get("read").hidden = !ro || !n;
      get("read").textContent = ro ? value.sequence : "";
      get("annotate").hidden = ro || !n;
      input("start").max = input("end").max = String(n);
      if (ro || !n) form.hidden = true;
      const msg = issue();
      input("export").disabled = !n || !!msg;
      const saved = ctx.protocolDefault?.value;
      const matches = !!saved && JSON.stringify(saved) === JSON.stringify(value);
      get("defaultRow").hidden = ro || !ctx.protocolDefault;
      get("defaultHint").textContent = matches ? "Included in the protocol. New runs start with this value."
        : saved ? "Preview changed. The previous default is still in use."
        : "Preview only. Set a default to include this sequence and its annotations in new runs.";
      get("pin").hidden = matches;
      input("pin").disabled = !n || !!msg || !form.hidden;
      get("pin").textContent = saved ? "Update default" : "Use as default";
      get("clear").hidden = !saved;
      raw.setAttribute("aria-invalid", String(!!msg));
      error(msg);
      const prev = ctx.previousValue;
      const change = n - (prev?.sequence?.length ?? 0);
      get("diff").textContent = ctx.mode === "diff" ?
        `Previous: ${prev?.topology ?? "—"} · ${prev?.sequence?.length ?? 0} bp -> ${n} bp (${change >= 0 ? "+" : ""}${change} bp) · ${prev?.annotations?.length ?? 0} annotations` : "";
      get("hint").textContent = [
        n ? (circular() ? "Drag across bases or Shift-click to select a range." : "Click a base, then Shift-click to select a range.") : ro ? "" : "A, C, G, T, N · Spaces and line breaks are ignored.",
        ctx.params.max_length_bp ? "Limit: " + ctx.params.max_length_bp + " bp." : "",
        ctx.params.allow_circular === false ? "Linear only." : "",
      ].join(" ");
      get("count").textContent = annotations().length + (annotations().length === 1 ? " annotation" : " annotations");
      get("legend").textContent = n ? "Positions start at 1 · Both ends included" : "Import reads sequence and topology only.";
      drawPage();
      renderFeatures();
    }

    get("pin").onclick = () => {
      if (!locked() && value.sequence && !issue()) ctx.protocolDefault?.set(value);
    };
    get("clear").onclick = () => { if (!locked()) ctx.protocolDefault?.set(undefined); };
    topology.onchange = () => {
      zoomed = false;
      offset = 0;
      commit({ ...value, topology: topology.value as DnaSequenceValue["topology"] });
    };
    root.querySelectorAll<HTMLButtonElement>("#topologySeg button").forEach((b) => {
      b.onclick = () => {
        const nextTopo = (b.dataset.val === "circular" ? "circular" : "linear") as DnaSequenceValue["topology"];
        if (nextTopo === value.topology || b.disabled) return;
        topology.value = nextTopo;
        zoomed = false;
        offset = 0;
        commit({ ...value, topology: nextTopo });
      };
    });
    raw.oninput = () => {
      const prevLen = value.sequence.length;
      const text = raw.value;
      const caret = text.slice(0, raw.selectionStart).replace(/\s/g, "").length;
      const sequence = text.replace(/\s/g, "").toUpperCase();
      if (sequence !== text) {
        raw.value = sequence;
        raw.setSelectionRange(caret, caret);
      }
      start = end = anchor = 0;
      const bulkChange = Math.abs(sequence.length - prevLen) > pageSize();
      if (bulkChange) {
        offset = 0;
        if (circular() && sequence.length > capacity) zoomed = false;
      } else {
        offset = pageOf(Math.max(0, caret - 1));
      }
      commit({ ...value, sequence });
      if (annotations().length && !issue()) error("Sequence changed. Review annotation positions before saving.");
    };

    let pendingImport: { sequence: string; topology?: "linear" | "circular" } | null = null;
    const importConfirmEl = get("importConfirm");
    function clearImportConfirm() {
      pendingImport = null;
      importConfirmEl.hidden = true;
    }
    function applyImport(parsed: { sequence: string; topology?: "linear" | "circular" }) {
      clearImportConfirm();
      offset = start = end = anchor = 0;
      form.hidden = true;
      commit({ ...empty(), sequence: parsed.sequence, topology: parsed.topology ?? value.topology });
    }
    get("importConfirmCancel").onclick = () => clearImportConfirm();
    get("importConfirmAccept").onclick = () => {
      if (pendingImport && !locked()) applyImport(pendingImport);
    };

    function importText(text: string) {
      try {
        clearImportConfirm();
        const parsed = readSequence(text);
        if (parsed.topology === "circular" && ctx.params.allow_circular === false)
          throw new Error("This field only accepts linear sequences.");
        if (parsed.sequence.length > Number(ctx.params.max_length_bp))
          throw new Error("File exceeds the protocol’s length limit.");
        if (value.sequence || annotations().length || /^LOCUS\s/i.test(text.trim())) {
          pendingImport = parsed;
          importConfirmEl.hidden = false;
          return;
        }
        applyImport(parsed);
      } catch (e) { error(String(e instanceof Error ? e.message : e)); }
    }
    raw.onpaste = e => {
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (/^(>|LOCUS\s)/i.test(text.trim())) {
        e.preventDefault();
        importText(text);
      }
    };
    get("import").onclick = () => input("file").click();
    input("file").onchange = async () => {
      const file = input("file").files?.[0];
      input("file").value = "";
      if (!file) return;
      const original = value;
      try {
        const text = await file.text();
        if (!disposed && original === value && !locked()) importText(text);
      } catch { error("Could not read this file."); }
    };
    get("export").onclick = () => {
      const link = doc.createElement("a");
      link.href = URL.createObjectURL(new Blob([genBank(value)], { type: "text/plain" }));
      link.download = "sequence.gb";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    render();
    return {
      update(next: Context) {
        const changed = JSON.stringify(value) !== JSON.stringify(next.value ?? empty());
        const configChanged = ctx.mode !== next.mode || ctx.disabled !== next.disabled ||
          ctx.readonly !== next.readonly || ctx.previousValue !== next.previousValue || ctx.params !== next.params || ctx.protocolDefault !== next.protocolDefault;
        ctx = next;
        // Vue echoes each keystroke. Keep the live DOM, caret, and pending annotation intact.
        if (!changed && !configChanged) return;
        if (changed) {
          value = next.value ?? empty();
          offset = start = end = anchor = 0;
          form.hidden = true;
        }
        render();
      },
      unmount() { disposed = true; shadowRoot.replaceChildren(); },
    };
  },
};

export default dnaSequenceWidget;
