/**
 * Shadow-DOM UI for `airalogy.pedigree` (`dom-mount-v1`).
 *
 * Tabs:
 * - Reciprocal Matrix: quota vs approved/pending/rejected & symmetry gap check
 * - Cross Ledger: filterable tagged biparental crosses with Steward Approve/Reject QC
 * - Pedigree Graph: zero-XSS layered Tufte SVG biparental lineage diagram
 */

import {
  controls,
  domEl as h,
  humanizePluginError,
  mountInShadowDom,
  PROJECT_PAGE_CSS,
  type DomPageDefinition,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";

interface CrossPlan {
  plan_id: string;
  code: string;
  title: string;
  factor_label: string;
  parent_a_label: string;
  parent_a_lot_ref: string | null;
  parent_b_label: string;
  parent_b_lot_ref: string | null;
  parent_plants_count: number;
  target_forward: number;
  target_reciprocal: number;
  target_total: number;
  generation: string;
  observation_window: string;
  season: string;
  status: string;
  notes: string;
  logged_forward: number;
  logged_reciprocal: number;
  logged_self: number;
  logged_total: number;
  approved_forward: number;
  approved_reciprocal: number;
  approved_self: number;
  approved_total: number;
  rejected_total: number;
  pending_total: number;
  symmetry_delta: number;
  symmetry_status: "unstarted" | "balanced" | "missing_reciprocal" | "missing_forward" | "incomplete";
  reciprocal_gap: number;
}

interface CrossEvent {
  cross_id: string;
  plan_id: string;
  tag_code: string;
  derivation_kind: string;
  direction: string;
  maternal_label: string;
  paternal_label: string;
  generation: string;
  performed_by: string;
  performed_at: string;
  qc_status: "pending" | "approved" | "rejected";
  qc_flags: string[];
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string;
  record_ref: string | null;
  notes: string;
}

interface PedigreeSummary {
  plan_count: number;
  total_parent_plants: number;
  total_target_crosses: number;
  total_target_forward: number;
  total_target_reciprocal: number;
  total_logged: number;
  total_approved: number;
  total_rejected: number;
  total_pending: number;
  total_flagged: number;
  balanced_plans: number;
  asymmetric_plans: number;
}

interface PedigreePayload {
  plans: CrossPlan[];
  crosses: CrossEvent[];
  summary: PedigreeSummary;
}

const PEDIGREE_CSS = `
header button.primary {
  background: var(--accent, #18181b) !important;
  color: var(--bg-surface, #ffffff) !important;
  border-color: var(--accent, #18181b) !important;
}
.ped-table th, .ped-table td {
  padding: 7px 8px !important;
  min-width: 0 !important;
  font-size: 12px !important;
  vertical-align: middle;
}
.ped-table td.is-nowrap, .ped-table th.is-nowrap {
  white-space: nowrap !important;
}
.ped-mono {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-variant-numeric: tabular-nums;
}
.ped-bar {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.ped-track {
  display: inline-block;
  width: 52px;
  height: 6px;
  border-radius: 999px;
  background: var(--paper-anodized, #efede8);
  overflow: hidden;
  vertical-align: middle;
}
.ped-fill {
  display: block;
  height: 100%;
  background: var(--accent-teal, #0f766e);
}
.ped-fill.is-done {
  background: var(--success, #047857);
}
.ped-filter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.ped-svg-wrap {
  overflow-x: auto;
  border: 1px solid var(--border-subtle, rgba(24, 24, 27, 0.09));
  border-radius: 10px;
  background: var(--paper-warm, #fcfbf9);
  padding: 12px;
}
.ped-svg {
  display: block;
  width: 100%;
  max-width: 960px;
  height: auto;
  margin: 0 auto;
}
.ped-actions {
  display: inline-flex;
  gap: 4px;
  white-space: nowrap;
}
.ped-btn-ok {
  background: var(--success-soft, #ecfdf5) !important;
  color: var(--success, #047857) !important;
  border-color: rgba(4, 120, 87, 0.3) !important;
  height: 25px !important;
  padding: 0 8px !important;
  font-size: 11px !important;
}
.ped-btn-no {
  background: var(--danger-soft, #fef2f2) !important;
  color: var(--danger, #b91c1c) !important;
  border-color: rgba(185, 28, 28, 0.3) !important;
  height: 25px !important;
  padding: 0 8px !important;
  font-size: 11px !important;
}
.ped-flag {
  display: inline-block;
  font: 560 10.5px/1.3 var(--font-mono, ui-monospace, monospace);
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--warn-soft, #fffbeb);
  color: var(--warn, #b45309);
  border: 1px solid rgba(180, 83, 9, 0.25);
  margin: 1px 2px 1px 0;
  white-space: nowrap;
}
`;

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

function shortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(iso);
  if (!m) return iso.slice(0, 10);
  return m[2] ? `${m[1]} ${m[2]}` : m[1]!;
}

