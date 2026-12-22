import {
  domEl as h,
  humanizePluginError,
  choiceMenuPresentation,
  mountChoiceControl,
  mountInShadowDom,
  PROJECT_PAGE_CSS,
  renderSafeMarkdown,
  type DomPageDefinition,
  type ManagedControlHandle,
  type PluginArtifactMeta,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";

type AnalysisReport = {
  analysis_run_id: string;
  snapshot_id: string;
  title: string;
  markdown: string;
  content_digest: string;
  created_by: string;
  created_at?: string;
  report_date?: string | null;
  attachments?: Array<{ artifact_id: string; filename: string; media_type: string }>;
};

type SnapshotSummary = {
  snapshot_id: string;
  protocol_id: string;
  record_count: number;
  created_at?: string;
};

type RecordEnvelope = {
  record_id: string;
  protocol_id?: string;
  protocol_version?: string;
  protocol_ref?: { id?: string; version?: string };
  version?: string;
  revision?: number;
  lifecycle_state?: string;
  performed_at?: string | null;
  created_at?: string;
  data?: Record<string, unknown>;
};

function recordVersionOf(r: RecordEnvelope): string {
  const v = r.protocol_version || r.protocol_ref?.version || r.version || "";
  return v ? (v.startsWith("v") ? v : `v${v}`) : "—";
}

type InventoryLotLite = {
  item_id: string;
  name: string;
  lot?: string;
  supplier?: string;
  status_tag?: string;
  derivation_kind?: string | null;
  parent_item_id?: string | null;
  annual_living_control?: boolean;
  retirement_reason?: string | null;
  on_hand?: string;
};

type BlindPanelView = {
  panel_id: string;
  title: string;
  description: string;
  status: "open" | "unblinded";
  options: string[];
  raters: string[];
  is_creator: boolean;
  created_by: string;
  created_at: string;
  unblinded_at?: string | null;
  unblind_note?: string | null;
  items: Array<{
    item_code: string;
    prompt: string;
    true_label: string | null;
    source_lot_id: string | null;
  }>;
  my_grades: Record<string, { grade: string; note?: string }>;
  rater_progress: Array<{ rater: string; count: number; submitted_at: string }>;
  submissions: Record<string, { rater: string; grades: Record<string, { grade: string; note?: string }> }> | null;
  summary: {
    total_items: number;
    raters: string[];
    primary_pair: string[];
    paired_items: number;
    exact_agreements: number;
    disagreements: number;
    agreement_pct: number | null;
    matrix: Record<string, Record<string, number>>;
    discordant_items: Array<{
      item_code: string;
      true_label: string;
      prompt: string;
      grades: Record<string, { grade: string; note?: string }>;
    }>;
  } | null;
};

type TraitCandidateView = {
  code: string;
  name: string;
  category: string;
  distribution: "discrete_bimodal" | "continuous_overlap" | "unstable_mixed";
  state_a: string;
  state_b: string;
  overlap_pct: number;
  rater_agreement_pct: number | null;
  observation_lag: string;
  lag_seasons: number;
  parent_pair: string;
  verdict: "core" | "side_branch" | "rejected" | "pending";
  rationale: string;
};

type TraitPanelView = {
  panel_id: string;
  title: string;
  description: string;
  reviewed_date: string;
  total: number;
  core_count: number;
  side_branch_count: number;
  rejected_count: number;
  pending_count: number;
  traits: TraitCandidateView[];
};

const ANALYSIS_EXTRA_CSS = [
  PROJECT_PAGE_CSS,
  "header button.primary,button.ana-primary{background:var(--accent,#18181b)!important;color:#fff!important;border-color:var(--accent,#18181b)!important}",
  "nav button.primary{background:var(--bg-surface,#fff)!important;color:var(--text-primary,#18181b)!important}",
  ".ana-tiles{margin-bottom:18px}",
  ".ana-grid{display:grid;grid-template-columns:280px minmax(0,1fr);gap:16px;align-items:start}",
  "@media(max-width:860px){.ana-grid{grid-template-columns:1fr}}",
  ".ana-list{display:flex;flex-direction:column;gap:8px}",
  ".ana-item{display:flex;flex-direction:column;gap:5px;text-align:left;width:100%;height:auto!important;padding:12px 14px!important;border-radius:10px!important;border:1px solid var(--border-subtle,rgba(24,24,27,.1))!important;background:var(--bg-surface,#fff)!important;cursor:pointer;white-space:normal!important}",
  ".ana-item:hover{border-color:var(--border-strong,rgba(24,24,27,.24))!important;background:var(--paper-warm,#fcfbf9)!important}",
  ".ana-item.is-active{border-color:var(--accent,#18181b)!important;background:var(--paper-warm,#fcfbf9)!important;box-shadow:0 0 0 1px var(--accent,#18181b)}",
  ".ana-item-title{font-size:13.5px;font-weight:620;color:var(--text-primary,#18181b);line-height:1.38}",
  ".ana-item-meta{font-size:12px;color:var(--text-muted,#71717a);overflow-wrap:anywhere}",
  ".ana-form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-bottom:12px}",
  ".ana-field{display:flex;flex-direction:column;gap:5px}",
  ".ana-label{font-size:12px;font-weight:600;color:var(--text-secondary,#52525b)}",
  ".ana-report-body{padding:16px 18px;border-radius:10px;background:var(--paper-warm,#fcfbf9);border:1px solid var(--border-subtle,rgba(24,24,27,.08));min-width:0;overflow:hidden}",
  ".ana-raw{margin:8px 0 0;padding:12px;border-radius:8px;background:var(--bg-subtle,#f7f6f4);border:1px solid var(--border-subtle,rgba(24,24,27,.09));font:500 12px/1.5 var(--font-mono,ui-monospace,monospace);white-space:pre-wrap;overflow-wrap:anywhere}",
  ".ana-proof-grid{display:grid;gap:6px;margin-top:8px}",
  ".ana-proof-row{display:flex;flex-direction:column;gap:2px}",
  ".ana-proof-key{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--text-muted,#71717a)}",
  ".ana-attach-list{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}",
  ".ana-attach-link{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(24,24,27,.12));background:#fff;font-size:12px}",
  ".ana-funnel-svg{display:block;width:100%;max-width:920px;height:auto;margin:8px 0}",
  ".ana-two-col{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:16px;align-items:start}",
  ".ana-matrix td.is-diag{background:var(--success-soft,#ecfdf5);color:var(--success,#047857);font-weight:700}",
  ".ana-matrix td.is-diff{background:var(--warn-soft,#fffbeb);color:var(--warn,#b45309);font-weight:600}",
  ".ana-blind-row{display:grid;grid-template-columns:72px minmax(0,1fr) auto;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid rgba(24,24,27,.06)}",
  ".ana-blind-row:last-child{border-bottom:0}",
  ".ana-code{font:600 12px/1.3 var(--font-mono,ui-monospace,monospace);color:var(--text-primary,#18181b)}",
  ".ana-grade-btn{height:26px!important;padding:0 10px!important;font-size:12px!important;border-radius:999px!important}",
  ".ana-grade-btn.is-picked{background:var(--accent,#18181b)!important;color:#fff!important;border-color:var(--accent,#18181b)!important}",
  ".ana-trait-tbl th,.ana-trait-tbl td{padding:7px 7px!important;min-width:0!important;font-size:12px!important;vertical-align:middle}",
  ".ana-spark{display:block;width:84px;height:20px}",
].join("");

const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | number>,
  text?: string,
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

function buildTraitSparkSvg(doc: Document, dist: TraitCandidateView["distribution"]): SVGSVGElement {
  const svg = svgEl(doc, "svg", { viewBox: "0 0 84 20", class: "ana-spark", "aria-hidden": "true" });
  svg.append(svgEl(doc, "line", { x1: 2, y1: 18, x2: 82, y2: 18, stroke: "rgba(24,24,27,0.18)", "stroke-width": 1 }));
  if (dist === "discrete_bimodal") {
    svg.append(
      svgEl(doc, "path", { d: "M 4 18 Q 16 -2 28 18 Z", fill: "rgba(24,24,27,0.22)", stroke: "#18181b", "stroke-width": 1.3 }),
      svgEl(doc, "path", { d: "M 56 18 Q 68 -2 80 18 Z", fill: "rgba(4,120,87,0.22)", stroke: "#047857", "stroke-width": 1.3 }),
    );
  } else if (dist === "continuous_overlap") {
    svg.append(
      svgEl(doc, "path", { d: "M 6 18 Q 42 -6 78 18 Z", fill: "rgba(180,83,9,0.2)", stroke: "#b45309", "stroke-width": 1.3 }),
      svgEl(doc, "path", { d: "M 18 18 Q 48 0 74 18", fill: "none", stroke: "#b45309", "stroke-width": 1, "stroke-dasharray": "2 2" }),
    );
  } else {
    svg.append(
      svgEl(doc, "path", { d: "M 4 18 L 16 9 L 28 15 L 42 5 L 56 14 L 68 8 L 80 18", fill: "none", stroke: "#52525b", "stroke-width": 1.3, "stroke-dasharray": "3 2" }),
    );
  }
  return svg;
}

function buildFunnelSvg(
  doc: Document,
  rows: Array<{ label: string; count: number; color: string; sub?: string }>,
  baseMax: number,
): SVGSVGElement {
  const W = 860;
  const rowH = 34;
  const padT = 8;
  const padL = 205;
  const padR = 230;
  const barMax = W - padL - padR;
  const H = padT * 2 + rows.length * rowH;
  const svg = svgEl(doc, "svg", { viewBox: `0 0 ${W} ${H}`, class: "ana-funnel-svg", role: "img", "aria-label": "Cohort screening funnel" });
  const denom = Math.max(1, baseMax);
  rows.forEach((r, idx) => {
    const y = padT + idx * rowH;
    const bw = Math.max(r.count > 0 ? 4 : 0, Math.round((r.count / denom) * barMax));
    const pctStr = `${Math.round((r.count / denom) * 100)}%`;
    svg.append(
      svgEl(doc, "text", { x: padL - 10, y: y + 19, "text-anchor": "end", fill: "#18181b", "font-size": 12, "font-weight": idx === 0 ? 650 : 500 }, r.label),
    );
    svg.append(
      svgEl(doc, "rect", { x: padL, y: y + 7, width: barMax, height: 16, rx: 4, fill: "#f4f3ef" }),
    );
    if (bw > 0) {
      svg.append(
        svgEl(doc, "rect", { x: padL, y: y + 7, width: bw, height: 16, rx: 4, fill: r.color }),
      );
    }
    svg.append(
      svgEl(
        doc,
        "text",
        { x: padL + barMax + 10, y: y + 19, "text-anchor": "start", fill: "#3f3f46", "font-size": 11.5, "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace" },
        `${r.count} (${pctStr})${r.sub ? ` · ${r.sub}` : ""}`,
      ),
    );
  });
  return svg;
}

function humanizeColumnHeader(key: string): string {
  return key
    .replaceAll("_", " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function fmtShortDate(raw: string | null | undefined): string {
  if (!raw) return "—";
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  if (m) return m[1]!;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw.slice(0, 10) : d.toISOString().slice(0, 10);
}

function formatCellValue(v: unknown, lotLookup: Map<string, string>): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    return String(v).replaceAll("|", "/").replace(/\s+/g, " ").trim().slice(0, 68);
  }
  if (typeof v === "object" && !Array.isArray(v)) {
    const obj = v as Record<string, unknown>;
    if (typeof obj.entity_id === "string") {
      return lotLookup.get(obj.entity_id) ?? obj.entity_id;
    }
    if (typeof obj.value !== "undefined") {
      return `${obj.value}${typeof obj.unit === "string" && obj.unit ? ` ${obj.unit}` : ""}`;
    }
  }
  return JSON.stringify(v).slice(0, 60);
}

