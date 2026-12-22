import {
  controls,
  readingView,
  humanizePluginError,
  mountInShadowDom,
  PROJECT_PAGE_CSS,
  type DomPageDefinition,
  type PluginArtifactMeta,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";
import { messages } from "./messages.js";

type KnowledgeHistoryEntry = {
  revision: number;
  action: string;
  at: string;
  by: string;
  note?: string;
};

type KnowledgeClaim = {
  statement: string;
  status: string;
  evidence?: string;
};

type KnowledgeMaterial = {
  artifact_id: string;
  filename: string;
  media_type?: string;
  sha256?: string;
};

type KnowledgeNote = {
  note_id: string;
  title: string;
  body: string;
  category?: string;
  maturity?: "scratch" | "draft" | "curated";
  promoted_from_id?: string | null;
  promoted_to_refs?: string[];
  epistemic_status?: string | null;
  claims?: KnowledgeClaim[];
  materials?: KnowledgeMaterial[];
  pinned?: boolean;
  archived?: boolean;
  recorded_at?: string | null;
  captured_at?: string | null;
  revision?: number;
  tags?: string[];
  linked_refs?: string[];
  created_by?: string;
  updated_by?: string;
  created_at?: string;
  updated_at?: string;
  history?: KnowledgeHistoryEntry[];
};

const CATEGORY_CHOICES: readonly (readonly [string, string])[] = [
  ["methodology", "Methodology"],
  ["observation", "Observation"],
  ["literature", "Literature"],
  ["sop", "SOP"],
  ["troubleshooting", "Troubleshooting"],
  ["decision", "Decision"],
];

const EPISTEMIC_CHOICES: readonly (readonly [string, string])[] = [
  ["", "Unclassified"],
  ["empirical_fact", "Empirical fact"],
  ["suspended_hypothesis", "Suspended hypothesis"],
  ["pending_retest", "Pending retest"],
  ["refuted", "Refuted"],
  ["protocol_rule", "Protocol rule"],
];

const EPISTEMIC_LABELS: Record<string, string> = Object.fromEntries(
  EPISTEMIC_CHOICES.filter(([k]) => Boolean(k)),
);

const CATEGORY_LABELS: Record<string, string> = Object.fromEntries(CATEGORY_CHOICES);

const KNOWLEDGE_CSS = [
  PROJECT_PAGE_CSS,
  ".kn-claims{margin-top:12px;border-top:1px solid var(--border-subtle,rgba(24,24,27,.09));padding-top:8px}",
  ".kn-claims-title{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--text-muted,#71717a);margin-bottom:4px}",
  ".kn-claim-row{display:flex;align-items:flex-start;gap:10px;padding:6px 0;border-bottom:1px solid rgba(24,24,27,.055);font-size:13px;line-height:1.45}",
  ".kn-claim-row:last-child{border-bottom:0;padding-bottom:0}",
  ".kn-claim-badge{flex:0 0 auto;margin-top:1px}",
  ".kn-claim-text{min-width:0;color:var(--text-primary,#18181b)}",
  ".kn-claim-ev{display:block;font-size:12px;color:var(--text-muted,#71717a);margin-top:2px}",
  ".kn-media-grid{display:flex;flex-wrap:wrap;gap:14px;margin-top:12px;border-top:1px solid var(--border-subtle,rgba(24,24,27,.09));padding-top:10px}",
  ".kn-media-fig{margin:0;max-width:280px}",
  ".kn-media-fig img{display:block;max-width:260px;max-height:180px;width:auto;height:auto;background:var(--paper-warm,#fcfbf9);border:1px solid var(--border-subtle,rgba(24,24,27,.09));border-radius:6px}",
  ".kn-media-fig figcaption{margin-top:4px;font:500 11.5px/1.35 var(--font-mono,ui-monospace,monospace);color:var(--text-muted,#71717a);overflow-wrap:anywhere}",
  ".kn-jot{background:var(--paper-warm,#fcfbf9);border:1px solid var(--border-subtle,rgba(24,24,27,.1));border-radius:var(--radius-md,12px);padding:12px 14px;display:flex;flex-direction:column;gap:8px}",
  ".kn-jot textarea{min-height:54px;background:var(--bg-surface,#fff)}",
  ".kn-jot-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}",
].join("");

function epistemicMarkClass(status?: string | null): string {
  if (status === "empirical_fact") return "";
  if (status === "suspended_hypothesis" || status === "pending_retest") return "warn";
  if (status === "refuted") return "danger";
  return "neutral";
}

function parseClaimLines(raw?: string): KnowledgeClaim[] {
  const aliasMap: Record<string, string> = {
    fact: "empirical_fact",
    empirical: "empirical_fact",
    empirical_fact: "empirical_fact",
    hypothesis: "suspended_hypothesis",
    hyp: "suspended_hypothesis",
    suspended: "suspended_hypothesis",
    suspended_hypothesis: "suspended_hypothesis",
    retest: "pending_retest",
    pending: "pending_retest",
    pending_retest: "pending_retest",
    refuted: "refuted",
    false: "refuted",
    rule: "protocol_rule",
    protocol_rule: "protocol_rule",
  };
  return (raw ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split("|").map((p) => p.trim());
      if (parts.length >= 2) {
        const mapped = aliasMap[parts[0]!.toLowerCase().replace(/\s+/g, "_")];
        if (mapped) {
          return {
            status: mapped,
            statement: parts[1]!,
            ...(parts[2] ? { evidence: parts.slice(2).join(" | ") } : {}),
          };
        }
      }
      return { status: "empirical_fact", statement: line };
    })
    .filter((c) => Boolean(c.statement));
}

