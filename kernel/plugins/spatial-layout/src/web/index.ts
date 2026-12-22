import {
  controls,
  humanizePluginError,
  mountInShadowDom,
  parseDelimitedTable,
  PROJECT_PAGE_CSS,
  type DomPageDefinition,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";

type ConflictItem = {
  zone_id: string;
  zone_name: string;
  a_code: string;
  b_code: string;
  message: string;
};

type ZoneItem = {
  zone_id: string;
  name: string;
  zone_kind: string;
  length_m: number | null;
  width_m: number | null;
  gross_area_m2: number | null;
  usable_area_m2: number | null;
  rows: number;
  cols: number;
  unit_label: string;
  notes: string;
  total_cells: number;
  occupied_count: number;
  allocated_area_m2: number;
  item_count_total: number;
  over_capacity: boolean;
  shading_conflicts: ConflictItem[];
  quarantine_alerts: ConflictItem[];
};

type SlotItem = {
  slot_id: string;
  zone_id: string;
  row_idx: number;
  col_idx: number;
  code: string;
  label: string;
  lot_ref: string | null;
  record_ref: string | null;
  area_m2: number | null;
  spacing_cm: number | null;
  item_count: number | null;
  height_class: string | null;
  status: string;
  paired_slot_id: string | null;
  note: string;
};

type SpatialPayload = {
  zones: ZoneItem[];
  slots: SlotItem[];
  summary: {
    zone_count: number;
    occupied_slots: number;
    active_slots: number;
    paired_active_slots: number;
    total_items: number;
    over_capacity_zones: number;
    shading_conflict_count: number;
    quarantine_alert_count: number;
  };
};

const ZONE_KIND_CHOICES: readonly (readonly [string, string])[] = [
  ["field_plot", "Field Plot / Garden"],
  ["greenhouse", "Greenhouse / Orangery"],
  ["plate", "Assay Plate (Wells)"],
  ["freezer", "Freezer / Cold Box"],
  ["cage_rack", "Cage / Housing Rack"],
  ["room", "Bench / Room Zone"],
];

const HEIGHT_CHOICES: readonly (readonly [string, string])[] = [
  ["", "None / N/A"],
  ["low", "Low / Dwarf (0.3 m)"],
  ["medium", "Medium"],
  ["tall", "Tall / Climbing (2 m)"],
];

const STATUS_CHOICES: readonly (readonly [string, string])[] = [
  ["active", "Active"],
  ["reserved", "Reserved"],
  ["quarantine", "Quarantine"],
  ["compromised", "Identity Compromised"],
  ["empty", "Empty / Clear"],
];

function rowLetter(idx: number): string {
  let n = idx + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function parseRowInput(raw: string): number {
  const t = raw.trim().toUpperCase();
  if (/^\d+$/.test(t)) return Math.max(0, parseInt(t, 10) - 1);
  let idx = 0;
  for (let i = 0; i < t.length; i += 1) {
    const c = t.charCodeAt(i);
    if (c < 65 || c > 90) return -1;
    idx = idx * 26 + (c - 64);
  }
  return idx - 1;
}

const SPATIAL_CSS = `
header {
  align-items: center;
  flex-wrap: nowrap;
}
header > div:first-child {
  flex: 1 1 320px;
  min-width: 0;
}
@media (max-width: 720px) {
  header {
    flex-wrap: wrap;
  }
}
header button.primary {
  background: var(--accent, #18181b) !important;
  color: var(--bg-surface, #ffffff) !important;
  border-color: var(--accent, #18181b) !important;
}
.sp-tabs {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
button.sp-tab {
  height: 32px !important;
  padding: 0 13px !important;
  border-radius: 999px !important;
  border: 1px solid var(--border-default, rgba(24, 24, 27, 0.16)) !important;
  background: var(--bg-surface, #ffffff) !important;
  color: var(--text-secondary, #52525b) !important;
  font-size: 12.5px !important;
  font-weight: 560 !important;
  cursor: pointer;
  display: inline-flex !important;
  align-items: center !important;
  gap: 6px !important;
  white-space: nowrap !important;
}
button.sp-tab:hover:not(:disabled) {
  background: var(--paper-anodized, #f4f3ef) !important;
  color: var(--text-primary, #18181b) !important;
  border-color: var(--border-strong, rgba(24, 24, 27, 0.26)) !important;
}
button.sp-tab.is-active,
button.sp-tab.is-active:hover:not(:disabled) {
  background: var(--text-primary, #18181b) !important;
  border-color: var(--text-primary, #18181b) !important;
  color: var(--bg-surface, #ffffff) !important;
}
.sp-tab-badge {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  opacity: 0.8;
  font-variant-numeric: tabular-nums;
}
.sp-workbench {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 268px;
  gap: 14px;
  align-items: start;
}
.sp-workbench > * {
  min-width: 0;
}
@media (max-width: 1080px) {
  .sp-workbench {
    grid-template-columns: minmax(0, 1fr);
  }
}
.sp-zone-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-bottom: 10px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--border-subtle, #e7e5e0);
  font-size: 12.5px;
  color: var(--text-secondary, #52525b);
}
.sp-cap-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  font-variant-numeric: tabular-nums;
}
.sp-cap-track {
  width: 110px;
  height: 6px;
  border-radius: 999px;
  background: var(--paper-anodized, #efede8);
  overflow: hidden;
}
.sp-cap-fill {
  height: 100%;
  background: var(--text-primary, #18181b);
}
.sp-cap-fill.is-over {
  background: #b91c1c;
}
.sp-grid-scroll {
  overflow-x: auto;
  padding: 2px 2px 6px;
  max-width: 100%;
}
.sp-grid {
  display: grid;
  gap: 4px;
  width: 100%;
  min-width: 0;
}
.sp-axis {
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  color: var(--text-muted, #71717a);
  display: flex;
  align-items: center;
  justify-content: center;
  font-variant-numeric: tabular-nums;
  user-select: none;
}
button.sp-cell {
  width: 100% !important;
  min-width: 0 !important;
  height: auto !important;
  min-height: 70px !important;
  padding: 6px 7px !important;
  border-radius: 7px !important;
  border: 1px dashed var(--border-default, rgba(24, 24, 27, 0.18)) !important;
  background: var(--paper-warm, #fcfbf9) !important;
  color: var(--text-muted, #71717a) !important;
  text-align: left !important;
  white-space: normal !important;
  overflow: hidden !important;
  cursor: pointer;
  display: flex !important;
  flex-direction: column !important;
  align-items: stretch !important;
  justify-content: flex-start !important;
  gap: 3px !important;
  position: relative;
  font-family: inherit;
  transition: border-color 0.12s ease, background-color 0.12s ease;
}
button.sp-cell:hover:not(:disabled) {
  border-color: var(--text-primary, #18181b) !important;
  background: var(--bg-subtle, #f7f6f4) !important;
}
button.sp-cell.is-selected {
  outline: 2px solid var(--text-primary, #18181b);
  outline-offset: 0px;
}
button.sp-cell.is-active {
  border-style: solid !important;
  border-color: var(--border-strong, rgba(24, 24, 27, 0.22)) !important;
  background: var(--bg-surface, #ffffff) !important;
  color: var(--text-primary, #18181b) !important;
}
button.sp-cell.is-active:hover:not(:disabled) {
  background: var(--paper-warm, #fcfbf9) !important;
  border-color: var(--text-primary, #18181b) !important;
}
button.sp-cell.is-reserved {
  border-style: solid !important;
  border-color: rgba(15, 118, 110, 0.35) !important;
  background: rgba(15, 118, 110, 0.05) !important;
  color: var(--text-primary, #18181b) !important;
}
button.sp-cell.is-quarantine,
button.sp-cell.is-compromised {
  border-style: solid !important;
  border-color: rgba(185, 28, 28, 0.55) !important;
  background: rgba(185, 28, 28, 0.06) !important;
  color: #7f1d1d !important;
}
button.sp-cell.is-shading {
  box-shadow: inset 0 0 0 1.5px var(--braun-orange, #d9531e);
}
.sp-cell-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 3px;
  width: 100%;
  min-width: 0;
}
.sp-cell-code {
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  color: var(--text-muted, #71717a);
  font-variant-numeric: tabular-nums;
}
.sp-height-pip {
  font-family: var(--font-mono, monospace);
  font-size: 9.5px;
  font-weight: 700;
  padding: 0 4px;
  border-radius: 3px;
  border: 1px solid var(--border-subtle, #e7e5e0);
}
.sp-height-pip.h-tall {
  background: #18181b;
  color: #ffffff;
  border-color: #18181b;
}
.sp-height-pip.h-medium {
  background: var(--paper-anodized, #efede8);
  color: #18181b;
}
.sp-height-pip.h-low {
  background: #ecfdf5;
  color: #047857;
  border-color: rgba(4, 120, 87, 0.3);
}
.sp-cell-label {
  font-size: 11px;
  font-weight: 600;
  line-height: 1.22;
  width: 100%;
  min-width: 0;
  overflow: hidden;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.sp-cell-sub {
  margin-top: auto;
  font-family: var(--font-mono, monospace);
  font-size: 9.5px;
  line-height: 1.2;
  color: var(--text-muted, #71717a);
  width: 100%;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 2px;
}
.sp-pair-glyph {
  color: var(--accent-teal, #0f766e);
  font-weight: 700;
  flex-shrink: 0;
}
.sp-legend {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle, #e7e5e0);
  font-size: 11.5px;
  color: var(--text-muted, #71717a);
}
.sp-legend-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  margin-right: 4px;
  vertical-align: middle;
}
.sp-alert-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}
.sp-alerts-details {
  margin-top: 10px !important;
  padding: 8px 12px !important;
  border: 1px solid rgba(185, 28, 28, 0.25) !important;
  border-radius: 8px !important;
  background: rgba(185, 28, 28, 0.035) !important;
}
.sp-alerts-details > summary {
  font-size: 12.5px !important;
  font-weight: 600 !important;
  color: #991b1b !important;
}
.sp-cov-table td,
.sp-cov-table th {
  padding: 8px 10px !important;
  white-space: nowrap !important;
  min-width: 0 !important;
}
.sp-alert {
  padding: 7px 10px;
  border-radius: 6px;
  font-size: 12px;
  border: 1px solid rgba(180, 83, 9, 0.3);
  background: rgba(180, 83, 9, 0.06);
  color: #92400e;
}
.sp-alert.is-danger {
  border-color: rgba(185, 28, 28, 0.35);
  background: rgba(185, 28, 28, 0.06);
  color: #991b1b;
}
`;

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/spatial-layout",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root } = mountInShadowDom(container, PROJECT_PAGE_CSS + SPATIAL_CSS, () => {});
    let ctx: PluginPageContext = initialCtx;
    let destroyed = false;
    let seq = 0;

    let data: SpatialPayload = {
      zones: [],
      slots: [],
      summary: {
        zone_count: 0,
        occupied_slots: 0,
        active_slots: 0,
        paired_active_slots: 0,
        total_items: 0,
        over_capacity_zones: 0,
        shading_conflict_count: 0,
        quarantine_alert_count: 0,
      },
    };
    let selectedZoneId: string | null = null;
    let selectedCoord: { row: number; col: number } | null = null;
    let showNewZone = false;
    let pairFilterGapsOnly = false;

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

    const canWrite = () => {
      const role = ctx.capabilities?.role;
      const grant = ctx.capabilities?.domain_grants?.["plugin:airalogy.spatial-layout"];
      return role !== "viewer" && grant !== "read" && grant !== "none";
    };

    async function load() {
      const current = ++seq;
      if (!ctx.projectId) {
        render();
        return;
      }
      errorBanner.textContent = "";
      try {
        const res = await ctx.invokeCommand<SpatialPayload>("spatial.list_zones", {
          project_id: ctx.projectId,
        });
        if (destroyed || current !== seq) return;
        if (res.result) data = res.result;
        if (!selectedZoneId || !data.zones.some((z) => z.zone_id === selectedZoneId)) {
          selectedZoneId = data.zones[0]?.zone_id ?? null;
          selectedCoord = null;
        }
      } catch (err) {
        if (!destroyed && current === seq) report(err);
      } finally {
        if (!destroyed && current === seq) render();
      }
    }

    function render() {
      const headerActions = node("div");
      headerActions.className = "pp-actions-inline";
      if (canWrite()) {
        const addBtn = button(
          showNewZone ? "Close Form" : "+ New Zone",
          () => {
            showNewZone = !showNewZone;
            render();
          },
          !showNewZone,
        );
        addBtn.dataset.testid = "spatial-new-zone-btn";
        headerActions.append(addBtn);
      }

      const header = node(
        "header",
        node(
          "div",
          node("h1", "Spatial Layout & Plot Map"),
          node(
            "p",
            "2D coordinate layout for field plots, greenhouse benches, assay plates, and racks with capacity and adjacency checks.",
          ),
        ),
        headerActions,
      );

      const body = node("div");
      body.className = "page-body";
      body.dataset.testid = "domain-spatial-view";
      body.append(errorBanner);

      body.append(
        tiles({
          Zones: data.summary.zone_count,
          "Occupied slots": data.summary.occupied_slots,
          "Height conflicts": data.summary.shading_conflict_count,
          "Quarantine alerts": data.summary.quarantine_alert_count,
          "Paired controls": `${data.summary.paired_active_slots}/${data.summary.active_slots}`,
        }),
      );

      if (showNewZone && canWrite()) {
        const zForm = form(
          "Create Zone",
          async (v) => {
            const res = await ctx.invokeCommand<{ zone_id: string }>("spatial.create_zone", {
              request_key: crypto.randomUUID(),
              project_id: ctx.projectId,
              name: v.name ?? "",
              zone_kind: v.zone_kind || "field_plot",
              length_m: v.length_m ? Number(v.length_m) : null,
              width_m: v.width_m ? Number(v.width_m) : null,
              usable_area_m2: v.usable_area_m2 ? Number(v.usable_area_m2) : null,
              rows: Math.max(1, parseInt(v.rows || "4", 10)),
              cols: Math.max(1, parseInt(v.cols || "6", 10)),
              unit_label: v.unit_label || "plants",
              notes: v.notes ?? "",
            });
            showNewZone = false;
            if (res.result?.zone_id) selectedZoneId = res.result.zone_id;
            ctx.notify("success", "Created spatial zone.");
            ctx.emitChanged();
            await load();
          },
          input("name", "Zone Name *", "text", true, "", "e.g. Walled Garden (35m × 7m)"),
          select("zone_kind", "Zone Type", ZONE_KIND_CHOICES, "field_plot"),
          input("rows", "Grid Rows *", "number", true, "4"),
          input("cols", "Grid Columns *", "number", true, "10"),
          input("length_m", "Length (m)", "number", false, "", "e.g. 35"),
          input("width_m", "Width (m)", "number", false, "", "e.g. 7"),
          input("usable_area_m2", "Usable Area (m²)", "number", false, "", "e.g. 185 (excl. paths)"),
          input("unit_label", "Occupancy Unit", "text", false, "plants", "plants / pots / samples"),
          input("notes", "Notes", "text", false, "", "Orientation, paths, frost exposure…"),
        );
        body.append(section(node("h3", "New Spatial Zone"), zForm));
      }

      if (data.zones.length === 0) {
        body.append(
          section(
            node(
              "p",
              canWrite()
                ? "No spatial zones defined yet. Create a field plot, greenhouse bench, plate, or freezer box to start mapping lots and checking neighbor conflicts."
                : "No spatial zones to display.",
            ),
          ),
        );
        root.replaceChildren(header, body);
        return;
      }

      const tabs = node("div");
      tabs.className = "sp-tabs";
      for (const z of data.zones) {
        const b = doc.createElement("button");
        b.type = "button";
        b.className = `sp-tab${z.zone_id === selectedZoneId ? " is-active" : ""}`;
        b.dataset.testid = `spatial-zone-tab-${z.zone_id}`;
        const badge = node("span", `${z.occupied_count}/${z.total_cells}`);
        badge.className = "sp-tab-badge";
        b.append(z.name, badge);
        b.addEventListener("click", () => {
          selectedZoneId = z.zone_id;
          selectedCoord = null;
          render();
        });
        tabs.append(b);
      }
      body.append(tabs);

      const zone = data.zones.find((z) => z.zone_id === selectedZoneId) ?? data.zones[0]!;
      const zoneSlots = data.slots.filter((s) => s.zone_id === zone.zone_id);
      const slotByCoord = new Map(zoneSlots.map((s) => [`${s.row_idx}:${s.col_idx}`, s]));
      const shadingCodes = new Set(zone.shading_conflicts.flatMap((c) => [c.a_code, c.b_code]));

      const metaBar = node("div");
      metaBar.className = "sp-zone-meta";
      const dimParts: string[] = [
        ZONE_KIND_CHOICES.find(([k]) => k === zone.zone_kind)?.[1] ?? zone.zone_kind,
        `${zone.rows}×${zone.cols} grid`,
      ];
      if (zone.length_m != null && zone.width_m != null) {
        dimParts.push(`${zone.length_m} m × ${zone.width_m} m (${zone.gross_area_m2 ?? ""} m²)`);
      }
      dimParts.push(`${zone.item_count_total} ${zone.unit_label}`);
      metaBar.append(node("span", dimParts.join(" · ")));

      if (zone.usable_area_m2 != null && zone.usable_area_m2 > 0) {
        const pct = Math.min(100, Math.round((zone.allocated_area_m2 / zone.usable_area_m2) * 100));
        const capWrap = node("div");
        capWrap.className = "sp-cap-bar";
        const track = node("div");
        track.className = "sp-cap-track";
        const fill = node("div");
        fill.className = `sp-cap-fill${zone.over_capacity ? " is-over" : ""}`;
        fill.style.width = `${pct}%`;
        track.append(fill);
        capWrap.append(
          node(
            "span",
            `Area: ${zone.allocated_area_m2} / ${zone.usable_area_m2} m² (${pct}%${zone.over_capacity ? " OVER" : ""})`,
          ),
          track,
        );
        metaBar.append(capWrap);
      }

      const grid = node("div");
      grid.className = "sp-grid";
      grid.dataset.testid = "spatial-grid";
      grid.style.gridTemplateColumns = `18px repeat(${zone.cols}, minmax(${zone.cols <= 10 ? 58 : 66}px, 1fr))`;
      grid.append(node("div", ""));
      for (let c = 0; c < zone.cols; c += 1) {
        const ch = node("div", String(c + 1).padStart(2, "0"));
        ch.className = "sp-axis";
        grid.append(ch);
      }

      for (let r = 0; r < zone.rows; r += 1) {
        const rl = node("div", rowLetter(r));
        rl.className = "sp-axis";
        grid.append(rl);
        for (let c = 0; c < zone.cols; c += 1) {
          const slot = slotByCoord.get(`${r}:${c}`);
          const code = slot?.code ?? `${rowLetter(r)}-${String(c + 1).padStart(2, "0")}`;
          const cell = doc.createElement("button");
          cell.type = "button";
          const isSel = selectedCoord?.row === r && selectedCoord?.col === c;
          const status = slot?.status ?? "empty";
          cell.className = [
            "sp-cell",
            status !== "empty" ? `is-${status}` : "",
            shadingCodes.has(code) ? "is-shading" : "",
            isSel ? "is-selected" : "",
          ]
            .filter(Boolean)
            .join(" ");
          cell.dataset.slotCode = code;

          const top = node("div");
          top.className = "sp-cell-top";
          const codeEl = node("span", code);
          codeEl.className = "sp-cell-code";
          top.append(codeEl);
          if (slot?.height_class) {
            const hp = node(
              "span",
              slot.height_class === "tall" ? "T" : slot.height_class === "medium" ? "M" : "L",
            );
            hp.className = `sp-height-pip h-${slot.height_class}`;
            hp.title = `Height: ${slot.height_class}`;
            top.append(hp);
          }
          cell.append(top);

          const rawLabel = status === "empty" ? "—" : slot?.label || slot?.lot_ref || "Assigned";
          const lbl = node("div", rawLabel);
          lbl.className = "sp-cell-label";
          cell.append(lbl);
          if (slot) {
            cell.title = [code, slot.label, slot.lot_ref, slot.note].filter(Boolean).join(" · ");
          }

          if (status !== "empty" && slot) {
            const subParts: string[] = [];
            if (slot.item_count != null) subParts.push(`${slot.item_count}`);
            if (slot.area_m2 != null && slot.area_m2 > 0) subParts.push(`${slot.area_m2}m²`);
            if (subParts.length === 0 && slot.lot_ref) {
              subParts.push(slot.lot_ref.length > 10 ? `${slot.lot_ref.slice(0, 8)}…` : slot.lot_ref);
            }
            const subText = node("span", subParts.join(" · ") || status);
            subText.style.overflow = "hidden";
            subText.style.textOverflow = "ellipsis";
            const sub = node("div", subText);
            sub.className = "sp-cell-sub";
            if (slot.paired_slot_id) {
              const pg = node("span", "⇄");
              pg.className = "sp-pair-glyph";
              pg.title = "Paired control linked";
              sub.append(pg);
            }
            cell.append(sub);
          }

          cell.addEventListener("click", () => {
            selectedCoord = { row: r, col: c };
            render();
          });
          grid.append(cell);
        }
      }

      const scrollWrap = node("div", grid);
      scrollWrap.className = "sp-grid-scroll";

      const legend = node("div");
      legend.className = "sp-legend";
      const addLegend = (color: string, text: string) => {
        const dot = node("span");
        dot.className = "sp-legend-dot";
        dot.style.background = color;
        legend.append(node("span", dot, text));
      };
      addLegend("#18181b", "T = Tall (≥1.8 m)");
      addLegend("#d6d3cd", "M = Medium");
      addLegend("#047857", "L = Low / Dwarf");
      addLegend("#ea580c", "Orange ring = Tall ↔ Low shading risk");
      addLegend("#b91c1c", "Red = Quarantine / Compromised");

      const leftCol = node("div");
      const mapCard = section(metaBar, scrollWrap, legend);
      if (zone.over_capacity || zone.shading_conflicts.length > 0 || zone.quarantine_alerts.length > 0) {
        if (zone.over_capacity) {
          const capAlert = node(
            "div",
            `Capacity exceeded: allocated ${zone.allocated_area_m2} m² exceeds usable ${zone.usable_area_m2} m².`,
          );
          capAlert.className = "sp-alert is-danger";
          capAlert.style.marginTop = "10px";
          mapCard.append(capAlert);
        }
        const totalAdj = zone.quarantine_alerts.length + zone.shading_conflicts.length;
        if (totalAdj > 0) {
          const alerts = node("div");
          alerts.className = "sp-alert-list";
          alerts.dataset.testid = "spatial-conflicts";
          for (const c of zone.quarantine_alerts.slice(0, 12)) {
            const a = node("div", c.message);
            a.className = "sp-alert is-danger";
            alerts.append(a);
          }
          for (const c of zone.shading_conflicts.slice(0, 12)) {
            const a = node("div", c.message);
            a.className = "sp-alert";
            alerts.append(a);
          }
          if (zone.shading_conflicts.length > 12) {
            alerts.append(node("p", `+${zone.shading_conflicts.length - 12} more shading conflicts.`));
          }
          const summaryParts: string[] = [];
          if (zone.quarantine_alerts.length > 0) summaryParts.push(`${zone.quarantine_alerts.length} quarantine`);
          if (zone.shading_conflicts.length > 0) summaryParts.push(`${zone.shading_conflicts.length} shading`);
          const det = details(`Spatial proximity notices: ${totalAdj} total — ${summaryParts.join(" · ")}`, alerts);
          det.className = "sp-alerts-details";
          det.open = totalAdj <= 3;
          mapCard.append(det);
        }
      }
      leftCol.append(mapCard);

      let covDet: HTMLDetailsElement | null = null;
      if (data.zones.length >= 2) {
        const zoneById = new Map(data.zones.map((z) => [z.zone_id, z]));
        const slotById = new Map(data.slots.map((s) => [s.slot_id, s]));
        const primaryZones = data.zones.filter((z) => z.zone_kind === "field_plot");
        const sourceZoneIds = new Set(
          primaryZones.length > 0 ? primaryZones.map((z) => z.zone_id) : [zone.zone_id],
        );
        const primarySlots = data.slots
          .filter((s) => sourceZoneIds.has(s.zone_id) && s.status !== "empty")
          .sort((a, b) => a.code.localeCompare(b.code));
        let okCnt = 0;
        let compCnt = 0;
        let gapCnt = 0;
        const covRows = primarySlots.map((s) => {
          const paired = s.paired_slot_id ? slotById.get(s.paired_slot_id) ?? null : null;
          let state: "ok" | "compromised" | "unpaired" = "unpaired";
          if (paired) {
            if (paired.status === "compromised" || paired.status === "quarantine") {
              state = "compromised";
              compCnt += 1;
            } else {
              state = "ok";
              okCnt += 1;
            }
          } else {
            gapCnt += 1;
          }
          return { slot: s, paired, state };
        });
        const shownRows = pairFilterGapsOnly ? covRows.filter((r) => r.state !== "ok") : covRows;
        const jumpBtn = (target: SlotItem, text: string) => {
          const b = button(text, () => {
            selectedZoneId = target.zone_id;
            selectedCoord = { row: target.row_idx, col: target.col_idx };
            render();
          });
          b.className = "pp-chip-btn";
          b.style.fontFamily = "var(--font-mono, ui-monospace, monospace)";
          return b;
        };
        const filterBtn = button(
          pairFilterGapsOnly ? `Show all (${covRows.length})` : `Gaps & compromised (${compCnt + gapCnt})`,
          () => {
            pairFilterGapsOnly = !pairFilterGapsOnly;
            render();
          },
        );
        filterBtn.className = "pp-btn-sm";
        const covHead = node(
          "div",
          node(
            "div",
            node("h3", "Dual-Zone Paired-Control Coverage"),
            (() => {
              const sm = node("small", `${okCnt} paired OK · ${compCnt} control compromised · ${gapCnt} unpaired`);
              sm.style.fontVariantNumeric = "tabular-nums";
              return sm;
            })(),
          ),
          filterBtn,
        );
        covHead.className = "pp-card-head";
        const covTable = table(
          ["Primary slot", "Height", "Status", "Paired control", "Coverage"],
          shownRows.map(({ slot: s, paired, state }) => {
            const pZone = paired ? zoneById.get(paired.zone_id) : null;
            const rawZone = (pZone?.name || "").trim();
            const shortZone = rawZone.length > 18 ? `${rawZone.slice(0, 16)}…` : rawZone;
            const covMark = node(
              "mark",
              state === "ok" ? "Paired OK" : state === "compromised" ? "Control compromised" : "Unpaired",
            );
            covMark.className = state === "ok" ? "" : state === "compromised" ? "danger" : "warn";
            const stMark = node("mark", s.status);
            if (s.status === "compromised" || s.status === "quarantine") stMark.className = "danger";
            else if (s.status === "reserved") stMark.className = "neutral";
            return [
              jumpBtn(s, `${s.code} · ${(s.label || "Slot").slice(0, 28)}`),
              s.height_class ? s.height_class : "—",
              stMark,
              paired
                ? jumpBtn(paired, `${paired.code}${shortZone ? ` · ${shortZone}` : ""}`)
                : node("small", "No linked control"),
              covMark,
            ];
          }),
          "All primary slots have healthy paired controls.",
        );
        covTable.querySelector("table")?.classList.add("sp-cov-table");
        covDet = details(
          `Paired-Control Coverage Matrix (${okCnt} OK · ${compCnt} compromised · ${gapCnt} unpaired)`,
          covHead,
          covTable,
        );
        covDet.open = compCnt > 0 || pairFilterGapsOnly;
        covDet.dataset.testid = "spatial-paired-coverage";
      }

      if (canWrite()) {
        const csvExample =
          "row,col,label,lot_ref,area_m2,spacing_cm,item_count,height_class,status\nA,1,V01 Round Yellow Tall,V01-1854,5.4,30,50,tall,active\n";
        leftCol.append(
          details(
            "Bulk Assign Slots (CSV)",
            form(
              "Import Slot Map",
              async (v) => {
                const parsed = parseDelimitedTable(v.csv ?? "");
                if (parsed.rows.length === 0) throw new Error("CSV contains no rows.");
                const payloadSlots = parsed.rows.map((r, idx) => {
                  const rowIdx = parseRowInput(r.row ?? r.row_idx ?? "");
                  const colIdx = parseInt(r.col ?? r.col_idx ?? "", 10) - 1;
                  if (rowIdx < 0 || !Number.isFinite(colIdx) || colIdx < 0) {
                    throw new Error(`Row ${idx + 1}: invalid row/col coordinate.`);
                  }
                  return {
                    row_idx: rowIdx,
                    col_idx: colIdx,
                    ...(r.code ? { code: r.code } : {}),
                    label: r.label ?? "",
                    lot_ref: r.lot_ref || null,
                    area_m2: r.area_m2 ? Number(r.area_m2) : null,
                    spacing_cm: r.spacing_cm ? Number(r.spacing_cm) : null,
                    item_count: r.item_count ? parseInt(r.item_count, 10) : null,
                    height_class: r.height_class || null,
                    status: r.status || "active",
                    note: r.note ?? "",
                  };
                });
                const res = await ctx.invokeCommand<{ upserted_count: number }>(
                  "spatial.batch_upsert_slots",
                  {
                    request_key: crypto.randomUUID(),
                    project_id: ctx.projectId,
                    zone_id: zone.zone_id,
                    slots: payloadSlots,
                  },
                );
                ctx.notify("success", `Assigned ${res.result?.upserted_count ?? payloadSlots.length} slot(s).`);
                ctx.emitChanged();
                await load();
              },
              textarea("csv", "CSV (row as A/B or 1/2, col 1-based)", true, csvExample, csvExample, 6),
            ),
          ),
        );
      }

      // Right inspector pane
      const rightCol = node("div");
      if (selectedCoord) {
        const existing = slotByCoord.get(`${selectedCoord.row}:${selectedCoord.col}`);
        const code = existing?.code ?? `${rowLetter(selectedCoord.row)}-${String(selectedCoord.col + 1).padStart(2, "0")}`;
        const otherSlots: readonly (readonly [string, string])[] = [
          ["", "No paired control"],
          ...data.slots
            .filter((s) => s.slot_id !== existing?.slot_id && s.status !== "empty")
            .slice(0, 80)
            .map((s) => {
              const zn = data.zones.find((z) => z.zone_id === s.zone_id)?.name ?? "";
              return [s.slot_id, `${zn ? `${zn} · ` : ""}${s.code} ${s.label}`.trim()] as const;
            }),
        ];

        const sForm = form(
          "Save Slot",
          async (v) => {
            await ctx.invokeCommand("spatial.upsert_slot", {
              request_key: crypto.randomUUID(),
              project_id: ctx.projectId,
              zone_id: zone.zone_id,
              row_idx: selectedCoord!.row,
              col_idx: selectedCoord!.col,
              code: v.code || code,
              label: v.label ?? "",
              lot_ref: v.lot_ref || null,
              area_m2: v.area_m2 ? Number(v.area_m2) : null,
              spacing_cm: v.spacing_cm ? Number(v.spacing_cm) : null,
              item_count: v.item_count ? parseInt(v.item_count, 10) : null,
              height_class: v.height_class || null,
              status: v.status || "active",
              paired_slot_id: v.paired_slot_id || null,
              note: v.note ?? "",
            });
            ctx.notify("success", `Saved slot ${code}.`);
            ctx.emitChanged();
            await load();
          },
          input("code", "Slot Code", "text", false, code),
          input("label", "Label / Variety / Sample", "text", false, existing?.label ?? "", "e.g. V14 Dwarf White"),
          input("lot_ref", "Linked Lot Code / ID", "text", false, existing?.lot_ref ?? "", "e.g. V14-1854"),
          select("height_class", "Height Tier", HEIGHT_CHOICES, existing?.height_class ?? ""),
          select("status", "Status", STATUS_CHOICES, existing?.status ?? "active"),
          input("area_m2", "Allocated Area (m²)", "number", false, existing?.area_m2 != null ? String(existing.area_m2) : ""),
          input("spacing_cm", "Row Spacing (cm)", "number", false, existing?.spacing_cm != null ? String(existing.spacing_cm) : ""),
          input("item_count", `Count (${zone.unit_label})`, "number", false, existing?.item_count != null ? String(existing.item_count) : ""),
          select("paired_slot_id", "Paired Control Slot", otherSlots, existing?.paired_slot_id ?? ""),
          input("note", "Note", "text", false, existing?.note ?? ""),
        );
        rightCol.append(section(node("h3", `Slot ${code}`), sForm));
      } else {
        rightCol.append(
          section(
            node("h3", "Slot Inspector"),
            node(
              "p",
              "Select any cell on the 2D grid to assign a lot, set height tier (for shading checks), link a greenhouse/control pair, or mark quarantine.",
            ),
            zone.notes ? node("p", zone.notes) : node("span"),
          ),
        );
      }

      const wb = node("div", leftCol, rightCol);
      wb.className = "sp-workbench";
      body.append(wb);
      if (covDet) body.append(covDet);

      root.replaceChildren(header, body);
    }

    void load();
    return {
      update(nextCtx) {
        const changed = nextCtx.projectId !== ctx.projectId || nextCtx.orgId !== ctx.orgId;
        ctx = nextCtx;
        if (changed) {
          selectedZoneId = null;
          selectedCoord = null;
          void load();
        } else {
          render();
        }
      },
      unmount() {
        destroyed = true;
      },
    };
  },
};

export default page;