function buildCohortMarkdownSummary(
  protocolTitle: string,
  records: RecordEnvelope[],
  lotLookup: Map<string, string>,
): string {
  const committed = records.filter((r) => r.lifecycle_state === "committed" || !r.lifecycle_state);
  if (committed.length === 0) {
    return `## Cohort Comparison (${protocolTitle})\n- No committed records found for this protocol yet.\n`;
  }
  const ordered = [...committed].sort((a, b) =>
    fmtShortDate(a.performed_at || a.created_at).localeCompare(
      fmtShortDate(b.performed_at || b.created_at),
    ),
  );
  const keyCounts = new Map<string, number>();
  for (const r of ordered) {
    for (const k of Object.keys(r.data ?? {})) {
      if (k === "field_notes" || k.endsWith("_notes")) continue;
      keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
    }
  }
  const cols = [...keyCounts.keys()].slice(0, 6);
  const headers = ["Date", "Ver", ...cols.map(humanizeColumnHeader)];
  const sep = headers.map(() => "---");
  const rows = ordered.map((r) => {
    const data = r.data ?? {};
    return [
      fmtShortDate(r.performed_at || r.created_at),
      recordVersionOf(r),
      ...cols.map((k) => formatCellValue(data[k], lotLookup)),
    ];
  });
  const lines = [
    `## Cross-Season / Cohort Record Comparison (${protocolTitle})`,
    `Comparing **${ordered.length}** verified experimental runs across recorded dates:`,
    "",
    `| ${headers.join(" | ")} |`,
    `| ${sep.join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
    "",
    "## Synthesis & Decision Notes",
    "- Record key conclusions, excluded variables, and readiness criteria here.",
  ];
  return lines.join("\n");
}

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/analysis",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    let ctx: PluginPageContext = initialCtx;
    let destroyed = false;
    let loadSeq = 0;
    let loading = false;
    let saving = false;
    let freezing = false;
    let showForm = false;
    let activeTab: "Reports" | "Cohort & Funnel" | "Blind Review" | "Trait Review" = "Reports";
    let reports: AnalysisReport[] = [];
    let snapshots: SnapshotSummary[] = [];
    let lots: InventoryLotLite[] = [];
    let cohortRecords: RecordEnvelope[] = [];
    let blindPanels: BlindPanelView[] = [];
    let traitPanels: TraitPanelView[] = [];
    let selectedTraitPanelId = "";
    let traitFilter: "all" | "core" | "side_branch" | "rejected" = "all";
    let selectedPanelId = "";
    let showNewPanelForm = false;
    let draftGrades: Record<string, string> = {};
    let activeSnapCtrl: ManagedControlHandle | null = null;
    let activeProtoCtrl: ManagedControlHandle | null = null;
    let selectedId = "";
    let draftSnapshotId = "";
    let freezeProtoId = "";
    let draftTitle = "";
    let draftReportDate = "";
    const DEFAULT_MARKDOWN =
      "## Findings\n- Summarize cohort observations, anomaly checks, and selection verdicts.\n";
    let draftMarkdown = DEFAULT_MARKDOWN;
    let draftAttachments: PluginArtifactMeta[] = [];
    let errorBannerText = "";

    const { mountPoint: root, cleanup } = mountInShadowDom(
      container,
      ANALYSIS_EXTRA_CSS,
      () => {},
      () => {
        activeSnapCtrl?.unmount();
        activeSnapCtrl = null;
        activeProtoCtrl?.unmount();
        activeProtoCtrl = null;
      },
    );

    async function load() {
      const seq = ++loadSeq;
      if (!ctx.projectId) {
        reports = [];
        snapshots = [];
        lots = [];
        cohortRecords = [];
        blindPanels = [];
        traitPanels = [];
        render();
        return;
      }
      loading = true;
      errorBannerText = "";
      render();
      try {
        const uniqueProtoIds = [...new Set(ctx.protocols.map((p) => p.protocol_id))];
        const [repRes, snapLists, invRes, blindRes, traitRes, recLists] = await Promise.all([
          ctx.invokeCommand<{ items: AnalysisReport[] }>("analysis.list_reports", {
            project_id: ctx.projectId,
          }),
          ctx.asOf ? [] : Promise.all(
            uniqueProtoIds.map((pid) =>
              ctx
                .invokeCommand<{ items: SnapshotSummary[] }>("records.list_snapshots", {
                  project_id: ctx.projectId,
                  protocol_id: pid,
                })
                .then((r) => r.result?.items ?? [])
                .catch(() => [] as SnapshotSummary[]),
            ),
          ),
          ctx
            .invokeCommand<{ items: InventoryLotLite[] }>("inventory.list", { project_id: ctx.projectId })
            .then((r) => r.result?.items ?? [])
            .catch(() => [] as InventoryLotLite[]),
          ctx.asOf ? [] : ctx
            .invokeCommand<{ items: BlindPanelView[] }>("analysis.list_blind_panels", { project_id: ctx.projectId })
            .then((r) => r.result?.items ?? [])
            .catch(() => [] as BlindPanelView[]),
          ctx.asOf ? [] : ctx
            .invokeCommand<{ items: TraitPanelView[] }>("analysis.list_trait_panels", { project_id: ctx.projectId })
            .then((r) => r.result?.items ?? [])
            .catch(() => [] as TraitPanelView[]),
          Promise.all(
            uniqueProtoIds.map((pid) =>
              ctx
                .invokeCommand<{ items: RecordEnvelope[] }>("records.list", {
                  project_id: ctx.projectId,
                  protocol_id: pid,
                })
                .then((r) => r.result?.items ?? [])
                .catch(() => [] as RecordEnvelope[]),
            ),
          ),
        ]);
        if (destroyed || seq !== loadSeq) return;
        reports = repRes.result?.items ?? [];
        snapshots = snapLists.flat();
        lots = invRes;
        blindPanels = blindRes;
        traitPanels = traitRes;
        if (!selectedTraitPanelId || !traitPanels.some((p) => p.panel_id === selectedTraitPanelId)) {
          selectedTraitPanelId = traitPanels[0]?.panel_id ?? "";
        }
        cohortRecords = recLists.flat();
        if (!selectedPanelId || !blindPanels.some((p) => p.panel_id === selectedPanelId)) {
          selectedPanelId = blindPanels[0]?.panel_id ?? "";
          const cur = blindPanels.find((p) => p.panel_id === selectedPanelId);
          draftGrades = Object.fromEntries(
            Object.entries(cur?.my_grades ?? {}).map(([k, v]) => [k, v.grade]),
          );
        }
        if (!draftSnapshotId && snapshots.length > 0) {
          draftSnapshotId = snapshots[0]!.snapshot_id;
        }
        if (!freezeProtoId && ctx.protocols.length > 0) {
          freezeProtoId = ctx.protocols[0]!.protocol_id;
        }
        if (!selectedId && reports.length > 0) {
          selectedId = reports[0]!.analysis_run_id;
        }
      } catch (err) {
        errorBannerText = humanizePluginError(err);
        ctx.notify("error", errorBannerText);
      } finally {
        if (seq === loadSeq) {
          loading = false;
          if (!destroyed) render();
        }
      }
    }

    async function freezeSnapshotNow() {
      const protoId = freezeProtoId || ctx.protocols[0]?.protocol_id || "";
      if (!protoId) {
        ctx.notify("error", "Publish a protocol and commit at least one record before freezing a snapshot.");
        return;
      }
      freezing = true;
      errorBannerText = "";
      render();
      try {
        const res = await ctx.invokeCommand<{ snapshot_id?: string }>("records.create_snapshot", {
          request_key: `web_ana_snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          project_id: ctx.projectId,
          protocol_id: protoId,
        });
        if (res.status === "pending_approval") {
          ctx.notify("info", "Snapshot creation queued in Approval Inbox.");
        } else if (res.result?.snapshot_id) {
          draftSnapshotId = res.result.snapshot_id;
          ctx.notify("success", "Frozen dataset snapshot.");
        }
        ctx.emitChanged();
        await load();
      } catch (err) {
        errorBannerText = humanizePluginError(err);
        ctx.notify("error", errorBannerText);
      } finally {
        freezing = false;
        if (!destroyed) render();
      }
    }

    async function insertCohortSummary() {
      const snap = snapshots.find((s) => s.snapshot_id === draftSnapshotId);
      const protoId = snap?.protocol_id || freezeProtoId || ctx.protocols[0]?.protocol_id || "";
      if (!protoId) {
        ctx.notify("error", "Select a snapshot or protocol first.");
        return;
      }
      const protoTitle = ctx.protocols.find((p) => p.protocol_id === protoId)?.title || protoId;
      try {
        const [recRes, invRes] = await Promise.all([
          ctx.invokeCommand<{ items: RecordEnvelope[] }>("records.list", {
            project_id: ctx.projectId,
            protocol_id: protoId,
          }),
          ctx
            .invokeCommand<{ items: Array<{ item_id: string; name: string; lot?: string }> }>("inventory.list", {
              project_id: ctx.projectId,
            })
            .catch(() => ({ result: { items: [] } })),
        ]);
        const lotLookup = new Map<string, string>();
        for (const item of invRes.result?.items ?? []) {
          lotLookup.set(item.item_id, item.lot ? `${item.name} (${item.lot})` : item.name);
        }
        const summary = buildCohortMarkdownSummary(protoTitle, recRes.result?.items ?? [], lotLookup);
        const currentTrim = draftMarkdown.trim();
        draftMarkdown =
          !currentTrim || currentTrim === DEFAULT_MARKDOWN.trim()
            ? summary
            : `${currentTrim}\n\n${summary}`;
        ctx.notify("success", `Inserted cohort comparison table for ${protoTitle}.`);
        render();
      } catch (err) {
        ctx.notify("error", humanizePluginError(err));
      }
    }

    async function saveReport(dryRun: boolean) {
      if (!draftSnapshotId || !draftTitle.trim()) {
        ctx.notify("error", "Select or freeze a snapshot and enter a report title.");
        return;
      }
      saving = true;
      errorBannerText = "";
      render();
      try {
        const res = await ctx.invokeCommand<{ analysis_run_id?: string }>("analysis.save_report", {
          request_key: `web_ana_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          project_id: ctx.projectId,
          snapshot_id: draftSnapshotId,
          title: draftTitle.trim(),
          markdown: draftMarkdown,
          ...(draftReportDate ? { report_date: draftReportDate } : {}),
          artifact_ids: draftAttachments.map((a) => a.artifact_id),
          dry_run: dryRun,
        });
        if (dryRun || res.status === "pending_approval") {
          ctx.notify("info", "Queued analysis report preview into Approval Inbox.");
        } else {
          ctx.notify("success", "Saved analysis report.");
          if (res.result?.analysis_run_id) selectedId = res.result.analysis_run_id;
          draftTitle = "";
          draftReportDate = "";
          draftMarkdown = DEFAULT_MARKDOWN;
          draftAttachments = [];
          showForm = false;
        }
        ctx.emitChanged();
        await load();
      } catch (err) {
        errorBannerText = humanizePluginError(err);
        ctx.notify("error", errorBannerText);
      } finally {
        saving = false;
        if (!destroyed) render();
      }
    }

    function render() {
      activeSnapCtrl?.unmount();
      activeSnapCtrl = null;
      activeProtoCtrl?.unmount();
      activeProtoCtrl = null;

      const isViewer = ctx.capabilities?.role === "viewer";
      const wrap = h(doc, "div", { attrs: { "data-testid": "domain-analysis-view" } });

      const headerActions: Node[] = [];
      if (!isViewer) {
        const toggleBtn = h(doc, "button", {
          className: showForm ? "" : "primary",
          text: showForm ? "Cancel" : "+ New Analysis Report",
          attrs: { type: "button", "data-testid": "new-analysis-btn" },
        });
        toggleBtn.onclick = () => {
          showForm = !showForm;
          if (showForm) activeTab = "Reports";
          render();
        };
        headerActions.push(toggleBtn);
      }

      wrap.append(
        h(doc, "header", {}, [
          h(doc, "div", {}, [
            h(doc, "h1", { text: "Analysis Reports" }),
            h(doc, "p", {
              text: "Reproducible cohort comparisons, synthesis findings, and sealed reports linked to frozen record snapshots.",
            }),
          ]),
          ...headerActions,
        ]),
      );

      if (errorBannerText) {
        wrap.append(h(doc, "aside", { attrs: { role: "alert" }, text: errorBannerText }));
      }

      const totalAttachments = reports.reduce((acc, r) => acc + (r.attachments?.length ?? 0), 0);
      wrap.append(
        h(doc, "div", { className: "tiles ana-tiles" }, [
          h(doc, "section", {}, [
            h(doc, "p", { text: "Saved reports" }),
            h(doc, "strong", { className: "tile-val", text: String(reports.length) }),
          ]),
          h(doc, "section", {}, [
            h(doc, "p", { text: "Frozen snapshots" }),
            h(doc, "strong", { className: "tile-val", text: String(snapshots.length) }),
          ]),
          h(doc, "section", {}, [
            h(doc, "p", { text: "Published protocols" }),
            (() => {
              const uniqueCount = new Set(ctx.protocols.map((p) => p.protocol_id)).size;
              const txt =
                uniqueCount > 0 && ctx.protocols.length > uniqueCount
                  ? `${uniqueCount} (${ctx.protocols.length} ver)`
                  : String(uniqueCount);
              return h(doc, "strong", { className: "tile-val", text: txt });
            })(),
          ]),
          h(doc, "section", {}, [
            h(doc, "p", { text: "Verified attachments" }),
            h(doc, "strong", { className: "tile-val", text: String(totalAttachments) }),
          ]),
        ]),
      );

      const nav = h(
        doc,
        "nav",
        {},
        (["Reports", "Cohort & Funnel", "Blind Review", "Trait Review"] as const).map((t) => {
          const cnt =
            t === "Blind Review" && blindPanels.length > 0
              ? ` (${blindPanels.length})`
              : t === "Trait Review" && traitPanels.length > 0
                ? ` (${traitPanels[0]?.total ?? traitPanels.length})`
                : "";
          const btn = h(doc, "button", {
            className: activeTab === t ? "primary" : "",
            text: `${t}${cnt}`,
            attrs: { type: "button", "data-analysis-tab": t },
          });
          btn.onclick = () => {
            activeTab = t;
            render();
          };
          return btn;
        }),
      );
      wrap.append(nav);

      if (activeTab === "Trait Review") {
        if (traitPanels.length === 0) {
          wrap.append(
            h(doc, "section", {}, [
              h(doc, "h3", { text: "Candidate Character / Trait Review Matrix" }),
              h(doc, "p", {
                className: "empty-note",
                text: "No trait review panels yet. Save a panel via analysis.save_trait_panel to separate discrete bimodal markers from continuous overlapping gradations.",
              }),
            ]),
          );
          root.replaceChildren(wrap);
          return;
        }
        const panel = traitPanels.find((p) => p.panel_id === selectedTraitPanelId) ?? traitPanels[0]!;
        if (traitPanels.length > 1) {
          wrap.append(
            h(
              doc,
              "div",
              { className: "pp-chip-row", style: "margin-bottom:12px" },
              traitPanels.map((tp) => {
                const b = h(doc, "button", {
                  className: `pp-chip-btn${tp.panel_id === panel.panel_id ? " is-active" : ""}`,
                  text: `${tp.title} (${tp.core_count}/${tp.total})`,
                  attrs: { type: "button" },
                });
                b.onclick = () => {
                  selectedTraitPanelId = tp.panel_id;
                  render();
                };
                return b;
              }),
            ),
          );
        }
        wrap.append(
          h(doc, "div", { className: "tiles ana-tiles" }, [
            h(doc, "section", {}, [h(doc, "p", { text: "Candidates" }), h(doc, "strong", { className: "tile-val", text: String(panel.total) })]),
            h(doc, "section", {}, [h(doc, "p", { text: "Core selected" }), h(doc, "strong", { className: "tile-val", text: String(panel.core_count) })]),
            h(doc, "section", {}, [h(doc, "p", { text: "Side-branch" }), h(doc, "strong", { className: "tile-val", text: String(panel.side_branch_count) })]),
            h(doc, "section", {}, [h(doc, "p", { text: "Rejected" }), h(doc, "strong", { className: "tile-val", text: String(panel.rejected_count) })]),
          ]),
        );

        const draftTraitReportBtn = h(doc, "button", {
          className: "pp-btn-sm ana-primary",
          text: "+ Draft Selection Report",
          attrs: { type: "button" },
        });
        draftTraitReportBtn.onclick = () => {
          const lines = [
            `# ${panel.title}`,
            `Reviewed: ${panel.reviewed_date} · **${panel.core_count} core** · **${panel.side_branch_count} side-branch** · **${panel.rejected_count} rejected** (of ${panel.total})`,
            "",
            "| Code | Character | States | Distribution | Agree | Lag | Verdict |",
            "|---|---|---|---|---|---|---|",
            ...panel.traits.map((t) => `| ${t.code} | ${t.name} | ${t.state_a} vs ${t.state_b} | ${t.distribution.replaceAll("_", " ")} | ${t.rater_agreement_pct != null ? `${t.rater_agreement_pct}%` : "—"} | ${t.observation_lag || `${t.lag_seasons} cyc`} | ${t.verdict} |`),
          ];
          draftTitle = `${panel.title} (${panel.core_count}+${panel.side_branch_count} of ${panel.total})`;
          draftMarkdown = lines.join("\n");
          activeTab = "Reports";
          showForm = true;
          render();
        };

        const filterRow = h(
          doc,
          "div",
          { className: "pp-chip-row", style: "margin:8px 0 10px" },
          (
            [
              ["all", `All (${panel.total})`],
              ["core", `Core (${panel.core_count})`],
              ["side_branch", `Side-branch (${panel.side_branch_count})`],
              ["rejected", `Rejected (${panel.rejected_count})`],
            ] as const
          ).map(([fid, flbl]) => {
            const b = h(doc, "button", {
              className: `pp-chip-btn${traitFilter === fid ? " is-active" : ""}`,
              text: flbl,
              attrs: { type: "button" },
            });
            b.onclick = () => {
              traitFilter = fid;
              render();
            };
            return b;
          }),
        );

        const verdictOrder: TraitCandidateView["verdict"][] = ["core", "side_branch", "rejected"];
        const shownTraits = panel.traits.filter((t) => traitFilter === "all" || t.verdict === traitFilter);
        const rows = shownTraits.map((t) => {
          const distLabel =
            t.distribution === "discrete_bimodal"
              ? "Discrete bimodal"
              : t.distribution === "continuous_overlap"
                ? `Overlap (${t.overlap_pct}%)`
                : "Unstable / mixed";
          const vMark = h(doc, "mark", {
            text: t.verdict === "core" ? "Core" : t.verdict === "side_branch" ? "Side-branch" : t.verdict === "rejected" ? "Rejected" : "Pending",
            className: t.verdict === "core" ? "" : t.verdict === "side_branch" ? "warn" : t.verdict === "rejected" ? "neutral" : "warn",
          });
          if (!isViewer) {
            vMark.style.cursor = "pointer";
            vMark.title = "Click to cycle verdict";
            vMark.onclick = async () => {
              const nextV = verdictOrder[(verdictOrder.indexOf(t.verdict) + 1) % verdictOrder.length]!;
              try {
                await ctx.invokeCommand("analysis.update_trait_verdict", {
                  request_key: `trv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  project_id: ctx.projectId,
                  panel_id: panel.panel_id,
                  code: t.code,
                  verdict: nextV,
                  rationale: t.rationale,
                });
                ctx.notify("success", `${t.code} set to ${nextV}.`);
                await load();
              } catch (err) {
                ctx.notify("error", humanizePluginError(err));
              }
            };
          }
          return h(doc, "tr", {}, [
            h(doc, "td", { className: "ana-code", text: t.code, style: "white-space:nowrap" }),
            h(doc, "td", {}, [
              h(doc, "div", { text: t.name, style: "font-weight:580" }),
              t.parent_pair ? h(doc, "small", { text: t.parent_pair }) : null,
            ]),
            h(doc, "td", {}, [
              buildTraitSparkSvg(doc, t.distribution),
              h(doc, "small", { text: distLabel, style: "white-space:nowrap" }),
            ]),
            h(doc, "td", { text: t.state_a && t.state_b ? `${t.state_a} ↔ ${t.state_b}` : "—" }),
            h(doc, "td", { className: "is-num", text: t.rater_agreement_pct != null ? `${t.rater_agreement_pct}%` : "—" }),
            h(doc, "td", { text: t.observation_lag || `${t.lag_seasons} cyc`, style: "white-space:nowrap" }),
            h(doc, "td", {}, [vMark]),
            h(doc, "td", { text: t.rationale || "—", style: "max-width:210px;font-size:11.5px;color:var(--text-secondary,#52525b)" }),
          ]);
        });

        wrap.append(
          h(doc, "section", {}, [
            h(doc, "div", { className: "pp-card-head" }, [
              h(doc, "div", {}, [
                h(doc, "h3", { text: panel.title }),
                h(doc, "small", { text: `${panel.reviewed_date}${panel.description ? ` · ${panel.description}` : ""}` }),
              ]),
              !isViewer ? draftTraitReportBtn : null,
            ]),
            filterRow,
            h(doc, "div", { className: "scroll" }, [
              h(doc, "table", { className: "ana-trait-tbl" }, [
                h(doc, "thead", {}, [
                  h(doc, "tr", {}, [
                    h(doc, "th", { text: "Code" }),
                    h(doc, "th", { text: "Character" }),
                    h(doc, "th", { text: "Distribution" }),
                    h(doc, "th", { text: "Contrasting States" }),
                    h(doc, "th", { className: "is-num", text: "Agree" }),
                    h(doc, "th", { text: "Lag" }),
                    h(doc, "th", { text: "Verdict" }),
                    h(doc, "th", { text: "Rationale" }),
                  ]),
                ]),
                h(doc, "tbody", {}, rows),
              ]),
            ]),
          ]),
        );
        root.replaceChildren(wrap);
        return;
      }

      if (activeTab === "Cohort & Funnel") {
        const purchased = lots.filter((l) => !l.parent_item_id || l.derivation_kind === "purchased");
        const baseCohort = purchased.length > 0 ? purchased : lots;
        const pure = baseCohort.filter((l) => l.status_tag === "verified_pure");
        const livingCtrl = lots.filter((l) => l.annual_living_control);
        const trial = baseCohort.filter((l) => l.status_tag === "trial" || l.status_tag === "active");
        const quar = baseCohort.filter((l) => l.status_tag === "quarantined");
        const comp = baseCohort.filter((l) => l.status_tag === "identity_compromised");
        const retired = baseCohort.filter((l) => l.status_tag === "retired");
        const funnelRows = [
          { label: "Total base cohort lots", count: baseCohort.length, color: "#18181b" },
          { label: "Verified pure (retained)", count: pure.length, color: "#047857", sub: `${livingCtrl.length} living ctrl` },
          { label: "Active / in screening", count: trial.length, color: "#0f766e" },
          { label: "Quarantined (anomaly)", count: quar.length, color: "#b91c1c" },
          { label: "Identity compromised", count: comp.length, color: "#991b1b" },
          { label: "Retired (archived reason)", count: retired.length, color: "#71717a" },
        ];
        const reasonMap = new Map<string, InventoryLotLite[]>();
        for (const l of [...quar, ...comp, ...retired]) {
          const key = l.retirement_reason || l.status_tag || "excluded";
          const arr = reasonMap.get(key) ?? [];
          arr.push(l);
          reasonMap.set(key, arr);
        }
        const draftFromFunnel = h(doc, "button", {
          className: "pp-btn-sm ana-primary",
          text: "+ Draft Report from Funnel",
          attrs: { type: "button" },
        });
        draftFromFunnel.onclick = () => {
          const mdLines = [
            "## Cohort Screening Funnel",
            ...funnelRows.map((r) => `- **${r.label}**: ${r.count}`),
            "",
            "## Excluded / Retired Lots (Non-Destructive Audit)",
            ...(reasonMap.size === 0
              ? ["- None recorded."]
              : [...reasonMap.entries()].map(
                  ([reason, arr]) => `- **${reason.replaceAll("_", " ")}** (${arr.length}): ${arr.map((x) => x.lot || x.name).join(", ")}`,
                )),
          ];
          draftMarkdown = mdLines.join("\n");
          activeTab = "Reports";
          showForm = true;
          render();
        };
        const funnelHead = h(doc, "div", { className: "pp-card-head" }, [
          h(doc, "div", {}, [
            h(doc, "h3", { text: "Cohort Screening Funnel" }),
            h(doc, "small", { text: `Computed live from ${baseCohort.length} original lots (${lots.length} total incl. progeny/hold lots).` }),
          ]),
          !isViewer ? draftFromFunnel : null,
        ]);
        const funnelSec = h(doc, "section", { style: "margin-bottom:16px" }, [
          funnelHead,
          buildFunnelSvg(doc, funnelRows, baseCohort.length),
        ]);
        wrap.append(funnelSec);

        // Structured retirement / exclusion breakdown
        const reasonRows = [...reasonMap.entries()].map(([reason, arr]) =>
          h(doc, "tr", {}, [
            h(doc, "td", { text: reason.replaceAll("_", " ") }),
            h(doc, "td", { className: "is-num", text: String(arr.length) }),
            h(doc, "td", { text: arr.map((x) => `${x.lot || x.name.slice(0, 12)}`).join(", ") }),
          ]),
        );
        const reasonSec = h(doc, "section", {}, [
          h(doc, "h3", { text: "Exclusion & Retirement Reasons" }),
          reasonRows.length === 0
            ? h(doc, "p", { className: "empty-note", text: "No quarantined, compromised, or retired lots." })
            : h(doc, "div", { className: "scroll" }, [
                h(doc, "table", {}, [
                  h(doc, "thead", {}, [
                    h(doc, "tr", {}, [
                      h(doc, "th", { text: "Reason" }),
                      h(doc, "th", { className: "is-num", text: "Count" }),
                      h(doc, "th", { text: "Lots (preserved)" }),
                    ]),
                  ]),
                  h(doc, "tbody", {}, reasonRows),
                ]),
              ]),
        ]);

        // Cross-version record aggregation
        const lotLookup = new Map(
          lots.map((l) => {
            const shortName = l.name.includes(" · ") ? l.name.split(" · ").slice(1).join(" · ") : l.name;
            return [l.item_id, l.lot ? `${l.lot} · ${shortName}` : shortName];
          }),
        );
        const sortedRecs = [...cohortRecords]
          .filter((r) => r.lifecycle_state === "committed" || !r.lifecycle_state)
          .sort((a, b) => fmtShortDate(a.performed_at || a.created_at).localeCompare(fmtShortDate(b.performed_at || b.created_at)));
        const recTrs = sortedRecs.slice(0, 60).map((r) => {
          const d = r.data ?? {};
          const sown = d.seeds_sown != null ? Number(d.seeds_sown) : null;
          const emerged = d.plants_emerged != null ? Number(d.plants_emerged) : (d.germination_count != null ? Number(d.germination_count) : null);
          const retained = d.plants_retained != null ? Number(d.plants_retained) : null;
          const germPct = sown && sown > 0 && emerged != null ? `${Math.round((emerged / sown) * 100)}%` : "—";
          const lotStr = formatCellValue(d.seed_lot ?? d.lot_code ?? d.variety, lotLookup);
          return h(doc, "tr", {}, [
            h(doc, "td", { text: fmtShortDate(r.performed_at || r.created_at), style: "white-space:nowrap" }),
            h(doc, "td", { text: recordVersionOf(r) }),
            h(doc, "td", { text: lotStr || "—" }),
            h(doc, "td", { text: String(d.growing_season ?? d.season ?? "—") }),
            h(doc, "td", { className: "is-num", text: sown != null ? String(sown) : "—" }),
            h(doc, "td", { className: "is-num", text: emerged != null ? String(emerged) : "—" }),
            h(doc, "td", { className: "is-num", text: retained != null ? String(retained) : "—" }),
            h(doc, "td", { className: "is-num", text: germPct }),
            h(doc, "td", { text: String(d.uniformity_verdict ?? d.verdict ?? "—") }),
          ]);
        });
        const recSec = h(doc, "section", { style: "margin-top:16px" }, [
          h(doc, "h3", { text: `Cross-Version Protocol Records (${sortedRecs.length})` }),
          h(doc, "small", { text: "Aggregates all committed revisions across protocol versions (e.g. v1.0.0 and v1.1.0) without orphaning earlier seasons." }),
          recTrs.length === 0
            ? h(doc, "p", { className: "empty-note", text: "No committed protocol records in this project yet." })
            : h(doc, "div", { className: "scroll" }, [
                h(doc, "table", {}, [
                  h(doc, "thead", {}, [
                    h(doc, "tr", {}, [
                      h(doc, "th", { text: "Date" }),
                      h(doc, "th", { text: "Ver" }),
                      h(doc, "th", { text: "Lot" }),
                      h(doc, "th", { text: "Season" }),
                      h(doc, "th", { className: "is-num", text: "Sown" }),
                      h(doc, "th", { className: "is-num", text: "Emerged" }),
                      h(doc, "th", { className: "is-num", text: "Retained" }),
                      h(doc, "th", { className: "is-num", text: "Germ %" }),
                      h(doc, "th", { text: "Verdict" }),
                    ]),
                  ]),
                  h(doc, "tbody", {}, recTrs),
                ]),
              ]),
        ]);
        wrap.append(reasonSec, recSec);
        root.replaceChildren(wrap);
        return;
      }

      if (activeTab === "Blind Review") {
        if (!isViewer) {
          const newPBtn = h(doc, "button", {
            className: showNewPanelForm ? "" : "ana-primary",
            text: showNewPanelForm ? "Close Form" : "+ New Blind Review Panel",
            attrs: { type: "button", style: "margin-bottom:12px" },
          });
          newPBtn.onclick = () => {
            showNewPanelForm = !showNewPanelForm;
            render();
          };
          wrap.append(newPBtn);
          if (showNewPanelForm) {
            const tIn = h(doc, "input", { attrs: { type: "text", placeholder: "e.g. 1854 Borderline Seed Blind Grading (n=24)" } }) as HTMLInputElement;
            const oIn = h(doc, "input", { attrs: { type: "text", value: "Round, Wrinkled, Yellow, Green, Ambiguous" } }) as HTMLInputElement;
            const rIn = h(doc, "input", { attrs: { type: "text", placeholder: "reviewer@lab.org" } }) as HTMLInputElement;
            const iArea = h(doc, "textarea", { attrs: { rows: "5", placeholder: "One per line: BL-01 | V03 · Tall Prussian Blue | Shallow cheek dent\nBL-02 | V09 · Medium Green Marrow | Slightly pale cotyledon" } }) as HTMLTextAreaElement;
            const createBtn = h(doc, "button", { className: "ana-primary", text: "Create Blinded Panel", attrs: { type: "button" } });
            createBtn.onclick = async () => {
              const items = iArea.value
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter(Boolean)
                .map((l) => {
                  const [item_code, true_label, ...rest] = l.split("|").map((s) => s.trim());
                  return { item_code: item_code || "", true_label: true_label || "", prompt: rest.join(" | ") };
                })
                .filter((x) => x.item_code && x.true_label);
              const options = oIn.value.split(",").map((s) => s.trim()).filter(Boolean);
              if (!tIn.value.trim() || options.length < 2 || items.length === 0) {
                ctx.notify("error", "Enter a title, at least 2 options, and at least 1 item line.");
                return;
              }
              try {
                const res = await ctx.invokeCommand<BlindPanelView>("analysis.create_blind_panel", {
                  request_key: crypto.randomUUID(),
                  project_id: ctx.projectId,
                  title: tIn.value.trim(),
                  options,
                  raters: rIn.value.split(",").map((s) => s.trim()).filter(Boolean),
                  items,
                });
                if (res.result?.panel_id) selectedPanelId = res.result.panel_id;
                showNewPanelForm = false;
                ctx.notify("success", "Created blinded review panel.");
                await load();
              } catch (err) {
                ctx.notify("error", humanizePluginError(err));
              }
            };
            wrap.append(
              h(doc, "section", { style: "margin-bottom:16px" }, [
                h(doc, "h3", { text: "New Blinded Review Panel" }),
                h(doc, "div", { className: "ana-form-grid" }, [
                  h(doc, "label", { className: "ana-field" }, [h(doc, "span", { className: "ana-label", text: "Title *" }), tIn]),
                  h(doc, "label", { className: "ana-field" }, [h(doc, "span", { className: "ana-label", text: "Grade options (comma-separated) *" }), oIn]),
                  h(doc, "label", { className: "ana-field" }, [h(doc, "span", { className: "ana-label", text: "Invited raters (comma-separated)" }), rIn]),
                ]),
                h(doc, "label", { className: "ana-field", style: "margin-bottom:12px" }, [
                  h(doc, "span", { className: "ana-label", text: "Items (code | true label [redacted while open] | blind prompt) *" }),
                  iArea,
                ]),
                createBtn,
              ]),
            );
          }
        }

        if (blindPanels.length === 0) {
          wrap.append(h(doc, "section", {}, [h(doc, "p", { className: "empty-note", text: "No blinded review panels yet. Create one to collect independent grades with server-enforced label redaction." })]));
          root.replaceChildren(wrap);
          return;
        }

        const pillBar = h(doc, "div", { className: "pp-chip-row", style: "margin-bottom:12px" });
        for (const bp of blindPanels) {
          const btn = h(doc, "button", {
            className: `pp-chip-btn${bp.panel_id === selectedPanelId ? " is-active" : ""}`,
            text: `${bp.title} (${bp.status})`,
            attrs: { type: "button" },
          });
          btn.onclick = () => {
            selectedPanelId = bp.panel_id;
            draftGrades = Object.fromEntries(Object.entries(bp.my_grades ?? {}).map(([k, v]) => [k, v.grade]));
            render();
          };
          pillBar.append(btn);
        }
        wrap.append(pillBar);

        const panel = blindPanels.find((p) => p.panel_id === selectedPanelId) ?? blindPanels[0]!;
        const progText = panel.rater_progress.length > 0
          ? panel.rater_progress.map((r) => `${r.rater.split("@")[0]}: ${r.count}/${panel.items.length}`).join(" · ")
          : "No grades submitted yet";
        const stBadge = h(doc, "mark", { text: panel.status === "open" ? "Open · Blinded" : "Unblinded" });
        stBadge.className = panel.status === "open" ? "warn" : "";

        const pHead = h(doc, "div", { className: "pp-card-head" }, [
          h(doc, "div", {}, [
            h(doc, "h3", { text: panel.title }),
            h(doc, "div", { className: "pp-card-meta", text: `${panel.items.length} specimens · ${progText}` }),
          ]),
          stBadge,
        ]);

        if (panel.status === "open") {
          const notice = h(doc, "div", {
            className: "pp-notice",
            style: "margin:10px 0",
            text: "Blinding active: specimen source identities are masked during grading, and peer grades remain hidden on the server until the creator unblinds the panel.",
          });
          const sheet = h(doc, "div");
          for (const it of panel.items) {
            const picked = draftGrades[it.item_code] ?? "";
            const optWrap = h(
              doc,
              "div",
              { className: "pp-chip-row" },
              panel.options.map((opt) => {
                const ob = h(doc, "button", {
                  className: `ana-grade-btn${picked === opt ? " is-picked" : ""}`,
                  text: opt,
                  attrs: { type: "button" },
                });
                ob.disabled = isViewer;
                ob.onclick = () => {
                  draftGrades[it.item_code] = opt;
                  render();
                };
                return ob;
              }),
            );
            sheet.append(
              h(doc, "div", { className: "ana-blind-row" }, [
                h(doc, "span", { className: "ana-code", text: it.item_code }),
                h(doc, "span", { text: it.prompt || "Grade specimen blind" }),
                optWrap,
              ]),
            );
          }
          const actionRow = h(doc, "div", { className: "row", style: "margin-top:12px" });
          if (!isViewer) {
            const subBtn = h(doc, "button", {
              className: "ana-primary",
              text: `Submit My Blind Grades (${Object.keys(draftGrades).length}/${panel.items.length})`,
              attrs: { type: "button" },
            });
            subBtn.onclick = async () => {
              const entries = Object.entries(draftGrades).map(([item_code, grade]) => ({ item_code, grade }));
              if (entries.length === 0) return;
              try {
                await ctx.invokeCommand("analysis.submit_blind_grades", {
                  request_key: crypto.randomUUID(),
                  project_id: ctx.projectId,
                  panel_id: panel.panel_id,
                  grades: entries,
                });
                ctx.notify("success", `Saved ${entries.length} blind grades.`);
                await load();
              } catch (err) {
                ctx.notify("error", humanizePluginError(err));
              }
            };
            actionRow.append(subBtn);
          }
          if (panel.is_creator && !isViewer) {
            const unbBtn = h(doc, "button", {
              text: "Unblind & Compare Raters",
              attrs: { type: "button" },
            });
            unbBtn.onclick = async () => {
              try {
                await ctx.invokeCommand("analysis.unblind_panel", {
                  request_key: crypto.randomUUID(),
                  project_id: ctx.projectId,
                  panel_id: panel.panel_id,
                });
                ctx.notify("success", "Panel unblinded and dual-rater agreement computed.");
                await load();
              } catch (err) {
                ctx.notify("error", humanizePluginError(err));
              }
            };
            actionRow.append(unbBtn);
          }
          wrap.append(h(doc, "section", {}, [pHead, notice, sheet, actionRow]));
        } else if (panel.summary) {
          const sm = panel.summary;
          const [r1 = "Rater 1", r2 = "Rater 2"] = sm.primary_pair;
          const kpi = h(doc, "div", { className: "tiles", style: "margin:12px 0" }, [
            h(doc, "section", {}, [h(doc, "p", { text: "Paired specimens" }), h(doc, "strong", { className: "tile-val", text: `${sm.paired_items}/${sm.total_items}` })]),
            h(doc, "section", {}, [h(doc, "p", { text: "Exact agreement" }), h(doc, "strong", { className: "tile-val", text: sm.agreement_pct != null ? `${sm.agreement_pct}% (${sm.exact_agreements})` : "—" })]),
            h(doc, "section", {}, [h(doc, "p", { text: "Disagreements" }), h(doc, "strong", { className: "tile-val", text: String(sm.disagreements) })]),
          ]);
          const matHead = h(doc, "tr", {}, [
            h(doc, "th", { text: `${r1.split("@")[0]} \\ ${r2.split("@")[0]}` }),
            ...panel.options.map((o) => h(doc, "th", { className: "is-num", text: o })),
          ]);
          const matBody = panel.options.map((o1) =>
            h(doc, "tr", {}, [
              h(doc, "td", { text: o1 }),
              ...panel.options.map((o2) => {
                const v = sm.matrix[o1]?.[o2] ?? 0;
                const cls = v === 0 ? "is-num" : o1 === o2 ? "is-num is-diag" : "is-num is-diff";
                return h(doc, "td", { className: cls, text: String(v) });
              }),
            ]),
          );
          const discRows = sm.discordant_items.map((d) =>
            h(doc, "tr", {}, [
              h(doc, "td", { className: "ana-code", text: d.item_code }),
              h(doc, "td", { text: d.true_label }),
              h(doc, "td", { text: d.prompt || "—" }),
              h(doc, "td", { text: d.grades[r1]?.grade ?? "—" }),
              h(doc, "td", { text: d.grades[r2]?.grade ?? "—" }),
            ]),
          );
          wrap.append(
            h(doc, "section", { style: "margin-bottom:16px" }, [
              pHead,
              panel.description ? h(doc, "p", { style: "margin-top:8px", text: panel.description }) : null,
              kpi,
              h(doc, "h3", { text: "Dual-Rater Agreement Matrix" }),
              h(doc, "div", { className: "scroll" }, [
                h(doc, "table", { className: "ana-matrix" }, [h(doc, "thead", {}, [matHead]), h(doc, "tbody", {}, matBody)]),
              ]),
            ]),
            h(doc, "section", {}, [
              h(doc, "h3", { text: `Discordant Specimens (${sm.discordant_items.length})` }),
              discRows.length === 0
                ? h(doc, "p", { className: "empty-note", text: "100% agreement across all graded specimens." })
                : h(doc, "div", { className: "scroll" }, [
                    h(doc, "table", {}, [
                      h(doc, "thead", {}, [
                        h(doc, "tr", {}, [
                          h(doc, "th", { text: "Code" }),
                          h(doc, "th", { text: "True source" }),
                          h(doc, "th", { text: "Blind prompt" }),
                          h(doc, "th", { text: r1.split("@")[0]! }),
                          h(doc, "th", { text: r2.split("@")[0]! }),
                        ]),
                      ]),
                      h(doc, "tbody", {}, discRows),
                    ]),
                  ]),
            ]),
          );
        }
        root.replaceChildren(wrap);
        return;
      }

      if (showForm && !isViewer) {
        const snapHost = h(doc, "div", { style: "width:100%" });
        snapHost.className = "pp-select-host";
        activeSnapCtrl = mountChoiceControl(snapHost, {
          options: snapshots.map((sn, idx) => ({
            value: sn.snapshot_id,
            label: `Snapshot #${idx + 1} · ${sn.record_count} run${sn.record_count === 1 ? "" : "s"}`,
            meta: ctx.protocols.find((p) => p.protocol_id === sn.protocol_id)?.title || sn.protocol_id,
          })),
          value: draftSnapshotId || null,
          mode: "editor",
          readonly: false,
          disabled: snapshots.length === 0,
          label: "Target Snapshot",
          placeholder:
            snapshots.length === 0
              ? "No frozen snapshots yet — click Freeze Snapshot above"
              : "Select a frozen snapshot…",
          presentation: choiceMenuPresentation(snapshots.length),
          clearable: false,
          onChange: (next) => {
            draftSnapshotId = next ?? "";
          },
        });

        const protoHost = h(doc, "div", { style: "min-width:220px;flex:1" });
        protoHost.className = "pp-select-host";
        const uniqueProtos = [...new Map(ctx.protocols.map((p) => [p.protocol_id, p])).values()];
        activeProtoCtrl = mountChoiceControl(protoHost, {
          options: uniqueProtos.map((p) => ({
            value: p.protocol_id,
            label: p.title || p.protocol_id,
            meta: `v${p.version}`,
          })),
          value: freezeProtoId || ctx.protocols[0]?.protocol_id || null,
          mode: "editor",
          readonly: false,
          disabled: ctx.protocols.length === 0,
          label: "Protocol to freeze",
          placeholder: "No published protocols yet",
          presentation: choiceMenuPresentation(uniqueProtos.length),
          clearable: false,
          onChange: (next) => {
            freezeProtoId = next ?? "";
          },
        });

        const freezeBtn = h(doc, "button", {
          text: freezing ? "Freezing…" : "Freeze Snapshot",
          attrs: { type: "button", "data-testid": "analysis-freeze-snapshot-btn" },
        });
        freezeBtn.disabled = freezing || ctx.protocols.length === 0;
        freezeBtn.onclick = () => void freezeSnapshotNow();

        const titleInput = h(doc, "input", {
          attrs: {
            type: "text",
            placeholder: "e.g. Phase I Two-Season Pure-Line Screening Synthesis",
            "data-testid": "analysis-title-input",
          },
        }) as HTMLInputElement;
        titleInput.value = draftTitle;
        titleInput.oninput = () => {
          draftTitle = titleInput.value;
        };

        const dateInput = h(doc, "input", {
          attrs: { type: "date", "data-testid": "analysis-date-input" },
        }) as HTMLInputElement;
        dateInput.value = draftReportDate;
        dateInput.oninput = () => {
          draftReportDate = dateInput.value;
        };

        const mdArea = h(doc, "textarea", {
          attrs: { rows: "9", "data-testid": "analysis-markdown-input" },
        }) as HTMLTextAreaElement;
        mdArea.value = draftMarkdown;
        mdArea.oninput = () => {
          draftMarkdown = mdArea.value;
        };

        const insertBtn = h(doc, "button", {
          className: "pp-btn-sm",
          text: "+ Insert Cohort Comparison Table",
          attrs: { type: "button", "data-testid": "analysis-insert-comparison-btn" },
        });
        insertBtn.disabled = ctx.protocols.length === 0;
        insertBtn.onclick = () => void insertCohortSummary();

        const fileInput = h(doc, "input", { attrs: { type: "file" } }) as HTMLInputElement;
        fileInput.onchange = async () => {
          const file = fileInput.files?.[0];
          if (!file) return;
          try {
            const meta = await ctx.uploadArtifact(file, ctx.orgId, ctx.projectId);
            draftAttachments = [...draftAttachments, meta];
            ctx.notify("success", `Uploaded ${meta.filename}`);
            render();
          } catch (err) {
            ctx.notify("error", humanizePluginError(err));
          } finally {
            fileInput.value = "";
          }
        };

        const dryBtn = h(doc, "button", {
          text: saving ? "Saving…" : "Queue in Approval Inbox (Dry Run)",
          attrs: { type: "button" },
        });
        dryBtn.disabled = saving;
        dryBtn.onclick = () => void saveReport(true);

        const saveBtn = h(doc, "button", {
          className: "primary",
          text: saving ? "Saving…" : "Save Analysis Report",
          attrs: { type: "button", "data-testid": "analysis-save-btn" },
        });
        saveBtn.disabled = saving;
        saveBtn.onclick = () => void saveReport(false);

        const formSec = h(doc, "section", { style: "margin-bottom:16px" }, [
          h(doc, "h3", { text: "Compose Analysis Report" }),
          h(doc, "div", { className: "pp-notice", style: "margin-bottom:12px" }, [
            h(doc, "div", { className: "row" }, [
              h(doc, "span", { className: "ana-label", text: "Need a fresh snapshot?" }),
              protoHost,
              freezeBtn,
            ]),
          ]),
          h(doc, "div", { className: "ana-form-grid" }, [
            h(doc, "div", { className: "ana-field" }, [
              h(doc, "span", { className: "ana-label", text: "Target Snapshot *" }),
              snapHost,
            ]),
            h(doc, "label", { className: "ana-field" }, [
              h(doc, "span", { className: "ana-label", text: "Report Title *" }),
              titleInput,
            ]),
            h(doc, "label", { className: "ana-field" }, [
              h(doc, "span", { className: "ana-label", text: "Report Date (optional)" }),
              dateInput,
            ]),
          ]),
          h(doc, "div", { className: "ana-field", style: "margin-bottom:12px" }, [
            h(doc, "div", { className: "pp-card-head" }, [
              h(doc, "span", { className: "ana-label", text: "Scientific Synthesis (Markdown) *" }),
              insertBtn,
            ]),
            mdArea,
          ]),
          h(doc, "div", { className: "ana-field", style: "margin-bottom:14px" }, [
            h(doc, "span", { className: "ana-label", text: "Verified Attachments (Tables, Figures, Scripts)" }),
            fileInput,
            draftAttachments.length > 0
              ? h(
                  doc,
                  "div",
                  { className: "pp-chip-row" },
                  draftAttachments.map((a) =>
                    h(doc, "span", { className: "pp-uri-chip", text: `${a.filename} (${a.size_bytes} B)` }),
                  ),
                )
              : null,
          ]),
          h(doc, "div", { className: "row" }, [saveBtn, dryBtn]),
        ]);
        wrap.append(formSec);
      }

      if (loading && reports.length === 0) {
        wrap.append(h(doc, "section", {}, [h(doc, "p", { className: "empty-note", text: "Loading analysis reports…" })]));
      } else if (reports.length === 0) {
        wrap.append(
          h(doc, "section", {}, [
            h(doc, "div", { className: "empty-note" }, [
              h(doc, "p", {
                text: "No analysis reports saved yet. Click '+ New Analysis Report' to freeze a record snapshot and seal your findings.",
              }),
            ]),
          ]),
        );
      } else {
        const active = reports.find((r) => r.analysis_run_id === selectedId) ?? reports[0]!;
        const snapIndexById = new Map(snapshots.map((s, idx) => [s.snapshot_id, idx + 1]));
        const sidebarList = h(doc, "div", { className: "ana-list" });
        for (const r of reports) {
          const isActive = r.analysis_run_id === active.analysis_run_id;
          const dateLabel = r.report_date || fmtShortDate(r.created_at);
          const btn = h(
            doc,
            "button",
            {
              className: isActive ? "ana-item is-active" : "ana-item",
              attrs: { type: "button" },
            },
            [
              h(doc, "span", { className: "ana-item-title", text: r.title }),
              h(doc, "span", {
                className: "ana-item-meta",
                text: [dateLabel !== "—" ? dateLabel : "", r.created_by].filter(Boolean).join(" · "),
              }),
            ],
          );
          btn.onclick = () => {
            selectedId = r.analysis_run_id;
            render();
          };
          sidebarList.append(btn);
        }

        const activeSnap = snapshots.find((s) => s.snapshot_id === active.snapshot_id);
        const snapLabel = activeSnap
          ? `Snapshot #${snapIndexById.get(active.snapshot_id) ?? 1} (${activeSnap.record_count} verified runs)`
          : "Linked frozen snapshot";
        const activeDate = active.report_date || fmtShortDate(active.created_at);

        const proofDetails = h(doc, "details", { className: "pp-proof" }, [
          h(doc, "summary", { text: "Integrity & Provenance (JCS Digest & Raw Source)" }),
          h(doc, "div", { className: "ana-proof-grid" }, [
            h(doc, "div", { className: "ana-proof-row" }, [
              h(doc, "span", { className: "ana-proof-key", text: "Report ID" }),
              h(doc, "span", { className: "pp-uri-chip", text: active.analysis_run_id }),
            ]),
            h(doc, "div", { className: "ana-proof-row" }, [
              h(doc, "span", { className: "ana-proof-key", text: "Snapshot ID" }),
              h(doc, "span", { className: "pp-uri-chip", text: active.snapshot_id }),
            ]),
            h(doc, "div", { className: "ana-proof-row" }, [
              h(doc, "span", { className: "ana-proof-key", text: "RFC 8785 JCS SHA-256 Digest" }),
              h(doc, "span", { className: "pp-uri-chip", text: active.content_digest }),
            ]),
          ]),
          h(doc, "pre", { className: "ana-raw", text: active.markdown }),
        ]);

        const detailSection = h(doc, "section", {}, [
          h(doc, "div", { className: "pp-card-head", style: "margin-bottom:14px" }, [
            h(doc, "div", { style: "min-width:0;flex:1" }, [
              h(doc, "h3", { text: active.title }),
              h(doc, "div", {
                className: "pp-card-meta",
                text: [activeDate !== "—" ? activeDate : "", snapLabel, active.created_by]
                  .filter(Boolean)
                  .join(" · "),
              }),
            ]),
            h(doc, "mark", { text: "Verified" }),
          ]),
          h(doc, "div", { className: "ana-report-body" }, [renderSafeMarkdown(doc, active.markdown)]),
          proofDetails,
        ]);

        if (active.attachments && active.attachments.length > 0) {
          const attLinks = active.attachments.map((a) =>
            h(doc, "a", {
              className: "ana-attach-link",
              text: `${a.filename} (${a.media_type})`,
              attrs: { href: ctx.getArtifactUrl(a.artifact_id), target: "_blank", rel: "noopener" },
            }),
          );
          detailSection.append(
            h(doc, "div", { style: "margin-top:14px" }, [
              h(doc, "div", { className: "ana-label", text: "Verified Attachments" }),
              h(doc, "div", { className: "ana-attach-list" }, attLinks),
            ]),
          );
        }

        wrap.append(h(doc, "div", { className: "ana-grid" }, [sidebarList, detailSection]));
      }

      root.replaceChildren(wrap);
    }

    void load();

    return {
      update(nextCtx) {
        const projectChanged = nextCtx.projectId !== ctx.projectId;
        const protocolsChanged =
          nextCtx.protocols.map((p) => `${p.protocol_id}@${p.version}`).join(",") !==
          ctx.protocols.map((p) => `${p.protocol_id}@${p.version}`).join(",");
        ctx = nextCtx;
        if (projectChanged) {
          selectedId = "";
          draftSnapshotId = "";
          freezeProtoId = nextCtx.protocols[0]?.protocol_id ?? "";
          showForm = false;
          void load();
        } else if (protocolsChanged) {
          void load();
        } else {
          render();
        }
      },
      unmount() {
        destroyed = true;
        cleanup();
      },
    };
  },
};

export default page;