function formatClaimLines(claims?: KnowledgeClaim[]): string {
  const shortTag: Record<string, string> = {
    empirical_fact: "FACT",
    suspended_hypothesis: "HYPOTHESIS",
    pending_retest: "RETEST",
    refuted: "REFUTED",
    protocol_rule: "RULE",
  };
  return (claims ?? [])
    .map((c) => {
      const tag = shortTag[c.status] ?? "FACT";
      return c.evidence ? `${tag} | ${c.statement} | ${c.evidence}` : `${tag} | ${c.statement}`;
    })
    .join("\n");
}

function refTargetView(ref: string): string | null {
  const clean = ref.trim();
  const last = clean.includes("/") ? clean.slice(clean.lastIndexOf("/") + 1) : clean;
  if (last.startsWith("knw_")) return "project_knowledge";
  if (last.startsWith("mtg_")) return "project_meetings";
  if (last.startsWith("msg_") || last.startsWith("thd_")) return "project_correspondence";
  if (last.startsWith("art_") || last.startsWith("ext_")) return "project_files";
  if (last.startsWith("stock_")) return "project_inventory";
  if (last.startsWith("rec_") || last.startsWith("snp_")) return "project_records";
  if (last.startsWith("ana_")) return "project_analysis";
  if (last.startsWith("fund_") || last.startsWith("claim_") || last.startsWith("pay_")) return "project_finance";
  if (last.startsWith("op_")) return "approvals";
  if (last.startsWith("zon_") || last.startsWith("zone_") || last.startsWith("slot_")) return "project_spatial_layout";
  return null;
}

function isImageMaterial(m: KnowledgeMaterial): boolean {
  if (m.media_type && m.media_type.toLowerCase().startsWith("image/")) return true;
  return /\.(png|jpe?g|gif|webp|svg)$/i.test(m.filename || "");
}

