import { visualCharUnits } from "./inputSizing.js";
import { domEl } from "./registry.js";

export function choiceMenuPresentation(count: number): "select" | "combobox" {
  return count >= 8 ? "combobox" : "select";
}

export type ChoicePresentation = "auto" | "pills" | "select" | "combobox";

export interface ChoiceOption {
  value: string;
  label: string;
  meta?: string;
  disabled?: boolean;
}

/** Compile once per query. Terms can span a label, subtitle, badge or identifier. */
export function choiceFilter(query: string) {
  if (!query.trim()) return () => true;
  const terms = query.normalize("NFKC").trim().toLowerCase().split(/\s+/);
  return (...fields: Array<string | number | undefined>) => {
    const text = fields.join(" ").normalize("NFKC").toLowerCase();
    return terms.every((term) => text.includes(term));
  };
}

/** The trigger may be a tiny cell. Size the open list from its content, then wrap at the viewport edge. */
export function choiceMenuWidth(
  options: readonly { label: string; meta?: string; subtitle?: string; badge?: string; mono?: boolean }[],
  minimum = 210,
  mono = false,
): number {
  let width = minimum;
  for (const option of options) {
    const label = visualCharUnits(option.label) + (option.badge ? visualCharUnits(option.badge) + 3 : 0);
    const detail = visualCharUnits(option.meta ?? option.subtitle ?? "");
    const labelWidth = label * (mono || option.mono ? 8 : 7);
    width = Math.max(width, Math.min(480, Math.ceil(56 + Math.max(labelWidth, detail * 7))));
    if (width >= 480) break;
  }
  return width;
}

export function nextChoiceIndex(
  options: readonly { disabled?: boolean }[], current: number, step: 1 | -1,
): number {
  let index = current < 0 && step < 0 ? 0 : current;
  for (let i = 0; i < options.length; i++) {
    index = (index + step + options.length) % options.length;
    if (!options[index]!.disabled) return index;
  }
  return -1;
}

export interface ChoiceControlState {
  name?: string;
  options: readonly (string | ChoiceOption)[];
  value: string | null | undefined;
  previousValue?: string | null;
  mode: "editor" | "compact" | "readonly" | "diff";
  readonly: boolean;
  disabled: boolean;
  label?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  presentation?: ChoicePresentation;
  clearable?: boolean;
  allowCustom?: boolean;
  customActionLabel?: string;
  quickValues?: readonly string[];
  onChange?: (next: string | null) => void;
}

export interface ManagedControlHandle {
  update(next: ChoiceControlState): void;
  unmount(): void;
}

export interface FloatingPopoverOptions {
  minWidth?: number | (() => number);
  maxWidth?: number;
  /** Scrollable menus can stay below the trigger while this much space is available, regardless of filtering. */
  minSpaceBelow?: number;
  align?: "left" | "right";
  gap?: number;
  host?: HTMLElement;
}

export interface FloatingPopoverHandle {
  reposition(): void;
  close(): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgIcon(doc: Document, pathD: string, size = 14, className = ""): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  if (className) svg.setAttribute("class", className);
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", pathD);
  svg.appendChild(path);
  return svg;
}

const ICON_CHEVRON = "m6 9 6 6 6-6";
const ICON_CHECK = "M20 6 9 17l-5-5";
const ICON_SEARCH = "M21 21l-4.35-4.35M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z";
const ICON_X = "M18 6 6 18M6 6l12 12";

/** Shared option markup for local choices and references loaded from a provider. */
function createChoiceOption(doc: Document, option: ChoiceOption, selected: boolean): HTMLButtonElement {
  const button = domEl(doc, "button", {
    className: `asdk-option${selected ? " is-selected" : ""}`,
    attrs: {
      type: "button",
      role: "option",
      "aria-selected": String(selected),
      "data-option-value": option.value,
    },
  });
  button.disabled = Boolean(option.disabled);
  button.append(domEl(doc, "span", { className: "asdk-option-label", text: option.label }));
  if (option.meta) button.append(domEl(doc, "span", { className: "asdk-option-meta", text: option.meta }));
  if (selected) button.append(svgIcon(doc, ICON_CHECK, 14, "asdk-option-check"));
  return button;
}

/** A list with one keyboard owner, for both local choices and asynchronously resolved references. */
export interface ChoiceListItem extends ChoiceOption {
  selected: boolean;
  choose(): void;
}

let choiceListId = 0;

