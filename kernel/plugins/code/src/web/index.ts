import {
  mountInShadowDom,
  type DomWidgetDefinition,
  type ExtendedWidgetContext,
} from "@airalogy/plugin-sdk-web";

export interface SourceCodeValue {
  type_uri: "airalogy.code/source-code";
  language: string;
  source: string;
  filename?: string;
}

const CODE_WIDGET_CSS = `
  .code-box {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    border: 1px solid rgba(24, 24, 27, 0.22);
    border-radius: 9px;
    overflow: hidden;
    background: #141311;
    color: #f4f4f5;
  }
  .code-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 12px;
    font-size: 11.5px;
    background: #1f1e1b;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    color: #a1a1aa;
  }
  .code-bar-left,
  .code-bar-actions {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .code-action-btn {
    appearance: none;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.06);
    color: #e4e4e7;
    font: inherit;
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 5px;
    cursor: pointer;
    white-space: nowrap;
  }
  .code-action-btn:hover {
    background: rgba(255, 255, 255, 0.13);
    color: #ffffff;
  }
  .lang-pill {
    text-transform: uppercase;
    letter-spacing: 0.06em;
    font-weight: 700;
    font-size: 10.5px;
    padding: 1px 7px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.1);
    color: #fafafa;
  }
  .code-editor {
    width: 100%;
    min-height: 132px;
    max-height: 360px;
    border: 0;
    padding: 11px 12px;
    background: transparent;
    color: #f4f4f5;
    font: 12.5px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
    resize: vertical;
    box-sizing: border-box;
  }
  .code-editor:focus {
    outline: none;
    background: #181715;
  }
  .code-pre {
    margin: 0;
    padding: 11px 12px;
    max-height: 260px;
    overflow: auto;
    font-size: 12.5px;
    line-height: 1.58;
  }
  .code-pre.is-expanded {
    max-height: none;
  }
  .code-compact {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 9px;
    border-radius: 999px;
    background: #f4f3ef;
    border: 1px solid rgba(24, 24, 27, 0.12);
    color: #18181b;
    font-size: 12px;
    font-family: ui-monospace, monospace;
  }
  .diff-add { color: #4ade80; }
  .diff-del { color: #f87171; }
`;

function computeSimpleLineDiff(prevSource: string, nextSource: string): string[] {
  const prevLines = prevSource ? prevSource.split("\n") : [];
  const nextLines = nextSource ? nextSource.split("\n") : [];
  const maxLen = Math.max(prevLines.length, nextLines.length);
  const out: string[] = [];
  for (let i = 0; i < maxLen; i += 1) {
    const a = prevLines[i];
    const b = nextLines[i];
    if (a === b && a !== undefined) {
      out.push(`  ${a}`);
    } else {
      if (a !== undefined) out.push(`- ${a}`);
      if (b !== undefined) out.push(`+ ${b}`);
    }
  }
  return out;
}