function parseCommaList(raw?: string): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/knowledge",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root } = mountInShadowDom(container, KNOWLEDGE_CSS, () => {});
    let ctx: PluginPageContext = initialCtx;
    const msg = (key: string) => ctx.language?.t(key, key, messages) ?? key;
    const title = (text: string) => ctx.language?.display("title", text) ?? text;
    let destroyed = false;
    let seq = 0;
    let notes: KnowledgeNote[] = [];
    let maturityCounts = { curated: 0, draft: 0, scratch: 0, all: 0 };
    let activeMaturity: "curated" | "draft" | "scratch" | "all" = "curated";
    let query = "";
    let activeTag = "";
    let activeCategory = "";
    let activeEpistemic = "";
    let showArchived = false;
    let showAllTags = false;
    let editingNoteId: string | null = null;
    let showNewForm = false;
    let draftMaterials: Array<PluginArtifactMeta | KnowledgeMaterial> = [];
    let editMaterials: Array<PluginArtifactMeta | KnowledgeMaterial> = [];
    let jotBody = "";
    let jotRefs = "";
    let jotMaterials: Array<PluginArtifactMeta | KnowledgeMaterial> = [];
    let jotSaving = false;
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
    const { node, section, button, form, input, textarea, select, tiles, row, details, markdown } = ui;

    const canWrite = () => {
      const role = ctx.capabilities?.role;
      const grant = ctx.capabilities?.domain_grants?.["plugin:airalogy.knowledge"];
      if (role === "viewer" || grant === "read" || grant === "none") return false;
      return true;
    };

    async function load() {
      const current = ++seq;
      if (!ctx.projectId) {
        notes = [];
        render();
        return;
      }
      errorBanner.textContent = "";
      try {
        const payload: Record<string, unknown> = {
          project_id: ctx.projectId,
          maturity: activeMaturity,
          include_archived: showArchived,
        };
        if (query.trim()) payload.query = query.trim();
        if (activeTag.trim()) payload.tag = activeTag.trim();
        if (activeCategory.trim()) payload.category = activeCategory.trim();
        if (activeEpistemic.trim()) payload.epistemic_status = activeEpistemic.trim();
        const res = await ctx.invokeCommand<{
          items: KnowledgeNote[];
          counts?: typeof maturityCounts;
        }>("knowledge.search", payload);
        if (destroyed || current !== seq) return;
        notes = res.result?.items ?? [];
        if (res.result?.counts) maturityCounts = res.result.counts;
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

    function buildAttachmentUploader(
      getList: () => Array<PluginArtifactMeta | KnowledgeMaterial>,
      setList: (next: Array<PluginArtifactMeta | KnowledgeMaterial>) => void,
    ): HTMLElement {
      const wrap = node("div");
      wrap.className = "pp-span-full";
      const fileLbl = input("upload_artifact", "Attach Evidence / Sketch (SHA-256 verified)", "file", false);
      const fileEl = fileLbl.querySelector<HTMLInputElement>("input")!;
      const chipsWrap = node("div");
      chipsWrap.className = "pp-chip-row";
      chipsWrap.style.marginTop = "6px";
      const drawChips = () => {
        chipsWrap.replaceChildren(
          ...getList().map((m) => {
            const rm = button(`${m.filename} ×`, () => {
              setList(getList().filter((item) => item.artifact_id !== m.artifact_id));
              drawChips();
            });
            rm.className = "pp-chip-btn";
            rm.title = `Remove ${m.filename}`;
            return rm;
          }),
        );
      };
      drawChips();
      fileEl.addEventListener("change", async () => {
        const f = fileEl.files?.[0];
        if (!f) return;
        try {
          const meta = await ctx.uploadArtifact(f, ctx.orgId, ctx.projectId);
          setList([...getList(), meta]);
          ctx.notify("success", `Uploaded ${meta.filename}.`);
          drawChips();
        } catch (err) {
          report(err);
        } finally {
          fileEl.value = "";
        }
      });
      wrap.append(fileLbl, chipsWrap);
      return wrap;
    }

    function render() {
      const allTags = [...new Set(notes.flatMap((n) => n.tags ?? []))].sort();
      const pinnedCount = notes.filter((n) => n.pinned && !n.archived).length;
      const activeCount = notes.filter((n) => !n.archived).length;

      const headerActions = node("div");
      headerActions.className = "pp-actions-inline";
      if (canWrite()) {
        const addBtn = button(
          showNewForm ? msg("Close Form") : msg("+ Add Knowledge Note"),
          () => {
            showNewForm = !showNewForm;
            editingNoteId = null;
            render();
          },
          !showNewForm,
        );
        addBtn.dataset.testid = "new-note-btn";
        headerActions.append(addBtn);
      }

      const header = node(
        "header",
        node(
          "div",
          node("h1", msg("Knowledge")),
          node("p", msg("Curated methodology rules, observations, literature notes, and revisioned lab references.")),
        ),
        headerActions,
      );

      const body = node("div");
      body.className = "page-body";
      body.setAttribute("data-testid", "domain-knowledge-view");

      body.append(
        tiles({
          [msg("Active notes")]: activeCount,
          [msg("Pinned")]: pinnedCount,
          [msg("Tags")]: allTags.length,
        }),
      );

      const nav = node("nav");
      const matTabs: Array<["curated" | "draft" | "scratch" | "all", string]> = [
        ["curated", `${msg("Curated")} (${maturityCounts.curated})`],
        ["draft", `${msg("Drafts")} (${maturityCounts.draft})`],
        ["scratch", `${msg("Scratch")} (${maturityCounts.scratch})`],
        ["all", `${msg("All")} (${maturityCounts.all})`],
      ];
      for (const [mKey, mLbl] of matTabs) {
        const tb = button(
          mLbl,
          () => {
            activeMaturity = mKey;
            void load();
          },
          activeMaturity === mKey,
        );
        tb.dataset.testid = `knowledge-tab-${mKey}`;
        nav.append(tb);
      }
      body.append(nav);

      if (canWrite()) {
        const jotWrap = node("div");
        jotWrap.className = "kn-jot";
        jotWrap.dataset.testid = "knowledge-quick-jot";
        const jotArea = doc.createElement("textarea");
        jotArea.rows = 2;
        jotArea.value = jotBody;
        jotArea.placeholder = msg("Quick jot — capture a raw thought, hunch, or observation without a title (Cmd/Ctrl+Enter to save as Scratch)…");
        jotArea.addEventListener("input", () => {
          jotBody = jotArea.value;
        });
        const submitJot = async () => {
          const text = jotBody.trim();
          if (!text || jotSaving) return;
          jotSaving = true;
          try {
            await ctx.invokeCommand("knowledge.capture_scratch", {
              request_key: crypto.randomUUID(),
              project_id: ctx.projectId,
              body: text,
              artifact_ids: jotMaterials.map((m) => m.artifact_id),
              linked_refs: parseCommaList(jotRefs),
            });
            jotBody = "";
            jotRefs = "";
            jotMaterials = [];
            ctx.notify("success", "Captured scratch jot.");
            if (activeMaturity === "curated") activeMaturity = "scratch";
            ctx.emitChanged();
            await load();
          } catch (err) {
            report(err);
          } finally {
            jotSaving = false;
          }
        };
        jotArea.addEventListener("keydown", (ev) => {
          if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
            ev.preventDefault();
            void submitJot();
          }
        });

        const jotFileInput = doc.createElement("input");
        jotFileInput.type = "file";
        jotFileInput.style.display = "none";
        jotFileInput.addEventListener("change", async () => {
          const f = jotFileInput.files?.[0];
          jotFileInput.value = "";
          if (!f) return;
          try {
            const meta = await ctx.uploadArtifact(f, ctx.orgId, ctx.projectId);
            jotMaterials = [...jotMaterials, meta];
            render();
          } catch (err) {
            report(err);
          }
        });

        const refsInput = doc.createElement("input");
        refsInput.type = "text";
        refsInput.value = jotRefs;
        refsInput.placeholder = msg("Refs (art_…, msg_…)");
        refsInput.style.width = "180px";
        refsInput.addEventListener("input", () => {
          jotRefs = refsInput.value;
        });

        const attachBtn = button(msg("Attach"), () => jotFileInput.click());
        attachBtn.className = "pp-btn-sm";
        const jotChips = node("div");
        jotChips.className = "pp-chip-row";
        for (const m of jotMaterials) {
          const rm = button(`${m.filename} ×`, () => {
            jotMaterials = jotMaterials.filter((x) => x.artifact_id !== m.artifact_id);
            render();
          });
          rm.className = "pp-chip-btn";
          jotChips.append(rm);
        }

        const saveJotBtn = button(jotSaving ? msg("Saving…") : msg("Save Scratch"), () => submitJot(), true);
        saveJotBtn.className = "primary pp-btn-sm";
        saveJotBtn.disabled = jotSaving;
        saveJotBtn.dataset.testid = "knowledge-jot-submit";

        const jotFoot = node(
          "div",
          node("div", attachBtn, refsInput, jotFileInput),
          saveJotBtn,
        );
        jotFoot.className = "kn-jot-foot";
        (jotFoot.firstElementChild as HTMLElement).className = "pp-actions-inline";
        jotWrap.append(jotArea, ...(jotMaterials.length > 0 ? [jotChips] : []), jotFoot);
        body.append(jotWrap);
      }

      if (showNewForm && canWrite()) {
        const uploadWrap = buildAttachmentUploader(
          () => draftMaterials,
          (next) => {
            draftMaterials = next;
          },
        );
        const addForm = form(
          "Save Knowledge Note",
          async (v) => {
            const res = await ctx.invokeCommand("knowledge.add_note", {
              request_key: crypto.randomUUID(),
              project_id: ctx.projectId,
              title: v.title ?? "",
              body: v.body ?? "",
              category: v.category || "methodology",
              ...(v.epistemic_status ? { epistemic_status: v.epistemic_status } : {}),
              claims: parseClaimLines(v.claims),
              artifact_ids: draftMaterials.map((m) => m.artifact_id),
              pinned: v.pinned === "on",
              ...(v.recorded_at ? { recorded_at: v.recorded_at } : {}),
              tags: parseCommaList(v.tags),
              linked_refs: parseCommaList(v.linked_refs),
            });
            ctx.notify(
              res.status === "executed" ? "success" : "info",
              res.status === "executed" ? "Saved knowledge note." : "Note queued for approval.",
            );
            draftMaterials = [];
            showNewForm = false;
            ctx.emitChanged();
            await load();
          },
          input("title", "Title *", "text", true, "", "e.g. Selection Criteria for Experimental Plants"),
          select("category", msg("Category"), CATEGORY_CHOICES, "methodology"),
          select("epistemic_status", msg("Epistemic status"), EPISTEMIC_CHOICES, ""),
          input("recorded_at", "Date (optional)", "date", false),
          input("pinned", "Pin as baseline rule", "checkbox", false),
          input("tags", "Tags (comma-separated)", "text", false, "", "e.g. baseline, methodology, pest-watch"),
          input("linked_refs", "Linked IDs / URIs (optional)", "text", false, "", "rec_…, stock_…, mtg_…"),
          textarea(
            "body",
            "Body * (Markdown supported: *italics*, **bold**, lists, headings)",
            true,
            "",
            "Document methodology rules, field observations, or citations…",
            5,
          ),
          textarea(
            "claims",
            "Structured claims (optional · one per line: FACT | HYPOTHESIS | RETEST | REFUTED | RULE | statement | evidence)",
            false,
            "",
            "FACT | 3 of 20 intact dry peas contained internal tunnels | 1854-01-28 dissection\nHYPOTHESIS | Overwintering occurs inside dry seed | Dare not assert yet",
            3,
          ),
          uploadWrap,
        );
        const titleField = addForm.querySelector<HTMLInputElement>('input[name="title"]');
        if (titleField) titleField.dataset.testid = "note-title-input";
        const bodyField = addForm.querySelector<HTMLTextAreaElement>('textarea[name="body"]');
        if (bodyField) bodyField.dataset.testid = "note-body-input";
        const submitBtn = addForm.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (submitBtn) submitBtn.dataset.testid = "save-note-btn";

        body.append(section(node("h3", msg("New Knowledge Note")), addForm));
      }

      // Live Filter Bar
      const searchLabel = input("q", msg("Search"), "search", false, query, msg("Filter by title, body, or tag…"));
      const searchEl = searchLabel.querySelector<HTMLInputElement>("input")!;
      searchEl.addEventListener("input", () => {
        query = searchEl.value;
        scheduleLoad();
      });

      const catFilter = select(
        "cat_filter",
        msg("Category"),
        [["", msg("All categories")], ...CATEGORY_CHOICES.map(([id, label]) => [id, msg(label)] as const)],
        activeCategory,
      );
      const catSel = catFilter.querySelector<HTMLSelectElement>("select")!;
      catSel.addEventListener("change", () => {
        activeCategory = catSel.value;
        void load();
      });

      const epFilter = select(
        "ep_filter",
        msg("Epistemic status"),
        [["", msg("All statuses")], ...EPISTEMIC_CHOICES.filter(([k]) => Boolean(k)).map(([id, label]) => [id, msg(label)] as const)],
        activeEpistemic,
      );
      const epSel = epFilter.querySelector<HTMLSelectElement>("select")!;
      epSel.addEventListener("change", () => {
        activeEpistemic = epSel.value;
        void load();
      });

      const archLabel = input("show_archived", msg("Show archived"), "checkbox", false);
      const archChk = archLabel.querySelector<HTMLInputElement>("input")!;
      archChk.checked = showArchived;
      archChk.addEventListener("change", () => {
        showArchived = archChk.checked;
        void load();
      });

      const filterBar = section(row(searchLabel, catFilter, epFilter, archLabel));
      if (allTags.length > 0 || activeTag) {
        const chipRow = node("div");
        chipRow.className = "pp-chip-row";
        chipRow.style.marginTop = "10px";
        const allChip = button(
          msg("All tags"),
          () => {
            activeTag = "";
            void load();
          },
        );
        allChip.className = `pp-chip-btn${activeTag === "" ? " is-active" : ""}`;
        chipRow.append(allChip);
        const TAG_PREVIEW_LIMIT = 6;
        const visibleTags = showAllTags ? allTags : allTags.slice(0, TAG_PREVIEW_LIMIT);
        if (activeTag && !visibleTags.includes(activeTag) && allTags.includes(activeTag)) {
          visibleTags.push(activeTag);
        }
        for (const t of visibleTags) {
          const cBtn = button(`#${t}`, () => {
            activeTag = activeTag === t ? "" : t;
            void load();
          });
          cBtn.className = `pp-chip-btn${activeTag === t ? " is-active" : ""}`;
          chipRow.append(cBtn);
        }
        if (allTags.length > TAG_PREVIEW_LIMIT) {
          const moreBtn = button(
            showAllTags ? msg("Show fewer tags") : `+${allTags.length - TAG_PREVIEW_LIMIT} ${msg("more tags")}`,
            () => {
              showAllTags = !showAllTags;
              render();
            },
          );
          moreBtn.className = "pp-chip-btn";
          moreBtn.dataset.testid = "knowledge-toggle-tags-btn";
          chipRow.append(moreBtn);
        }
        filterBar.append(chipRow);
      }
      body.append(filterBar);

      if (notes.length === 0) {
        const emptySec = section(
          node("p", query || activeTag || activeCategory ? msg("No notes match the active filters.") : msg("No knowledge notes recorded yet — click '+ Add Knowledge Note' to capture baseline rules or methodology.")),
        );
        emptySec.querySelector("p")!.className = "empty-note";
        body.append(emptySec);
      } else {
        for (const n of notes) {
          const isEditing = editingNoteId === n.note_id;
          const card = section();

          const metaChips = node("div");
          metaChips.className = "pp-chip-row";
          if (n.maturity && n.maturity !== "curated") {
            const matChip = node("span", msg(n.maturity === "scratch" ? "Scratch" : "Draft"));
            matChip.className = n.maturity === "scratch" ? "pp-chip is-pin" : "pp-chip";
            metaChips.append(matChip);
          }
          if (n.epistemic_status && EPISTEMIC_LABELS[n.epistemic_status]) {
            const epMark = node("mark", msg(EPISTEMIC_LABELS[n.epistemic_status]!));
            epMark.className = epistemicMarkClass(n.epistemic_status);
            metaChips.append(epMark);
          } else if (n.pinned) {
            const pChip = node("span", msg("Pinned"));
            pChip.className = "pp-chip is-pin";
            metaChips.append(pChip);
          }
          if (n.archived) {
            const aChip = node("span", msg("Archived"));
            aChip.className = "pp-chip";
            metaChips.append(aChip);
          } else {
            const catChip = node("span", msg(CATEGORY_LABELS[n.category ?? "methodology"] ?? (n.category ?? "Methodology")));
            catChip.className = "pp-chip is-teal";
            metaChips.append(catChip);
          }

          const actions = node("div");
          actions.className = "pp-actions-inline";
          if (canWrite()) {
            if (n.maturity === "scratch" || n.maturity === "draft") {
              const nextMat = n.maturity === "scratch" ? "draft" : "curated";
              const promBtn = button(
                nextMat === "draft" ? "Promote to Draft" : "Promote to Curated",
                async () => {
                  await ctx.invokeCommand("knowledge.promote_scratch", {
                    request_key: crypto.randomUUID(),
                    project_id: ctx.projectId,
                    note_id: n.note_id,
                    target_maturity: nextMat,
                    change_note: `Promoted from ${n.maturity} to ${nextMat}`,
                  });
                  ctx.notify("success", `Promoted note to ${nextMat}.`);
                  ctx.emitChanged();
                  await load();
                },
              );
              promBtn.className = "pp-btn-sm";
              promBtn.dataset.testid = `promote-note-${n.note_id}`;
              actions.append(promBtn);
            }
            const pinBtn = button(n.pinned ? msg("Unpin") : msg("Pin"), async () => {
              await ctx.invokeCommand("knowledge.update_note", {
                request_key: crypto.randomUUID(),
                project_id: ctx.projectId,
                note_id: n.note_id,
                pinned: !n.pinned,
                change_note: n.pinned ? "Unpinned note" : "Pinned note",
              });
              ctx.notify("success", n.pinned ? "Note unpinned." : "Note pinned to top.");
              ctx.emitChanged();
              await load();
            });
            pinBtn.className = "pp-btn-sm";
            const editBtn = button(isEditing ? msg("Cancel") : msg("Edit"), () => {
              if (isEditing) {
                editingNoteId = null;
                editMaterials = [];
              } else {
                editingNoteId = n.note_id;
                editMaterials = [...(n.materials ?? [])];
              }
              render();
            });
            editBtn.className = "pp-btn-sm";
            editBtn.dataset.testid = `edit-note-${n.note_id}`;
            const archBtn = button(n.archived ? msg("Restore") : msg("Archive"), async () => {
              await ctx.invokeCommand("knowledge.archive_note", {
                request_key: crypto.randomUUID(),
                project_id: ctx.projectId,
                note_id: n.note_id,
                archived: !n.archived,
              });
              ctx.notify("success", n.archived ? "Note restored." : "Note archived.");
              ctx.emitChanged();
              await load();
            });
            archBtn.className = n.archived ? "pp-btn-sm" : "pp-btn-sm pp-btn-danger";
            actions.append(pinBtn, editBtn, archBtn);
          }

          const head = node(
            "div",
            node(
              "div",
              node("h3", title(n.title)),
              (() => {
                  const displayDate = n.recorded_at
                    ? n.recorded_at.slice(0, 10)
                    : n.updated_at
                      ? n.updated_at.slice(0, 10)
                      : "";
                  const m = node(
                    "div",
                    [
                      displayDate,
                      n.updated_by || n.created_by,
                      `v${n.revision ?? 1}`,
                      n.pinned && n.epistemic_status ? "Pinned" : "",
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  );
                m.className = "pp-card-meta";
                return m;
              })(),
            ),
            node("div", metaChips, actions),
          );
          head.className = "pp-card-head";
          const rightCluster = head.lastElementChild as HTMLElement;
          rightCluster.style.display = "flex";
          rightCluster.style.flexDirection = "column";
          rightCluster.style.alignItems = "flex-end";
          rightCluster.style.gap = "8px";
          card.append(head);

          if (isEditing) {
            const editUploadWrap = buildAttachmentUploader(
              () => editMaterials,
              (next) => {
                editMaterials = next;
              },
            );
            const editForm = form(
              "Save Revision",
              async (v) => {
                await ctx.invokeCommand("knowledge.update_note", {
                  request_key: crypto.randomUUID(),
                  project_id: ctx.projectId,
                  note_id: n.note_id,
                  title: v.title ?? n.title,
                  body: v.body ?? n.body,
                  category: v.category || n.category || "methodology",
                  epistemic_status: v.epistemic_status || null,
                  claims: parseClaimLines(v.claims),
                  artifact_ids: editMaterials.map((m) => m.artifact_id),
                  pinned: v.pinned === "on",
                  ...(v.recorded_at !== undefined ? { recorded_at: v.recorded_at || null } : {}),
                  tags: parseCommaList(v.tags),
                  linked_refs: parseCommaList(v.linked_refs),
                  change_note: v.change_note ?? "",
                });
                ctx.notify("success", "Saved new note revision.");
                editingNoteId = null;
                editMaterials = [];
                ctx.emitChanged();
                await load();
              },
              input("title", "Title *", "text", true, n.title),
              select("category", msg("Category"), CATEGORY_CHOICES, n.category || "methodology"),
              select("epistemic_status", msg("Epistemic status"), EPISTEMIC_CHOICES, n.epistemic_status || ""),
              input("recorded_at", "Date (optional)", "date", false, n.recorded_at ? n.recorded_at.slice(0, 10) : ""),
              (() => {
                const p = input("pinned", "Pin as baseline rule", "checkbox", false);
                p.querySelector<HTMLInputElement>("input")!.checked = Boolean(n.pinned);
                return p;
              })(),
              input("tags", "Tags (comma-separated)", "text", false, (n.tags ?? []).join(", "), "e.g. baseline, methodology"),
              input("linked_refs", "Linked IDs / URIs (optional)", "text", false, (n.linked_refs ?? []).join(", "), "rec_…, stock_…, mtg_…"),
              input("change_note", "Revision note (optional)", "text", false, "", "Summarize what changed in this revision"),
              textarea("body", "Body * (Markdown supported)", true, n.body, "", 6),
              textarea(
                "claims",
                "Structured claims (one per line: FACT | HYPOTHESIS | RETEST | REFUTED | RULE | statement | evidence)",
                false,
                formatClaimLines(n.claims),
                "",
                3,
              ),
              editUploadWrap,
            );
            card.append(editForm);
          } else {
            const md = markdown(n.body);
            md.style.marginTop = "12px";
            card.append((n.maturity ?? "curated") === "curated" ? readingView(doc, ctx.language, n.body, md) : md);

            if ((n.claims?.length ?? 0) > 0) {
              const claimsWrap = node("div");
              claimsWrap.className = "kn-claims";
              const claimsHead = node("div", `Structured claims (${n.claims!.length})`);
              claimsHead.className = "kn-claims-title";
              claimsWrap.append(claimsHead);
              for (const cl of n.claims!) {
                const badge = node("mark", EPISTEMIC_LABELS[cl.status] ?? cl.status);
                badge.className = `${epistemicMarkClass(cl.status)} kn-claim-badge`.trim();
                const textBox = node("div", cl.statement);
                textBox.className = "kn-claim-text";
                if (cl.evidence) {
                  const ev = node("span", cl.evidence);
                  ev.className = "kn-claim-ev";
                  textBox.append(ev);
                }
                const cRow = node("div", badge, textBox);
                cRow.className = "kn-claim-row";
                claimsWrap.append(cRow);
              }
              card.append(claimsWrap);
            }

            if ((n.materials?.length ?? 0) > 0) {
              const mediaGrid = node("div");
              mediaGrid.className = "kn-media-grid";
              for (const mat of n.materials!) {
                const url = ctx.getArtifactUrl(mat.artifact_id);
                if (isImageMaterial(mat)) {
                  const fig = node("figure");
                  fig.className = "kn-media-fig";
                  const link = node("a");
                  link.href = url;
                  link.target = "_blank";
                  link.rel = "noopener";
                  if (ctx.openEvidence) {
                    link.addEventListener("click", (ev) => {
                      ev.preventDefault();
                      ctx.openEvidence?.(mat.artifact_id);
                    });
                  }
                  const img = doc.createElement("img");
                  img.src = url;
                  img.alt = mat.filename;
                  img.loading = "lazy";
                  link.append(img);
                  const cap = node("figcaption", mat.filename);
                  fig.append(link, cap);
                  mediaGrid.append(fig);
                } else {
                  const link = node("a", mat.filename);
                  link.href = url;
                  link.target = "_blank";
                  link.rel = "noopener";
                  link.className = "pp-uri-chip";
                  if (ctx.openEvidence) {
                    link.addEventListener("click", (ev) => {
                      ev.preventDefault();
                      ctx.openEvidence?.(mat.artifact_id);
                    });
                  }
                  mediaGrid.append(link);
                }
              }
              card.append(mediaGrid);
            }

            if ((n.tags?.length ?? 0) > 0 || (n.linked_refs?.length ?? 0) > 0) {
              const footerRow = node("div");
              footerRow.className = "pp-chip-row";
              footerRow.style.marginTop = "12px";
              for (const t of n.tags ?? []) {
                const tc = button(`#${t}`, () => {
                  activeTag = activeTag === t ? "" : t;
                  void load();
                });
                tc.className = `pp-chip-btn${activeTag === t ? " is-active" : ""}`;
                footerRow.append(tc);
              }
              for (const uri of n.linked_refs ?? []) {
                const clean = uri.trim();
                const last = clean.includes("/") ? clean.slice(clean.lastIndexOf("/") + 1) : clean;
                if (
                  ctx.openEvidence &&
                  (last.startsWith("art_") || last.startsWith("msg_") || last.startsWith("thd_") || last.startsWith("knw_") || last.startsWith("ext_"))
                ) {
                  const btn = button(`↗ ${uri}`, () => ctx.openEvidence?.(last));
                  btn.className = "pp-chip-btn";
                  btn.style.fontFamily = "var(--font-mono, ui-monospace, monospace)";
                  btn.title = `Inspect ${uri}`;
                  footerRow.append(btn);
                  continue;
                }
                const target = refTargetView(uri);
                if (target && ctx.navigateTo) {
                  const btn = button(`↗ ${uri}`, () => ctx.navigateTo?.({ view: target }));
                  btn.className = "pp-chip-btn";
                  btn.style.fontFamily = "var(--font-mono, ui-monospace, monospace)";
                  btn.title = `Open ${uri}`;
                  footerRow.append(btn);
                } else {
                  const uc = node("span", uri);
                  uc.className = "pp-uri-chip";
                  footerRow.append(uc);
                }
              }
              card.append(footerRow);
            }

            if ((n.history?.length ?? 0) > 1) {
              card.append(
                details(
                  `Revision history (${n.history!.length})`,
                  ...n.history!.slice().reverse().map((h) =>
                    node(
                      "p",
                      [
                        `v${h.revision}`,
                        h.action,
                        h.by,
                        h.at ? h.at.slice(0, 16).replace("T", " ") + "Z" : "",
                        h.note,
                      ]
                        .filter(Boolean)
                        .join(" · "),
                    ),
                  ),
                ),
              );
            }
          }

          body.append(card);
        }
      }

      root.replaceChildren(header, errorBanner, body);
    }

    render();
    void load();

    return {
      update(nextCtx) {
        const reload = nextCtx.projectId !== ctx.projectId || nextCtx.orgId !== ctx.orgId;
        ctx = nextCtx;
        if (reload) {
          editingNoteId = null;
          showNewForm = false;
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
