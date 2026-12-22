import { choiceMenuPresentation, mountChoiceControl, SDK_CONTROLS_CSS } from "./controls.js";
import { adaptiveInputBasis } from "./inputSizing.js";
import { domEl, mountInShadowDom, type DomPageDefinition, type PluginPageContext } from "./registry.js";

type Content = Node | string | undefined | null;
type Payload = Record<string, unknown>;
type Choice = string | readonly [value: string, label: string, meta?: string];
type Submit = (fields: Record<string, string>, form: HTMLFormElement) => Promise<void> | void;

const CHEVRON_SVG =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%2352525b' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")";

const NUMERIC_HEADER_RE =
  /\b(budget|received|approved|paid|available|amount|balance|on hand|reserved|quantity|slope|offset|count|total|price|cost|version|rev)\b|[¥$€£%#]/i;

export function humanizePluginError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const accessMatch =
    /Operation '([^']+)' requires '([^']+)' on domain '([^']+)', but capability has '([^']+)'/i.exec(raw);
  if (accessMatch) {
    const [, opId, required, domain, granted] = accessMatch;
    if (granted === "read" || granted === "none") {
      return `Your current role has read-only access to ${domain?.replace(/^plugin:airalogy\./, "") ?? "this module"} and cannot perform this action. Ask a project manager or administrator for access.`;
    }
    if (required === "write_direct") {
      return `This action requires direct project manager or administrator authority in this module.`;
    }
    return `Your current permission level (${granted}) does not allow this action. Contact your lab administrator if you need elevated access.`;
  }
  return raw;
}

function appendInlineMarkdown(doc: Document, target: HTMLElement, text: string): void {
  const pattern = /(`[^`]+`|\*\*[\s\S]+?\*\*|\*[^*\n]+\*|airalogy:\/\/[^\s),;]+)/g;
  let lastIdx = 0;
  for (const m of text.matchAll(pattern)) {
    const idx = m.index ?? 0;
    if (idx > lastIdx) {
      target.append(doc.createTextNode(text.slice(lastIdx, idx)));
    }
    const token = m[0]!;
    if (token.startsWith("`") && token.endsWith("`")) {
      target.append(domEl(doc, "code", { className: "pp-md-code", text: token.slice(1, -1) }));
    } else if (token.startsWith("**") && token.endsWith("**")) {
      const strong = domEl(doc, "strong");
      appendInlineMarkdown(doc, strong, token.slice(2, -2));
      target.append(strong);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      const em = domEl(doc, "em");
      appendInlineMarkdown(doc, em, token.slice(1, -1));
      target.append(em);
    } else if (token.startsWith("airalogy://")) {
      target.append(domEl(doc, "span", { className: "pp-uri-chip", text: token }));
    }
    lastIdx = idx + token.length;
  }
  if (lastIdx < text.length) {
    target.append(doc.createTextNode(text.slice(lastIdx)));
  }
}

/** Zero-XSS DOM-constructed lightweight Markdown renderer for scientific notes & meeting minutes. */
export function renderSafeMarkdown(doc: Document, source: string): HTMLElement {
  const wrap = domEl(doc, "div", { className: "pp-md" });
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  let listEl: HTMLElement | null = null;
  let listTag: "ul" | "ol" | null = null;
  const flushList = () => {
    if (listEl) {
      wrap.append(listEl);
      listEl = null;
      listTag = null;
    }
  };
  const parseTableRow = (line: string): string[] => {
    const stripped = line.trim().replace(/^\|/, "").replace(/\|$/, "");
    return stripped.split("|").map((c) => c.trim());
  };
  const isTableSep = (line: string): boolean => {
    const trimmed = line.trim();
    return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed);
  };
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]!;
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      continue;
    }
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]!)) {
      flushList();
      const headers = parseTableRow(trimmed);
      i += 1; // skip separator
      const tblWrap = domEl(doc, "div", { className: "pp-md-table-wrap" });
      const tbl = domEl(doc, "table", { className: "pp-md-table" });
      const thead = domEl(doc, "thead");
      const htr = domEl(doc, "tr");
      for (const cell of headers) {
        const th = domEl(doc, "th");
        appendInlineMarkdown(doc, th, cell);
        htr.append(th);
      }
      thead.append(htr);
      const tbody = domEl(doc, "tbody");
      while (i + 1 < lines.length && lines[i + 1]!.trim().includes("|")) {
        const nextLine = lines[i + 1]!.trim();
        if (!nextLine || isTableSep(nextLine)) break;
        i += 1;
        const cells = parseTableRow(nextLine);
        const tr = domEl(doc, "tr");
        for (let c = 0; c < headers.length; c += 1) {
          const td = domEl(doc, "td");
          appendInlineMarkdown(doc, td, cells[c] ?? "");
          tr.append(td);
        }
        tbody.append(tr);
      }
      tbl.append(thead, tbody);
      tblWrap.append(tbl);
      wrap.append(tblWrap);
      continue;
    }
    const headMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headMatch) {
      flushList();
      const level = headMatch[1]!.length;
      const h = domEl(doc, level === 1 ? "h3" : "h4", { className: "pp-md-h" });
      appendInlineMarkdown(doc, h, headMatch[2]!);
      wrap.append(h);
      continue;
    }
    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      flushList();
      const bq = domEl(doc, "blockquote", { className: "pp-md-quote" });
      appendInlineMarkdown(doc, bq, quoteMatch[1]!);
      wrap.append(bq);
      continue;
    }
    const ulMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      if (listTag !== "ul") {
        flushList();
        listTag = "ul";
        listEl = domEl(doc, "ul", { className: "pp-md-list" });
      }
      const li = domEl(doc, "li");
      appendInlineMarkdown(doc, li, ulMatch[1]!);
      listEl!.append(li);
      continue;
    }
    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      if (listTag !== "ol") {
        flushList();
        listTag = "ol";
        listEl = domEl(doc, "ol", { className: "pp-md-list" });
      }
      const li = domEl(doc, "li");
      appendInlineMarkdown(doc, li, olMatch[1]!);
      listEl!.append(li);
      continue;
    }
    flushList();
    const p = domEl(doc, "p", { className: "pp-md-p" });
    appendInlineMarkdown(doc, p, rawLine);
    wrap.append(p);
  }
  flushList();
  return wrap;
}

/** Zero-dependency RFC-4180 CSV/TSV parser for batch scientific lot & ledger imports. */
export function parseDelimitedTable(rawText: string): { headers: string[]; rows: Record<string, string>[] } {
  const text = rawText.replace(/^\ufeff/, "").trim();
  if (!text) return { headers: [], rows: [] };
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
  const matrix: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field.trim());
      field = "";
      if (row.some((cell) => cell.length > 0)) matrix.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) matrix.push(row);
  }
  if (matrix.length === 0) return { headers: [], rows: [] };
  const headers = matrix[0]!.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));
  const rows = matrix.slice(1).map((cols) => {
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) rec[h] = cols[idx] ?? "";
    });
    return rec;
  });
  return { headers, rows };
}

export const PROJECT_PAGE_CSS = [
  SDK_CONTROLS_CSS,
  ':host{display:block;color:var(--text-primary,#18181b);font:14px/1.5 var(--font-sans,"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif)}',
  "*,*::before,*::after{box-sizing:border-box}[hidden]{display:none!important}",
  'h1,h2,h3,p{margin:0}h1{font:600 24px/1.22 var(--font-editorial,"Newsreader","Source Serif 4",Georgia,"Songti SC",serif);letter-spacing:-.02em;color:var(--text-primary,#18181b)}',
  "h3{font-size:15px;font-weight:650;letter-spacing:-.015em;color:var(--text-primary,#18181b)}p,small{color:var(--text-secondary,#52525b)}small{font-size:12px}",
  "header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px 16px;flex-wrap:wrap;margin-bottom:18px}header p{margin-top:4px;font-size:13.5px}",
  "nav{display:inline-flex;align-items:center;gap:3px;flex-wrap:wrap;padding:3px;margin-bottom:18px;border-radius:9px;background:var(--paper-anodized,#f4f3ef);border:1px solid var(--border-subtle,rgba(24,24,27,.09))}nav:empty{display:none}",
  "nav button{border:0;background:transparent;color:var(--text-secondary,#52525b);border-radius:7px;padding:0 13px;height:30px;font-size:13px;font-weight:560;box-shadow:none}",
  "nav button:hover{color:var(--text-primary,#18181b);background:rgba(24,24,27,.04);border-color:transparent}",
  "nav button.primary{background:var(--bg-surface,#fff);color:var(--text-primary,#18181b);border:0;box-shadow:0 1px 2px rgba(24,24,27,.09),0 0 0 1px rgba(24,24,27,.05)}",
  ".page-body{display:flex;flex-direction:column;gap:16px;min-width:0}",
  /* Single-elevation paper surfaces; nested sections flatten to hairline left-rail ledger rows (anti-card-itis) */
  "section,details{background:var(--bg-surface,#fff);border-radius:var(--radius-md,12px);padding:18px 20px;border:1px solid var(--border-subtle,rgba(24,24,27,.09));box-shadow:var(--shadow-sm,0 1px 2px rgba(24,24,27,.04));min-width:0}",
  "section>h3+*,section>p+*{margin-top:10px}",
  "section section,details section,section details,details details{margin-top:12px;border:0;border-top:1px solid var(--border-subtle,rgba(24,24,27,.09));border-left:2px solid rgba(24,24,27,.12);border-radius:0;background:transparent;padding:12px 0 4px 14px;box-shadow:none}",
  "section details,details details{border-left:0;padding:10px 0 0}",
  "details>summary{list-style:none;cursor:pointer;font-size:13.5px;font-weight:620;color:var(--text-primary,#18181b);display:flex;align-items:center;justify-content:space-between;gap:8px;user-select:none}",
  "details>summary::-webkit-details-marker{display:none}",
  `details>summary::after{content:"";width:16px;height:16px;flex-shrink:0;background:${CHEVRON_SVG} no-repeat center;transition:transform .18s ease}`,
  "details[open]>summary{padding-bottom:12px;margin-bottom:12px;border-bottom:1px solid var(--border-subtle,rgba(24,24,27,.09))}details[open]>summary::after{transform:rotate(180deg)}",
  /* Zero-specificity :where() prevents Shadow DOM form/button defaults from ever colliding with .asdk-* dropdowns */
  ":where(button,input,select,textarea):not([class^='asdk-']):not([class*=' asdk-']){font:inherit;font-size:13px;border:1px solid var(--border-default,rgba(24,24,27,.15));color:var(--text-primary,#18181b);background:var(--bg-surface,#fff);border-radius:var(--radius-control,8px);padding:7px 10px;max-width:100%;transition:border-color .16s,box-shadow .16s,background-color .16s}",
  ":where(input:not([type=checkbox]):not([type=file]),select):not([class^='asdk-']):not([class*=' asdk-']){height:36px;line-height:20px}",
  ":where(select):not([class^='asdk-']):not([class*=' asdk-']){cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
  ":where(input,textarea):not([class^='asdk-']):not([class*=' asdk-'])::placeholder{color:#a1a1aa}",
  ":where(input[type=file]){padding:5px 8px;font-size:12.5px;background:var(--paper-warm,#fcfbf9);border-style:dashed;cursor:pointer}",
  ":where(input[type=file])::file-selector-button{font:600 12px inherit;color:var(--text-primary,#18181b);background:#fff;border:1px solid rgba(24,24,27,.18);border-radius:5px;padding:3px 9px;margin-right:9px;cursor:pointer}",
  ":where(button):not([class^='asdk-']):not([class*=' asdk-']){display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 13px;font-weight:600;cursor:pointer;white-space:nowrap}",
  ":where(button):not([class^='asdk-']):not([class*=' asdk-']):hover:not(:disabled){background:var(--bg-subtle,#f7f6f4);border-color:var(--border-strong,rgba(24,24,27,.24))}",
  ":where(button.primary):not([class^='asdk-']){background:var(--accent,#18181b);color:#fff;border-color:var(--accent,#18181b)}:where(button.primary):not([class^='asdk-']):hover:not(:disabled){background:var(--accent-hover,#27272a)}",
  ":where(button):not([class^='asdk-']):not([class*=' asdk-']):disabled{opacity:.5;cursor:not-allowed}:where(input,select,textarea,button):not([class^='asdk-']):not([class*=' asdk-']):focus-visible,:where(input,select,textarea):not([class^='asdk-']):not([class*=' asdk-']):focus{outline:none;border-color:var(--text-primary,#18181b);box-shadow:0 0 0 3px rgba(24,24,27,.08)}",
  /* Structured form grid & aligned action bar (eliminates orphan wrapping submit buttons) */
  ".row{display:flex;align-items:flex-end;gap:10px 12px;flex-wrap:wrap}.row+.row{margin-top:10px}",
  ".pp-form{display:flex;flex-direction:column;gap:12px;margin:4px 0 2px}",
  ".pp-form-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:12px 14px;align-items:end}",
  ".pp-form-fields>section,.pp-form-fields>div:not(.pp-field),.pp-form-fields>details{grid-column:1 / -1;width:100%;margin:0}",
  ".pp-form-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding-top:4px;border-top:1px solid var(--border-subtle,rgba(24,24,27,.07))}",
  ".pp-form.is-compact{flex-direction:row;align-items:flex-end;flex-wrap:wrap;gap:10px 12px}",
  ".pp-form.is-compact .pp-form-fields{flex:1 1 260px;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(170px,100%),1fr));gap:10px 12px}",
  ".pp-form.is-compact .pp-form-actions{border-top:0;padding-top:0;justify-content:flex-start}",
  "label,.pp-field{display:flex;flex-direction:column;gap:5px;font-size:12px;font-weight:600;color:#3f3f46;min-width:0;max-width:100%}",
  ".row>label,.row>.pp-field{flex:1 1 160px;min-width:130px}",
  ".pp-select-host{width:100%;font-weight:400}.pp-field .asdk-combo{max-width:none}",
  "label>input:not([type=checkbox]),label>select,label>textarea{width:100%;font-weight:400}",
  "label.check-label{flex:0 0 auto;min-width:0;flex-direction:row;align-items:center;gap:7px;height:36px;padding:0 11px;border-radius:var(--radius-control,8px);border:1px solid var(--border-default,rgba(24,24,27,.15));background:var(--paper-warm,#fcfbf9);font-size:13px;font-weight:500;color:var(--text-primary,#18181b);cursor:pointer;align-self:end}",
  "label.check-label input[type=checkbox]{width:15px;height:15px;margin:0;accent-color:var(--accent,#18181b);cursor:pointer}",
  /* Anti-Dashboard Flat Hairline Telemetry Strip (replaces heavy boxed KPI tile walls) */
  ".tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(115px,100%),1fr));background:var(--paper-warm,#fcfbf9);border:1px solid var(--border-subtle,rgba(24,24,27,.09));border-radius:10px;overflow:hidden}",
  ".tiles section{margin:0;border:0;border-right:1px solid var(--border-subtle,rgba(24,24,27,.09));border-radius:0;background:transparent;padding:11px 16px;box-shadow:none}",
  ".tiles section:last-child{border-right:0}",
  ".tiles section p{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--text-muted,#71717a)}",
  "strong.tile-val{display:block;margin-top:3px;font-size:19px;font-weight:680;letter-spacing:-.025em;line-height:1.15;color:var(--text-primary,#18181b);font-variant-numeric:tabular-nums}",
  /* Clean Scientific Ledger Table with Tabular Numeric Right-Alignment */
  ".scroll{overflow-x:auto;border:1px solid var(--border-subtle,rgba(24,24,27,.09));border-radius:10px;background:var(--bg-surface,#fff)}",
  "section>.scroll:only-child{border:0;border-radius:0;margin:-18px -20px}",
  "section>label+div,section>label+.scroll,section>div+.scroll,section>button+form,section>form+form{margin-top:12px}",
  "table{border-collapse:collapse;text-align:left;width:100%;font-size:13px;font-variant-numeric:tabular-nums}",
  "th{padding:10px 14px;background:var(--bg-subtle,#f7f6f4);color:var(--text-secondary,#52525b);font-size:11.5px;font-weight:600;letter-spacing:.02em;border-bottom:1px solid var(--border-subtle,rgba(24,24,27,.09));white-space:nowrap}",
  "td{padding:10px 14px;border-bottom:1px solid rgba(24,24,27,.055);vertical-align:middle;overflow-wrap:anywhere;min-width:72px}tbody tr:last-child td{border-bottom:0}tbody tr:hover{background:var(--paper-warm,#fcfbf9)}td:first-child{font-weight:560}",
  "th.is-num,td.is-num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}",
  "th.is-action,td.is-action{text-align:right;width:1%;white-space:nowrap}",
  "td details{padding:6px 10px;border:1px solid var(--border-subtle,rgba(24,24,27,.09));border-radius:8px;background:var(--paper-warm,#fcfbf9);text-align:left}",
  "td details[open]{min-width:260px;padding:12px 14px;background:#fff}",
  ".empty-note{padding:24px 16px;text-align:center;color:var(--text-muted,#71717a);font-size:13px}",
  "mark{display:inline-flex;align-items:center;gap:4px;background:var(--success-soft,#ecfdf5);color:var(--success,#047857);border:1px solid rgba(4,120,87,.18);padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap}",
  "mark.warn{background:var(--warn-soft,#fffbeb);color:var(--warn,#b45309);border-color:rgba(180,83,9,.22)}mark.danger{background:var(--danger-soft,#fef2f2);color:var(--danger,#b91c1c);border-color:rgba(185,28,28,.22)}mark.neutral{background:#f4f4f5;color:#3f3f46;border-color:rgba(24,24,27,.1)}",
  "aside[role=alert]{padding:10px 14px;border-radius:9px;background:var(--danger-soft,#fef2f2);border:1px solid #fecaca;color:#991b1b;font-size:13px;margin-bottom:12px;white-space:pre-wrap;overflow-wrap:anywhere}aside[role=alert]:empty{display:none}",
  ".muted{color:var(--text-muted,#71717a)}a{color:var(--accent-teal,#0f766e);text-decoration:none;font-weight:550}a:hover{text-decoration:underline}",
  ".pp-span-full{grid-column:1 / -1}",
  "textarea{min-height:84px;resize:vertical;line-height:1.55}",
  ".pp-notice{padding:10px 14px;border-radius:9px;background:var(--paper-warm,#fcfbf9);border:1px solid var(--border-subtle,rgba(24,24,27,.1));color:var(--text-secondary,#52525b);font-size:13px}",
  ".pp-notice.is-warn{background:var(--warn-soft,#fffbeb);border-color:rgba(180,83,9,.22);color:var(--warn,#b45309)}",
  ".pp-chip-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}",
  ".pp-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:560;background:var(--paper-anodized,#f4f3ef);color:var(--text-secondary,#52525b);border:1px solid var(--border-subtle,rgba(24,24,27,.09))}",
  ".pp-chip.is-pin{background:var(--warn-soft,#fffbeb);color:var(--warn,#b45309);border-color:rgba(180,83,9,.22)}",
  ".pp-chip.is-teal{background:rgba(15,118,110,.08);color:var(--accent-teal,#0f766e);border-color:rgba(15,118,110,.2)}",
  ".pp-chip-btn{border:1px solid var(--border-subtle,rgba(24,24,27,.1))!important;background:var(--paper-anodized,#f4f3ef)!important;color:var(--text-secondary,#52525b)!important;border-radius:999px!important;height:24px!important;padding:0 9px!important;font-size:11.5px!important;font-weight:560!important}",
  ".pp-chip-btn:hover{border-color:var(--border-strong,rgba(24,24,27,.24))!important;color:var(--text-primary,#18181b)!important}",
  ".pp-chip-btn.is-active{background:var(--accent,#18181b)!important;color:#fff!important;border-color:var(--accent,#18181b)!important}",
  ".pp-uri-chip{display:inline-flex;align-items:center;padding:2px 8px;border-radius:6px;font:500 11.5px/1.4 var(--font-mono,ui-monospace,monospace);background:var(--bg-subtle,#f7f6f4);border:1px solid var(--border-subtle,rgba(24,24,27,.1));color:var(--accent-teal,#0f766e);max-width:100%;overflow-wrap:anywhere;word-break:break-word}",
  ".pp-md{display:flex;flex-direction:column;gap:8px;color:var(--text-primary,#18181b);font-size:13.5px;line-height:1.6}",
  ".pp-md-p{margin:0;color:var(--text-primary,#18181b);white-space:pre-wrap}",
  ".pp-md-h{margin:6px 0 0;font-size:14px;font-weight:650;color:var(--text-primary,#18181b)}",
  ".pp-md-list{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:4px}",
  ".pp-md-quote{margin:2px 0;padding:6px 12px;border-left:2px solid var(--accent-teal,#0f766e);background:var(--paper-warm,#fcfbf9);color:var(--text-secondary,#52525b)}",
  ".pp-md-code{font:500 12px/1.4 var(--font-mono,ui-monospace,monospace);background:var(--paper-anodized,#f4f3ef);padding:1px 5px;border-radius:4px}",
  ".pp-md-table-wrap{overflow-x:auto;border:1px solid var(--border-subtle,rgba(24,24,27,.09));border-radius:8px;background:#fff;margin:4px 0}",
  ".pp-md-table{width:100%;border-collapse:collapse;font-size:12.5px}",
  ".pp-md-table th{background:var(--bg-subtle,#f7f6f4);padding:8px 11px;font-size:11.5px;text-align:left;border-bottom:1px solid var(--border-subtle,rgba(24,24,27,.09))}",
  ".pp-md-table td{padding:8px 11px;border-bottom:1px solid rgba(24,24,27,.055);vertical-align:top;min-width:60px;overflow-wrap:break-word}",
  ".pp-md-table td:first-child{white-space:nowrap;font-variant-numeric:tabular-nums}",
  ".pp-md-table tbody tr:last-child td{border-bottom:0}",
  ".pp-proof{margin-top:12px;border:1px solid var(--border-subtle,rgba(24,24,27,.08))!important;border-radius:9px!important;padding:9px 12px!important;background:var(--paper-warm,#fcfbf9)!important}",
  ".pp-proof>summary{font-size:12px;font-weight:600;color:var(--text-secondary,#52525b)}",
  ".pp-drawer-backdrop{position:fixed;inset:0;z-index:80;background:rgba(24,24,27,.36);backdrop-filter:blur(2px);display:flex;justify-content:flex-end}",
  ".pp-drawer{width:min(440px,94vw);height:100%;background:var(--bg-surface,#fff);border-left:1px solid var(--border-subtle,rgba(24,24,27,.12));box-shadow:-12px 0 36px rgba(24,24,27,.14);display:flex;flex-direction:column;overflow:hidden}",
  ".pp-drawer-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid var(--border-subtle,rgba(24,24,27,.09));background:var(--paper-warm,#fcfbf9)}",
  ".pp-drawer-body{flex:1;overflow-y:auto;padding:18px 20px;display:flex;flex-direction:column;gap:14px}",
  ".pp-btn-sm{height:28px!important;padding:0 10px!important;font-size:12px!important}",
  ".pp-btn-danger{color:var(--danger,#b91c1c)!important;border-color:rgba(185,28,28,.24)!important}",
  ".pp-btn-danger:hover:not(:disabled){background:var(--danger-soft,#fef2f2)!important}",
  ".pp-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}",
  ".pp-card-meta{font:500 11.5px/1.4 var(--font-mono,ui-monospace,monospace);color:var(--text-muted,#71717a);margin-top:3px}",
  ".pp-actions-inline{display:flex;align-items:center;gap:6px;flex-wrap:wrap}",
].join("");

const css = PROJECT_PAGE_CSS;

function statusTone(text: string): string {
  const low = text.trim().toLowerCase();
  if (/(reject|fail|cancel|expir|error)/.test(low)) return "danger";
  if (/(pending|submit|review|ready|running|low|hold|wait)/.test(low)) return "warn";
  if (/(skip|archiv|manual|analysis|protocol|draft|none)/.test(low)) return "neutral";
  return "";
}

function isNumericColumn(label: string, rows: Content[][], colIdx: number): boolean {
  if (NUMERIC_HEADER_RE.test(label)) return true;
  if (!rows.length) return false;
  let checked = 0;
  let numeric = 0;
  for (const r of rows.slice(0, 8)) {
    const cell = r[colIdx];
    if (typeof cell !== "string") continue;
    const t = cell.trim();
    if (!t || t === "—") continue;
    checked++;
    if (/^[¥$+-]?\d[\d,.]*(\s*%)?$/.test(t)) numeric++;
  }
  return checked > 0 && numeric === checked;
}

export function controls(doc: Document, report: (err: unknown) => void, follow = false) {
  // Only project pages opt in. Names come from the form definition, never
  // from a value, the selected option or text entered by a researcher.
  function address(el: HTMLElement, name: string, title: string) {
    if (!follow || !/^[a-z][a-z0-9_.-]{0,63}$/i.test(name) ||
        /password|secret|api[-_]?key|token|credential/i.test(name)) return;
    el.dataset.followRef = "field:" + name;
    el.dataset.followLabel = title;
  }
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, ...parts: Content[]) => {
    const el = domEl(doc, tag, {}, parts);
    if (tag === "mark") {
      const tone = statusTone(el.textContent ?? "");
      if (tone) el.className = tone;
    }
    return el;
  };
  const section = (...parts: Content[]) => node("section", ...parts);
  function row(...parts: Content[]) {
    const div = node("div", ...parts);
    div.className = "row";
    return div;
  }
  function button(text: string, run: () => unknown, primary = false) {
    const btn = node("button", text);
    btn.type = "button";
    if (primary) btn.className = "primary";
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await run();
      } catch (err) {
        report(err);
      } finally {
        btn.disabled = false;
      }
    };
    return btn;
  }
  function form(text: string, submit: Submit, ...fields: Content[]) {
    const activeFields = fields.filter((f) => f !== null && f !== undefined && f !== "");
    const btn = node("button", text);
    btn.type = "submit";
    btn.className = "primary";

    const fieldsWrap = node("div", ...activeFields);
    fieldsWrap.className = "pp-form-fields";
    const actionsWrap = node("div", btn);
    actionsWrap.className = "pp-form-actions";

    const hasBlockChild = activeFields.some(
      (f) =>
        f instanceof HTMLElement &&
        (f.tagName === "SECTION" ||
          f.tagName === "DETAILS" ||
          (f.tagName === "DIV" && !f.classList.contains("pp-field"))),
    );
    const isCompact = !hasBlockChild && activeFields.length > 0 && activeFields.length <= 2;

    const formEl = node("form", fieldsWrap, actionsWrap);
    formEl.className = isCompact ? "pp-form is-compact" : "pp-form";
    formEl.onsubmit = async (event) => {
      event.preventDefault();
      if (btn.disabled) return;
      btn.disabled = true;
      const values: Record<string, string> = {};
      for (const [key, value] of new FormData(formEl)) {
        if (typeof value === "string" && value.trim()) values[key] = value.trim();
      }
      try {
        await submit(values, formEl);
      } catch (err) {
        report(err);
      } finally {
        btn.disabled = false;
      }
    };
    return formEl;
  }
  function input(
    name: string,
    title: string,
    type = "text",
    required = true,
    value = "",
    placeholder = "",
  ) {
    const field = node("input");
    field.name = name;
    field.type = type;
    field.required = required;
    if (type === "number") {
      field.step = "any";
      field.min = "0";
    }
    if (value) field.value = value;
    if (placeholder) field.placeholder = placeholder;
    if (type === "checkbox") {
      const lbl = node("label", field, domEl(doc, "span", { text: title.trim() }));
      lbl.className = "check-label";
      address(lbl, name, title);
      return lbl;
    }
    const labelText = required && title && !title.endsWith("*") ? `${title}` : title;
    const lbl = node("label", labelText, field);
    if (!["file", "password", "hidden"].includes(field.type)) address(lbl, name, title);
    if (placeholder) {
      const basis = adaptiveInputBasis(value, placeholder, {
        minCh: 16,
        maxCh: 36,
        isNumber: type === "number",
        paddingPx: 24,
      });
      lbl.style.flex = `1 1 ${basis}`;
      lbl.style.minWidth = basis;
    }
    return lbl;
  }
  function select(name: string, title: string, items: readonly Choice[], value?: string) {
    const options = items.map((item) =>
      typeof item === "string" ? { value: item, label: item } : { value: item[0], label: item[1], meta: item[2] },
    );
    const initialVal = value !== undefined ? value : (options[0]?.value ?? "");
    const host = node("div");
    host.className = "pp-select-host";
    mountChoiceControl(host, {
      name,
      options,
      value: initialVal,
      mode: "editor",
      readonly: false,
      disabled: false,
      label: title,
      placeholder: "Select…",
      searchPlaceholder: "Filter…",
      presentation: choiceMenuPresentation(options.length),
      clearable: false,
    });
    const wrap = node("div", node("span", title), host);
    wrap.className = "pp-field";
    address(wrap, name, title);
    return wrap;
  }
  function table(labels: string[], rows: Content[][], empty = "No entries yet.") {
    const colClasses = labels.map((lbl, idx) => {
      if (!lbl.trim()) return "is-action";
      if (isNumericColumn(lbl, rows, idx)) return "is-num";
      return "";
    });
    if (!rows.length) {
      const scroll = node(
        "div",
        node(
          "table",
          node(
            "thead",
            node(
              "tr",
              ...labels.map((t, idx) => {
                const th = node("th", t);
                if (colClasses[idx]) th.className = colClasses[idx]!;
                return th;
              }),
            ),
          ),
        ),
      );
      scroll.className = "scroll";
      const emptyEl = node("p", empty);
      emptyEl.className = "empty-note";
      scroll.append(emptyEl);
      return scroll;
    }
    const scroll = node(
      "div",
      node(
        "table",
        node(
          "thead",
          node(
            "tr",
            ...labels.map((t, idx) => {
              const th = node("th", t);
              if (colClasses[idx]) th.className = colClasses[idx]!;
              return th;
            }),
          ),
        ),
        node(
          "tbody",
          ...rows.map((parts) =>
            node(
              "tr",
              ...parts.map((v, idx) => {
                const td = node("td", v);
                if (colClasses[idx]) td.className = colClasses[idx]!;
                return td;
              }),
            ),
          ),
        ),
      ),
    );
    scroll.className = "scroll";
    return scroll;
  }
  function tiles(items: Record<string, string | number>) {
    const box = node(
      "div",
      ...Object.entries(items).map(([title, v]) => {
        const valEl = node("strong", String(v));
        valEl.className = "tile-val";
        return section(node("p", title), valEl);
      }),
    );
    box.className = "tiles";
    return box;
  }
  function textarea(
    name: string,
    title: string,
    required = false,
    value = "",
    placeholder = "",
    rows = 4,
  ) {
    const field = node("textarea");
    field.name = name;
    field.required = required;
    field.rows = rows;
    if (value) field.value = value;
    if (placeholder) field.placeholder = placeholder;
    const lbl = node("label", title, field);
    lbl.className = "pp-span-full";
    address(lbl, name, title);
    return lbl;
  }
  function markdown(source: string) {
    return renderSafeMarkdown(doc, source);
  }
  function notice(text: string, tone: "info" | "warn" = "info") {
    const el = node("div", text);
    el.className = tone === "warn" ? "pp-notice is-warn" : "pp-notice";
    return el;
  }
  function details(title: string, ...parts: Content[]) {
    const cleanTitle = title.replace(/^[＋+]\s*/, "+ ");
    return node("details", node("summary", cleanTitle), ...parts);
  }
  return { node, section, button, form, input, textarea, select, table, tiles, row, details, markdown, notice };
}

type PageTools = ReturnType<typeof controls> & {
  ctx: PluginPageContext;
  doc: Document;
  send: (action: string, args: Payload, nextTab?: string) => Promise<void>;
  tab: string;
  show: (tab: string) => void;
  body: HTMLElement;
};

export function projectPage<T>(
  slug: string,
  title: string,
  subtitle: string,
  tabs: string[],
  render: (data: T, tools: PageTools) => void,
  organization = false,
  historicalView?: {
    initialTab?: string;
    subtitle: (context: PluginPageContext) => string;
  },
): DomPageDefinition {
  return {
    contract: "dom-mount-v1",
    routePath: "/projects/:projectId/" + slug,
    mount(container, initial) {
      const doc = container.ownerDocument;
      const { mountPoint: root } = mountInShadowDom(container, css, () => {});
      let ctx = initial,
        seq = 0,
        disposed = false,
        busy = false;
      const firstTab = () => ctx.asOf && historicalView?.initialTab && tabs.includes(historicalView.initialTab)
        ? historicalView.initialTab : tabs[0]!;
      let tab = firstTab();
      function report(err: unknown) {
        if (disposed) return;
        const message = humanizePluginError(err);
        error.textContent = message;
        ctx.notify("error", message);
      }
      const ui = controls(doc, report, !organization);
      const { node, button } = ui;
      const error = node("aside");
      error.setAttribute("role", "alert");
      const scope = () => (organization ? {} : { project_id: ctx.projectId });
      async function load() {
        const current = ++seq;
        const t = (key: string) => ctx.language?.t(key) ?? key;
        const body = node("div", t("Loading…"));
        body.className = "page-body";
        const header = node(
          "header",
          node("div", node("h1", t(title)), node("p", ctx.asOf && historicalView ? historicalView.subtitle(ctx) : t(subtitle))),
        );
        const nav = node("nav");
        nav.setAttribute("role", "tablist");
        error.textContent = "";
        root.replaceChildren(header, nav, error, body);
        try {
          const res = await ctx.invokeCommand<T>(slug + ".list", scope());
          if (disposed || current !== seq || !res.result) return;
          const data = res.result;
          const send = async (action: string, args: Payload, nextTab?: string) => {
            if (current !== seq || disposed || busy || ctx.asOf) return;
            busy = true;
            try {
              const result = await ctx.invokeCommand(slug + "." + action, {
                ...args,
                ...scope(),
                request_key: crypto.randomUUID(),
              });
              if (current !== seq || disposed) return;
              if (result.status === "executed") ctx.notify("success", "Saved.");
              else ctx.notify("info", "Submitted for approval. Changes will appear after approval.");
              if (nextTab && result.status === "executed") tab = nextTab;
              ctx.emitChanged();
              await load();
            } finally {
              busy = false;
            }
          };
          const show = (next: string) => {
            if (current !== seq || disposed) return;
            tab = next;
            nav.replaceChildren(...tabs.map(t => {
              const el = button(ctx.language?.t(t) ?? t, () => show(t), t === tab);
              if (!organization) {
                el.dataset.followRef = "tab:" + t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
                el.dataset.followLabel = t;
              }
              return el;
            }));
            error.textContent = "";
            body.replaceChildren();
            render(data, { ...ui, ctx, doc, tab, show, body, send });
          };
          show(tab);
        } catch (err) {
          if (current === seq && !disposed) {
            body.replaceChildren();
            report(err);
          }
        }
      }
      void load();
      return {
        update(next) {
          const changed = next.projectId !== ctx.projectId || next.orgId !== ctx.orgId;
          const languageChanged = next.language !== ctx.language;
          ctx = next;
          if (changed || languageChanged) {
            if (changed) tab = firstTab();
            void load();
          }
        },
        unmount() {
          disposed = true;
          ++seq;
          root.replaceChildren();
        },
      };
    },
  };
}