function buildPedigreeSvg(doc: Document, plan: CrossPlan, crosses: CrossEvent[]): SVGSVGElement {
  const W = 880;
  const H = 300;
  const svg = svgEl(doc, "svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "ped-svg",
    role: "img",
    "aria-label": `Biparental pedigree diagram for ${plan.code}`,
  });

  // Generation band rails
  const bands = [
    { y: 18, h: 72, label: "P (Parents)" },
    { y: 114, h: 68, label: "Cross (♀ × ♂)" },
    { y: 206, h: 74, label: `${plan.generation} (Tagged)` },
  ];
  for (const b of bands) {
    svg.append(
      svgEl(doc, "line", { x1: 108, y1: b.y + b.h / 2, x2: W - 20, y2: b.y + b.h / 2, stroke: "rgba(24,24,27,0.06)", "stroke-dasharray": "4 4" }),
      svgEl(doc, "text", { x: 12, y: b.y + b.h / 2 + 4, fill: "#71717a", "font-size": 11, "font-weight": 600, "font-family": "ui-monospace, monospace" }, b.label),
    );
  }

  // Parental nodes A and B
  const drawBox = (x: number, y: number, w: number, h: number, title: string, sub: string, stroke: string, fill = "#ffffff") => {
    svg.append(
      svgEl(doc, "rect", { x, y, width: w, height: h, rx: 8, fill, stroke, "stroke-width": 1.6 }),
      svgEl(doc, "text", { x: x + w / 2, y: y + 25, "text-anchor": "middle", fill: "#18181b", "font-size": 12.5, "font-weight": 650 }, title.length > 30 ? `${title.slice(0, 28)}…` : title),
      svgEl(doc, "text", { x: x + w / 2, y: y + 43, "text-anchor": "middle", fill: "#52525b", "font-size": 10.5, "font-family": "ui-monospace, monospace" }, sub.length > 34 ? `${sub.slice(0, 32)}…` : sub),
    );
  };

  const pAx = 160;
  const pBx = 560;
  const pW = 240;
  drawBox(pAx, 24, pW, 58, plan.parent_a_label, `Line A · ${plan.parent_a_lot_ref ? plan.parent_a_lot_ref.slice(0, 14) : "unlinked"}`, "#18181b");
  drawBox(pBx, 24, pW, 58, plan.parent_b_label, `Line B · ${plan.parent_b_lot_ref ? plan.parent_b_lot_ref.slice(0, 14) : "unlinked"}`, "#0f766e");

  // Forward (A♀ × B♂) and Reciprocal (B♀ × A♂) diamonds
  const fCx = 330;
  const rCx = 630;
  const mCy = 148;
  const drawEdge = (x1: number, y1: number, x2: number, y2: number, stroke: string, dashed = false) => {
    const midY = (y1 + y2) / 2;
    svg.append(
      svgEl(doc, "path", {
        d: `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`,
        fill: "none",
        stroke,
        "stroke-width": 1.6,
        ...(dashed ? { "stroke-dasharray": "4 3" } : {}),
      }),
    );
  };
  // Maternal = solid, Paternal = dashed
  drawEdge(pAx + pW / 2 - 20, 82, fCx - 16, mCy - 20, "#18181b", false);
  drawEdge(pBx + pW / 2 - 20, 82, fCx + 16, mCy - 20, "#0f766e", true);
  drawEdge(pBx + pW / 2 + 20, 82, rCx + 16, mCy - 20, "#0f766e", false);
  drawEdge(pAx + pW / 2 + 20, 82, rCx - 16, mCy - 20, "#18181b", true);

  const drawDiamond = (cx: number, cy: number, lbl: string, sub: string, stroke: string) => {
    svg.append(
      svgEl(doc, "polygon", { points: `${cx},${cy - 24} ${cx + 58},${cy} ${cx},${cy + 24} ${cx - 58},${cy}`, fill: "#ffffff", stroke, "stroke-width": 1.5 }),
      svgEl(doc, "text", { x: cx, y: cy - 1, "text-anchor": "middle", fill: "#18181b", "font-size": 11, "font-weight": 650 }, lbl),
      svgEl(doc, "text", { x: cx, y: cy + 12, "text-anchor": "middle", fill: "#52525b", "font-size": 9.5, "font-family": "ui-monospace, monospace" }, sub),
    );
  };
  drawDiamond(fCx, mCy, "A♀ × B♂", `fwd ${plan.approved_forward}/${plan.target_forward}`, "#18181b");
  drawDiamond(rCx, mCy, "B♀ × A♂", `rec ${plan.approved_reciprocal}/${plan.target_reciprocal}`, "#0f766e");

  // F1 outcome nodes
  const planCrosses = crosses.filter((c) => c.plan_id === plan.plan_id);
  const fRej = planCrosses.filter((c) => c.direction === "forward" && c.qc_status === "rejected").length;
  const fPend = planCrosses.filter((c) => c.direction === "forward" && c.qc_status === "pending").length;
  const rRej = planCrosses.filter((c) => c.direction === "reciprocal" && c.qc_status === "rejected").length;
  const rPend = planCrosses.filter((c) => c.direction === "reciprocal" && c.qc_status === "pending").length;

  drawEdge(fCx, mCy + 24, fCx, 214, "#18181b");
  drawEdge(rCx, mCy + 24, rCx, 214, "#0f766e");
  drawBox(
    fCx - 120,
    214,
    240,
    58,
    `${plan.code} Forward ${plan.generation} (${plan.approved_forward} OK)`,
    `${fPend} pending · ${fRej} rejected QC`,
    plan.approved_forward > 0 ? "#047857" : "#a1a1aa",
    plan.approved_forward > 0 ? "#ecfdf5" : "#ffffff",
  );
  drawBox(
    rCx - 120,
    214,
    240,
    58,
    `${plan.code} Reciprocal ${plan.generation} (${plan.approved_reciprocal} OK)`,
    `${rPend} pending · ${rRej} rejected QC`,
    plan.approved_reciprocal > 0 ? "#047857" : plan.symmetry_status === "missing_reciprocal" ? "#b45309" : "#a1a1aa",
    plan.approved_reciprocal > 0 ? "#ecfdf5" : plan.symmetry_status === "missing_reciprocal" ? "#fffbeb" : "#ffffff",
  );

  // Legend
  svg.append(
    svgEl(doc, "text", { x: W - 16, y: H - 6, "text-anchor": "end", fill: "#71717a", "font-size": 10 }, "Solid = maternal (♀) · Dashed = paternal (♂)"),
  );
  return svg;
}