export function createChoiceList(doc: Document, config: {
  anchor: HTMLButtonElement;
  reposition: () => void;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
  customActionLabel?: string;
  onCustom?: (value: string) => void;
  onFilter?: (query: string) => void;
}) {
  const id = `asdk-list-${++choiceListId}`;
  const { anchor, reposition } = config;
  anchor.setAttribute("aria-controls", id);
  const search = domEl(doc, "input", {
    className: "asdk-search-input",
    attrs: { type: "text", autocomplete: "off", "aria-controls": id, role: "searchbox" },
  });
  const count = domEl(doc, "span", { className: "asdk-search-count", attrs: { "aria-live": "polite" } });
  const clear = domEl(doc, "button", {
    className: "asdk-clear-btn",
    attrs: { type: "button", "aria-label": "Clear filter", tabindex: "-1" },
  }, [svgIcon(doc, ICON_X, 12)]);
  const bar = domEl(doc, "div", { className: "asdk-search-bar" }, [svgIcon(doc, ICON_SEARCH, 13), search, clear, count]);
  const list = domEl(doc, "div", { className: "asdk-list", attrs: { id, role: "listbox", tabindex: "-1" } });
  const owner = config.searchable === false ? anchor : search;
  let options: ChoiceListItem[] | null = null;
  let matches: ChoiceListItem[] = [];
  let active = -1;

  const highlight = (index: number) => {
    list.children[active]?.classList.remove("is-highlighted");
    active = index;
    const button = list.children[index];
    if (button) {
      button.classList.add("is-highlighted");
      owner.setAttribute("aria-activedescendant", button.id);
      button.scrollIntoView?.({ block: "nearest" });
    } else {
      owner.removeAttribute("aria-activedescendant");
    }
  };

  const showMessage = (text: string) => {
    matches = [];
    highlight(-1);
    list.replaceChildren(domEl(doc, "div", { className: "asdk-empty", text }));
    reposition();
  };

  const draw = () => {
    const query = search.value.trim();
    clear.style.display = search.value ? "inline-flex" : "none";
    config.onFilter?.(query);
    if (!options) return;
    const match = choiceFilter(query);
    matches = query ? options.filter((o) => match(o.label, o.meta, o.value)) : options;
    count.textContent = `${matches.length}/${options.length}`;
    if (config.onCustom && query && !matches.some((o) =>
      o.label.toLowerCase() === query.toLowerCase() || o.value.toLowerCase() === query.toLowerCase()
    )) {
      matches.push({
        value: query, label: config.customActionLabel?.replace("{query}", () => query) || `Use "${query}"`,
        meta: "Custom", selected: false, choose: () => config.onCustom?.(query),
      });
    }
    if (!matches.length) {
      showMessage(config.emptyText || (query ? "No matches. Try another search." : `No ${list.getAttribute("aria-label")} yet`));
      return;
    }
    list.classList.toggle("is-detailed", matches.some((o) => Boolean(o.meta)));
    const rows = matches.map((option, index) => {
      const button = createChoiceOption(doc, option, option.selected);
      button.id = `${id}-option-${index}`;
      button.tabIndex = -1;
      button.onclick = (event) => {
        event.stopPropagation();
        if (!option.disabled) option.choose();
      };
      return button;
    });
    list.replaceChildren(...rows);
    list.scrollTop = 0;
    reposition();
    highlight(matches.findIndex((o) => !o.disabled && (query || o.selected)));
  };

  clear.onclick = () => {
    search.value = "";
    search.focus();
    draw();
  };
  search.oninput = draw;
  const onKeydown = (event: KeyboardEvent) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!["Enter", "ArrowDown", "ArrowUp"].includes(event.key) && !(owner === anchor && event.key === " ")) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Enter" || event.key === " ") {
      matches[active]?.choose();
    } else {
      highlight(nextChoiceIndex(matches, active, event.key === "ArrowDown" ? 1 : -1));
    }
  };
  search.onkeydown = onKeydown;
  return {
    bar, list, search, onKeydown,
    highlightBoundary(step: 1 | -1) {
      if (active < 0) highlight(nextChoiceIndex(matches, -1, step));
    },
    reset(title: string, message: string, query = "") {
      options = null;
      search.value = query;
      count.textContent = "";
      clear.style.display = query ? "inline-flex" : "none";
      search.placeholder = config.searchPlaceholder || `Search ${title}…`;
      search.setAttribute("aria-label", `Search ${title}`);
      list.setAttribute("aria-label", title);
      if (message) showMessage(message);
    },
    show(items: ChoiceListItem[]) {
      options = items;
      draw();
    },
    showMessage,
  };
}

/** Canonical Dieter Rams × Edward Tufte design tokens mirrored for Shadow DOM isolation (see design.md). */
export const AIRALOGY_DESIGN_TOKENS_CSS =
  `:host{` +
  `--bg-canvas:#fcfcfb;--bg-surface:#ffffff;--bg-subtle:#f7f6f4;--surface-subtle:#f7f6f4;` +
  `--paper-warm:#fcfbf9;--paper-anodized:#f4f3ef;` +
  `--border-subtle:rgba(24,24,27,.09);--border-default:rgba(24,24,27,.15);--border-strong:rgba(24,24,27,.24);` +
  `--text-primary:#18181b;--text-secondary:#52525b;--text-muted:#71717a;` +
  `--accent:#18181b;--accent-hover:#27272a;--accent-teal:#0f766e;` +
  `--braun-orange:#d9531e;--braun-orange-hover:#be4414;` +
  `--success:#047857;--success-soft:#ecfdf5;--warn:#b45309;--warn-soft:#fffbeb;--danger:#b91c1c;--danger-soft:#fef2f2;` +
  `--radius-sm:7px;--radius-control:8px;--radius-popover:10px;--radius-md:12px;--radius-lg:16px;` +
  `--shadow-sm:0 1px 2px rgba(24,24,27,.04);--shadow-md:0 14px 34px rgba(24,24,27,.13),0 2px 6px rgba(24,24,27,.05);` +
  `--font-editorial:"Newsreader","Source Serif 4","Iowan Old Style",Georgia,"Songti SC",serif;` +
  `--font-sans:"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;` +
  `--font-mono:ui-monospace,"SFMono-Regular",Menlo,Monaco,Consolas,monospace` +
  `}`;

