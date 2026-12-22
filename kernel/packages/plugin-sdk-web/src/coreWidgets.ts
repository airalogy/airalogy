import {
  createChoiceList,
  type ChoiceListItem,
  ensureLightSdkStyles,
  mountChoiceControl,
  mountFloatingPopover,
  SDK_CONTROLS_CSS,
  type ChoiceOption,
  type ChoicePresentation,
  type FloatingPopoverHandle,
  type ManagedControlHandle,
} from "./controls.js";
import { bindAdaptiveInputSizing } from "./inputSizing.js";
import {
  domEl,
  mountInShadowDom,
  resolveWidgetPresentation,
  type DomWidgetDefinition,
  type ExtendedWidgetContext,
  WidgetRegistry,
} from "./registry.js";

const ALL_MODES = ["editor", "compact", "readonly", "diff"] as const;

function defineDomWidget(
  typeUri: string,
  renderFn: (container: HTMLElement, ctx: ExtendedWidgetContext, getCtx: () => ExtendedWidgetContext) => void,
): DomWidgetDefinition {
  return {
    typeUri,
    modes: ALL_MODES,
    mount(container, initialCtx) {
      let latest = initialCtx;
      const run = (ctx: ExtendedWidgetContext) => {
        latest = ctx;
        container.textContent = "";
        renderFn(container, ctx, () => latest);
      };
      run(initialCtx);
      return {
        update(nextCtx) {
          run(nextCtx as ExtendedWidgetContext);
        },
        unmount() {
          container.textContent = "";
        },
      };
    },
  };
}

function syncAutoTextareaHeight(el: HTMLTextAreaElement, minPx = 96) {
  el.style.height = "auto";
  const sh = el.scrollHeight;
  el.style.height = `${Math.max(minPx, sh)}px`;
}

function createScalarWidget(typeUri: string, inputType: "text" | "number" | "checkbox"): DomWidgetDefinition {
  return {
    typeUri,
    modes: ALL_MODES,
    mount(container, initialCtx) {
      const doc = container.ownerDocument;
      let activeInput: HTMLInputElement | HTMLTextAreaElement | null = null;
      let activeIsTextarea = false;
      let latest = initialCtx;
      const render = (ctx: ExtendedWidgetContext) => {
        latest = ctx;
        const wantsMultiline =
          typeUri === "airalogy.core/string" &&
          ctx.mode !== "compact" &&
          (ctx.ui?.density === "panel" || ctx.params?.multiline === true);

        if (ctx.mode === "diff") {
          activeInput = null;
          container.textContent = "";
          container.appendChild(
            domEl(doc, "span", {
              className: "airalogy-widget-diff",
              style: "white-space:pre-wrap;overflow-wrap:anywhere",
              text: `${String(ctx.previousValue ?? "—")} → ${String(ctx.value ?? "—")}`,
            }),
          );
          return;
        }
        const editableCompact = ctx.mode === "compact" && inputType === "checkbox" && !ctx.readonly;
        if (ctx.mode === "readonly" || (ctx.mode === "compact" && !editableCompact) || ctx.readonly) {
          activeInput = null;
          container.textContent = "";
          container.appendChild(
            domEl(doc, wantsMultiline ? "div" : "span", {
              className: wantsMultiline
                ? `airalogy-widget-${ctx.mode} airalogy-widget-multiline-readonly`
                : `airalogy-widget-${ctx.mode}`,
              style: wantsMultiline
                ? "white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6"
                : "white-space:pre-wrap;overflow-wrap:anywhere",
              text:
                ctx.value === null || ctx.value === undefined || ctx.value === ""
                  ? "—"
                  : String(ctx.value),
            }),
          );
          return;
        }
        if (!activeInput || activeIsTextarea !== wantsMultiline) {
          container.textContent = "";
          activeIsTextarea = wantsMultiline;
          if (wantsMultiline) {
            const ta = doc.createElement("textarea");
            ta.className = "textarea eln-panel-textarea";
            ta.rows = 4;
            ta.placeholder =
              typeof ctx.params?.placeholder === "string" && ctx.params.placeholder
                ? ctx.params.placeholder
                : "Enter observations, detailed notes, or multi-line text…";
            ta.addEventListener("input", () => {
              syncAutoTextareaHeight(ta, 96);
              latest.onChange?.(ta.value);
            });
            activeInput = ta;
            container.appendChild(ta);
          } else {
            const input = doc.createElement("input");
            input.type = inputType;
            if (inputType !== "checkbox") {
              input.className = ctx.mode === "compact" ? "input eln-table-input" : "input";
            }
            if (inputType === "number") input.step = typeUri === "airalogy.core/integer" ? "1" : "any";
            if (typeUri === "airalogy.core/datetime") {
              input.placeholder = "YYYY-MM-DDTHH:MM:SSZ";
              if (ctx.mode === "compact") {
                bindAdaptiveInputSizing(input, { minCh: 20, maxCh: 28, paddingPx: 18, flexGrow: false });
              }
            }
            if (inputType === "checkbox") {
              input.addEventListener("change", () => latest.onChange?.(input.checked));
            } else {
              input.addEventListener("input", () => {
                if (inputType === "number") {
                  const raw = input.value.trim();
                  latest.onChange?.(raw === "" ? null : Number(raw));
                } else {
                  latest.onChange?.(input.value);
                }
              });
            }
            activeInput = input;
            container.appendChild(input);
          }
        }
        activeInput.disabled = ctx.disabled;
        if (inputType === "checkbox" && activeInput instanceof doc.defaultView!.HTMLInputElement) {
          activeInput.checked = Boolean(ctx.value);
        } else if (inputType === "checkbox") {
          (activeInput as HTMLInputElement).checked = Boolean(ctx.value);
        } else {
          const nextStr = ctx.value === null || ctx.value === undefined ? "" : String(ctx.value);
          if (doc.activeElement !== activeInput && activeInput.value !== nextStr) {
            activeInput.value = nextStr;
          }
          if (wantsMultiline) {
            syncAutoTextareaHeight(activeInput as HTMLTextAreaElement, 96);
          }
        }
      };
      render(initialCtx);
      return {
        update(nextCtx) {
          render(nextCtx as ExtendedWidgetContext);
        },
        unmount() {
          activeInput = null;
          container.textContent = "";
        },
      };
    },
  };
}