function buildOverviewSvg(doc: Document, plans: CrossPlan[]): SVGSVGElement {
  const W = 920;
  const rowH = 34;
  const padT = 26;
  const padL = 290;
  const padR = 140;
  const barMax = W - padL - padR;
  const H = padT + Math.max(1, plans.length) * rowH + 12;
  const maxQuota = Math.max(1, ...plans.map((p) => p.target_total));
  const svg = svgEl(doc, "svg", { viewBox: `0 0 ${W} ${H}`, class: "ped-svg", role: "img", "aria-label": "All cross plans reciprocal quota overview" });
  svg.append(
    svgEl(doc, "text", { x: padL, y: 16, fill: "#52525b", "font-size": 10.5, "font-weight": 600 }, "Approved forward (dark) + reciprocal (teal) vs target quota"),
  );
  plans.forEach((p, idx) => {
    const y = padT + idx * rowH;
    const totalW = Math.max(8, Math.round((p.target_total / maxQuota) * barMax));
    const fwdW = Math.round((p.approved_forward / maxQuota) * barMax);
    const recW = Math.round((p.approved_reciprocal / maxQuota) * barMax);
    const fullLbl = `${p.code} · ${p.factor_label || p.title}`;
    const shortLbl = fullLbl.length > 42 ? `${fullLbl.slice(0, 40)}…` : fullLbl;
    svg.append(
      svgEl(doc, "text", { x: padL - 10, y: y + 18, "text-anchor": "end", fill: "#18181b", "font-size": 11.5, "font-weight": 580 }, shortLbl),
      svgEl(doc, "rect", { x: padL, y: y + 7, width: totalW, height: 14, rx: 3, fill: "#e7e5e0" }),
    );
    if (fwdW > 0) svg.append(svgEl(doc, "rect", { x: padL, y: y + 7, width: fwdW, height: 14, rx: 3, fill: "#18181b" }));
    if (recW > 0) svg.append(svgEl(doc, "rect", { x: padL + fwdW, y: y + 7, width: recW, height: 14, rx: 3, fill: "#0f766e" }));
    svg.append(
      svgEl(doc, "text", { x: padL + totalW + 8, y: y + 18, fill: "#3f3f46", "font-size": 10.5, "font-family": "ui-monospace, monospace" }, `${p.approved_forward}F/${p.approved_reciprocal}R of ${p.target_total}`),
    );
  });
  return svg;
}

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/pedigree",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root, cleanup } = mountInShadowDom(container, PROJECT_PAGE_CSS + PEDIGREE_CSS, () => {});
    let ctx: PluginPageContext = initialCtx;
    let destroyed = false;
    let loading = false;
    let activeTab: "Reciprocal Matrix" | "Cross Ledger" | "Pedigree Graph" = "Reciprocal Matrix";
    let ledgerFilter: "all" | "pending" | "approved" | "rejected" | "flagged" = "all";
    let selectedPlanId = "";
    let showNewPlan = false;
    let data: PedigreePayload = {
      plans: [],
      crosses: [],
      summary: {
        plan_count: 0,
        total_parent_plants: 0,
        total_target_crosses: 0,
        total_target_forward: 0,
        total_target_reciprocal: 0,
        total_logged: 0,
        total_approved: 0,
        total_rejected: 0,
        total_pending: 0,
        total_flagged: 0,
        balanced_plans: 0,
        asymmetric_plans: 0,
      },
    };
    const errorBanner = doc.createElement("aside");
    errorBanner.setAttribute("role", "alert");

    function report(err: unknown) {
      if (destroyed) return;
      const msg = humanizePluginError(err);
      errorBanner.textContent = msg;
      ctx.notify("error", msg);
    }

    const ui = controls(doc, report);
    const { node, section, button, form, input, textarea, select, tiles, table, details } = ui;

    async function load() {
      if (!ctx.projectId) return;
      loading = true;
      errorBanner.textContent = "";
      render();
      try {
        const res = await ctx.invokeCommand<PedigreePayload>("pedigree.list", { project_id: ctx.projectId });
        if (destroyed) return;
        data = res.result ?? data;
        if (!selectedPlanId && data.plans.length > 0) selectedPlanId = data.plans[0]!.plan_id;
      } catch (err) {
        report(err);
      } finally {
        loading = false;
        if (!destroyed) render();
      }
    }

    async function reviewCross(c: CrossEvent, qcStatus: "approved" | "rejected") {
      try {
        await ctx.invokeCommand("pedigree.review_cross", {
          request_key: `ped_rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          project_id: ctx.projectId,
          cross_id: c.cross_id,
          qc_status: qcStatus,
          review_note: qcStatus === "approved" ? "Verified QC clean by steward." : "Rejected during steward QC audit.",
        });
        ctx.notify("success", `${c.tag_code} marked ${qcStatus}.`);
        ctx.emitChanged();
        await load();
      } catch (err) {
        report(err);
      }
    }

    function symmetryBadge(p: CrossPlan): HTMLElement {
      const m = doc.createElement("mark");
      if (p.symmetry_status === "balanced") {
        m.textContent = "Balanced";
        m.className = "";
      } else if (p.symmetry_status === "missing_reciprocal") {
        m.textContent = `Need +${p.reciprocal_gap} rec`;
        m.className = "warn";
      } else if (p.symmetry_status === "missing_forward") {
        m.textContent = `Need +${p.reciprocal_gap} fwd`;
        m.className = "warn";
      } else if (p.symmetry_status === "incomplete") {
        m.textContent = "In progress";
        m.className = "neutral";
      } else {
        m.textContent = "Planned";
        m.className = "neutral";
      }
      return m;
    }

    function miniBar(done: number, target: number): HTMLElement {
      const pct = target > 0 ? Math.min(100, Math.round((done / target) * 100)) : 0;
      const fill = h(doc, "span", { className: `ped-fill${pct >= 100 ? " is-done" : ""}`, style: `width:${pct}%` });
      return h(doc, "span", { className: "ped-bar ped-mono" }, [
        h(doc, "span", { className: "ped-track" }, [fill]),
        h(doc, "span", { text: `${done}/${target}` }),
      ]);
    }

    function render() {
      const canWrite = ctx.capabilities?.role !== "viewer";
      const wrap = h(doc, "div", { className: "page-body", attrs: { "data-testid": "domain-pedigree-view" } });
      const newBtn = button(showNewPlan ? "Close Form" : "+ New Cross Plan", () => {
        showNewPlan = !showNewPlan;
        render();
      });
      if (!showNewPlan) newBtn.classList.add("primary");

      wrap.append(
        h(doc, "header", {}, [
          h(doc, "div", {}, [
            h(doc, "h1", { text: "Pedigree & Cross Design" }),
            h(doc, "p", { text: "Biparental lineage (♀ × ♂), reciprocal symmetry quotas, traceable tag IDs, and QC audit." }),
          ]),
          canWrite ? newBtn : h(doc, "span"),
        ]),
      );
      if (errorBanner.textContent) wrap.append(errorBanner);

      const s = data.summary;
      wrap.append(
        tiles({
          "Cross plans": s.plan_count,
          "Parent plants": s.total_parent_plants,
          "Target crosses": s.total_target_crosses,
          "Approved / Logged": `${s.total_approved} / ${s.total_logged}`,
          "Pending / Rej QC": `${s.total_pending} / ${s.total_rejected}`,
          "Symmetry gaps": s.asymmetric_plans,
        }),
      );

      if (showNewPlan && canWrite) {
        const planForm = form(
          "Create Cross Plan",
          async (v) => {
            await ctx.invokeCommand("pedigree.create_plan", {
              request_key: `ped_plan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              project_id: ctx.projectId,
              code: v.code || undefined,
              title: v.title,
              factor_label: v.factor_label || "",
              parent_a_label: v.parent_a_label,
              parent_a_lot_ref: v.parent_a_lot_ref || null,
              parent_b_label: v.parent_b_label,
              parent_b_lot_ref: v.parent_b_lot_ref || null,
              parent_plants_count: v.parent_plants_count ? Number(v.parent_plants_count) : 0,
              target_forward: v.target_forward ? Number(v.target_forward) : 0,
              target_reciprocal: v.target_reciprocal ? Number(v.target_reciprocal) : 0,
              generation: v.generation || "F1",
              observation_window: v.observation_window || "",
              season: v.season || "",
              require_verified_pure: Boolean(v.require_verified_pure),
              notes: v.notes || "",
            });
            showNewPlan = false;
            ctx.notify("success", "Created biparental cross plan.");
            ctx.emitChanged();
            await load();
          },
          input("code", "Plan Code", "text", false, "", "e.g. EXP-01"),
          input("title", "Title *", "text", true, "", "e.g. Pair 1 Reciprocal Cross"),
          input("factor_label", "Factor / Trait Label", "text", false, "", "e.g. Trait A vs Trait B"),
          input("parent_a_label", "Parent Line A *", "text", true, "", "e.g. Line A (State 1)"),
          input("parent_a_lot_ref", "Parent A Lot ID", "text", false, "", "Optional stock_* ID"),
          input("parent_b_label", "Parent Line B *", "text", true, "", "e.g. Line B (State 2)"),
          input("parent_b_lot_ref", "Parent B Lot ID", "text", false, "", "Optional stock_* ID"),
          input("parent_plants_count", "Parent Plants", "number", false, "10"),
          input("target_forward", "Target Forward (A♀×B♂)", "number", false, "20"),
          input("target_reciprocal", "Target Reciprocal (B♀×A♂)", "number", false, "20"),
          input("generation", "Generation", "text", false, "F1"),
          input("observation_window", "Observation Window", "text", false, "", "e.g. Same cycle / Next cycle"),
          input("season", "Cycle / Season", "text", false, ""),
          input("require_verified_pure", "Enforce verified_pure parent gate", "checkbox", false),
          textarea("notes", "Design Notes", false, "", "", 2),
        );
        wrap.append(section(node("h3", "New Biparental Cross Plan"), planForm));
      }

      const nav = h(
        doc,
        "nav",
        {},
        (["Reciprocal Matrix", "Cross Ledger", "Pedigree Graph"] as const).map((t) => {
          const suffix = t === "Cross Ledger" && s.total_logged > 0 ? ` (${s.total_logged})` : "";
          const b = h(doc, "button", {
            className: activeTab === t ? "primary" : "",
            text: `${t}${suffix}`,
            attrs: { type: "button", "data-pedigree-tab": t },
          });
          b.onclick = () => {
            activeTab = t;
            render();
          };
          return b;
        }),
      );
      wrap.append(nav);

      if (loading && data.plans.length === 0) {
        wrap.append(section(node("p", "Loading pedigree & cross designs…")));
        root.replaceChildren(wrap);
        return;
      }

      const planById = new Map(data.plans.map((p) => [p.plan_id, p]));

      if (activeTab === "Reciprocal Matrix") {
        const tbl = table(
          ["Code", "Factor / Plan", "Parent A ↔ Parent B", "Parents", "A♀×B♂ (fwd)", "B♀×A♂ (rec)", "Total", "Symmetry"],
          data.plans.map((p) => {
            const codeBtn = button(p.code, () => {
              selectedPlanId = p.plan_id;
              activeTab = "Pedigree Graph";
              render();
            });
            codeBtn.className = "pp-chip-btn ped-mono";
            const factorCell = h(doc, "div", {}, [
              h(doc, "div", { text: p.factor_label || p.title, style: "font-weight:580" }),
              p.observation_window ? h(doc, "small", { text: p.observation_window }) : null,
            ]);
            const parentsCell = h(doc, "div", {}, [
              h(doc, "div", { text: p.parent_a_label, style: "font-size:11.5px" }),
              h(doc, "small", { text: `↔ ${p.parent_b_label}` }),
            ]);
            const totEl = h(doc, "span", {
              className: "ped-mono",
              text: `${p.approved_total}/${p.target_total}${p.rejected_total > 0 ? ` (-${p.rejected_total})` : ""}`,
            });
            return [
              codeBtn,
              factorCell,
              parentsCell,
              h(doc, "span", { className: "ped-mono", text: String(p.parent_plants_count) }),
              miniBar(p.approved_forward, p.target_forward),
              miniBar(p.approved_reciprocal, p.target_reciprocal),
              totEl,
              symmetryBadge(p),
            ];
          }),
          canWrite
            ? "No cross plans yet. Click '+ New Cross Plan' to define biparental pairs and reciprocal quotas."
            : "No cross plans to display.",
        );
        tbl.querySelector("table")?.classList.add("ped-table");
        wrap.append(section(node("h3", "Reciprocal Cross-Design Matrix"), tbl));

        if (canWrite && data.plans.length > 0) {
          const planOpts = data.plans.map((p) => [p.plan_id, `${p.code} · ${p.factor_label || p.title}`] as const);
          const logForm = form(
            "Record Tagged Cross",
            async (v) => {
              await ctx.invokeCommand("pedigree.record_cross", {
                request_key: `ped_crx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                project_id: ctx.projectId,
                plan_id: v.plan_id,
                direction: v.direction || "forward",
                tag_code: v.tag_code || undefined,
                performed_at: v.performed_at || undefined,
                qc_flags: v.qc_flags ? v.qc_flags.split(",").map((x: string) => x.trim()).filter(Boolean) : [],
                notes: v.notes || "",
              });
              ctx.notify("success", "Recorded tagged cross event.");
              ctx.emitChanged();
              await load();
            },
            select("plan_id", "Cross Plan *", planOpts, planOpts[0]![0]),
            select("direction", "Direction *", [["forward", "Forward (A♀ × B♂)"], ["reciprocal", "Reciprocal (B♀ × A♂)"], ["self", "Self (A♀ × A♂)"]], "forward"),
            input("tag_code", "Tag Code (auto if blank)", "text", false, "", "e.g. EXP-01-F-001"),
            input("performed_at", "Performed At (ISO)", "text", false, "", "YYYY-MM-DD"),
            input("qc_flags", "QC Flags (comma-separated)", "text", false, "", "e.g. contamination_suspected"),
            input("notes", "Notes", "text", false, ""),
          );
          wrap.append(details("Log Individual Tagged Cross", logForm));
        }
      } else if (activeTab === "Cross Ledger") {
        const filtered = data.crosses.filter((c) => {
          if (ledgerFilter === "pending") return c.qc_status === "pending";
          if (ledgerFilter === "approved") return c.qc_status === "approved";
          if (ledgerFilter === "rejected") return c.qc_status === "rejected";
          if (ledgerFilter === "flagged") return c.qc_flags.length > 0;
          return true;
        });
        const chipRow = h(
          doc,
          "div",
          { className: "pp-chip-row" },
          (
            [
              ["all", `All (${data.crosses.length})`],
              ["pending", `Pending (${s.total_pending})`],
              ["approved", `Approved (${s.total_approved})`],
              ["rejected", `Rejected (${s.total_rejected})`],
              ["flagged", `Flagged QC (${s.total_flagged})`],
            ] as const
          ).map(([id, lbl]) => {
            const b = h(doc, "button", {
              className: `pp-chip-btn${ledgerFilter === id ? " is-active" : ""}`,
              text: lbl,
              attrs: { type: "button" },
            });
            b.onclick = () => {
              ledgerFilter = id;
              render();
            };
            return b;
          }),
        );
        const lTbl = table(
          ["Tag ID", "Date", "Plan", "Maternal ♀ × Paternal ♂", "Operator", "QC Flags", "Status", "Review"],
          filtered.slice(0, 120).map((c) => {
            const pl = planById.get(c.plan_id);
            const st = doc.createElement("mark");
            st.textContent = c.qc_status;
            st.className = c.qc_status === "approved" ? "" : c.qc_status === "rejected" ? "danger" : "warn";
            const flagsEl =
              c.qc_flags.length > 0
                ? h(doc, "div", {}, c.qc_flags.map((f) => h(doc, "span", { className: "ped-flag", text: f })))
                : h(doc, "small", { text: "Clean" });
            const revEl =
              canWrite && c.qc_status === "pending"
                ? h(doc, "div", { className: "ped-actions" }, [
                    (() => {
                      const ok = button("Approve", () => reviewCross(c, "approved"));
                      ok.className = "ped-btn-ok";
                      return ok;
                    })(),
                    (() => {
                      const no = button("Reject", () => reviewCross(c, "rejected"));
                      no.className = "ped-btn-no";
                      return no;
                    })(),
                  ])
                : h(doc, "small", { text: c.reviewed_by ? c.reviewed_by.split("@")[0]! : "—" });
            return [
              h(doc, "span", { className: "ped-mono", text: c.tag_code, style: "white-space:nowrap;font-weight:600" }),
              h(doc, "span", { className: "ped-mono", text: shortDate(c.performed_at), style: "white-space:nowrap" }),
              h(doc, "span", { className: "ped-mono", text: pl?.code ?? "—", style: "white-space:nowrap" }),
              h(doc, "span", { text: `${c.maternal_label} ♀ × ${c.paternal_label} ♂` }),
              h(doc, "small", { text: c.performed_by.split("@")[0]!, style: "white-space:nowrap" }),
              flagsEl,
              st,
              revEl,
            ];
          }),
          "No tagged crosses match the active filter.",
        );
        lTbl.querySelector("table")?.classList.add("ped-table");
        wrap.append(
          section(
            h(doc, "div", { className: "ped-filter-row" }, [node("h3", `Tagged Cross Ledger (${filtered.length})`), chipRow]),
            lTbl,
          ),
        );
      } else {
        // Pedigree Graph
        if (data.plans.length === 0) {
          wrap.append(section(node("p", "Create at least one cross plan to inspect the biparental pedigree graph.")));
        } else {
          const activePlan = data.plans.find((p) => p.plan_id === selectedPlanId) ?? data.plans[0]!;
          const picker = h(
            doc,
            "div",
            { className: "pp-chip-row", style: "margin-bottom:10px" },
            data.plans.map((p) => {
              const b = h(doc, "button", {
                className: `pp-chip-btn ped-mono${p.plan_id === activePlan.plan_id ? " is-active" : ""}`,
                text: `${p.code} (${p.approved_forward}F/${p.approved_reciprocal}R)`,
                attrs: { type: "button" },
              });
              b.onclick = () => {
                selectedPlanId = p.plan_id;
                render();
              };
              return b;
            }),
          );
          wrap.append(
            section(
              node("h3", `${activePlan.code} · ${activePlan.factor_label || activePlan.title}`),
              node("small", `${activePlan.parent_a_label} ↔ ${activePlan.parent_b_label} · Target ${activePlan.target_total} (${activePlan.target_forward} fwd / ${activePlan.target_reciprocal} rec) · ${activePlan.parent_plants_count} parent plants`),
              picker,
              h(doc, "div", { className: "ped-svg-wrap", style: "margin-top:8px" }, [buildPedigreeSvg(doc, activePlan, data.crosses)]),
            ),
            section(
              node("h3", "All Cross Plans — Reciprocal Progress Overview"),
              h(doc, "div", { className: "ped-svg-wrap" }, [buildOverviewSvg(doc, data.plans)]),
            ),
          );
        }
      }

      root.replaceChildren(wrap);
    }

    void load();
    return {
      update(nextCtx) {
        const changed = nextCtx.projectId !== ctx.projectId || nextCtx.orgId !== ctx.orgId;
        ctx = nextCtx;
        if (changed) {
          selectedPlanId = "";
          showNewPlan = false;
          void load();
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