/** Shared Braun × Linear stylesheet for Shadow DOM and Light DOM plugin controls (parity with UiSelect.vue). */
export const SDK_CONTROLS_CSS =
  AIRALOGY_DESIGN_TOKENS_CSS +
  `.asdk-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}` +
  `.asdk-ro-pill,.asdk-diff-pill,.asdk-pill{box-sizing:border-box;max-width:100%;overflow-wrap:anywhere;white-space:normal}` +
  `.asdk-ro-pill{display:inline-flex;align-items:center;min-height:26px;padding:2px 10px;border-radius:999px;background:var(--paper-anodized,#f4f3ef);border:1px solid var(--border-subtle,rgba(24,24,27,.09));color:var(--text-primary,#18181b);font-weight:560;font-size:13px}` +
  `.asdk-diff-pill{display:inline-flex;align-items:center;padding:3px 10px;border-radius:7px;background:var(--warn-soft,#fffbeb);border:1px solid rgba(180,83,9,.24);color:#92400e;font-size:12.5px;font-weight:560}` +
  `.asdk-pills{display:inline-flex;flex-wrap:wrap;align-items:center;gap:3px;padding:3px;border-radius:9px;background:var(--paper-anodized,#f4f3ef);border:1px solid var(--border-subtle,rgba(24,24,27,.09));max-width:100%}` +
  `.asdk-pill{appearance:none;border:1px solid transparent;background:transparent;color:var(--text-secondary,#52525b);font:inherit;font-size:13px;font-weight:500;min-height:28px;height:auto;padding:3px 12px;border-radius:6px;cursor:pointer;transition:background-color 140ms ease,color 140ms ease,box-shadow 140ms ease,border-color 140ms ease}` +
  `.asdk-pill:hover:not(:disabled):not(.is-active){color:var(--text-primary,#18181b);background:rgba(24,24,27,.045);border-color:transparent}` +
  `.asdk-pill.is-active{background:var(--bg-surface,#fff);color:var(--text-primary,#18181b);font-weight:600;border-color:rgba(24,24,27,.11);box-shadow:0 1px 2px rgba(24,24,27,.08)}` +
  `.asdk-pill:focus-visible{outline:none;box-shadow:0 0 0 2px rgba(24,24,27,.25)}` +
  `.asdk-pill:disabled{opacity:.5;cursor:not-allowed}` +
  `.asdk-combo{position:relative;width:100%;min-width:0;max-width:340px}` +
  `.asdk-combo.is-compact,.pp-select-host .asdk-combo{max-width:none}` +
  `.pp-select-host{width:100%}` +
  `.asdk-trigger{box-sizing:border-box;width:100%;height:36px;min-height:36px;padding:0 9px 0 11px;display:flex;align-items:center;justify-content:space-between;gap:7px;border-radius:var(--radius-control,8px);border:1px solid var(--border-default,rgba(24,24,27,.15));background:var(--bg-surface,#fff);color:var(--text-primary,#18181b);font-family:var(--font-sans,"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);font-size:13px;font-weight:500;line-height:1.35;text-align:left;cursor:pointer;white-space:nowrap;transition:border-color 140ms ease,background-color 140ms ease,box-shadow 140ms ease}` +
  `.asdk-combo.is-compact .asdk-trigger{height:30px;min-height:30px;padding:0 7px 0 9px;font-size:12.5px;border-radius:7px}` +
  `.asdk-trigger:hover:not(:disabled){border-color:var(--border-strong,rgba(24,24,27,.24));background:var(--bg-surface,#fff)}` +
  `.asdk-trigger[aria-expanded="true"],.asdk-trigger:focus-visible{outline:none;border-color:var(--text-primary,#18181b);background:var(--bg-surface,#fff);box-shadow:0 0 0 3px rgba(24,24,27,.08)}` +
  `.asdk-trigger:disabled{opacity:.55;cursor:not-allowed;background:var(--bg-subtle,#f7f6f4)}` +
  `.asdk-trigger-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}` +
  `.asdk-combo:not(.is-compact) .asdk-trigger{height:auto;padding-block:7px}` +
  `.asdk-combo:not(.is-compact) .asdk-trigger-label{white-space:normal;overflow-wrap:anywhere}` +
  `.asdk-trigger.has-value .asdk-trigger-right{padding-left:24px}` +
  `.asdk-combo>.asdk-clear-btn{position:absolute;right:25px;top:50%;transform:translateY(-50%)}` +
  `.asdk-trigger-label.is-placeholder{color:var(--text-muted,#71717a);font-weight:450}` +
  `.asdk-trigger-right{display:inline-flex;align-items:center;gap:4px;flex-shrink:0;color:var(--text-muted,#71717a)}` +
  `.asdk-clear-btn{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;min-height:18px;border-radius:999px;border:0;background:transparent;color:var(--text-muted,#71717a);cursor:pointer;padding:0}` +
  `.asdk-clear-btn:hover:not(:disabled){background:rgba(24,24,27,.08);color:var(--text-primary,#18181b);border-color:transparent}` +
  `.asdk-chevron{transition:transform 160ms cubic-bezier(.22,1,.36,1),color 140ms ease}.asdk-trigger[aria-expanded="true"] .asdk-chevron{transform:rotate(180deg);color:var(--text-primary,#18181b)}` +
  `.asdk-popover{box-sizing:border-box;position:fixed;inset:auto;margin:0;padding:0;z-index:2100;min-width:0;background:var(--bg-surface,#fff);color:var(--text-primary,#18181b);border:1px solid rgba(24,24,27,.14);border-radius:var(--radius-popover,10px);box-shadow:var(--shadow-md,0 14px 34px rgba(24,24,27,.13),0 2px 6px rgba(24,24,27,.05));overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;font-family:var(--font-sans,"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);font-size:13px;font-weight:450;line-height:1.4}` +
  `.asdk-popover:popover-open{display:flex;flex-direction:column}` +
  `.asdk-search-bar{display:flex;flex:none;align-items:center;gap:7px;padding:8px 10px;border-bottom:1px solid rgba(24,24,27,.08);background:var(--paper-warm,#fcfbf9);color:var(--text-muted,#71717a)}` +
  `.asdk-search-input{flex:1 1 auto;min-width:0;height:22px;padding:0;border:0;background:transparent;color:var(--text-primary,#18181b);font:inherit;font-size:13px;font-weight:450;outline:none;box-shadow:none}` +
  `.asdk-search-input::placeholder{color:var(--text-muted,#71717a)}` +
  `.asdk-search-count{font-size:11px;color:var(--text-muted,#71717a);font-variant-numeric:tabular-nums;white-space:nowrap}` +
  `.asdk-quick-strip{display:flex;max-height:25%;overflow-y:auto;flex-wrap:wrap;gap:4px;padding:7px 9px;border-bottom:1px solid rgba(24,24,27,.07);background:var(--paper-warm,#fcfbf9)}` +
  `.asdk-quick-chip{height:auto;max-width:100%;white-space:normal;overflow-wrap:anywhere;border:1px solid rgba(24,24,27,.12);background:#fff;color:#3f3f46;border-radius:999px;padding:2px 8px;font:inherit;font-size:11.5px;font-weight:500;cursor:pointer}` +
  `.asdk-quick-chip:hover:not(:disabled),.asdk-quick-chip.is-selected{background:var(--accent,#18181b);color:#fff;border-color:var(--accent,#18181b)}` +
  `.asdk-list{min-height:48px;max-height:280px;overflow-y:auto;overscroll-behavior:contain;padding:4px;display:flex;flex-direction:column;gap:2px}` +
  `.asdk-option{flex:none;width:100%;height:auto;min-height:36px;box-sizing:border-box;border:0;background:transparent;color:var(--text-primary,#18181b);font:inherit;font-size:13px;font-weight:500;line-height:1.35;padding:7px 9px;border-radius:7px;display:flex;align-items:center;justify-content:space-between;gap:10px;text-align:left;white-space:normal;overflow-wrap:anywhere;cursor:pointer;transition:background-color 110ms ease}` +
  `.asdk-option:hover:not(:disabled),.asdk-option.is-highlighted:not(:disabled){background:var(--paper-anodized,#f4f3ef);color:var(--text-primary,#18181b);border-color:transparent}` +
  `.asdk-option.is-selected{font-weight:620;background:rgba(24,24,27,.055);color:var(--text-primary,#18181b)}` +
  `.asdk-option:disabled{opacity:.5;cursor:not-allowed}` +
  `.asdk-option-label,.asdk-option-meta{min-width:0;white-space:normal;overflow-wrap:anywhere}` +
  `.asdk-option-meta{font-size:11.5px;font-weight:450;color:var(--text-muted,#71717a)}` +
  `.asdk-option-check{flex-shrink:0;color:var(--text-primary,#18181b)}` +
  `.asdk-list.is-detailed{max-height:320px;font-variant-numeric:tabular-nums}` +
  `.asdk-list.is-detailed .asdk-option{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 8px}` +
  `.asdk-list.is-detailed :is(.asdk-option-label,.asdk-option-meta){grid-column:1}` +
  `.asdk-list.is-detailed .asdk-option-check{grid-column:2;grid-row:1/3}` +
  `@media(pointer:coarse){.asdk-option{min-height:44px}.asdk-pill{min-height:36px}.asdk-search-input{font-size:16px}}` +
  `.asdk-empty{overflow-wrap:anywhere;padding:16px 12px;text-align:center;color:var(--text-muted,#71717a);font-size:12.5px}`;