export const enumWidget: DomWidgetDefinition = {
  typeUri: "airalogy.core/enum",
  modes: ALL_MODES,
  density: "compact",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    let ctrl: ManagedControlHandle | null = null;
    const toState = (ctx: ExtendedWidgetContext) => {
      const cur = ctx.value === null || ctx.value === undefined ? null : String(ctx.value);
      const allowed = Array.isArray(ctx.params?.values) ? (ctx.params.values as unknown[]).map(String) : [];
      const options = cur && !allowed.includes(cur) ? [...allowed, cur] : allowed;
      return {
        options,
        value: cur,
        previousValue: ctx.previousValue == null ? null : String(ctx.previousValue),
        mode: ctx.mode,
        readonly: ctx.readonly,
        disabled: ctx.disabled,
        label: ctx.label,
        placeholder: typeof ctx.params?.placeholder === "string" && ctx.params.placeholder ? ctx.params.placeholder : "Select…",
        presentation: (ctx.ui?.widget as ChoicePresentation | undefined) ?? "auto",
        clearable: ctx.mode !== "compact",
        onChange: (next: string | null) => ctx.onChange?.(next),
      };
    };

    if (initialCtx.mode === "compact") {
      ensureLightSdkStyles(doc);
      ctrl = mountChoiceControl(container, toState(initialCtx));
      return {
        update(nextCtx) {
          ctrl?.update(toState(nextCtx as ExtendedWidgetContext));
        },
        unmount() {
          ctrl?.unmount();
          ctrl = null;
        },
      };
    }

    const { mountPoint, cleanup } = mountInShadowDom(
      container,
      `:host{display:block}${SDK_CONTROLS_CSS}`,
      () => {},
      () => {
        ctrl?.unmount();
        ctrl = null;
      },
    );
    ctrl = mountChoiceControl(mountPoint, toState(initialCtx));
    return {
      update(nextCtx) {
        ctrl?.update(toState(nextCtx as ExtendedWidgetContext));
      },
      unmount: cleanup,
    };
  },
};

