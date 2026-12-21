import {
  controls,
  domEl,
  humanizePluginError,
  mountInShadowDom,
  PROJECT_PAGE_CSS,
  type DomPageDefinition,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";

type FileItem = {
  artifact_id: string;
  filename: string;
  display_title: string;
  media_type: string;
  size_bytes: number;
  sha256: string;
  uploaded_by: string;
  source_kind: string;
  caption: string;
  captured_at: string | null;
  triage_status: string;
  ocr_text: string;
  ocr_model: string;
  ocr_updated_at: string | null;
  tags: string[];
  linked_refs: string[];
  created_at: string;
  updated_at: string;
};

type ExtractionFinding = {
  statement: string;
  confidence: "high" | "medium" | "low";
  evidence_ref?: string;
  evidence_quote?: string;
  region?: string;
  ambiguity_flag?: string;
  field_hint?: string;
};

type ProposedAction = {
  action_id: string;
  label: string;
  operation_spec_id: string;
  payload: Record<string, unknown>;
  rationale?: string;
  status: string;
  operation_id?: string | null;
  result_id?: string | null;
  note?: string;
};

type ExtractionDoc = {
  extraction_id: string;
  title: string;
  summary: string;
  status: string;
  created_by: string;
  agent_run_id?: string | null;
  source_refs: string[];
  findings: ExtractionFinding[];
  proposed_actions: ProposedAction[];
  created_at: string;
  updated_at: string;
};

const SOURCE_KIND_CHOICES: readonly (readonly [string, string])[] = [
  ["photo", "Photo"],
  ["manuscript", "Manuscript"],
  ["document", "Document"],
  ["dataset", "Dataset"],
  ["audio", "Audio"],
  ["email_attachment", "Email attachment"],
  ["other", "Other"],
];

const TRIAGE_CHOICES: readonly (readonly [string, string])[] = [
  ["inbox", "Inbox"],
  ["in_review", "In review"],
  ["extracted", "Extracted"],
  ["linked", "Linked"],
  ["archived", "Archived"],
];

const KIND_LABELS: Record<string, string> = Object.fromEntries(SOURCE_KIND_CHOICES);
const TRIAGE_LABELS: Record<string, string> = Object.fromEntries(TRIAGE_CHOICES);

const FILES_CSS = [
  PROJECT_PAGE_CSS,
  ".fl-drop{border:1.5px dashed var(--border-default,rgba(24,24,27,.18));border-radius:var(--radius-md,12px);background:var(--paper-warm,#fcfbf9);padding:16px 20px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;transition:border-color .16s,background-color .16s}",
  ".fl-drop.is-over{border-color:var(--accent-teal,#0f766e);background:rgba(15,118,110,.05)}",
  ".fl-drop-input{display:none}",
  ".fl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(260px,100%),1fr));gap:14px}",
  ".fl-item{display:flex;flex-direction:column;gap:10px;background:var(--bg-surface,#fff);border:1px solid var(--border-subtle,rgba(24,24,27,.09));border-radius:var(--radius-md,12px);padding:12px;box-shadow:var(--shadow-sm,0 1px 2px rgba(24,24,27,.04));min-width:0}",
  ".fl-thumb-btn{border:1px solid var(--border-subtle,rgba(24,24,27,.09))!important;border-radius:8px!important;background:var(--paper-warm,#fcfbf9)!important;height:144px!important;width:100%!important;padding:0!important;overflow:hidden!important;display:flex!important;align-items:center!important;justify-content:center!important}",
  ".fl-thumb-btn img{width:100%;height:100%;object-fit:cover;display:block}",
  ".fl-thumb-btn img.is-svg{object-fit:contain;padding:8px;box-sizing:border-box}",
  ".fl-filter-row{margin-top:10px}",
  ".fl-thumb-kind{font:600 11.5px/1.2 var(--font-mono,ui-monospace,monospace);text-transform:uppercase;letter-spacing:.06em;color:var(--text-muted,#71717a)}",
  ".fl-item-title{font-size:13.5px;font-weight:620;color:var(--text-primary,#18181b);overflow-wrap:anywhere}",
  ".fl-item-meta{font:500 11.5px/1.35 var(--font-mono,ui-monospace,monospace);color:var(--text-muted,#71717a)}",
  ".fl-split{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(300px,0.9fr);gap:16px;align-items:start}",
  ".fl-split>*{min-width:0}",
  "@media(max-width:960px){.fl-split{grid-template-columns:1fr}}",
  ".fl-prop-list{max-height:240px;overflow-y:auto}",
  ".fl-preview-card{position:sticky;top:16px;min-width:0;max-width:100%;overflow:hidden;contain:layout paint}",
  ".fl-list-row{display:flex;flex-direction:column;gap:4px;text-align:left!important;align-items:flex-start!important;width:100%!important;height:auto!important;padding:10px 12px!important;border:0!important;border-bottom:1px solid var(--border-subtle,rgba(24,24,27,.08))!important;border-radius:0!important;background:transparent!important;white-space:normal!important}",
  ".fl-list-row:last-child{border-bottom:0!important}",
  ".fl-list-row.is-active{background:var(--paper-anodized,#f4f3ef)!important}",
  ".fl-finding{padding:10px 0;border-bottom:1px solid var(--border-subtle,rgba(24,24,27,.08));display:flex;flex-direction:column;gap:4px}",
  ".fl-finding:last-child{border-bottom:0;padding-bottom:0}",
  ".fl-quote{font-size:12px;color:var(--text-secondary,#52525b);border-left:2px solid var(--accent-teal,#0f766e);padding-left:8px;margin:2px 0;overflow-wrap:anywhere}",
  ".fl-ambiguity{font-size:12px;color:var(--warn,#b45309);background:var(--warn-soft,#fffbeb);border:1px solid rgba(180,83,9,.22);border-radius:6px;padding:5px 8px;margin-top:2px}",
  ".fl-action-row{padding:10px 0;border-bottom:1px solid var(--border-subtle,rgba(24,24,27,.08));display:flex;flex-direction:column;gap:6px}",
  ".fl-action-row:last-child{border-bottom:0;padding-bottom:0}",
  ".fl-pdf-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 10px;border-radius:8px;background:var(--paper-warm,#fcfbf9);border:1px solid var(--border-subtle,rgba(24,24,27,.09));margin:8px 0}",
  ".fl-pdf-link{font-size:12px;font-weight:560;color:var(--accent-teal,#0f766e);text-decoration:none}",
  ".fl-pdf-link:hover{text-decoration:underline}",
  ".fl-preview-img{display:block;max-width:100%;max-height:420px;margin-inline:auto;border-radius:8px;border:1px solid var(--border-subtle,rgba(24,24,27,.09))}",
  ".fl-pre{margin:0;padding:10px 12px;border-radius:8px;background:var(--bg-subtle,#f7f6f4);border:1px solid var(--border-subtle,rgba(24,24,27,.09));font:12px/1.5 var(--font-mono,ui-monospace,monospace);white-space:pre-wrap;overflow-wrap:anywhere;max-height:440px;overflow:auto}",
].join("");

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function isImageMedia(mt: string, filename: string): boolean {
  const low = mt.toLowerCase();
  if (low.startsWith("image/")) return true;
  return /\.(png|jpe?g|webp|gif|svg)$/i.test(filename);
}

function parseCommaList(raw?: string): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/files",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root } = mountInShadowDom(container, FILES_CSS, () => {});
    let ctx: PluginPageContext = initialCtx;
    let destroyed = false;
    let seq = 0;

    let activeTab: "library" | "triage" | "extractions" = "library";
    let items: FileItem[] = [];
    let counts = { total: 0, inbox: 0, in_review: 0, extracted: 0, linked: 0, archived: 0 };
    let extractions: ExtractionDoc[] = [];

    let kindFilter = "";
    let triageFilter = "inbox";
    let extractionFilter = "";
    let query = "";
    let sortBy: "captured_at" | "created_at" = "captured_at";
    let editingArtifactId: string | null = null;
    let selectedExtractionId: string | null = null;
    let selectedPreviewRef: string | null = null;
    let previewTextCache = new Map<
      string,
      { text: string; mediaType: string; filename: string; hasTextLayer?: boolean; needsVisionOcr?: boolean }
    >();
    const previewTextInFlight = new Set<string>();
    let uploading = false;
    let searchTimer: ReturnType<typeof setTimeout> | null = null;

    const errorBanner = doc.createElement("aside");
    errorBanner.setAttribute("role", "alert");

    function report(err: unknown) {
      if (destroyed) return;
      const msg = humanizePluginError(err);
      errorBanner.textContent = msg;
      ctx.notify("error", msg);
    }

    const ui = controls(doc, report);
    const { node, section, button, form, input, textarea, select, tiles, row, details } = ui;

    const canWrite = () => {
      const role = ctx.capabilities?.role;
      const grant = ctx.capabilities?.domain_grants?.["plugin:airalogy.files"];
      return !(role === "viewer" || grant === "read" || grant === "none");
    };

    async function load() {
      const current = ++seq;
      if (!ctx.projectId) {
        items = [];
        extractions = [];
        render();
        return;
      }
      errorBanner.textContent = "";
      try {
        const listPayload: Record<string, unknown> = {
          project_id: ctx.projectId,
          sort_by: sortBy,
          limit: 500,
        };
        if (query.trim()) listPayload.query = query.trim();
        const [filesRes, extRes] = await Promise.all([
          ctx.invokeCommand<{ items: FileItem[]; counts: typeof counts }>("files.list", listPayload),
          ctx.asOf ? {result:{items:[]}} : ctx.invokeCommand<{ items: ExtractionDoc[] }>("files.list_extractions", {
            project_id: ctx.projectId,
            limit: 200,
          }),
        ]);
        if (destroyed || current !== seq) return;
        items = filesRes.result?.items ?? [];
        counts = filesRes.result?.counts ?? {
          total: items.length,
          inbox: items.filter((i) => i.triage_status === "inbox").length,
          in_review: 0,
          extracted: 0,
          linked: 0,
          archived: 0,
        };
        extractions = extRes.result?.items ?? [];
        if (selectedExtractionId && !extractions.some((e) => e.extraction_id === selectedExtractionId)) {
          selectedExtractionId = extractions[0]?.extraction_id ?? null;
        } else if (!selectedExtractionId && extractions.length > 0) {
          selectedExtractionId = extractions[0]!.extraction_id;
        }
        const activeExt = extractions.find((e) => e.extraction_id === selectedExtractionId);
        if (activeExt && (!selectedPreviewRef || !activeExt.source_refs.includes(selectedPreviewRef))) {
          selectedPreviewRef = activeExt.source_refs.find((r) => r.startsWith("art_")) ?? activeExt.source_refs[0] ?? null;
        }
      } catch (err) {
        if (!destroyed && current === seq) report(err);
      } finally {
        if (!destroyed && current === seq) render();
      }
    }

    function scheduleLoad() {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        searchTimer = null;
        void load();
      }, 220);
    }

    async function handleUploadFiles(fileList: File[]) {
      if (!ctx.projectId || fileList.length === 0 || uploading) return;
      uploading = true;
      render();
      let okCount = 0;
      try {
        for (const f of fileList) {
          await ctx.uploadArtifact(f, ctx.orgId, ctx.projectId);
          okCount += 1;
        }
        ctx.notify("success", `Uploaded ${okCount} file${okCount === 1 ? "" : "s"} to project library.`);
        ctx.emitChanged();
      } catch (err) {
        report(err);
      } finally {
        uploading = false;
        await load();
      }
    }

    async function runOcrInspect(item: FileItem) {
      const res = await ctx.invokeCommand<{
        status?: string;
        offline_fallback?: boolean;
        model?: string;
        text?: string;
        reason?: string;
      }>("llm.inspect_artifact", {
        project_id: ctx.projectId,
        artifact_id: item.artifact_id,
        mode: item.source_kind === "manuscript" ? "ocr" : "describe",
      });
      const out = res.result;
      if (out?.text) {
        await ctx.invokeCommand("files.update_item", {
          request_key: crypto.randomUUID(),
          project_id: ctx.projectId,
          artifact_id: item.artifact_id,
          ocr_text: out.text,
          ocr_model: out.model || "vision",
          triage_status: item.triage_status === "inbox" ? "in_review" : item.triage_status,
        });
        ctx.notify(
          out.offline_fallback ? "info" : "success",
          out.offline_fallback
            ? `Saved offline inspection note for ${item.filename}.`
            : `Transcribed ${item.filename} (${out.model || "vision"}).`,
        );
        await load();
      }
    }

    async function executeProposedAction(ext: ExtractionDoc, act: ProposedAction) {
      const payload = {
        request_key: crypto.randomUUID(),
        project_id: ctx.projectId,
        ...act.payload,
      };
      const execRes = await ctx.invokeCommand<Record<string, unknown>>(act.operation_spec_id, payload);
      const outcome = execRes.status === "pending_approval" ? "pending_approval" : "executed";
      const resultObj = execRes.result ?? {};
      const resultId =
        typeof resultObj.record_id === "string"
          ? resultObj.record_id
          : typeof resultObj.note_id === "string"
            ? resultObj.note_id
            : typeof resultObj.message_id === "string"
              ? resultObj.message_id
              : typeof resultObj.thread_id === "string"
                ? resultObj.thread_id
                : typeof resultObj.claim_id === "string"
                  ? resultObj.claim_id
                  : null;
      await ctx.invokeCommand("files.record_action_outcome", {
        request_key: crypto.randomUUID(),
        project_id: ctx.projectId,
        extraction_id: ext.extraction_id,
        action_id: act.action_id,
        outcome,
        operation_id: execRes.operation_id ?? null,
        result_id: resultId,
      });
      ctx.notify(
        outcome === "executed" ? "success" : "info",
        outcome === "executed"
          ? `Committed "${act.label}".`
          : `Queued "${act.label}" in Approval Inbox.`,
      );
      ctx.emitChanged();
      await load();
    }

    async function dismissProposedAction(ext: ExtractionDoc, act: ProposedAction) {
      await ctx.invokeCommand("files.record_action_outcome", {
        request_key: crypto.randomUUID(),
        project_id: ctx.projectId,
        extraction_id: ext.extraction_id,
        action_id: act.action_id,
        outcome: "dismissed",
      });
      ctx.notify("info", `Dismissed "${act.label}".`);
      await load();
    }

    function openItemEvidence(refId: string) {
      if (ctx.openEvidence) {
        ctx.openEvidence(refId);
      } else if (refId.startsWith("art_")) {
        window.open(ctx.getArtifactUrl(refId), "_blank", "noopener");
      }
    }

    function askAgentAbout(item: FileItem) {
      ctx.askCopilot?.({
        prompt: `Inspect ${item.filename} (${item.artifact_id}), transcribe key details with explicit confidence and any ambiguities, cross-check against existing project records, and stage a provenance-backed extraction proposal if appropriate.`,
        artifactIds: [item.artifact_id],
        autoSend: false,
      });
    }

    function ensureTextPreviewLoaded(artifactId: string) {
      if (previewTextCache.has(artifactId) || previewTextInFlight.has(artifactId)) return;
      previewTextInFlight.add(artifactId);
      void ctx
        .invokeCommand<{
          text?: string;
          media_type?: string;
          has_text_layer?: boolean;
          needs_vision_ocr?: boolean;
          artifact?: { filename?: string; media_type?: string };
        }>("artifacts.inspect", {
          project_id: ctx.projectId,
          artifact_id: artifactId,
          include_image: false,
          max_text_bytes: 16384,
        })
        .then((res) => {
          previewTextInFlight.delete(artifactId);
          if (destroyed) return;
          const r = res.result;
          previewTextCache.set(artifactId, {
            text: typeof r?.text === "string" ? r.text : "",
            mediaType: String(r?.media_type ?? r?.artifact?.media_type ?? ""),
            filename: String(r?.artifact?.filename ?? artifactId),
            hasTextLayer: r?.has_text_layer,
            needsVisionOcr: r?.needs_vision_ocr,
          });
          render();
        })
        .catch(() => {
          previewTextInFlight.delete(artifactId);
        });
    }

    function renderEditForm(item: FileItem): HTMLElement {
      return form(
        "Save Metadata",
        async (v) => {
          await ctx.invokeCommand("files.update_item", {
            request_key: crypto.randomUUID(),
            project_id: ctx.projectId,
            artifact_id: item.artifact_id,
            source_kind: v.source_kind || item.source_kind,
            triage_status: v.triage_status || item.triage_status,
            caption: v.caption ?? "",
            captured_at: v.captured_at || null,
            tags: parseCommaList(v.tags),
            linked_refs: parseCommaList(v.linked_refs),
            ocr_text: v.ocr_text ?? "",
          });
          ctx.notify("success", `Updated ${item.filename}.`);
          editingArtifactId = null;
          ctx.emitChanged();
          await load();
        },
        select("source_kind", "Source kind", SOURCE_KIND_CHOICES, item.source_kind),
        select("triage_status", "Triage status", TRIAGE_CHOICES, item.triage_status),
        input("captured_at", "Captured date (optional)", "date", false, item.captured_at ? item.captured_at.slice(0, 10) : ""),
        input("tags", "Tags (comma-separated)", "text", false, item.tags.join(", "), "e.g. microscopy, invoice, raw-csv"),
        input("linked_refs", "Linked refs (comma-separated)", "text", false, item.linked_refs.join(", "), "rec_…, knw_…, msg_…"),
        textarea("caption", "Caption / description", false, item.caption, "Describe what this source file captures…", 2),
        textarea("ocr_text", "OCR / transcription text", false, item.ocr_text, "Paste or edit transcription…", 4),
      );
    }

    function renderLibrary(body: HTMLElement) {
      const catChips = node("div");
      catChips.className = "pp-chip-row";
      const categories: Array<[string, string]> = [
        ["", "All"],
        ["photo", "Photos"],
        ["manuscript", "Manuscripts"],
        ["document", "Documents"],
        ["dataset", "Data"],
        ["audio", "Audio"],
      ];
      for (const [val, lbl] of categories) {
        const b = button(lbl, () => {
          kindFilter = val;
          render();
        });
        b.className = `pp-chip-btn${kindFilter === val ? " is-active" : ""}`;
        catChips.append(b);
      }

      const searchLbl = input("q", "Search", "search", false, query, "Filter by filename, caption, OCR text, or tag…");
      const searchEl = searchLbl.querySelector<HTMLInputElement>("input")!;
      searchEl.addEventListener("input", () => {
        query = searchEl.value;
        scheduleLoad();
      });

      const sortSelWrap = select(
        "sort_by",
        "Sort by",
        [
          ["captured_at", "Captured date"],
          ["created_at", "Upload date"],
        ],
        sortBy,
      );
      const sortSel = sortSelWrap.querySelector<HTMLSelectElement>("select")!;
      sortSel.addEventListener("change", () => {
        sortBy = sortSel.value === "created_at" ? "created_at" : "captured_at";
        void load();
      });

      const filterRow = row(searchLbl, sortSelWrap);
      filterRow.classList.add("fl-filter-row");
      body.append(section(catChips, filterRow));

      const visible = items.filter((it) => !kindFilter || it.source_kind === kindFilter);
      if (visible.length === 0) {
        const empty = section(
          domEl(doc, "p", {
            className: "empty-note",
            text: items.length === 0 && ctx.asOf ? "No files at this time." : items.length === 0
              ? "No raw files uploaded yet. Drop photos, scans, PDFs, or CSVs above to populate the project library."
              : "No files match the active filter.",
          }),
        );
        body.append(empty);
        return;
      }

      const grid = node("div");
      grid.className = "fl-grid";
      for (const item of visible) {
        const card = node("article");
        card.className = "fl-item";
        card.dataset.testid = `file-card-${item.artifact_id}`;

        const thumbBtn = button("", () => openItemEvidence(item.artifact_id));
        thumbBtn.className = "fl-thumb-btn";
        thumbBtn.title = `Preview ${item.filename}`;
        if (isImageMedia(item.media_type, item.filename)) {
          const img = doc.createElement("img");
          img.src = ctx.getArtifactUrl(item.artifact_id);
          img.alt = item.filename;
          img.loading = "lazy";
          if (item.media_type.toLowerCase().includes("svg") || item.filename.toLowerCase().endsWith(".svg")) {
            img.className = "is-svg";
          }
          thumbBtn.replaceChildren(img);
        } else {
          const badge = domEl(doc, "span", {
            className: "fl-thumb-kind",
            text: KIND_LABELS[item.source_kind] ?? item.source_kind,
          });
          thumbBtn.replaceChildren(badge);
        }

        const title = domEl(doc, "div", { className: "fl-item-title", text: item.filename });
        const metaLine = domEl(doc, "div", {
          className: "fl-item-meta",
          text: [
            item.captured_at ? item.captured_at.slice(0, 10) : item.created_at.slice(0, 10),
            formatBytes(item.size_bytes),
            TRIAGE_LABELS[item.triage_status] ?? item.triage_status,
          ]
            .filter(Boolean)
            .join(" · "),
        });

        const captionEl = item.caption
          ? domEl(doc, "small", { text: item.caption.slice(0, 140) })
          : null;

        const chips = node("div");
        chips.className = "pp-chip-row";
        const kindChip = domEl(doc, "span", {
          className: "pp-chip is-teal",
          text: KIND_LABELS[item.source_kind] ?? item.source_kind,
        });
        chips.append(kindChip);
        for (const t of item.tags.slice(0, 3)) {
          chips.append(domEl(doc, "span", { className: "pp-chip", text: `#${t}` }));
        }

        const actions = node("div");
        actions.className = "pp-actions-inline";
        const previewBtn = button("Preview", () => openItemEvidence(item.artifact_id));
        previewBtn.className = "pp-btn-sm";
        actions.append(previewBtn);
        if (ctx.askCopilot) {
          const askBtn = button("Ask Agent", () => askAgentAbout(item));
          askBtn.className = "pp-btn-sm";
          actions.append(askBtn);
        }
        if (canWrite()) {
          const editBtn = button("Triage", () => {
            activeTab = "triage";
            triageFilter = item.triage_status;
            editingArtifactId = item.artifact_id;
            render();
          });
          editBtn.className = "pp-btn-sm";
          actions.append(editBtn);
        }

        card.append(thumbBtn, title, metaLine, ...(captionEl ? [captionEl] : []), chips, actions);
        grid.append(card);
      }
      body.append(grid);
    }

    function renderTriage(body: HTMLElement) {
      const chipRow = node("div");
      chipRow.className = "pp-chip-row";
      for (const [val, lbl] of TRIAGE_CHOICES) {
        const cnt = items.filter((i) => i.triage_status === val).length;
        const b = button(`${lbl} (${cnt})`, () => {
          triageFilter = val;
          render();
        });
        b.className = `pp-chip-btn${triageFilter === val ? " is-active" : ""}`;
        chipRow.append(b);
      }
      body.append(section(chipRow));

      const visible = items.filter((i) => i.triage_status === triageFilter);
      if (visible.length === 0) {
        body.append(
          section(
            domEl(doc, "p", {
              className: "empty-note",
              text: `No files in "${TRIAGE_LABELS[triageFilter] ?? triageFilter}".`,
            }),
          ),
        );
        return;
      }

      for (const item of visible) {
        const isEditing = editingArtifactId === item.artifact_id;
        const actions = node("div");
        actions.className = "pp-actions-inline";
        const prevBtn = button("Preview", () => openItemEvidence(item.artifact_id));
        prevBtn.className = "pp-btn-sm";
        actions.append(prevBtn);
        if (canWrite() && isImageMedia(item.media_type, item.filename)) {
          const ocrBtn = button("Inspect / OCR", () => runOcrInspect(item));
          ocrBtn.className = "pp-btn-sm";
          actions.append(ocrBtn);
        }
        if (ctx.askCopilot) {
          const askBtn = button("Ask Agent", () => askAgentAbout(item));
          askBtn.className = "pp-btn-sm";
          actions.append(askBtn);
        }
        if (canWrite()) {
          const editBtn = button(isEditing ? "Close" : "Edit & Link", () => {
            editingArtifactId = isEditing ? null : item.artifact_id;
            render();
          });
          editBtn.className = "pp-btn-sm";
          actions.append(editBtn);
        }

        const head = node(
          "div",
          node(
            "div",
            node("h3", item.filename),
            domEl(doc, "div", {
              className: "pp-card-meta",
              text: `${item.artifact_id} · ${item.media_type} · ${formatBytes(item.size_bytes)}${item.captured_at ? ` · captured ${item.captured_at.slice(0, 10)}` : ""}`,
            }),
          ),
          actions,
        );
        head.className = "pp-card-head";

        const card = section(head);
        if (item.caption) card.append(node("p", item.caption));
        if (item.ocr_text) {
          card.append(
            details(
              `OCR / Transcription${item.ocr_model ? ` (${item.ocr_model})` : ""}`,
              domEl(doc, "pre", { className: "fl-pre", text: item.ocr_text }),
            ),
          );
        }
        if (isEditing && canWrite()) {
          card.append(renderEditForm(item));
        }
        body.append(card);
      }
    }

    function renderExtractions(body: HTMLElement) {
      const chipRow = node("div");
      chipRow.className = "pp-chip-row";
      const statuses: Array<[string, string]> = [
        ["", "All"],
        ["pending", "Pending"],
        ["partial", "Partial"],
        ["completed", "Completed"],
        ["dismissed", "Dismissed"],
      ];
      for (const [val, lbl] of statuses) {
        const cnt = val ? extractions.filter((e) => e.status === val).length : extractions.length;
        const b = button(`${lbl} (${cnt})`, () => {
          extractionFilter = val;
          render();
        });
        b.className = `pp-chip-btn${extractionFilter === val ? " is-active" : ""}`;
        chipRow.append(b);
      }
      body.append(section(chipRow));

      const visible = extractions.filter((e) => !extractionFilter || e.status === extractionFilter);
      if (visible.length === 0) {
        body.append(
          section(
            domEl(doc, "p", {
              className: "empty-note",
              text: "No extraction proposals yet. Ask Co-Pilot to inspect raw files and stage a proposal.",
            }),
          ),
        );
        return;
      }

      const activeExt =
        visible.find((e) => e.extraction_id === selectedExtractionId) ?? visible[0]!;

      const listSec = section(node("h3", `Proposals (${visible.length})`));
      const listWrap = node("div");
      listWrap.className = "fl-prop-list";
      for (const ext of visible) {
        const rowBtn = button("", () => {
          selectedExtractionId = ext.extraction_id;
          selectedPreviewRef =
            ext.source_refs.find((r) => r.startsWith("art_")) ?? ext.source_refs[0] ?? null;
          render();
        });
        rowBtn.className = `fl-list-row${ext.extraction_id === activeExt.extraction_id ? " is-active" : ""}`;
        rowBtn.replaceChildren(
          domEl(doc, "strong", { text: ext.title }),
          domEl(doc, "span", {
            className: "fl-item-meta",
            text: `${ext.status} · ${ext.findings.length} finding(s) · ${ext.proposed_actions.length} action(s) · ${ext.created_at.slice(0, 10)}`,
          }),
        );
        listWrap.append(rowBtn);
      }
      listSec.append(listWrap);

      const detailHead = node(
        "div",
        node(
          "div",
          node("h3", activeExt.title),
          domEl(doc, "div", {
            className: "pp-card-meta",
            text: `${activeExt.extraction_id} · by ${activeExt.created_by} · ${activeExt.status}`,
          }),
        ),
        node("mark", activeExt.status),
      );
      detailHead.className = "pp-card-head";

      const refRow = node("div");
      refRow.className = "pp-chip-row";
      for (const refId of activeExt.source_refs) {
        const rb = button(refId, () => {
          selectedPreviewRef = refId;
          render();
        });
        rb.className = `pp-chip-btn${selectedPreviewRef === refId ? " is-active" : ""}`;
        rb.style.fontFamily = "var(--font-mono, ui-monospace, monospace)";
        refRow.append(rb);
      }

      const detailSec = section(detailHead);
      if (activeExt.summary) detailSec.append(node("p", activeExt.summary));
      detailSec.append(refRow);

      const findingsHead = domEl(doc, "h3", {
        text: `Findings (${activeExt.findings.length})`,
        style: "margin-top:14px",
      });
      detailSec.append(findingsHead);
      for (const f of activeExt.findings) {
        const fDiv = node("div");
        fDiv.className = "fl-finding";
        const top = node("div");
        top.className = "pp-chip-row";
        const confMark = node("mark", `${f.confidence} confidence`);
        confMark.className =
          f.confidence === "high" ? "" : f.confidence === "medium" ? "warn" : "danger";
        top.append(confMark);
        if (f.field_hint) {
          top.append(domEl(doc, "span", { className: "pp-chip", text: f.field_hint }));
        }
        if (f.evidence_ref) {
          const er = button(f.region ? `${f.evidence_ref} (${f.region})` : f.evidence_ref, () => {
            selectedPreviewRef = f.evidence_ref!;
            render();
          });
          er.className = "pp-chip-btn";
          er.style.fontFamily = "var(--font-mono, ui-monospace, monospace)";
          top.append(er);
        }
        fDiv.append(top, domEl(doc, "div", { text: f.statement }));
        if (f.evidence_quote) {
          fDiv.append(domEl(doc, "div", { className: "fl-quote", text: f.evidence_quote }));
        }
        if (f.ambiguity_flag) {
          fDiv.append(
            domEl(doc, "div", {
              className: "fl-ambiguity",
              text: `Ambiguity: ${f.ambiguity_flag}`,
            }),
          );
        }
        detailSec.append(fDiv);
      }

      const actionsHead = domEl(doc, "h3", {
        text: `Proposed Actions (${activeExt.proposed_actions.length})`,
        style: "margin-top:16px",
      });
      detailSec.append(actionsHead);
      if (activeExt.proposed_actions.length === 0) {
        detailSec.append(domEl(doc, "small", { text: "No write actions proposed (read-only synthesis)." }));
      } else {
        for (const act of activeExt.proposed_actions) {
          const aRow = node("div");
          aRow.className = "fl-action-row";
          const aTop = node("div");
          aTop.className = "pp-card-head";
          const left = node(
            "div",
            domEl(doc, "strong", { text: act.label }),
            domEl(doc, "div", {
              className: "pp-card-meta",
              text: `${act.operation_spec_id}${act.operation_id ? ` · ${act.operation_id}` : ""}`,
            }),
          );
          const right = node("div");
          right.className = "pp-actions-inline";
          right.append(node("mark", act.status));
          if (act.status === "pending" && canWrite()) {
            const commitBtn = button("Preview & Commit", () => executeProposedAction(activeExt, act), true);
            commitBtn.className = "primary pp-btn-sm";
            const dismissBtn = button("Dismiss", () => dismissProposedAction(activeExt, act));
            dismissBtn.className = "pp-btn-sm";
            right.append(commitBtn, dismissBtn);
          }
          aTop.append(left, right);
          aRow.append(aTop);
          if (act.rationale) {
            aRow.append(domEl(doc, "small", { text: act.rationale }));
          }
          aRow.append(
            details(
              "Payload preview",
              domEl(doc, "pre", { className: "fl-pre", text: JSON.stringify(act.payload, null, 2) }),
            ),
          );
          detailSec.append(aRow);
        }
      }

      const leftCol = node("div");
      leftCol.className = "page-body";
      leftCol.append(listSec, detailSec);

      const previewSec = section();
      previewSec.classList.add("fl-preview-card");
      const previewRef = selectedPreviewRef ?? activeExt.source_refs[0] ?? null;
      const previewHead = node(
        "div",
        node("h3", "Source Evidence"),
        previewRef
          ? (() => {
              const btn = button("Open Drawer", () => openItemEvidence(previewRef));
              btn.className = "pp-btn-sm";
              return btn;
            })()
          : null,
      );
      previewHead.className = "pp-card-head";
      previewSec.append(previewHead);

      if (!previewRef) {
        previewSec.append(domEl(doc, "p", { className: "empty-note", text: "Select a source reference to compare." }));
      } else if (previewRef.startsWith("art_")) {
        const matched = items.find((i) => i.artifact_id === previewRef);
        const mt = matched?.media_type ?? "";
        const fn = matched?.filename ?? previewRef;
        previewSec.append(domEl(doc, "div", { className: "pp-card-meta", text: `${fn} · ${previewRef}` }));
        const url = ctx.getArtifactUrl(previewRef);
        if (isImageMedia(mt, fn)) {
          const img = doc.createElement("img");
          img.className = "fl-preview-img";
          img.src = url;
          img.alt = fn;
          previewSec.append(img);
        } else if (mt === "application/pdf" || fn.toLowerCase().endsWith(".pdf")) {
          // Avoid embedding native PDF plugin iframes inside narrow Shadow DOM grid columns
          // (Chromium PDFium OOPIF can paint offset past Shadow DOM clip bounds).
          // Render the extracted text layer side-by-side and offer full-width Drawer / new-tab access.
          const cached = previewTextCache.get(previewRef);
          const openLink = doc.createElement("a");
          openLink.className = "fl-pdf-link";
          openLink.href = url;
          openLink.target = "_blank";
          openLink.rel = "noopener noreferrer";
          openLink.textContent = "Open PDF in new tab ↗";
          const statusTxt = !cached
            ? "PDF · Extracting text layer…"
            : cached.needsVisionOcr
              ? "PDF · Image-only scan (needs visual OCR)"
              : `PDF · ${cached.text.length.toLocaleString()} chars extracted`;
          const bar = node(
            "div",
            domEl(doc, "span", { className: "fl-item-meta", text: statusTxt }),
            openLink,
          );
          bar.className = "fl-pdf-bar";
          previewSec.append(bar);
          if (!cached) {
            ensureTextPreviewLoaded(previewRef);
          } else if (cached.text) {
            previewSec.append(domEl(doc, "pre", { className: "fl-pre", text: cached.text }));
          } else {
            previewSec.append(
              domEl(doc, "p", {
                className: "empty-note",
                text: "No embedded text layer in this PDF. Click \"Open Drawer\" or \"Open PDF in new tab\" to inspect the scanned pages visually.",
              }),
            );
          }
        } else if (mt.startsWith("audio/")) {
          const audio = doc.createElement("audio");
          audio.controls = true;
          audio.src = url;
          audio.style.width = "100%";
          previewSec.append(audio);
        } else {
          const cached = previewTextCache.get(previewRef);
          if (cached) {
            previewSec.append(
              domEl(doc, "pre", {
                className: "fl-pre",
                text: cached.text || "Binary or empty artifact.",
              }),
            );
          } else {
            ensureTextPreviewLoaded(previewRef);
            previewSec.append(domEl(doc, "p", { className: "empty-note", text: "Loading text preview…" }));
          }
        }
        if (matched?.ocr_text) {
          previewSec.append(
            details("Saved OCR text", domEl(doc, "pre", { className: "fl-pre", text: matched.ocr_text })),
          );
        }
      } else {
        previewSec.append(
          domEl(doc, "p", {
            className: "empty-note",
            text: `External reference ${previewRef}. Click "Open Drawer" to inspect.`,
          }),
        );
      }

      const split = node("div", leftCol, previewSec);
      split.className = "fl-split";
      body.append(split);
    }

    function render() {
      const pendingExtractions = extractions.filter(
        (e) => e.status === "pending" || e.status === "partial",
      ).length;

      const fileInput = doc.createElement("input");
      fileInput.type = "file";
      fileInput.multiple = true;
      fileInput.className = "fl-drop-input";
      fileInput.addEventListener("change", () => {
        const files = fileInput.files ? Array.from(fileInput.files) : [];
        fileInput.value = "";
        void handleUploadFiles(files);
      });

      const headerActions = node("div");
      headerActions.className = "pp-actions-inline";
      if (canWrite()) {
        const upBtn = button(uploading ? "Uploading…" : "+ Upload Files", () => fileInput.click(), true);
        upBtn.disabled = uploading;
        upBtn.dataset.testid = "files-upload-btn";
        headerActions.append(upBtn, fileInput);
      }

      const header = node(
        "header",
        node(
          "div",
          node("h1", "Files & Raw Evidence"),
          node("p", ctx.asOf ? (ctx.language?.preferences.ui==="zh-CN"?"仅显示当时已存档或有相同 SHA-256 的带日期附件。":"Verified uploads and dated attachments at this time.") : "SHA-256 verified project media, handwritten scans, PDFs, datasets, and provenance-backed AI extraction proposals."),
        ),
        headerActions,
      );

      const nav = node("nav");
      const tabs: Array<["library" | "triage" | "extractions", string]> = [
        ["library", `Library (${counts.total})`],
        ["triage", `Triage (${counts.inbox})`],
        ["extractions", `Extractions (${pendingExtractions})`],
      ];
      for (const [id, lbl] of tabs) {
        if(ctx.asOf && id!=="library")continue;
        const tb = button(lbl, () => {
          activeTab = id;
          render();
        }, activeTab === id);
        tb.dataset.testid = `files-tab-${id}`;
        nav.append(tb);
      }

      const body = node("div");
      body.className = "page-body";
      body.dataset.testid = "domain-files-view";

      body.append(
        tiles({
          "Total files": counts.total,
          Inbox: counts.inbox,
          "Triaged / linked": counts.extracted + counts.linked,
          "Open extractions": pendingExtractions,
        }),
      );

      if (canWrite() && activeTab !== "extractions") {
        const drop = node(
          "div",
          domEl(doc, "span", {
            className: "muted",
            text: "Drag and drop photos, manuscript scans, PDFs, CSVs, or audio files here (max 25 MB each).",
          }),
          button("Choose Files", () => fileInput.click()),
        );
        drop.className = "fl-drop";
        drop.addEventListener("dragover", (ev) => {
          ev.preventDefault();
          drop.classList.add("is-over");
        });
        drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
        drop.addEventListener("drop", (ev) => {
          ev.preventDefault();
          drop.classList.remove("is-over");
          const files = ev.dataTransfer?.files ? Array.from(ev.dataTransfer.files) : [];
          void handleUploadFiles(files);
        });
        body.append(drop);
      }

      if (activeTab === "library") renderLibrary(body);
      else if (activeTab === "triage") renderTriage(body);
      else renderExtractions(body);

      root.replaceChildren(header, nav, errorBanner, body);
    }

    render();
    void load();

    return {
      update(nextCtx) {
        const reload = nextCtx.projectId !== ctx.projectId || nextCtx.orgId !== ctx.orgId;
        ctx = nextCtx;
        if (reload) {
          editingArtifactId = null;
          selectedExtractionId = null;
          selectedPreviewRef = null;
          previewTextCache.clear();
          void load();
        } else {
          render();
        }
      },
      unmount() {
        destroyed = true;
        if (searchTimer) clearTimeout(searchTimer);
        root.replaceChildren();
      },
    };
  },
};

export default page;