/**
 * Shared Control Plane Archetype stylesheet for Shadow DOM infrastructure/gateway plugins
 * (`AI Gateway`, `Magpie`, `New API`, etc.) — guarantees 100% visual parity with `design.md`.
 */
export const CONTROL_PLANE_CSS =
  SDK_CONTROLS_CSS +
  `:host{display:block;color:var(--text-primary);font:13.5px/1.5 var(--font-sans);-webkit-font-smoothing:antialiased}` +
  `*,*::before,*::after{box-sizing:border-box}` +
  `h1,h2,h3,h4,p{margin:0}` +
  `:where(button,input,textarea){font:inherit;color:inherit}` +
  `.cp-shell{display:flex;flex-direction:column;gap:18px;min-width:0}` +
  `.cp-header{display:flex;align-items:flex-start;justify-content:space-between;gap:14px 16px;flex-wrap:wrap}` +
  `.cp-header-main{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1 1 280px}` +
  `.cp-title-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}` +
  `.cp-title{font-family:var(--font-editorial);font-size:24px;font-weight:520;letter-spacing:-0.02em;line-height:1.15;color:var(--text-primary)}` +
  `.cp-subtitle{font-size:13.5px;color:var(--text-secondary);line-height:1.45;max-width:66ch}` +
  `.cp-actions{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;flex-shrink:0}` +
  `.cp-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 9px;border-radius:999px;font-size:11.5px;font-weight:560;background:var(--paper-anodized);color:var(--text-secondary);border:1px solid var(--border-subtle);white-space:nowrap;font-variant-numeric:tabular-nums}` +
  `.cp-pill.ok{background:var(--success-soft);color:var(--success);border-color:rgba(4,120,87,.2)}` +
  `.cp-pill.warn{background:var(--warn-soft);color:var(--warn);border-color:rgba(180,83,9,.22)}` +
  `.cp-pill.err{background:var(--danger-soft);color:var(--danger);border-color:rgba(185,28,28,.22)}` +
  `.cp-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex-shrink:0}` +
  `.cp-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 12px;border-radius:var(--radius-control);border:1px solid var(--border-default);background:var(--bg-surface);color:var(--text-primary);font-size:12.5px;font-weight:560;cursor:pointer;text-decoration:none;white-space:nowrap;transition:background-color 140ms ease,border-color 140ms ease}` +
  `.cp-btn:hover:not(:disabled){background:var(--paper-anodized);border-color:var(--border-strong)}` +
  `.cp-btn.primary{background:var(--accent);color:#fff;border-color:var(--accent)}` +
  `.cp-btn.primary:hover:not(:disabled){background:var(--accent-hover);border-color:var(--accent-hover)}` +
  `.cp-btn.danger{color:var(--danger);border-color:rgba(185,28,28,.28);background:var(--bg-surface)}` +
  `.cp-btn.danger:hover:not(:disabled){background:var(--danger-soft)}` +
  `.cp-btn:disabled{opacity:.48;cursor:not-allowed}` +
  `.cp-telemetry{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));background:var(--paper-anodized);border:1px solid var(--border-subtle);border-radius:var(--radius-md);overflow:hidden}` +
  `.cp-metric{padding:11px 16px;display:flex;flex-direction:column;gap:2px;min-width:0;border-right:1px solid var(--border-subtle)}` +
  `.cp-metric:last-child{border-right:0}` +
  `.cp-metric-label{font-size:10.5px;font-weight:650;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-muted)}` +
  `.cp-metric-val{font-size:13.5px;font-weight:620;color:var(--text-primary);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}` +
  `.cp-metric-val.mono{font-family:var(--font-mono);font-size:12px}` +
  `.cp-sheet{background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-md);box-shadow:var(--shadow-sm);overflow:hidden}` +
  `.cp-section{padding:18px 20px;display:flex;flex-direction:column;gap:14px;border-bottom:1px solid var(--border-subtle)}` +
  `.cp-section:last-child{border-bottom:0}` +
  `.cp-section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap}` +
  `.cp-section-title{font-size:14.5px;font-weight:650;letter-spacing:-0.01em;color:var(--text-primary)}` +
  `.cp-meta{font-size:12px;color:var(--text-muted);font-variant-numeric:tabular-nums}` +
  `.cp-hint{font-size:12.5px;color:var(--text-secondary);line-height:1.45}` +
  `.cp-mono{font-family:var(--font-mono);font-size:12px}` +
  `.cp-form{display:flex;flex-direction:column;gap:14px}` +
  `.cp-form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px 14px;align-items:end}` +
  `.cp-field{display:flex;flex-direction:column;gap:5px;min-width:0}` +
  `.cp-field label{font-size:12px;font-weight:580;color:var(--text-secondary)}` +
  `.cp-input{height:36px;padding:0 11px;border-radius:var(--radius-control);border:1px solid var(--border-default);background:var(--bg-surface);color:var(--text-primary);font-size:13px;width:100%;outline:none;transition:border-color 140ms ease,box-shadow 140ms ease}` +
  `textarea.cp-input[data-private-credential]{line-height:20px;padding-block:7px}` +
  `.cp-input:hover:not(:disabled){border-color:var(--border-strong)}` +
  `.cp-input:focus{border-color:var(--text-primary);box-shadow:0 0 0 3px rgba(24,24,27,.08)}` +
  `.cp-choice-host{width:100%}.cp-choice-host .asdk-combo{max-width:none}` +
  `.cp-form-actions{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-top:10px;border-top:1px solid var(--border-subtle)}` +
  `.cp-form-actions.end{justify-content:flex-end}` +
  `.cp-check{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;color:var(--text-secondary);cursor:pointer;user-select:none}` +
  `.cp-check input{margin:0;accent-color:var(--accent)}` +
  `.cp-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}` +
  `.cp-row.between{justify-content:space-between}` +
  `.cp-banner{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 16px;border-radius:var(--radius-md);border:1px solid var(--border-subtle);background:var(--paper-warm);font-size:13px}` +
  `.cp-banner.ok{background:var(--success-soft);border-color:rgba(4,120,87,.22);color:var(--success)}` +
  `.cp-banner.err{background:var(--danger-soft);border-color:rgba(185,28,28,.24);color:var(--danger)}` +
  `.cp-banner.warn{background:var(--warn-soft);border-color:rgba(180,83,9,.22);color:var(--warn)}` +
  `.cp-banner-body{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 240px}` +
  `.cp-banner-title{font-size:13px;font-weight:620;color:var(--text-primary)}` +
  `.cp-banner-sub{font-size:12px;color:var(--text-secondary);font-family:var(--font-mono);word-break:break-all}` +
  `.cp-ledger{width:100%;border-collapse:collapse;font-size:13px}` +
  `.cp-ledger th{text-align:left;padding:9px 12px;font-size:11px;font-weight:640;letter-spacing:0.05em;text-transform:uppercase;color:var(--text-muted);background:var(--bg-subtle);border-bottom:1px solid var(--border-subtle)}` +
  `.cp-ledger td{padding:11px 12px;border-bottom:1px solid var(--border-subtle);vertical-align:middle;color:var(--text-primary)}` +
  `.cp-ledger tr:last-child td{border-bottom:0}` +
  `.cp-ledger th.is-num,.cp-ledger td.is-num,.cp-ledger th.is-action,.cp-ledger td.is-action{text-align:right;font-variant-numeric:tabular-nums}` +
  `.cp-ledger tr.is-active td{background:var(--paper-warm)}` +
  `.cp-model-list{display:flex;flex-wrap:wrap;gap:6px;max-height:240px;overflow-y:auto;padding-right:2px}` +
  `.cp-model-item{border:1px solid var(--border-subtle);background:var(--paper-warm);color:var(--text-primary);border-radius:var(--radius-sm);padding:4px 9px;font:12px/1.35 var(--font-mono);cursor:pointer;transition:background-color 120ms ease,border-color 120ms ease}` +
  `.cp-model-item:hover{background:var(--paper-anodized);border-color:var(--border-strong)}` +
  `.cp-model-item.selected{background:var(--accent);color:#fff;border-color:var(--accent)}` +
  `.cp-frame{background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-md);overflow:hidden;box-shadow:var(--shadow-sm)}` +
  `.cp-iframe{display:block;width:100%;height:max(680px,calc(100vh - 156px));border:0;background:var(--bg-canvas)}` +
  `details.cp-guide{border-top:1px solid var(--border-subtle);padding-top:12px}` +
  `details.cp-guide summary{cursor:pointer;font-size:12.5px;font-weight:580;color:var(--text-secondary)}` +
  `pre.cp-code{margin:8px 0 0;padding:10px 12px;border-radius:var(--radius-control);background:#18181b;color:#f4f4f5;font:11.8px/1.55 var(--font-mono);overflow-x:auto;white-space:pre}` +
  `.cp-empty{padding:28px 16px;text-align:center;color:var(--text-muted);font-size:13px}`;