export function formatArtifactBytes(rawBytes: unknown): string {
  const n = typeof rawBytes === "number" && Number.isFinite(rawBytes) && rawBytes >= 0 ? rawBytes : null;
  if (n === null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function inferArtifactFormatBadge(filename: string, mediaType: string): string {
  const ext = filename.includes(".") ? (filename.split(".").pop()?.toLowerCase() ?? "") : "";
  if (ext && ext.length <= 7) {
    if (ext === "fa" || ext === "fna" || ext === "fasta") return "FASTA";
    if (ext === "fq" || ext === "fastq") return "FASTQ";
    if (ext === "gb" || ext === "gbk") return "GENBANK";
    if (ext === "jpg" || ext === "jpeg") return "JPEG";
    return ext.toUpperCase();
  }
  const mt = mediaType.toLowerCase();
  if (mt.includes("/")) {
    const sub = mt.split("/")[1]?.split(";")[0]?.replace(/^x-/, "") ?? "";
    if (sub === "octet-stream") return "FILE";
    if (sub === "plain") return "TEXT";
    if (sub.includes("svg")) return "SVG";
    if (sub.length > 0 && sub.length <= 10) return sub.toUpperCase();
  }
  return "FILE";
}

function isTextPreviewableArtifact(filename: string, mediaType: string): boolean {
  const mt = mediaType.toLowerCase();
  if (
    mt.startsWith("text/") ||
    mt === "application/json" ||
    mt === "application/xml" ||
    mt.endsWith("+json") ||
    mt.endsWith("+xml")
  ) {
    return true;
  }
  return /\.(csv|tsv|fasta|fa|fna|fastq|fq|gb|gbk|gff|bed|vcf|txt|md|aimd|json|jsonl|toml|yaml|yml|py|r|sh|sql|xml)$/i.test(
    filename,
  );
}

function renderTextSnippetPreview(doc: Document, filename: string, mediaType: string, snippet: string): HTMLElement {
  const isDelimited =
    mediaType.toLowerCase().includes("csv") ||
    mediaType.toLowerCase().includes("tab-separated") ||
    /\.(csv|tsv)$/i.test(filename);
  const sep = /\.tsv$/i.test(filename) || mediaType.toLowerCase().includes("tab-separated") ? "\t" : ",";
  const nonEmptyLines = snippet
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((l) => l.trim().length > 0);

  if (isDelimited && nonEmptyLines.length >= 2) {
    const splitRow = (row: string): string[] => {
      const cells: string[] = [];
      let cur = "";
      let inQuotes = false;
      for (let i = 0; i < row.length; i += 1) {
        const ch = row[i]!;
        if (ch === '"') {
          inQuotes = !inQuotes;
        } else if (ch === sep && !inQuotes) {
          cells.push(cur.trim());
          cur = "";
        } else {
          cur += ch;
        }
      }
      cells.push(cur.trim());
      return cells;
    };
    const headers = splitRow(nonEmptyLines[0]!).slice(0, 8);
    const bodyRows = nonEmptyLines.slice(1, 7).map((r) => splitRow(r).slice(0, headers.length));
    const wrap = domEl(doc, "div", { className: "airalogy-fileref-preview-wrap" });
    const tbl = domEl(doc, "table", { className: "airalogy-fileref-preview-table" });
    const thead = domEl(doc, "thead");
    thead.appendChild(
      domEl(
        doc,
        "tr",
        {},
        headers.map((h) => domEl(doc, "th", { text: h || "—" })),
      ),
    );
    const tbody = domEl(doc, "tbody");
    for (const r of bodyRows) {
      tbody.appendChild(
        domEl(
          doc,
          "tr",
          {},
          headers.map((_, idx) => domEl(doc, "td", { text: r[idx] ?? "" })),
        ),
      );
    }
    tbl.append(thead, tbody);
    wrap.appendChild(tbl);
    if (nonEmptyLines.length > 7) {
      wrap.appendChild(
        domEl(doc, "div", {
          className: "airalogy-fileref-preview-foot",
          text: `Showing first ${bodyRows.length} rows of tabular attachment`,
        }),
      );
    }
    return wrap;
  }

  const previewLines = snippet.replace(/\r\n/g, "\n").split("\n").slice(0, 12);
  const clipped = previewLines.join("\n").slice(0, 1800);
  return domEl(doc, "pre", {
    className: "airalogy-fileref-preview-code",
    text: clipped + (snippet.length > clipped.length ? "\n…" : ""),
  });
}

export const fileRefWidget: DomWidgetDefinition = {
  typeUri: "airalogy.core/file-ref",
  modes: ALL_MODES,
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    let latest = initialCtx;
    let previewCollapsed = false;
    let loadedSnippetForId = "";
    let loadedSnippetText: string | null = null;
    let loadingSnippet = false;
    let uploading = false;

    const handleUploadFile = async (file: File | undefined) => {
      const uploader = latest.host?.uploadArtifact;
      if (!file || !uploader || uploading) return;
      uploading = true;
      draw(latest);
      try {
        const meta = await uploader(file);
        previewCollapsed = false;
        loadedSnippetForId = "";
        loadedSnippetText = null;
        latest.onChange?.({
          type_uri: "airalogy.core/file-ref",
          artifact_id: meta.artifact_id,
          media_type: meta.media_type,
          sha256: meta.sha256,
        });
      } finally {
        uploading = false;
        draw(latest);
      }
    };

    const bindDropTarget = (el: HTMLElement) => {
      el.addEventListener("dragover", (ev) => {
        ev.preventDefault();
        el.classList.add("is-dragover");
      });
      el.addEventListener("dragleave", () => {
        el.classList.remove("is-dragover");
      });
      el.addEventListener("drop", (ev) => {
        ev.preventDefault();
        el.classList.remove("is-dragover");
        const dropped = ev.dataTransfer?.files?.[0];
        if (dropped) void handleUploadFile(dropped);
      });
    };

    const draw = (ctx: ExtendedWidgetContext) => {
      latest = ctx;
      container.textContent = "";
      const val = ctx.value as Record<string, unknown> | null | undefined;
      const box = domEl(doc, "div", { className: `airalogy-fileref-card mode-${ctx.mode}` });

      if (ctx.mode === "diff") {
        const prev = ctx.previousValue as Record<string, unknown> | null | undefined;
        const prevLabel = String(prev?.filename || prev?.artifact_id || "none");
        const nextLabel = String(val?.filename || val?.artifact_id || "none");
        box.textContent = `${prevLabel} → ${nextLabel}`;
        container.appendChild(box);
        return;
      }

      const canUpload =
        !ctx.readonly &&
        !ctx.disabled &&
        (ctx.mode === "editor" || ctx.mode === "compact") &&
        Boolean(ctx.host?.uploadArtifact);
      const acceptList = Array.isArray(ctx.params?.accept)
        ? (ctx.params.accept as unknown[]).map(String).filter(Boolean)
        : [];

      const createFileInput = () => {
        const up = domEl(doc, "input", {
          style: "display:none",
          attrs: {
            type: "file",
            ...(acceptList.length > 0 ? { accept: acceptList.join(",") } : {}),
          },
        });
        up.addEventListener("change", () => {
          const f = up.files?.[0];
          up.value = "";
          if (f) void handleUploadFile(f);
        });
        return up;
      };

      if (val && typeof val.artifact_id === "string") {
        const artId = val.artifact_id;
        const mediaType = String(val.media_type ?? "application/octet-stream");
        const filename = typeof val.filename === "string" && val.filename.trim() ? val.filename.trim() : "";
        const sizeLabel = formatArtifactBytes(val.size_bytes);
        const badge = inferArtifactFormatBadge(filename, mediaType);
        const isImg = mediaType.toLowerCase().startsWith("image/") || /\.(png|jpe?g|gif|webp|svg)$/i.test(filename);
        const url =
          (typeof val.preview_url === "string" && val.preview_url) || ctx.host?.getArtifactUrl?.(artId) || "";
        const isSandbox = Boolean(val.is_sandbox) || url.startsWith("blob:");
        const shortSha =
          !isSandbox && typeof val.sha256 === "string" && val.sha256.length > 16
            ? `${val.sha256.slice(0, 15)}…`
            : isSandbox
              ? "Sandbox preview"
              : "";

        if (ctx.mode === "compact") {
          const compactRow = domEl(doc, "div", { className: "airalogy-fileref-compact-row" });
          compactRow.appendChild(
            domEl(doc, "span", {
              className: "airalogy-fileref-name",
              text: filename || `${badge} (${artId.slice(0, 10)}…)`,
              attrs: { title: filename || artId },
            }),
          );
          if (url) {
            compactRow.appendChild(
              domEl(doc, "a", {
                className: "btn btn-secondary btn-sm",
                style: "text-decoration:none",
                text: "Download",
                attrs: { href: url, download: filename || artId, target: "_blank", rel: "noopener" },
              }),
            );
          }
          if (canUpload) {
            compactRow.appendChild(
              domEl(doc, "label", { className: "btn btn-secondary btn-sm", style: "cursor:pointer" }, [
                "Replace",
                createFileInput(),
              ]),
            );
          }
          box.appendChild(compactRow);
          container.appendChild(box);
          return;
        }

        if (canUpload) bindDropTarget(box);
        box.classList.add(isImg && url ? "is-image-plate" : "is-file-only");

        if (isImg && url) {
          const stageBtn = domEl(doc, "button", {
            className: "airalogy-fileref-img-stage",
            attrs: {
              type: "button",
              title: "Click to inspect full-resolution figure",
            },
          });
          stageBtn.appendChild(
            domEl(doc, "img", {
              className: "eln-figure-img",
              attrs: { src: url, alt: filename || ctx.label || artId },
            }),
          );
          stageBtn.addEventListener("click", () => {
            if (latest.host?.openArtifactLightbox) {
              latest.host.openArtifactLightbox(artId);
            } else if (typeof window !== "undefined") {
              window.open(url, "_blank", "noopener");
            }
          });
          box.appendChild(stageBtn);
        }

        const bar = domEl(doc, "div", { className: "airalogy-fileref-bar" });
        const metaCol = domEl(doc, "div", { className: "airalogy-fileref-meta" });
        const titleRow = domEl(doc, "div", { className: "airalogy-fileref-title-row" });
        titleRow.appendChild(domEl(doc, "span", { className: "airalogy-fileref-badge", text: badge }));
        titleRow.appendChild(
          domEl(doc, "strong", {
            className: "airalogy-fileref-name",
            text: filename || (ctx.label ? `${ctx.label} (${badge.toLowerCase()})` : `Attached ${badge} artifact`),
            attrs: { title: filename || artId },
          }),
        );
        metaCol.appendChild(titleRow);

        const subParts = [sizeLabel, mediaType !== "application/octet-stream" ? mediaType : "", shortSha].filter(
          Boolean,
        );
        if (subParts.length > 0) {
          metaCol.appendChild(
            domEl(doc, "div", {
              className: "airalogy-fileref-sub",
              text: subParts.join(" · "),
            }),
          );
        }

        const actions = domEl(doc, "div", { className: "airalogy-fileref-actions" });
        if (isImg && url && ctx.host?.openArtifactLightbox) {
          const zoomBtn = domEl(doc, "button", {
            className: "btn btn-secondary btn-sm",
            text: "Zoom",
            attrs: { type: "button" },
          });
          zoomBtn.addEventListener("click", () => latest.host?.openArtifactLightbox?.(artId));
          actions.appendChild(zoomBtn);
        }

        const canPreviewText = !isImg && isTextPreviewableArtifact(filename, mediaType);
        const inlineSnippet =
          typeof val.text_snippet === "string"
            ? val.text_snippet
            : loadedSnippetForId === artId
              ? loadedSnippetText
              : null;

        if (canPreviewText && inlineSnippet === null && !loadingSnippet && ctx.host?.readArtifactTextPreview) {
          loadingSnippet = true;
          loadedSnippetForId = artId;
          void ctx.host
            .readArtifactTextPreview(artId)
            .then((txt) => {
              loadedSnippetText = txt;
            })
            .catch(() => {
              loadedSnippetText = null;
            })
            .finally(() => {
              loadingSnippet = false;
              if ((latest.value as Record<string, unknown> | null)?.artifact_id === artId) {
                draw(latest);
              }
            });
        }

        if (canPreviewText && inlineSnippet) {
          const togglePreviewBtn = domEl(doc, "button", {
            className: "btn btn-secondary btn-sm",
            text: previewCollapsed ? "Preview" : "Hide Preview",
            attrs: { type: "button" },
          });
          togglePreviewBtn.addEventListener("click", () => {
            previewCollapsed = !previewCollapsed;
            draw(latest);
          });
          actions.appendChild(togglePreviewBtn);
        }

        if (url) {
          actions.appendChild(
            domEl(doc, "a", {
              className: "btn btn-secondary btn-sm",
              style: "text-decoration:none",
              text: "Download",
              attrs: {
                href: url,
                download: filename || `${artId}.${badge.toLowerCase()}`,
                target: "_blank",
                rel: "noopener",
              },
            }),
          );
        }

        if (canUpload) {
          actions.appendChild(
            domEl(
              doc,
              "label",
              { className: "btn btn-secondary btn-sm", style: "cursor:pointer" },
              [uploading ? "Uploading…" : "Replace", createFileInput()],
            ),
          );
          const clearBtn = domEl(doc, "button", {
            className: "btn btn-secondary btn-sm",
            text: "Remove",
            attrs: { type: "button", title: "Remove attached file" },
          });
          clearBtn.addEventListener("click", () => {
            loadedSnippetForId = "";
            loadedSnippetText = null;
            latest.onChange?.(null);
          });
          actions.appendChild(clearBtn);
        }

        bar.append(metaCol, actions);
        box.appendChild(bar);

        if (canPreviewText && inlineSnippet && !previewCollapsed) {
          box.appendChild(renderTextSnippetPreview(doc, filename, mediaType, inlineSnippet));
        }

        container.appendChild(box);
        return;
      }

      if (canUpload) {
        if (ctx.mode === "compact") {
          box.appendChild(
            domEl(doc, "label", { className: "btn btn-secondary btn-sm", style: "cursor:pointer" }, [
              uploading ? "Uploading…" : "Attach File",
              createFileInput(),
            ]),
          );
          container.appendChild(box);
          return;
        }
        const dropzone = domEl(doc, "label", { className: "airalogy-fileref-dropzone" });
        bindDropTarget(dropzone);
        const acceptHint =
          acceptList.length > 0
            ? `Accepted: ${acceptList.map((m) => m.replace(/^image\//, "").replace(/^text\//, "").toUpperCase()).join(", ")}`
            : "Images (PNG, JPEG, SVG) · Spreadsheets (CSV) · Sequences (FASTA) · Documents (PDF)";
        dropzone.append(
          domEl(doc, "strong", {
            className: "airalogy-fileref-drop-title",
            text: uploading
              ? "Attaching file…"
              : "Drop image, data table, sequence, or file here — or click to browse",
          }),
          domEl(doc, "span", {
            className: "airalogy-fileref-drop-sub",
            text: acceptHint,
          }),
          createFileInput(),
        );
        box.appendChild(dropzone);
      } else {
        box.appendChild(domEl(doc, "span", { className: "muted", text: "No file attached" }));
      }
      container.appendChild(box);
    };

    draw(initialCtx);
    return {
      update(nextCtx) {
        draw(nextCtx as ExtendedWidgetContext);
      },
      unmount() {
        container.textContent = "";
      },
    };
  },
};

const fmtRefKey = (uri: string, v: unknown): string => {
  const o = v as Record<string, unknown> | null | undefined;
  if (!o || typeof o !== "object") return "";
  if (uri === "airalogy.core/entity-ref") {
    const et = String(o.entity_type ?? "").trim();
    const eid = String(o.entity_id ?? "").trim();
    return et && eid ? `entity:${et}:${eid}` : "";
  }
  const rid = String(o.record_id ?? "").trim();
  if (!rid) return "";
  return o.revision != null ? `record:${rid}@v${String(o.revision)}` : `record:${rid}`;
};

const fmtRef = (uri: string, v: unknown): string => {
  const o = v as Record<string, unknown> | null | undefined;
  if (!o || typeof o !== "object") return "—";
  if (uri === "airalogy.core/entity-ref") return `entity:${String(o.entity_type ?? "")}:${String(o.entity_id ?? "")}`;
  const rev = o.revision != null ? `@v${String(o.revision)}` : "";
  return `record:${String(o.record_id ?? "")}${rev}`;
};

const REF_CSS =
  `:host{display:block;font:13.5px/1.45 "Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#18181b}` +
  `*,*::before,*::after{box-sizing:border-box}` +
  `.ref-shell{display:flex;flex-direction:column;gap:6px}.ref-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}` +
  `.ref-input{height:34px;padding:0 10px;border-radius:8px;border:1px solid rgba(24,24,27,.16);background:#fff;color:#18181b;font:12.5px/1.4 "JetBrains Mono",ui-monospace,monospace;min-width:0;transition:border-color 140ms ease,box-shadow 140ms ease}` +
  `.ref-input:focus{outline:none;border-color:#18181b;box-shadow:0 0 0 3px rgba(24,24,27,.08)}` +
  `.ref-shell.asdk-combo{max-width:none}` +
  `.ref-trigger-code{font:11px/1 var(--font-mono);color:var(--text-muted);padding:2px 5px;border-radius:5px;background:var(--paper-anodized);margin-left:6px}` +
  `.ref-id-entry{flex:none;border-top:1px solid var(--border-subtle);background:var(--paper-warm);font-size:12px;color:var(--text-secondary)}` +
  `.ref-id-entry summary{padding:7px 12px;cursor:pointer}` +
  `.ref-manual{display:flex;align-items:center;gap:5px;padding:0 8px 8px}` +
  `.ref-manual input{flex:1;height:30px;font:12px/1 var(--font-mono)}` +
  `.ref-manual button{height:30px;padding:0 9px;border-radius:var(--radius-sm);border:0;background:var(--accent);color:var(--bg-surface);font:inherit;cursor:pointer}` +
  `.ref-manual button:disabled{opacity:.5;cursor:not-allowed}` +
  `.ref-chip{display:inline-flex;max-width:100%;overflow-wrap:anywhere;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;background:#f4f3ef;border:1px solid rgba(24,24,27,.1);font:12.5px/1.4 "Inter",-apple-system,sans-serif;color:#18181b}` +
  `.ref-chip-code{font:11px/1 "JetBrains Mono",ui-monospace,monospace;color:#71717a}` +
  SDK_CONTROLS_CSS;

interface EntityProviderSpec {
  entity_type: string;
  title: string;
  list_operation: string;
  items_path?: string;
  id_field: string;
  label_field: string;
  meta_field?: string;
  org_scoped?: boolean;
}

const DEFAULT_PROTOCOL_PROVIDER: EntityProviderSpec = {
  entity_type: "protocol",
  title: "Protocols",
  list_operation: "protocols.list",
  items_path: "items",
  id_field: "protocol_id",
  label_field: "title",
  meta_field: "version",
  org_scoped: false,
};

function createRefWidget(uri: "airalogy.core/entity-ref" | "airalogy.core/record-ref"): DomWidgetDefinition {
  const isEntity = uri === "airalogy.core/entity-ref";
  return {
    typeUri: uri,
    modes: ALL_MODES,
    density: "compact",
    supportedDensities: ["cell", "inline", "panel"],
    footprint: { default_span: 4, min_span: 3, single_line_edit: true },
    mount(container, initialCtx) {
      const doc = container.ownerDocument;
      let latest = initialCtx;
      let openPop: HTMLElement | null = null;
      let openPopHandle: FloatingPopoverHandle | null = null;
      let openAnchor: HTMLElement | null = null;
      const localLabelCache = new Map<string, { label: string; meta?: string }>();

      const resolveHumanRef = (
        ctx: ExtendedWidgetContext,
        v: unknown,
      ): { label: string; code?: string; meta?: string } | null => {
        const key = fmtRefKey(uri, v);
        if (!key) return null;
        const fromHost =
          ctx.host?.resolveRef?.(key) ??
          (key.includes("@v") ? ctx.host?.resolveRef?.(key.split("@v")[0]!) : undefined);
        if (fromHost?.label) {
          return { label: fromHost.label, code: fromHost.code, meta: fromHost.meta };
        }
        const fromLocal = localLabelCache.get(key);
        if (fromLocal) {
          const o = v as Record<string, unknown>;
          return {
            label: fromLocal.label,
            code: String(isEntity ? (o.entity_id ?? "") : (o.record_id ?? "")),
            meta: fromLocal.meta,
          };
        }
        const o = v as Record<string, unknown>;
        if (isEntity && typeof o.entity_id === "string" && o.entity_id.trim()) {
          return { label: o.entity_id.trim() };
        }
        if (!isEntity && typeof o.record_id === "string" && o.record_id.trim()) {
          const rev = o.revision != null ? ` v${String(o.revision)}` : "";
          const rid = o.record_id.trim();
          return { label: `#${rid.length > 12 ? rid.slice(-6) : rid}${rev}`, code: rid };
        }
        return null;
      };

      const closePop = () => {
        doc.removeEventListener("pointerdown", onOutside, true);
        doc.removeEventListener("focusin", onOutside, true);
        openAnchor?.setAttribute("aria-expanded", "false");
        openAnchor?.removeAttribute("aria-controls");
        openPopHandle?.close();
        openPopHandle = null;
        openPop = null;
        openAnchor = null;
      };
      const onOutside = (ev: Event) => {
        const path = typeof ev.composedPath === "function" ? ev.composedPath() : [ev.target];
        if ((openPop && path.includes(openPop)) || (openAnchor && path.includes(openAnchor))) return;
        closePop();
      };

      const { shadowRoot, mountPoint, cleanup } = mountInShadowDom(
        container,
        REF_CSS + `.ref-tabs{display:flex;flex:none;gap:4px;padding:6px 8px;border-bottom:1px solid rgba(24,24,27,.08);overflow-x:auto}.ref-tab{border:0;background:transparent;font:inherit;font-size:11.5px;font-weight:560;color:#52525b;padding:3px 8px;border-radius:6px;cursor:pointer;white-space:nowrap}.ref-tab.active{background:#18181b;color:#fff}`,
        () => {},
        () => {
          closePop();
        },
      );

      const render = (ctx: ExtendedWidgetContext) => {
        latest = ctx;
        closePop();
        const pres = resolveWidgetPresentation(ctx);
        if (pres.intent === "diff") {
          const beforeH = resolveHumanRef(ctx, ctx.previousValue)?.label ?? fmtRef(uri, ctx.previousValue);
          const afterH = resolveHumanRef(ctx, ctx.value)?.label ?? fmtRef(uri, ctx.value);
          mountPoint.replaceChildren(
            domEl(doc, "span", {
              className: "asdk-diff-pill",
              text: `${beforeH} → ${afterH}`,
            }),
          );
          return;
        }
        if (pres.intent === "view") {
          const h = resolveHumanRef(ctx, ctx.value);
          const chip = domEl(doc, "span", {
            className: "ref-chip",
            attrs: { title: fmtRef(uri, ctx.value) },
          });
          if (h) {
            chip.append(domEl(doc, "span", { text: h.label }));
            if (h.code && h.code !== h.label) {
              chip.append(domEl(doc, "span", { className: "ref-chip-code", text: h.code }));
            }
          } else {
            chip.textContent = "—";
          }
          mountPoint.replaceChildren(chip);
          return;
        }

        const pinnedEntityType =
          isEntity && typeof ctx.params?.entity_type === "string" && ctx.params.entity_type.trim()
            ? ctx.params.entity_type.trim()
            : "";
        const host = ctx.host;
        const cur = (ctx.value && typeof ctx.value === "object" ? ctx.value : {}) as Record<string, unknown>;

        if (host?.invokeCommand && host.projectId) {
          const extProviders: EntityProviderSpec[] = isEntity
            ? [
                DEFAULT_PROTOCOL_PROVIDER,
                ...(host.getExtensions?.<EntityProviderSpec>("airalogy.core/entity-providers") ?? []).map(
                  (entry) => entry.data,
                ),
              ]
            : [DEFAULT_PROTOCOL_PROVIDER];
          const matchedProviders = pinnedEntityType
            ? extProviders.filter((p) => p.entity_type === pinnedEntityType)
            : extProviders;
          const activeProviders = matchedProviders.length > 0 ? matchedProviders : [DEFAULT_PROTOCOL_PROVIDER];
          const placeholder = isEntity
            ? pinnedEntityType && activeProviders[0]?.entity_type === pinnedEntityType
              ? `Select ${activeProviders[0].title}…`
              : "Select entity…"
            : "Select linked record…";

          const currentHuman = resolveHumanRef(ctx, ctx.value);
          const valSpan = domEl(doc, "span", {
            className: `ref-trigger-val asdk-trigger-label${currentHuman ? "" : " is-placeholder"}`,
            text: currentHuman?.label ?? placeholder,
          });
          if (currentHuman?.code && currentHuman.code !== currentHuman.label && currentHuman.code.length <= 24) {
            valSpan.append(domEl(doc, "span", { className: "ref-trigger-code", text: currentHuman.code }));
          }
          const clearable = currentHuman && !ctx.disabled;
          const trigger = domEl(doc, "button", {
            className: `ref-trigger asdk-trigger${clearable ? " has-value" : ""}`,
            attrs: {
              type: "button",
              role: "combobox",
              "aria-haspopup": "listbox",
              "aria-expanded": "false",
              ...(ctx.label ? { "aria-label": ctx.label, "aria-description": currentHuman?.label ?? placeholder } : {}),
              title: currentHuman ? [currentHuman.label, currentHuman.meta].filter(Boolean).join(" · ") : placeholder,
            },
          }, [valSpan, domEl(doc, "span", { className: "asdk-trigger-right", text: "▾", attrs: { "aria-hidden": "true" } })]);
          trigger.disabled = ctx.disabled;
          const shell = domEl(doc, "div", {
            className: `ref-shell asdk-combo${pres.density === "cell" ? " is-compact" : ""}`,
          }, [trigger]);
          const commit = (value: unknown) => {
            closePop();
            trigger.focus({ preventScroll: true });
            latest.onChange?.(value);
          };
          if (clearable) {
            const clearBtn = domEl(doc, "button", {
              className: "ref-clear asdk-clear-btn",
              text: "×",
              attrs: { type: "button", title: "Clear selection", "aria-label": "Clear selection" },
            });
            clearBtn.onclick = () => commit(null);
            shell.append(clearBtn);
          }

          const project_id = host.projectId;
          trigger.onkeydown = (event) => {
            if (event.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              event.stopPropagation();
              if (!openPop) trigger.click();
            }
          };
          trigger.onclick = () => {
            if (openPop) {
              closePop();
              return;
            }
            const pop = domEl(doc, "div", { className: "asdk-popover" });
            openPop = pop;
            openAnchor = trigger;
            trigger.setAttribute("aria-expanded", "true");
            let currentProvider = activeProviders.find((p) => p.entity_type === cur.entity_type) ?? activeProviders[0]!;
            let request = 0;
            const reposition = () => {
              if (openPop === pop) openPopHandle?.reposition();
            };
            const picker = createChoiceList(doc, { anchor: trigger, reposition });
            const tabsBar = isEntity && activeProviders.length > 1 ? domEl(doc, "div", { className: "ref-tabs" }) : null;
            if (tabsBar) pop.append(tabsBar);
            pop.append(picker.bar, picker.list);
            pop.onkeydown = (event) => {
              if (event.key !== "Escape" || event.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              closePop();
              trigger.focus();
            };

            const manualIn = domEl(doc, "input", {
              className: "ref-input",
              attrs: {
                type: "text",
                "aria-label": isEntity ? "Entity ID" : "Record ID",
                placeholder: isEntity ? "Paste Entity ID…" : "Paste Record ID (rec_…)",
              },
            });
            const manualOk = domEl(doc, "button", { text: "Set", attrs: { type: "button" } });
            manualOk.onclick = () => {
              const raw = manualIn.value.trim();
              if (!raw) return;
              commit(isEntity
                ? { type_uri: uri, entity_type: pinnedEntityType || currentProvider.entity_type, entity_id: raw }
                : { type_uri: uri, record_id: raw });
            };
            manualIn.oninput = () => { manualOk.disabled = !manualIn.value.trim(); };
            manualIn.onkeydown = (event) => {
              if (event.key !== "Enter" || event.isComposing) return;
              event.preventDefault();
              manualOk.click();
            };
            const manual = domEl(doc, "details", { className: "ref-id-entry" }, [
              domEl(doc, "summary", { text: "Enter ID manually" }),
              domEl(doc, "div", { className: "ref-manual" }, [manualIn, manualOk]),
            ]);
            manual.ontoggle = reposition;
            pop.append(manual);

            const loadRecords = async (protocol: ChoiceOption, protocols: ChoiceListItem[]) => {
              const query = picker.search.value;
              const back = domEl(doc, "button", {
                className: "asdk-option",
                text: "← Back to Protocols",
                attrs: { type: "button" },
              });
              back.onclick = () => {
                request++;
                back.remove();
                picker.reset(currentProvider.title, "", query);
                picker.show(protocols);
                picker.search.focus();
              };
              pop.prepend(back);
              picker.reset("Records", "Loading records…");
              picker.search.focus();
              const seq = ++request;
              try {
                const res = await host.invokeCommand!<{
                  items: Array<{
                    record_id: string;
                    revision: number;
                    lifecycle_state?: string;
                    data?: Record<string, unknown>;
                    audit?: { created_at: string };
                  }>;
                }>("records.list", {
                  project_id,
                  protocol_id: protocol.value,
                  protocol_version: protocol.meta ?? "",
                });
                if (openPop !== pop || seq !== request) return;
                const records = (res.result?.items ?? []).filter((r) => r.lifecycle_state !== "voided");
                picker.show(records.map((r) => {
                  const sample = Object.values(r.data ?? {}).find(
                    (v): v is string => typeof v === "string" && v.trim().length > 0,
                  );
                  const run = `Run #${r.record_id.slice(-6)}`;
                  const label = sample?.trim().split(/\r?\n/, 1)[0] || run;
                  const meta = [sample && run, `v${r.revision}`, r.audit?.created_at?.slice(0, 10), protocol.label]
                    .filter(Boolean).join(" · ");
                  return {
                    value: r.record_id, label, meta,
                    selected: r.record_id === cur.record_id && (cur.revision == null || r.revision === cur.revision),
                    choose() {
                      const nextVal = { type_uri: uri, record_id: r.record_id, revision: r.revision };
                      localLabelCache.set(fmtRefKey(uri, nextVal), { label, meta });
                      localLabelCache.set(`record:${r.record_id}`, { label, meta });
                      commit(nextVal);
                    },
                  };
                }));
              } catch (err) {
                if (openPop === pop && seq === request) picker.showMessage(String(err));
              }
            };

            const loadProvider = async (prov: EntityProviderSpec) => {
              currentProvider = prov;
              const seq = ++request;
              manualIn.value = isEntity
                ? (cur.entity_type === prov.entity_type ? String(cur.entity_id ?? "") : "")
                : String(cur.record_id ?? "");
              manualOk.disabled = !manualIn.value.trim();
              tabsBar?.replaceChildren(...activeProviders.map((p) => {
                const tab = domEl(doc, "button", {
                  className: p === prov ? "ref-tab active" : "ref-tab",
                  text: p.title,
                  attrs: { type: "button" },
                });
                tab.onclick = () => void loadProvider(p);
                return tab;
              }));
              picker.reset(prov.title, "Loading…");
              picker.search.focus();
              try {
                const res = await host.invokeCommand!<Record<string, unknown>>(
                  prov.list_operation,
                  prov.org_scoped ? {} : { project_id },
                );
                if (openPop !== pop || seq !== request) return;
                const rawList = res.result?.[prov.items_path || "items"];
                const items: Record<string, unknown>[] = Array.isArray(rawList) ? rawList : [];
                const options: ChoiceListItem[] = items.map((item) => {
                  const value = String(item[prov.id_field] ?? "");
                  const label = String(item[prov.label_field] ?? value);
                  const meta = prov.meta_field ? String(item[prov.meta_field] ?? "") : "";
                  return {
                    value, label, meta: meta || (label !== value ? value : undefined),
                    selected: isEntity && cur.entity_type === prov.entity_type && cur.entity_id === value,
                    choose() {
                      if (!isEntity) {
                        void loadRecords({ value, label, meta }, options);
                        return;
                      }
                      const nextVal = { type_uri: uri, entity_type: prov.entity_type, entity_id: value };
                      localLabelCache.set(fmtRefKey(uri, nextVal), { label, meta });
                      commit(nextVal);
                    },
                  };
                });
                picker.show(options);
              } catch (err) {
                if (openPop === pop && seq === request) picker.showMessage(String(err));
              }
            };

            openPopHandle = mountFloatingPopover(trigger, pop, {
              minWidth: 400,
              maxWidth: 520,
              minSpaceBelow: 260,
              align: "left",
              host: shell,
            });
            doc.addEventListener("pointerdown", onOutside, true);
            doc.addEventListener("focusin", onOutside, true);
            void loadProvider(currentProvider);
          };

          const restoreFocus = shadowRoot.activeElement?.classList.contains("ref-trigger");
          mountPoint.replaceChildren(shell);
          if (restoreFocus) trigger.focus({ preventScroll: true });
          return;
        }

        // Offline / headless fallback when no host command adapter is connected
        const a = domEl(doc, "input", {
          className: "ref-input",
          style: pinnedEntityType ? "background:#f4f3ef;color:#52525b" : "",
          attrs: {
            placeholder: isEntity ? "Entity type (e.g. sample)" : "Record ID (rec_...)",
            "aria-label": isEntity ? "Entity type" : "Record ID",
            ...(pinnedEntityType ? { readonly: "true" } : {}),
          },
        });
        a.value = pinnedEntityType || String((isEntity ? cur.entity_type : cur.record_id) ?? "");
        a.disabled = ctx.disabled;
        bindAdaptiveInputSizing(a, {
          minCh: pinnedEntityType ? 8 : 12,
          maxCh: 34,
          paddingPx: 22,
          flexGrow: !pinnedEntityType,
        });

        const b = domEl(doc, "input", {
          className: "ref-input",
          attrs: isEntity
            ? { placeholder: "Entity ID", "aria-label": "Entity ID" }
            : { type: "number", min: "1", placeholder: "Rev #", "aria-label": "Revision" },
        });
        b.value = (isEntity ? cur.entity_id : cur.revision) != null ? String(isEntity ? cur.entity_id : cur.revision) : "";
        b.disabled = ctx.disabled;
        bindAdaptiveInputSizing(b, {
          minCh: isEntity ? 10 : 7,
          maxCh: isEntity ? 32 : 12,
          isNumber: !isEntity,
          paddingPx: 22,
          flexGrow: isEntity,
        });

        const emit = () => {
          const av = (pinnedEntityType || a.value).trim();
          const bv = b.value.trim();
          if (!av && (!isEntity || !bv)) {
            latest.onChange?.(null);
            return;
          }
          if (isEntity && pinnedEntityType && !bv) {
            latest.onChange?.(null);
            return;
          }
          latest.onChange?.(
            isEntity
              ? { type_uri: uri, entity_type: av, entity_id: bv }
              : { type_uri: uri, record_id: av, ...(bv ? { revision: Number(bv) } : {}) },
          );
        };
        a.addEventListener("change", emit);
        b.addEventListener("change", emit);
        mountPoint.replaceChildren(domEl(doc, "div", { className: "ref-shell" }, [domEl(doc, "div", { className: "ref-row" }, [a, b])]));
      };

      render(initialCtx);
      return {
        update(nextCtx) {
          render(nextCtx as ExtendedWidgetContext);
        },
        unmount: cleanup,
      };
    },
  };
}

export const entityRefWidget = createRefWidget("airalogy.core/entity-ref");
export const recordRefWidget = createRefWidget("airalogy.core/record-ref");

export const jsonObjectWidget = defineDomWidget("airalogy.core/json-object", (container, ctx, getCtx) => {
  const doc = container.ownerDocument;
  if (ctx.mode === "diff") {
    container.appendChild(
      domEl(doc, "pre", {
        className: "airalogy-widget-diff mono",
        text: `- ${JSON.stringify(ctx.previousValue ?? null)}\n+ ${JSON.stringify(ctx.value ?? null)}`,
      }),
    );
    return;
  }
  if (ctx.mode === "compact") {
    container.appendChild(domEl(doc, "span", { className: "mono", text: ctx.value ? JSON.stringify(ctx.value) : "{}" }));
    return;
  }
  if (ctx.mode === "readonly" || ctx.readonly) {
    container.appendChild(domEl(doc, "pre", { className: "code-block", text: JSON.stringify(ctx.value ?? null, null, 2) }));
    return;
  }
  const area = domEl(doc, "textarea", { className: "textarea mono", attrs: { rows: "4" } });
  area.disabled = ctx.disabled;
  area.value = ctx.value ? JSON.stringify(ctx.value, null, 2) : "{}";
  area.addEventListener("change", () => {
    try {
      const parsed = JSON.parse(area.value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) getCtx().onChange?.(parsed);
    } catch {
      // ignore incomplete JSON
    }
  });
  container.appendChild(area);
});

export function createCoreWidgetRegistry(): WidgetRegistry {
  const registry = new WidgetRegistry();
  registry.register(createScalarWidget("airalogy.core/string", "text"));
  registry.register(createScalarWidget("airalogy.core/decimal", "number"));
  registry.register(createScalarWidget("airalogy.core/integer", "number"));
  registry.register(createScalarWidget("airalogy.core/boolean", "checkbox"));
  registry.register(createScalarWidget("airalogy.core/datetime", "text"));
  registry.register(enumWidget);
  registry.register(fileRefWidget);
  registry.register(entityRefWidget);
  registry.register(recordRefWidget);
  registry.register(jsonObjectWidget);
  return registry;
}