export const sourceCodeWidget: DomWidgetDefinition<SourceCodeValue> = {
  typeUri: "airalogy.code/source-code",
  modes: ["editor", "compact", "readonly", "diff"],
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root, shadowRoot } = mountInShadowDom(container, CODE_WIDGET_CSS, () => {});
    let ctx = initialCtx;
    let activeTextarea: HTMLTextAreaElement | null = null;
    let activeMetaSpan: HTMLElement | null = null;
    let currentShape = "";
    let expandedReadonly = false;

    const resolveVal = (c: ExtendedWidgetContext<SourceCodeValue>): SourceCodeValue =>
      c.value ?? {
        type_uri: "airalogy.code/source-code",
        language: String(c.params?.language ?? "python"),
        source: "",
      };

    const render = (nextCtx: ExtendedWidgetContext<SourceCodeValue>) => {
      ctx = nextCtx;
      const val = resolveVal(ctx);
      const lineCount = val.source ? val.source.split("\n").length : 0;
      const shape = `${ctx.mode}:${Boolean(ctx.readonly)}:${expandedReadonly}`;

      // Preserve caret & focus when user is actively editing in the textarea
      if (ctx.mode === "editor" && !ctx.readonly && currentShape.startsWith("editor:false") && activeTextarea && activeMetaSpan) {
        activeTextarea.disabled = ctx.disabled;
        activeMetaSpan.textContent = `${val.filename ? `${val.filename} · ` : ""}${lineCount} line${lineCount === 1 ? "" : "s"}`;
        if (shadowRoot.activeElement !== activeTextarea && activeTextarea.value !== val.source) {
          activeTextarea.value = val.source;
        }
        return;
      }

      currentShape = shape;
      activeTextarea = null;
      activeMetaSpan = null;
      root.replaceChildren();

      if (ctx.mode === "compact") {
        const pill = doc.createElement("span");
        pill.className = "code-compact";
        pill.textContent = `${val.language} · ${lineCount} line${lineCount === 1 ? "" : "s"}`;
        root.appendChild(pill);
        return;
      }

      const box = doc.createElement("div");
      box.className = "code-box";
      const bar = doc.createElement("div");
      bar.className = "code-bar";
      const barLeft = doc.createElement("div");
      barLeft.className = "code-bar-left";
      const langPill = doc.createElement("span");
      langPill.className = "lang-pill";
      langPill.textContent = val.language;
      const meta = doc.createElement("span");
      meta.textContent = `${val.filename ? `${val.filename} · ` : ""}${lineCount} line${lineCount === 1 ? "" : "s"}`;
      barLeft.append(langPill, meta);

      const barActions = doc.createElement("div");
      barActions.className = "code-bar-actions";
      if ((ctx.mode === "readonly" || ctx.readonly || ctx.mode === "diff") && lineCount > 14) {
        const expBtn = doc.createElement("button");
        expBtn.type = "button";
        expBtn.className = "code-action-btn";
        expBtn.textContent = expandedReadonly ? "Collapse" : `Expand (${lineCount} lines)`;
        expBtn.addEventListener("click", () => {
          expandedReadonly = !expandedReadonly;
          render(ctx);
        });
        barActions.appendChild(expBtn);
      }
      if (val.source) {
        const copyBtn = doc.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "code-action-btn";
        copyBtn.textContent = "Copy";
        copyBtn.addEventListener("click", () => {
          const curSrc = resolveVal(ctx).source;
          if (!curSrc || typeof navigator === "undefined" || !navigator.clipboard) return;
          void navigator.clipboard.writeText(curSrc).then(() => {
            copyBtn.textContent = "Copied";
            setTimeout(() => {
              copyBtn.textContent = "Copy";
            }, 1400);
          });
        });
        barActions.appendChild(copyBtn);
      }

      bar.append(barLeft, barActions);
      box.appendChild(bar);

      if (ctx.mode === "diff") {
        const pre = doc.createElement("pre");
        pre.className = expandedReadonly ? "code-pre is-expanded" : "code-pre";
        const prevSrc = ctx.previousValue?.source ?? "";
        for (const diffLine of computeSimpleLineDiff(prevSrc, val.source)) {
          const lineEl = doc.createElement("div");
          if (diffLine.startsWith("+ ")) lineEl.className = "diff-add";
          else if (diffLine.startsWith("- ")) lineEl.className = "diff-del";
          lineEl.textContent = diffLine;
          pre.appendChild(lineEl);
        }
        box.appendChild(pre);
      } else if (ctx.mode === "readonly" || ctx.readonly) {
        const pre = doc.createElement("pre");
        pre.className = expandedReadonly ? "code-pre is-expanded" : "code-pre";
        const code = doc.createElement("code");
        code.textContent = val.source || "# No script attached";
        pre.appendChild(code);
        box.appendChild(pre);
      } else {
        const textarea = doc.createElement("textarea");
        textarea.className = "code-editor";
        textarea.spellcheck = false;
        textarea.placeholder = `# Enter ${val.language} script…`;
        textarea.value = val.source;
        textarea.disabled = ctx.disabled;
        textarea.addEventListener("input", () => {
          const cur = resolveVal(ctx);
          const lines = textarea.value ? textarea.value.split("\n").length : 0;
          meta.textContent = `${cur.filename ? `${cur.filename} · ` : ""}${lines} line${lines === 1 ? "" : "s"}`;
          ctx.onChange?.({ ...cur, source: textarea.value });
        });
        activeTextarea = textarea;
        activeMetaSpan = meta;
        box.appendChild(textarea);
      }
      root.appendChild(box);
    };

    render(initialCtx);
    return {
      update(nextCtx) {
        render(nextCtx as ExtendedWidgetContext<SourceCodeValue>);
      },
      unmount() {
        activeTextarea = null;
        activeMetaSpan = null;
        root.replaceChildren();
      },
    };
  },
};

export default sourceCodeWidget;