/** Injects SDK control styles once into Light DOM document head (safe no-op if already present). */
export function ensureLightSdkStyles(doc: Document): void {
  if (!doc.head || doc.getElementById("airalogy-asdk-light-css")) return;
  const style = doc.createElement("style");
  style.id = "airalogy-asdk-light-css";
  style.textContent = SDK_CONTROLS_CSS;
  doc.head.appendChild(style);
}

/**
 * Mounts a floating popover anchored to `anchor` using native HTML Top Layer (`popover="manual"`)
 * plus containing-block origin compensation so popovers inside `container-type: inline-size`,
 * `overflow: hidden`, or transformed modals never offset or clip while staying inside their ShadowRoot.
 */
export function mountFloatingPopover(
  anchor: HTMLElement,
  popover: HTMLElement,
  opts: FloatingPopoverOptions = {},
): FloatingPopoverHandle {
  const doc = anchor.ownerDocument;
  const win = doc.defaultView;
  const gap = opts.gap ?? 6;
  const align = opts.align ?? "left";
  const host = opts.host ?? anchor.parentElement;

  popover.setAttribute("popover", "manual");
  const attached = popover.parentElement === host;
  if (!attached) host?.append(popover);

  const popoverApi = popover as HTMLElement & {
    showPopover?: () => void;
    hidePopover?: () => void;
  };
  try {
    popoverApi.showPopover?.();
  } catch {
    // Environments without Popover API (or happy-dom) fall back cleanly to fixed positioning + origin delta.
  }

  const reposition = () => {
    if (!win || !popover.isConnected) return;
    const rect = anchor.getBoundingClientRect();
    const viewport = win.visualViewport;
    const winW = viewport?.width || win.innerWidth || 1024;
    const winH = viewport?.height || win.innerHeight || 768;
    const x = viewport?.offsetLeft ?? 0;
    const y = viewport?.offsetTop ?? 0;
    const minWidth = typeof opts.minWidth === "function" ? opts.minWidth() : opts.minWidth ?? 210;
    const desiredW = Math.max(0, Math.min(Math.max(rect.width, minWidth), opts.maxWidth ?? Infinity, winW - 16));

    popover.style.width = `${desiredW}px`;
    popover.style.right = "auto";
    popover.style.bottom = "auto";
    // Probe containing-block origin: (0,0) in Top Layer / viewport, or ancestor offset inside container-type/transform.
    popover.style.left = "0px";
    popover.style.top = "0px";
    const origin = popover.getBoundingClientRect();

    let vpLeft = align === "right" ? rect.right - desiredW : rect.left;
    vpLeft = Math.max(x + 8, Math.min(vpLeft, x + winW - desiredW - 8));

    const spaceBelow = y + winH - rect.bottom - gap - 8;
    const spaceAbove = rect.top - y - gap - 8;
    const flipUp = spaceBelow < (opts.minSpaceBelow ?? (popover.offsetHeight || 260)) && spaceAbove > spaceBelow;
    const available = Math.max(0, Math.min(winH - 16, flipUp ? spaceAbove : spaceBelow));
    popover.style.setProperty("--asdk-available-height", `${available}px`);
    if (opts.minSpaceBelow !== undefined) popover.style.maxHeight = `${available}px`;
    const vpTop = flipUp ? Math.max(y + 8, rect.top - popover.offsetHeight - gap) : Math.max(y + 8, rect.bottom + gap);

    popover.style.left = `${vpLeft - origin.left}px`;
    popover.style.top = `${vpTop - origin.top}px`;
  };

  reposition();
  // Scrolling the results themselves does not move the trigger.
  const onScroll = (event: Event) => {
    if (!event.composedPath().includes(popover)) reposition();
  };
  win?.addEventListener("resize", reposition);
  win?.addEventListener("scroll", onScroll, true);
  win?.visualViewport?.addEventListener("resize", reposition);
  win?.visualViewport?.addEventListener("scroll", reposition);
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reposition);
  observer?.observe(anchor);
  observer?.observe(popover);

  let closed = false;
  return {
    reposition,
    close() {
      if (closed) return;
      closed = true;
      win?.removeEventListener("resize", reposition);
      win?.removeEventListener("scroll", onScroll, true);
      win?.visualViewport?.removeEventListener("resize", reposition);
      win?.visualViewport?.removeEventListener("scroll", reposition);
      observer?.disconnect();
      try {
        popoverApi.hidePopover?.();
      } catch {
        // Ignore if already closed or unsupported.
      }
      if (!attached) popover.remove();
    },
  };
}

function normalizeOptions(raw: readonly (string | ChoiceOption)[]): ChoiceOption[] {
  return raw.map((item) =>
    typeof item === "string" ? { value: item, label: item } : item,
  );
}

/** Short, self-contained alternatives can fit side by side in a normal form. */
export function canSegmentChoices(options: readonly { label: string; meta?: string }[]): boolean {
  if (options.length < 2 || options.length > 4 || options.some((o) => o.meta)) return false;
  const widths = options.map((o) => visualCharUnits(o.label));
  return widths.every((width) => width <= 14) && widths.reduce((sum, width) => sum + width, 0) <= 28;
}

function resolvePresentation(
  opts: ChoiceOption[],
  requested: ChoicePresentation | undefined,
  mode: ChoiceControlState["mode"],
): "pills" | "select" | "combobox" {
  if (mode === "compact") return choiceMenuPresentation(opts.length);
  if (requested && requested !== "auto") return requested;
  if (canSegmentChoices(opts)) return "pills";
  return choiceMenuPresentation(opts.length);
}

/**
 * Mounts an accessible, keyboard-navigable adaptive choice control (Segmented Pills / Custom Select / Searchable Combobox)
 * with Top-Layer viewport-aware floating popover positioning that works inside both Shadow DOM and Light DOM.
 */
export function mountChoiceControl(
  container: HTMLElement,
  initial: ChoiceControlState,
): ManagedControlHandle {
  const doc = container.ownerDocument;
  let state = initial;
  let isOpen = false;
  let listKeys: ((event: KeyboardEvent) => void) | null = null;
  let activePopover: HTMLElement | null = null;
  let activePopoverHandle: FloatingPopoverHandle | null = null;
  let activeTrigger: HTMLButtonElement | null = null;
  let syncingSelect = false;
  let disposed = false;

  // Persistent hidden native <select> so FormData, choice.onchange, and legacy tests stay bound to the same node
  const hiddenSelect = domEl(doc, "select", {
    className: "asdk-sr-only",
    attrs: { "aria-hidden": "true", tabindex: "-1" },
  });
  hiddenSelect.addEventListener("change", () => {
    if (syncingSelect) return;
    const opts = normalizeOptions(state.options);
    const hasExplicitEmpty = opts.some((o) => o.value === "");
    commitValue(hiddenSelect.value === "" && !hasExplicitEmpty ? null : hiddenSelect.value, false);
  });

  const detachGlobalListeners = () => {
    doc.removeEventListener("pointerdown", onOutside, true);
    doc.removeEventListener("focusin", onOutside, true);
  };

  const closePopover = (restoreFocus = false) => {
    if (!isOpen) return;
    isOpen = false;
    listKeys = null;
    detachGlobalListeners();
    activePopoverHandle?.close();
    activePopoverHandle = null;
    activePopover = null;
    if (activeTrigger) {
      activeTrigger.setAttribute("aria-expanded", "false");
      activeTrigger.removeAttribute("aria-controls");
      activeTrigger.removeAttribute("aria-activedescendant");
      if (restoreFocus) activeTrigger.focus({ preventScroll: true });
    }
  };

  const onOutside = (ev: Event) => {
    const path = typeof ev.composedPath === "function" ? ev.composedPath() : [ev.target];
    if (activeTrigger && path.includes(activeTrigger)) return;
    if (activePopover && path.includes(activePopover)) return;
    closePopover(false);
  };

  const commitValue = (nextVal: string | null, notifySelect = true) => {
    state = { ...state, value: nextVal };
    // Form readers inside onChange must see the new value, including a newly typed option.
    const nextStr = nextVal ?? "";
    if (state.allowCustom && nextStr && !Array.from(hiddenSelect.options).some((o) => o.value === nextStr)) {
      hiddenSelect.append(domEl(doc, "option", { text: nextStr, attrs: { value: nextStr } }));
    }
    hiddenSelect.value = nextStr;
    // Grid hosts can finish editing on focusout. Deliver the new value before removing the focused row.
    state.onChange?.(nextVal);
    if (disposed) return;
    closePopover(false);
    render();
    if (notifySelect) activeTrigger?.focus({ preventScroll: true });
    if (notifySelect) {
      syncingSelect = true;
      try {
        hiddenSelect.dispatchEvent(new Event("change", { bubbles: true }));
      } finally {
        syncingSelect = false;
      }
    }
  };

  const openPopover = (opts: ChoiceOption[], searchable: boolean, key?: string) => {
    if (state.disabled || state.readonly || !activeTrigger) return;
    if (isOpen) {
      closePopover(false);
      return;
    }
    isOpen = true;
    activeTrigger.setAttribute("aria-expanded", "true");
    const pop = domEl(doc, "div", { className: "asdk-popover" });
    activePopover = pop;
    const quick = domEl(doc, "div", { className: "asdk-quick-strip" });
    const picker = createChoiceList(doc, {
      anchor: activeTrigger,
      searchable,
      searchPlaceholder: state.searchPlaceholder || "Filter…",
      emptyText: state.emptyText || "No matching options",
      customActionLabel: state.customActionLabel,
      onCustom: state.allowCustom ? commitValue : undefined,
      onFilter: (q) => { quick.style.display = q ? "none" : "flex"; },
      reposition: () => activePopoverHandle?.reposition(),
    });
    listKeys = picker.onKeydown;
    picker.reset(state.label || "Options", "");
    if (searchable) {
      pop.append(picker.bar);
      for (const value of state.quickValues ?? []) {
        const option = opts.find((o) => o.value === value);
        if (!option || option.disabled) continue;
        const chip = domEl(doc, "button", {
          className: `asdk-quick-chip${state.value === value ? " is-selected" : ""}`,
          text: option.label,
          attrs: { type: "button" },
        });
        chip.onclick = () => commitValue(value);
        quick.append(chip);
      }
      if (quick.childElementCount) pop.append(quick);
    }
    pop.append(picker.list);
    pop.onkeydown = (event) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        closePopover(true);
      }
    };
    activePopoverHandle = mountFloatingPopover(activeTrigger, pop, {
      minWidth: choiceMenuWidth(opts, searchable ? 260 : state.mode === "compact" ? 168 : 210),
      minSpaceBelow: 240,
    });
    doc.addEventListener("pointerdown", onOutside, true);
    doc.addEventListener("focusin", onOutside, true);
    picker.show(opts.map((option) => ({
      ...option,
      selected: option.value === String(state.value ?? ""),
      choose: () => commitValue(option.value),
    })));
    if (key === "ArrowDown" || key === "ArrowUp") picker.highlightBoundary(key === "ArrowDown" ? 1 : -1);
    (searchable ? picker.search : activeTrigger).focus({ preventScroll: true });
  };

  const render = () => {
    const opts = normalizeOptions(state.options);
    const hasValue = state.value !== null && state.value !== undefined;
    const curVal = hasValue ? String(state.value) : "";
    const curOpt = hasValue ? opts.find((o) => o.value === curVal) : undefined;
    const isSelected = Boolean(curOpt) || (hasValue && curVal !== "");
    const displayLabel = curOpt?.label ?? (curVal || "—");

    if (state.mode === "diff") {
      closePopover(false);
      const prevRaw = state.previousValue == null ? "" : String(state.previousValue);
      const prevLabel = opts.find((o) => o.value === prevRaw)?.label ?? (prevRaw || "—");
      container.replaceChildren(
        domEl(doc, "span", { className: "asdk-diff-pill", text: `${prevLabel} → ${displayLabel}` }),
      );
      return;
    }

    if (state.mode === "readonly" || state.readonly) {
      closePopover(false);
      container.replaceChildren(domEl(doc, "span", { className: "asdk-ro-pill", text: displayLabel }));
      return;
    }

    const kind = state.allowCustom ? "combobox" : resolvePresentation(opts, state.presentation, state.mode);

    // Sync persistent hidden native <select> in-place so attached listeners & FormData remain live
    if (state.name) hiddenSelect.name = state.name;
    const effectiveOpts =
      curVal && !opts.some((o) => o.value === curVal)
        ? [...opts, { value: curVal, label: curVal }]
        : opts;
    const hasEmptyOption = effectiveOpts.some((o) => o.value === "");
    const desiredValues = hasEmptyOption
      ? effectiveOpts.map((o) => o.value)
      : ["", ...effectiveOpts.map((o) => o.value)];
    const curValues = Array.from(hiddenSelect.options).map((o) => o.value);
    if (
      desiredValues.length !== curValues.length ||
      desiredValues.some((v, idx) => curValues[idx] !== v)
    ) {
      hiddenSelect.replaceChildren(
        ...(hasEmptyOption ? [] : [domEl(doc, "option", { text: "", attrs: { value: "" } })]),
        ...effectiveOpts.map((opt) => domEl(doc, "option", { text: opt.label, attrs: { value: opt.value } })),
      );
    }
    hiddenSelect.value = curVal;
    hiddenSelect.disabled = state.disabled;

    if (kind === "pills") {
      closePopover(false);
      activeTrigger = null;
      const group = domEl(doc, "div", {
        className: "asdk-pills",
        attrs: { role: "radiogroup", "aria-label": state.label || "Select option" },
      });
      const focusPill = (index: number) => {
        container.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index]?.focus({ preventScroll: true });
      };
      opts.forEach((opt, idx) => {
        const active = curVal === opt.value;
        const btn = domEl(doc, "button", {
          className: `asdk-pill${active ? " is-active" : ""}`,
          text: opt.label,
          attrs: {
            type: "button",
            role: "radio",
            "aria-checked": active ? "true" : "false",
            "data-option-value": opt.value,
          },
        });
        btn.disabled = state.disabled || Boolean(opt.disabled);
        btn.addEventListener("click", () => {
          if (btn.disabled) return;
          commitValue(active && state.clearable !== false ? null : opt.value);
          focusPill(idx);
        });
        btn.addEventListener("keydown", (ev) => {
          if (ev.isComposing || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(ev.key)) return;
          ev.preventDefault();
          ev.stopPropagation();
          const next = nextChoiceIndex(opts, idx, ev.key === "ArrowRight" || ev.key === "ArrowDown" ? 1 : -1);
          if (next < 0 || next === idx) return;
          commitValue(opts[next]!.value);
          focusPill(next);
        });
        group.append(btn);
      });
      container.replaceChildren(hiddenSelect, group);
      return;
    }

    const searchable = kind === "combobox";
    const wrap = domEl(doc, "div", {
      className: state.mode === "compact" ? "asdk-combo is-compact" : "asdk-combo",
    });
    const trigger = domEl(doc, "button", {
      className: "asdk-trigger",
      attrs: {
        type: "button",
        role: "combobox",
        "aria-haspopup": "listbox",
        "aria-expanded": isOpen ? "true" : "false",
        "aria-label": state.label || "Select option",
      },
    });
    trigger.disabled = state.disabled;
    trigger.title = [displayLabel === "—" ? state.placeholder || "Select…" : displayLabel, curOpt?.meta].filter(Boolean).join(" · ");
    if (isSelected) trigger.setAttribute("aria-description", trigger.title);
    wrap.append(hiddenSelect, trigger);
    const needsDetail = curOpt?.meta && opts.some((o) => o !== curOpt && o.label === displayLabel);
    const labelSpan = domEl(doc, "span", {
      className: `asdk-trigger-label${isSelected ? "" : " is-placeholder"}`,
      text: isSelected ? (needsDetail ? trigger.title : displayLabel) : state.placeholder || "Select…",
    });
    const right = domEl(doc, "span", { className: "asdk-trigger-right" });
    if (isSelected && curVal !== "" && state.clearable !== false && !state.disabled) {
      const clearBtn = domEl(doc, "button", {
        className: "asdk-clear-btn",
        attrs: { type: "button", "aria-label": "Clear selection" },
      });
      clearBtn.append(svgIcon(doc, ICON_X, 12));
      clearBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        commitValue(null);
      });
      trigger.classList.add("has-value");
      wrap.append(clearBtn);
    }
    right.append(svgIcon(doc, ICON_CHEVRON, state.mode === "compact" ? 13 : 14, "asdk-chevron"));
    trigger.append(labelSpan, right);

    trigger.addEventListener("click", () => openPopover(opts, searchable));
    trigger.addEventListener("keydown", (ev) => {
      if (ev.isComposing) return;
      if (isOpen) {
        if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          closePopover(true);
        } else {
          listKeys?.(ev);
        }
      } else if (["ArrowDown", "ArrowUp", "Enter", " "].includes(ev.key)) {
        ev.preventDefault();
        ev.stopPropagation();
        openPopover(opts, searchable, ev.key);
      }
    });

    activeTrigger = trigger;
    container.replaceChildren(wrap);
  };

  render();
  return {
    update(next) {
      const wasOpen = isOpen;
      if (wasOpen) closePopover(false);
      state = next;
      render();
    },
    unmount() {
      disposed = true;
      closePopover(false);
      container.replaceChildren();
    },
  };
}
