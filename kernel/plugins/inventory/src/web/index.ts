import {lotPage} from "./lots.js";
import { parseDelimitedTable, projectPage, type DomPageDefinition } from "@airalogy/plugin-sdk-web";

interface Item {
  item_id: string;
  name: string;
  location: string;
  unit: string;
  lot: string;
  supplier?: string;
  category?: string;
  status_tag?: string;
  parent_item_id?: string | null;
  aliases?: string[];
  derivation_kind?: string | null;
  ordered_qty?: number | null;
  rejected_qty?: number | null;
  rejection_reason?: string | null;
  invoice_ref?: string | null;
  traits?: Record<string, string>;
  annual_living_control?: boolean;
  retirement_reason?: string | null;
  custody_holder?: string | null;
  yield_summary?: {
    season?: string | null;
    sown_qty?: number | null;
    emerged_qty?: number | null;
    fruiting_qty?: number | null;
    germination_pct?: number | null;
    viable_qty?: number;
    ambiguous_qty?: number;
    rejected_qty?: number;
    total_harvested?: number;
    rejection_breakdown?: string | null;
  } | null;
  minimum: string;
  on_hand: string;
  available: string;
  reserved: string;
  expires_on?: string;
  reservations: { id: string; actor: string; note: string; quantity: string; expires_at?: string }[];
}
interface Movement {
  name: string;
  location: string;
  destination?: string;
  action: string;
  before: string;
  after: string;
  quantity: string;
  unit: string;
  actor: string;
  at: string;
  note: string;
  record_id?: string;
}

const BUILTIN_CATEGORIES: readonly (readonly [string, string])[] = [
  ["seed_lot", "Seed lot"],
  ["reagent", "Reagent"],
  ["specimen", "Specimen"],
  ["plasmid", "Plasmid"],
  ["cell_line", "Cell line"],
  ["consumable", "Consumable"],
  ["general", "General"],
];

const STATUS_CHOICES: readonly (readonly [string, string])[] = [
  ["active", "Active"],
  ["trial", "Trial screening"],
  ["verified_pure", "Verified pure"],
  ["quarantined", "Quarantined"],
  ["identity_compromised", "Identity compromised"],
  ["retired", "Retired"],
  ["archived", "Archived"],
];

const STATUS_LABELS: Record<string, string> = Object.fromEntries(STATUS_CHOICES);


const DERIVATION_CHOICES: readonly (readonly [string, string])[] = [
  ["", "Unspecified"],
  ["purchased", "Purchased"],
  ["selfed_harvest", "Selfed harvest"],
  ["single_plant_isolation", "Single-plant isolation"],
  ["reciprocal_cross", "Reciprocal cross"],
  ["split", "Split / aliquot"],
  ["rescue_transplant", "Rescue transplant"],
];

const DERIVATION_LABELS: Record<string, string> = Object.fromEntries(
  DERIVATION_CHOICES.filter(([k]) => Boolean(k)),
);

function parseAliases(raw?: string): string[] {
  return (raw ?? "")
    .split(/[|;,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const SAMPLE_CSV = [
  "name,lot,supplier,location,unit,quantity,category,status_tag,note",
  "Glass slides,SL-01,Example Supplies,Shelf A,box,12,consumable,active,Opening stock",
  "Labels,LB-02,Example Supplies,Shelf B,roll,5,general,active,Received",
].join("\n");

function parseTraitsText(raw?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of (raw ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sep = trimmed.includes(":") ? ":" : "=";
    const idx = trimmed.indexOf(sep);
    if (idx <= 0) continue;
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

function formatTraitsText(traits?: Record<string, string>): string {
  return Object.entries(traits ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function statusMarkClass(status?: string): string {
  if (status === "quarantined" || status === "identity_compromised") return "danger";
  if (status === "trial") return "warn";
  if (status === "archived" || status === "retired") return "neutral";
  return "";
}

const persistedFilters = new Map<string, { q: string; supplier: string; status: string }>();

const mainPage=projectPage<{ items: Item[]; events: Movement[] }>(
  "inventory",
  "Inventory",
  "Track stock, suppliers, storage, reservations, and lot history.",
  ["Stock", "Trait Match", "Reservations", "History"],
  (
    { items, events },
    { ctx, doc, body, tab, node, section, form, input, textarea, select, button, send, tiles, row, table, details },
  ) => {
    const itemById = new Map(items.map((i) => [i.item_id, i]));
    const categories = new Map(BUILTIN_CATEGORIES);
    const profiles = ctx.getExtensions?.<{
      category: string; title: string; default_unit: string; features?: string[];
    }>("airalogy.inventory/item-profiles").map(e => e.data) ?? [];
    const feature = (i: Item, name: string) =>
      profiles.some(p => p.category === i.category && p.features?.includes(name));
    for (const p of profiles) categories.set(p.category, p.title);
    for (const { data } of ctx.getExtensions?.<{ category: string; label: string }>("airalogy.inventory/lot-views") ?? []) {
      if (!categories.has(data.category)) categories.set(data.category, data.label);
    }
    const CATEGORY_CHOICES = [...categories.entries()];
    const low = (i: Item) => Number(i.available) <= Number(i.minimum) && i.status_tag !== "archived";
    const day = (ctx.asOf?.until ?? new Date().toISOString()).slice(0, 10);
    const expired = (i: Item) => !!i.expires_on && i.expires_on < day;
    const holds = items.flatMap((i) => i.reservations.map((h) => ({ i, h })));
    const suppliers = [...new Set(items.map((i) => (i.supplier || "").trim()).filter(Boolean))].sort();
    const verifiedPureCount = items.filter((i) => i.status_tag === "verified_pure").length;
    const livingCtrlCount = items.filter((i) => i.annual_living_control).length;
    const quarantinedCount = items.filter((i) => i.status_tag === "quarantined" || i.status_tag === "identity_compromised").length;
    const retiredCount = items.filter((i) => i.status_tag === "retired").length;
    const isViewer = ctx.capabilities?.role === "viewer";
    const grant = ctx.capabilities?.domain_grants?.["plugin:airalogy.inventory"];
    const canEdit = !isViewer && grant !== "none" && grant !== "read";

    body.append(
      tiles({
        "Stock lots": suppliers.length > 0 ? `${items.length} (${suppliers.length} supp.)` : items.length,
        ...(livingCtrlCount || verifiedPureCount
          ? { "Verified pure": livingCtrlCount > 0 ? `${verifiedPureCount} (${livingCtrlCount} ctrl)` : verifiedPureCount }
          : { "Reserved lots": items.filter(i => i.reservations.length).length }),
        "Quar. / Retired": quarantinedCount + retiredCount,
        "Low / Expiring": items.filter((i) => low(i) || expired(i)).length,
      }),
    );

    if (tab === "Trait Match") {
      const withTraits = items.filter((i) => Object.keys(i.traits ?? {}).length > 0);
      if (withTraits.length === 0) {
        body.append(
          section(
            node("h3", "Trait Fingerprint Comparison"),
            node(
              "p",
              "No lots have structured trait metadata yet. Open Manage → Edit metadata on a lot to record key: value traits (e.g. flower_color: violet).",
            ),
          ),
        );
        return;
      }
      const defaultSrc =
        withTraits.find((i) => i.derivation_kind === "single_plant_isolation" || i.status_tag === "quarantined")
          ?.item_id ?? withTraits[0]!.item_id;
      const srcCtrl = select(
        "trait_src",
        "Source lot to match",
        withTraits.map((i) => [
          i.item_id,
          i.name,
          [i.lot, i.location, `${Object.keys(i.traits ?? {}).length} traits`].filter(Boolean).join(" · "),
        ] as const),
        defaultSrc,
      );
      const srcSel = srcCtrl.querySelector<HTMLSelectElement>("select")!;
      const sameSupCtrl = input("same_supplier", "Same supplier only", "checkbox", false);
      const sameSupChk = sameSupCtrl.querySelector<HTMLInputElement>("input")!;
      sameSupChk.checked = true;
      const resultsHost = node("div");

      const runCompare = async () => {
        if (!srcSel.value) return;
        resultsHost.replaceChildren(node("p", "Comparing structured trait fingerprints…"));
        const res = await ctx.invokeCommand<{
          source: { lot?: string; name: string; supplier?: string; traits: Record<string, string> };
          trait_keys: string[];
          matches: Array<{
            item_id: string;
            lot?: string;
            name: string;
            supplier?: string;
            status_tag?: string;
            compared: number;
            matched: number;
            score_pct: number;
            differing: Array<{ key: string; source_val: string; target_val: string }>;
          }>;
        }>("inventory.compare_traits", {
          project_id: ctx.projectId,
          source_item_id: srcSel.value,
          same_supplier: sameSupChk.checked,
        });
        const payload = res.result;
        if (!payload) {
          resultsHost.replaceChildren(node("p", "No comparison result returned."));
          return;
        }
        const traitSummary = node(
          "div",
          ...payload.trait_keys.map((k) => {
            const c = node("span", `${k}: ${payload.source.traits[k]}`);
            c.className = "pp-chip";
            return c;
          }),
        );
        traitSummary.className = "pp-chip-row";
        traitSummary.style.margin = "8px 0 12px";

        const matchTable = table(
          ["Candidate lot", "Supplier", "Status", "Matched", "Score %", "Differences"],
          payload.matches.map((m) => {
            const sc = node("mark", `${m.score_pct.toFixed(1)}%`);
            if (m.score_pct === 100) sc.className = "";
            else if (m.score_pct >= 75) sc.className = "warn";
            else sc.className = "neutral";
            const st = node("mark", STATUS_LABELS[m.status_tag || "active"] ?? (m.status_tag || "Active"));
            st.className = statusMarkClass(m.status_tag);
            const diffText =
              m.differing.length === 0
                ? "Zero deviation across all compared traits"
                : m.differing
                    .slice(0, 4)
                    .map((d) => `${d.key}: ${d.source_val} vs ${d.target_val}`)
                    .join(" · ") + (m.differing.length > 4 ? ` (+${m.differing.length - 4})` : "");
            return [
              `${m.lot ? `${m.lot} · ` : ""}${m.name}`,
              m.supplier || "—",
              st,
              `${m.matched} / ${m.compared}`,
              sc,
              diffText,
            ];
          }),
          "No other lots share comparable trait keys under the active filter.",
        );
        resultsHost.replaceChildren(
          node("small", `Source: ${payload.source.lot || ""} ${payload.source.name} (${payload.trait_keys.length} traits)`),
          traitSummary,
          matchTable,
        );
      };

      srcSel.onchange = () => void runCompare();
      sameSupChk.onchange = () => void runCompare();
      const refreshBtn = button("Compare", () => runCompare(), true);
      body.append(
        section(
          node("h3", "Cross-Lot Trait Fingerprint Comparison"),
          node("p", "Compare structured traits against same-supplier or all project lots to diagnose admixture or confirm line identity."),
          row(srcCtrl, sameSupCtrl, refreshBtn),
          resultsHost,
        ),
      );
      void runCompare();
      return;
    }

    if (tab === "History") {
      body.append(
        section(
          table(
            ["When", "Item", "Movement", "Quantity", "Balance", "By", "Note / record"],
            events.map((e) => [
              new Date(e.at).toLocaleString(),
              e.name + " · " + e.location,
              e.action + (e.destination ? " → " + e.destination : ""),
              e.quantity + " " + e.unit,
              e.before + " → " + e.after,
              e.actor,
              [e.note, e.record_id].filter(Boolean).join(" · "),
            ]),
          ),
        ),
      );
      return;
    }

    if (tab === "Reservations") {
      for (const { i, h } of holds) {
        const payload = { item_id: i.item_id, reservation_id: h.id };
        body.append(
          section(
            node("h3", i.name + " · " + h.quantity + " " + i.unit),
            node(
              "p",
              [
                i.location,
                i.lot,
                i.supplier,
                h.actor,
                h.note,
                h.expires_at ? new Date(h.expires_at).toLocaleString() : "No expiry",
              ]
                .filter(Boolean)
                .join(" · "),
            ),
            row(button("Release", () => send("release", payload))),
            form(
              "Record usage",
              (v) => send("consume", { ...payload, ...v }),
              input("record_id", "Record ID (optional)", "text", false),
            ),
          ),
        );
      }
      if (!holds.length) body.append(section("No active reservations."));
      return;
    }

    const qty = (name = "quantity", title = "Quantity") => input(name, title, "number");

    if (!isViewer) {
      const parentChoices = [
        ["", "None (original intake)"] as const,
        ...items.map((it) => [it.item_id, it.name, [it.lot, it.location].filter(Boolean).join(" · ")] as const),
      ];
      const add = details(
        "+ Register a stock lot",
        form(
          "Register lot",
          (v) =>
            send("create", {
              name: v.name,
              location: v.location,
              ...(v.lot ? { lot: v.lot } : {}),
              unit: v.unit,
              quantity: Number(v.quantity),
              minimum: Number(v.minimum || 0),
              ...(v.supplier ? { supplier: v.supplier } : {}),
              category: v.category || "general",
              status_tag: v.status_tag || "active",
              ...(v.parent_item_id ? { parent_item_id: v.parent_item_id } : {}),
              ...(v.aliases ? { aliases: parseAliases(v.aliases) } : {}),
              ...(v.derivation_kind ? { derivation_kind: v.derivation_kind } : {}),
              ...(v.ordered_qty !== undefined ? { ordered_qty: Number(v.ordered_qty) } : {}),
              ...(v.rejected_qty !== undefined ? { rejected_qty: Number(v.rejected_qty) } : {}),
              ...(v.rejection_reason ? { rejection_reason: v.rejection_reason } : {}),
              ...(v.invoice_ref ? { invoice_ref: v.invoice_ref } : {}),
              ...(v.expires_on ? { expires_on: v.expires_on } : {}),
              ...(v.note ? { note: v.note } : {}),
            }),
          input("name", "Item *", "text", true, "", "e.g. Glass slides"),
          input("aliases", "Aliases / synonyms (comma or |)", "text", false, "", "e.g. Internal item code"),
          input("supplier", "Supplier / Vendor", "text", false, "", "Supplier name"),
          input("location", "Location *", "text", true, "", "e.g. Room 12 / Shelf B"),
          input("lot", "Lot / Code", "text", false, "", "e.g. LOT-001"),
          select("category", "Category", CATEGORY_CHOICES, "general"),
          select("status_tag", "Status", STATUS_CHOICES, "active"),
          select("derivation_kind", "Derivation kind", DERIVATION_CHOICES, "purchased"),
          input("unit", "Unit *", "text", true, "", "e.g. boxes / pieces / mL"),
          qty("quantity", "Opening balance *"),
          input("ordered_qty", "Ordered qty (optional)", "number", false, "", "e.g. 50"),
          input("rejected_qty", "Rejected qty (optional)", "number", false, "", "e.g. 12"),
          input("rejection_reason", "Rejection reason (optional)", "text", false, "", "e.g. damaged package"),
          input("invoice_ref", "Invoice / claim ref", "text", false, "", "e.g. INV-001"),
          input("minimum", "Low stock threshold", "number", false, "", "0"),
          select("parent_item_id", "Derived from parent lot", parentChoices, ""),
          input("expires_on", "Expiry (optional)", "date", false),
          input("note", "Intake note (optional)", "text", false, "", "Provenance or storage note"),
        ),
      );
      add.open = false;

      // Batch CSV / TSV Import Drawer
      const csvAreaWrap = textarea(
        "csv_text",
        "Paste CSV or TSV rows (header required: name, location, unit; optional: lot, supplier, quantity, category, status_tag, minimum, expires_on, note)",
        false,
        "",
        SAMPLE_CSV,
        6,
      );
      const csvField = csvAreaWrap.querySelector<HTMLTextAreaElement>("textarea")!;
      csvField.dataset.testid = "inventory-batch-csv-input";

      const csvFileWrap = input("csv_file", "Or upload .csv / .tsv file", "file", false);
      const csvFileInput = csvFileWrap.querySelector<HTMLInputElement>("input")!;
      csvFileInput.accept = ".csv,.tsv,.txt";

      const dupModeCtrl = select(
        "on_duplicate",
        "If duplicate lot exists",
        [
          ["skip", "Skip existing lots"],
          ["reject", "Fail entire batch"],
        ],
        "skip",
      );
      const dupSel = dupModeCtrl.querySelector<HTMLSelectElement>("select")!;

      const previewBox = node("div");
      const importBtn = button(
        "Import 0 Lots",
        async () => {
          const parsed = parseDelimitedTable(csvField.value);
          const batchItems = parsed.rows
            .map((r) => ({
              name: r.name || r.item || r.variety || "",
              location: r.location || r.plot || r.bed || "Main Storage",
              unit: r.unit || profiles.find(p => p.category === r.category)?.default_unit || "pcs",
              ...(r.lot || r.code ? { lot: r.lot || r.code } : {}),
              ...(r.supplier || r.vendor ? { supplier: r.supplier || r.vendor } : {}),
              quantity: Number(r.quantity || r.opening_balance || r.qty || 0),
              minimum: Number(r.minimum || r.low_stock_threshold || 0),
              category: r.category || "general",
              status_tag: r.status_tag || r.status || "active",
              ...(r.aliases ? { aliases: parseAliases(r.aliases) } : {}),
              ...(r.derivation_kind ? { derivation_kind: r.derivation_kind.trim().toLowerCase() } : {}),
              ...(r.ordered_qty ? { ordered_qty: Number(r.ordered_qty) } : {}),
              ...(r.rejected_qty ? { rejected_qty: Number(r.rejected_qty) } : {}),
              ...(r.rejection_reason ? { rejection_reason: r.rejection_reason } : {}),
              ...(r.invoice_ref ? { invoice_ref: r.invoice_ref } : {}),
              ...(r.expires_on || r.expiry ? { expires_on: r.expires_on || r.expiry } : {}),
              ...(r.note || r.notes ? { note: r.note || r.notes } : {}),
            }))
            .filter((r) => r.name.trim().length > 0);
          if (batchItems.length === 0) {
            throw new Error("Paste at least one valid lot row with a name before importing.");
          }
          await send("import_lots", {
            items: batchItems,
            on_duplicate: dupSel.value === "reject" ? "reject" : "skip",
          });
        },
        true,
      );
      importBtn.dataset.testid = "inventory-batch-import-btn";
      importBtn.disabled = true;

      const updateCsvPreview = () => {
        const parsed = parseDelimitedTable(csvField.value);
        const validRows = parsed.rows.filter((r) => Boolean((r.name || r.item || r.variety || "").trim()));
        importBtn.textContent = `Import ${validRows.length} Lot${validRows.length === 1 ? "" : "s"}`;
        importBtn.disabled = validRows.length === 0;
        if (validRows.length === 0) {
          previewBox.replaceChildren();
          return;
        }
        const previewRows = validRows.slice(0, 6).map((r) => [
          r.name || r.item || r.variety || "",
          r.lot || r.code || "—",
          r.supplier || r.vendor || "—",
          r.location || r.plot || "Main Storage",
          `${r.quantity || r.qty || "0"} ${r.unit || profiles.find(p => p.category === r.category)?.default_unit || "pcs"}`,
          r.status_tag || r.status || "active",
        ]);
        const summaryNote = node(
          "small",
          validRows.length > 6
            ? `Previewing first 6 of ${validRows.length} lots ready for atomic import.`
            : `${validRows.length} lot${validRows.length === 1 ? "" : "s"} parsed and ready for atomic import.`,
        );
        previewBox.replaceChildren(
          summaryNote,
          table(["Item", "Lot", "Supplier", "Location", "Balance", "Status"], previewRows),
        );
      };

      csvField.addEventListener("input", updateCsvPreview);
      csvFileInput.addEventListener("change", async () => {
        const file = csvFileInput.files?.[0];
        if (!file) return;
        csvField.value = await file.text();
        updateCsvPreview();
        csvFileInput.value = "";
      });

      const sampleBtn = button("Load sample CSV", () => {
        csvField.value = SAMPLE_CSV;
        updateCsvPreview();
      });
      sampleBtn.className = "pp-btn-sm";

      const batchBox = details(
        "+ Batch Import Lots (CSV / Table)",
        row(csvFileWrap, dupModeCtrl, sampleBtn),
        csvAreaWrap,
        previewBox,
        row(importBtn),
      );
      batchBox.dataset.testid = "inventory-batch-import-details";
      batchBox.open = false;

      body.append(batchBox, add);
    }

    // Filter bar + Bulk selection state (persisted per project across saves)
    const filterKey = ctx.projectId || "__default__";
    const savedFilter = ctx.resourceId && itemById.has(ctx.resourceId)
      ? { q: ctx.resourceId, supplier: "", status: "" }
      : persistedFilters.get(filterKey) ?? { q: "", supplier: "", status: "" };
    let searchQuery = savedFilter.q;
    let supplierFilter = savedFilter.supplier;
    let statusFilter = savedFilter.status;
    const persistFilter = () =>
      persistedFilters.set(filterKey, { q: searchQuery, supplier: supplierFilter, status: statusFilter });
    const selectedIds = new Set<string>();
    const search = input(
      "search",
      "Find a lot",
      "search",
      false,
      searchQuery,
      "Filter by item, supplier, lot, location, or status…",
    );
    const supCtrl = select(
      "supplier_filter",
      "Supplier",
      [["", "All suppliers"], ...suppliers.map((s) => [s, s] as const)],
      supplierFilter,
    );
    const statCtrl = select(
      "status_filter",
      "Status",
      [["", "All statuses"], ...STATUS_CHOICES],
      statusFilter,
    );

    const bulkBar = node("div");
    bulkBar.className = "pp-notice";
    bulkBar.style.display = "none";
    bulkBar.style.marginBottom = "10px";

    const bulkStatusCtrl = select("bulk_status", "Set status", STATUS_CHOICES, "active");
    const bulkStatusSel = bulkStatusCtrl.querySelector<HTMLSelectElement>("select")!;
    const bulkNoteWrap = input("bulk_note", "Audit note (optional)", "text", false, "", "e.g. Verified constant across two seasons");
    const bulkNoteInput = bulkNoteWrap.querySelector<HTMLInputElement>("input")!;
    const bulkCountLabel = node("strong", "0 selected");
    const bulkApplyBtn = button(
      "Apply to Selected",
      async () => {
        if (selectedIds.size === 0) return;
        await send("batch_update_status", {
          item_ids: [...selectedIds],
          status_tag: bulkStatusSel.value || "active",
          ...(bulkNoteInput.value.trim() ? { note: bulkNoteInput.value.trim() } : {}),
        });
      },
      true,
    );
    bulkApplyBtn.dataset.testid = "inventory-bulk-status-apply";
    const bulkClearBtn = button("Clear selection", () => {
      selectedIds.clear();
      renderTable();
    });
    bulkBar.append(row(bulkCountLabel, bulkStatusCtrl, bulkNoteWrap, bulkApplyBtn, bulkClearBtn));

    const syncBulkBar = () => {
      if (canEdit && selectedIds.size > 0) {
        bulkBar.style.display = "";
        bulkCountLabel.textContent = `${selectedIds.size} lot${selectedIds.size === 1 ? "" : "s"} selected`;
        bulkApplyBtn.textContent = `Apply to ${selectedIds.size} Lot${selectedIds.size === 1 ? "" : "s"}`;
      } else {
        bulkBar.style.display = "none";
      }
    };

    const drawerHost = node("div");
    let drawerBackdrop: HTMLElement | null = null;
    const closeDrawer = () => {
      drawerBackdrop?.remove();
      drawerBackdrop = null;
    };

    const openManageDrawer = (i: Item) => {
      closeDrawer();
      const backdrop = node("div");
      backdrop.className = "pp-drawer-backdrop";
      backdrop.dataset.testid = "inventory-manage-drawer";
      backdrop.onclick = (ev) => {
        if (ev.target === backdrop) closeDrawer();
      };

      const panel = node("div");
      panel.className = "pp-drawer";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");

      const closeBtn = button("Close", () => closeDrawer());
      closeBtn.className = "pp-btn-sm";
      const statusText = STATUS_LABELS[i.status_tag || "active"] || i.status_tag || "Active";
      const statusMark = node("mark", statusText);
      statusMark.className = statusMarkClass(i.status_tag);

      const head = node(
        "div",
        node(
          "div",
          node("h3", i.name),
          node(
            "p",
            [i.lot, i.supplier, i.location, `${i.available} ${i.unit}`].filter(Boolean).join(" · "),
          ),
          node("div", statusMark),
        ),
        closeBtn,
      );
      head.className = "pp-drawer-head";

      const action = select("action", "Action", [
        ["update_lot", "Edit metadata / status / traits"],
        ...(feature(i, "harvest") ? [["record_harvest", "Record harvest / yield progeny"] as const] : []),
        ["record_custody", "Record custody handoff"],
        ["derive", "Derive child lot (isolate/split)"],
        ["receive", "Receive stock"],
        ["reserve", "Reserve stock"],
        ["consume", "Record usage"],
        ["transfer", "Transfer location"],
        ["adjust", "Set balance"],
      ]);
      const choice = action.querySelector("select")!;
      const editor = node("div");

      function configure() {
        const mode = choice.value;
        if (mode === "update_lot") {
          editor.replaceChildren(
            form(
              "Save metadata",
              async (v) => {
                await send("update_lot", {
                  item_id: i.item_id,
                  supplier: v.supplier ?? "",
                  category: v.category || i.category || "general",
                  status_tag: v.status_tag || i.status_tag || "active",
                  location: v.location || i.location,
                  aliases: parseAliases(v.aliases),
                  derivation_kind: v.derivation_kind || null,
                  ordered_qty: v.ordered_qty !== undefined ? Number(v.ordered_qty) : null,
                  rejected_qty: v.rejected_qty !== undefined ? Number(v.rejected_qty) : null,
                  rejection_reason: v.rejection_reason || null,
                  invoice_ref: v.invoice_ref || null,
                  retirement_reason: v.retirement_reason || null,
                  ...(feature(i, "living_control") ? { annual_living_control: v.annual_living_control === "on" } : {}),
                  traits: parseTraitsText(v.traits_text),
                  ...(v.occurred_at ? { occurred_at: v.occurred_at } : {}),
                  ...(v.note ? { note: v.note } : {}),
                });
                closeDrawer();
              },
              input("supplier", "Supplier", "text", false, i.supplier ?? ""),
              input("aliases", "Aliases / synonyms", "text", false, (i.aliases ?? []).join(" | ")),
              select("category", "Category", i.category && !categories.has(i.category)
                ? [...CATEGORY_CHOICES, [i.category, i.category] as const] : CATEGORY_CHOICES, i.category || "general"),
              select("status_tag", "Status", STATUS_CHOICES, i.status_tag || "active"),
              select("derivation_kind", "Derivation kind", DERIVATION_CHOICES, i.derivation_kind || ""),
              input("location", "Location", "text", true, i.location),
              input("ordered_qty", "Ordered qty", "number", false, i.ordered_qty != null ? String(i.ordered_qty) : ""),
              input("rejected_qty", "Rejected qty", "number", false, i.rejected_qty != null ? String(i.rejected_qty) : ""),
              input("rejection_reason", "Rejection reason", "text", false, i.rejection_reason ?? ""),
              input("retirement_reason", "Retirement / cull reason", "text", false, i.retirement_reason ?? "", "e.g. Replaced lot"),
              input("invoice_ref", "Invoice / claim ref", "text", false, i.invoice_ref ?? ""),
              ...(feature(i, "living_control") ? [(() => {
                const lc = input("annual_living_control", "Annual living control (re-sow yearly)", "checkbox", false);
                lc.querySelector<HTMLInputElement>("input")!.checked = Boolean(i.annual_living_control);
                return lc;
              })()] : []),
              textarea("traits_text", "Structured traits (one per line: key: value)", false, formatTraitsText(i.traits), "color: blue\nsize: medium", 4),
              input("occurred_at", "Event date (optional)", "date", false),
              input("note", "Reason / note", "text", false, "", "Reason for the change"),
            ),
          );
          return;
        }
        if (mode === "record_harvest") {
          editor.replaceChildren(
            form(
              "Record harvest",
              async (v) => {
                await send("record_harvest", {
                  parent_item_id: i.item_id,
                  child_name: v.child_name,
                  child_lot: v.child_lot ?? "",
                  location: v.location || i.location,
                  unit: v.unit || i.unit,
                  season: v.season ?? "",
                  derivation_kind: v.derivation_kind || "selfed_harvest",
                  status_tag: v.status_tag || "trial",
                  ...(v.sown_qty !== undefined ? { sown_qty: Number(v.sown_qty) } : {}),
                  ...(v.emerged_qty !== undefined ? { emerged_qty: Number(v.emerged_qty) } : {}),
                  ...(v.fruiting_qty !== undefined ? { fruiting_qty: Number(v.fruiting_qty) } : {}),
                  viable_qty: Number(v.viable_qty || 0),
                  ambiguous_qty: Number(v.ambiguous_qty || 0),
                  rejected_qty: Number(v.rejected_qty || 0),
                  ...(v.rejection_breakdown ? { rejection_breakdown: v.rejection_breakdown } : {}),
                  create_ambiguous_lot: v.create_ambiguous_lot === "on",
                  ...(v.occurred_at ? { occurred_at: v.occurred_at } : {}),
                  ...(v.note ? { note: v.note } : {}),
                });
                closeDrawer();
              },
              input("child_name", "Harvested lot name *", "text", true, `${i.name} · Harvest`),
              input("child_lot", "Harvest lot code", "text", false, `${i.lot || "LOT"}-H54`),
              input("location", "Storage location *", "text", true, i.location),
              input("unit", "Unit", "text", false, i.unit),
              input("season", "Season label", "text", false, "", "Season or year"),
              select("derivation_kind", "Derivation kind", DERIVATION_CHOICES.filter(([k]) => Boolean(k)), "selfed_harvest"),
              select("status_tag", "Child lot status", STATUS_CHOICES, "trial"),
              input("sown_qty", "Seeds sown", "number", false, "", "e.g. 50"),
              input("emerged_qty", "Plants emerged", "number", false, "", "e.g. 48"),
              input("fruiting_qty", "Plants fruiting", "number", false, "", "e.g. 45"),
              qty("viable_qty", "Viable harvested qty *"),
              input("ambiguous_qty", "Ambiguous hold qty", "number", false, "0"),
              input("rejected_qty", "Rejected / culled qty", "number", false, "0"),
              input("rejection_breakdown", "Rejection breakdown", "text", false, "", "e.g. 9 weevil, 5 shriveled"),
              (() => {
                const cb = input("create_ambiguous_lot", "Create separate quarantined hold lot for ambiguous items", "checkbox", false);
                cb.querySelector<HTMLInputElement>("input")!.checked = true;
                return cb;
              })(),
              input("occurred_at", "Harvest date", "date", false),
              input("note", "Harvest note", "text", false, ""),
            ),
          );
          return;
        }
        if (mode === "record_custody") {
          editor.replaceChildren(
            form(
              "Log handoff",
              async (v) => {
                await send("record_custody", {
                  item_id: i.item_id,
                  ...(v.from_actor ? { from_actor: v.from_actor } : {}),
                  to_actor: v.to_actor,
                  ...(v.scope ? { scope: v.scope } : {}),
                  ...(v.occurred_at ? { occurred_at: v.occurred_at } : {}),
                  ...(v.note ? { note: v.note } : {}),
                });
                closeDrawer();
              },
              input("from_actor", "From custodian", "text", false, i.custody_holder ?? "", "Defaults to current user"),
              input("to_actor", "To custodian *", "text", true, "", "e.g. technician@lab.org"),
              input("scope", "Delegated scope", "text", false, "", "e.g. Transplant 34 control pots to glasshouse"),
              input("occurred_at", "Handoff date", "date", false),
              input("note", "Handoff instructions / note", "text", false, ""),
            ),
          );
          return;
        }
        if (mode === "derive") {
          editor.replaceChildren(
            form(
              "Create child lot",
              async (v) => {
                await send("create", {
                  name: v.name,
                  location: v.location,
                  ...(v.lot ? { lot: v.lot } : {}),
                  unit: v.unit || i.unit,
                  quantity: Number(v.quantity),
                  supplier: i.supplier || "",
                  category: i.category || "general",
                  status_tag: v.status_tag || "trial",
                  parent_item_id: i.item_id,
                  ...(v.derivation_kind ? { derivation_kind: v.derivation_kind } : {}),
                  ...(v.occurred_at ? { occurred_at: v.occurred_at } : {}),
                  ...(v.note ? { note: v.note } : {}),
                });
                closeDrawer();
              },
              input("name", "Child lot name *", "text", true, `${i.name} · Split`),
              input("lot", "Child lot code", "text", false, `${i.lot || "LOT"}-01`),
              select("derivation_kind", "Derivation kind", DERIVATION_CHOICES.filter(([k]) => Boolean(k)), "split"),
              input("location", "Location *", "text", true, i.location),
              input("unit", "Unit *", "text", true, i.unit),
              qty("quantity", "Quantity *"),
              select("status_tag", "Status", STATUS_CHOICES, "quarantined"),
              input("occurred_at", "Derivation date (optional)", "date", false),
              input("note", "Derivation note", "text", false, "", "Reason for the split"),
            ),
          );
          return;
        }
        const edit = form(
          "Save",
          async ({ quantity, expires, occurred_at, ...rest }) => {
            await send(mode, {
              ...rest,
              item_id: i.item_id,
              quantity: Number(quantity),
              ...(occurred_at ? { occurred_at } : {}),
              ...(expires ? { expires_at: new Date(expires).toISOString() } : {}),
            });
            closeDrawer();
          },
          qty("quantity", mode === "adjust" ? "New balance" : "Quantity"),
          mode === "transfer" ? input("destination", "Destination") : null,
          mode === "reserve" ? input("expires", "Expires (optional)", "datetime-local", false) : null,
          mode === "consume" ? input("record_id", "Record ID (optional)", "text", false) : null,
          input("occurred_at", "Movement date (optional)", "date", false),
          input("note", mode === "adjust" ? "Reason" : "Note", "text", mode === "adjust"),
        );
        editor.replaceChildren(edit);
      }
      choice.onchange = configure;
      configure();

      const drawerBody = node("div", action, editor);
      drawerBody.className = "pp-drawer-body";
      panel.append(head, drawerBody);
      backdrop.append(panel);
      drawerBackdrop = backdrop;
      drawerHost.replaceChildren(backdrop);
    };

    const list = node("div");

    function renderTable() {
      const q = searchQuery.trim().toLowerCase();
      const shown = items.filter((i) => {
        if (supplierFilter && (i.supplier || "") !== supplierFilter) return false;
        if (statusFilter && (i.status_tag || "active") !== statusFilter) return false;
        if (!q) return true;
        return [
          i.name,
          i.item_id,
          ...(i.aliases ?? []),
          i.lot,
          i.location,
          i.supplier ?? "",
          i.category ?? "",
          i.status_tag ?? "",
          i.derivation_kind ?? "",
          i.invoice_ref ?? "",
        ]
          .join(" ")
          .toLowerCase()
          .includes(q);
      });
      syncBulkBar();

      const selectAllCb = doc.createElement("input");
      selectAllCb.type = "checkbox";
      selectAllCb.setAttribute("aria-label", "Select all visible lots");
      selectAllCb.checked = shown.length > 0 && shown.every((i) => selectedIds.has(i.item_id));
      selectAllCb.onchange = () => {
        if (selectAllCb.checked) {
          for (const i of shown) selectedIds.add(i.item_id);
        } else {
          for (const i of shown) selectedIds.delete(i.item_id);
        }
        renderTable();
      };

      list.replaceChildren(
        table(
          canEdit
            ? ["Sel", "Item", "Supplier", "Location / lot", "Status", "Available", "Lineage", ""]
            : ["Item", "Supplier", "Location / lot", "Status", "Available", "Lineage", ""],
          shown.map((i) => {
            const availMark = node("mark", `${i.available} ${i.unit}`);
            if (low(i)) {
              availMark.className = "warn";
              availMark.append(" · Low");
            }
            const availCell = node("div", availMark);
            if (i.rejected_qty != null && i.rejected_qty > 0) {
              const reasonClean = i.rejection_reason ? i.rejection_reason.replaceAll("_", " ") : "";
              const splitText =
                i.ordered_qty != null
                  ? `${Math.max(0, i.ordered_qty - i.rejected_qty)}/${i.ordered_qty} recv · -${i.rejected_qty}${reasonClean ? ` ${reasonClean}` : ""}`
                  : `-${i.rejected_qty}${reasonClean ? ` ${reasonClean}` : ""}`;
              const splitNote = node("small", splitText);
              splitNote.style.display = "block";
              splitNote.style.marginTop = "3px";
              splitNote.style.color = "var(--danger, #b91c1c)";
              splitNote.style.fontVariantNumeric = "tabular-nums";
              availCell.append(splitNote);
            }
            const statusText = STATUS_LABELS[i.status_tag || "active"] || i.status_tag || "Active";
            const statusMark = node("mark", statusText);
            statusMark.className = statusMarkClass(i.status_tag);
            const statusCell = node("div", statusMark);
            if (i.annual_living_control) {
              const lcSub = node("small", "Living control");
              lcSub.style.display = "block";
              lcSub.style.marginTop = "2px";
              lcSub.style.color = "var(--accent-teal, #0f766e)";
              lcSub.style.whiteSpace = "nowrap";
              statusCell.append(lcSub);
            } else if (i.retirement_reason) {
              const rrSub = node("small", i.retirement_reason.replaceAll("_", " "));
              rrSub.style.display = "block";
              rrSub.style.marginTop = "2px";
              statusCell.append(rrSub);
            }

            const parentItem = i.parent_item_id ? itemById.get(i.parent_item_id) : null;
            const derivLabel = i.derivation_kind ? DERIVATION_LABELS[i.derivation_kind] ?? i.derivation_kind : "";
            const lineageText = parentItem
              ? `← ${parentItem.lot || parentItem.name}`
              : i.parent_item_id
                ? `← ${i.parent_item_id.slice(0, 10)}`
                : derivLabel || "Original";
            const lineageChip = node("span", lineageText);
            lineageChip.className = parentItem ? "pp-chip is-teal" : "pp-chip";
            lineageChip.style.whiteSpace = "nowrap";
            lineageChip.title = parentItem
              ? `Derived from ${parentItem.name} (${parentItem.lot || parentItem.item_id})${derivLabel ? ` · ${derivLabel}` : ""}`
              : derivLabel || "Original acquired lot";

            const lineageCell = node("div", lineageChip);
            if (parentItem && derivLabel) {
              const dSub = node("small", derivLabel);
              dSub.style.display = "block";
              dSub.style.marginTop = "2px";
              lineageCell.append(dSub);
            } else if (i.invoice_ref) {
              const shortInv = /^claim_[a-z0-9]{8,}$/i.test(i.invoice_ref)
                ? `Claim #${i.invoice_ref.slice(-4)}`
                : i.invoice_ref.length > 14
                  ? `${i.invoice_ref.slice(0, 12)}…`
                  : i.invoice_ref;
              const invSub = node("small", shortInv);
              invSub.title = i.invoice_ref;
              invSub.style.display = "block";
              invSub.style.marginTop = "2px";
              invSub.style.whiteSpace = "nowrap";
              invSub.style.fontFamily = "var(--font-mono, ui-monospace, monospace)";
              lineageCell.append(invSub);
            }

            const itemParts: Array<Node | string | null> = [node("div", i.name)];
            if ((i.aliases?.length ?? 0) > 0) {
              const aliasEl = node("small", i.aliases!.join(" · "));
              aliasEl.style.display = "block";
              aliasEl.style.fontStyle = "italic";
              itemParts.push(aliasEl);
            }
            const catMeta = [
              categories.get(i.category || "general") || i.category || "General",
              i.custody_holder ? `Holder: ${i.custody_holder.split("@")[0]}` : "",
              Object.keys(i.traits ?? {}).length > 0 ? `${Object.keys(i.traits!).length} traits` : "",
            ]
              .filter(Boolean)
              .join(" · ");
            itemParts.push(node("small", catMeta));
            const itemCell = node("div", ...itemParts);
            itemCell.style.minWidth = "130px";
            itemCell.style.overflowWrap = "break-word";
            itemCell.style.wordBreak = "normal";

            const rowCb = doc.createElement("input");
            rowCb.type = "checkbox";
            rowCb.checked = selectedIds.has(i.item_id);
            rowCb.setAttribute("aria-label", `Select ${i.name}`);
            rowCb.dataset.lotCode = i.lot || i.name;
            rowCb.onchange = () => {
              if (rowCb.checked) selectedIds.add(i.item_id);
              else selectedIds.delete(i.item_id);
              syncBulkBar();
            };

            const manageBtn = button("Manage", () => openManageDrawer(i));
            manageBtn.className = "pp-btn-sm";
            manageBtn.dataset.testid = `inventory-manage-${i.lot || i.item_id}`;

            const locCell = node("div");
            if (i.location) locCell.append(node("div", i.location));
            if (i.lot) {
              const lotSub = node("small", i.lot);
              lotSub.style.display = "block";
              lotSub.style.fontFamily = "var(--font-mono, ui-monospace, monospace)";
              lotSub.style.whiteSpace = "nowrap";
              locCell.append(lotSub);
            }
            locCell.title = [i.location, i.lot].filter(Boolean).join(" · ");

            return [
              ...(canEdit ? [rowCb] : []),
              itemCell,
              i.supplier || "—",
              locCell,
              statusCell,
              availCell,
              lineageCell,
              isViewer ? "" : manageBtn,
            ];
          }),
          items.length
            ? "No lots match your active filters."
            : "No stock lots registered yet — use '+ Batch Import Lots (CSV / Table)' or '+ Register a stock lot' above.",
        ),
      );
      const tbl = list.querySelector<HTMLTableElement>("table");
      if (tbl) tbl.classList.add("inv-stock-table");
      if (canEdit) {
        const firstTh = list.querySelector<HTMLElement>("thead th");
        if (firstTh) {
          firstTh.replaceChildren(selectAllCb);
        }
      }
    }

    renderTable();
    const searchField = search.querySelector<HTMLInputElement>("input")!;
    searchField.oninput = () => {
      searchQuery = searchField.value;
      persistFilter();
      renderTable();
    };
    supCtrl.querySelector<HTMLSelectElement>("select")!.onchange = (e) => {
      supplierFilter = (e.target as HTMLSelectElement).value;
      persistFilter();
      renderTable();
    };
    statCtrl.querySelector<HTMLSelectElement>("select")!.onchange = (e) => {
      statusFilter = (e.target as HTMLSelectElement).value;
      persistFilter();
      renderTable();
    };

    const stockStyle = doc.createElement("style");
    stockStyle.textContent = [
      ".inv-stock-table th,.inv-stock-table td{padding:7px 5px!important;min-width:0!important;font-size:12px!important}",
      ".inv-stock-table th:first-child,.inv-stock-table td:first-child{width:26px;padding:7px 3px 7px 6px!important;text-align:center}",
      ".inv-stock-table th:last-child,.inv-stock-table td:last-child{width:1%;white-space:nowrap;text-align:right;padding-right:6px!important;position:sticky;right:0;background:var(--bg-surface,#fff);box-shadow:-6px 0 10px -8px rgba(24,24,27,.18)}",
      ".inv-stock-table thead th:last-child{background:var(--bg-subtle,#f7f6f4)}",
      ".inv-stock-table tbody tr:hover td:last-child{background:var(--paper-warm,#fcfbf9)}",
      ".inv-stock-table td:nth-child(2){min-width:130px!important;max-width:190px}",
      ".inv-stock-table td:nth-child(3){max-width:102px;overflow-wrap:break-word;word-break:normal;font-size:11.5px!important}",
      ".inv-stock-table td:nth-child(4){max-width:118px;overflow-wrap:break-word;word-break:normal;font-size:11.5px!important}",
      ".inv-stock-table mark{font-size:10.5px!important;padding:1px 6px!important}",
      ".inv-stock-table .pp-chip{font-size:10.5px!important;padding:1px 6px!important}",
      ".inv-stock-table small{font-size:10.5px!important;line-height:1.25}",
      ".inv-stock-table .pp-btn-sm{padding:0 8px!important;font-size:11.5px!important;height:26px!important}",
    ].join("");
    body.append(stockStyle, section(row(search, supCtrl, statCtrl), bulkBar, list), drawerHost);
  },
);

const page: DomPageDefinition = {
  ...mainPage,
  mount(container, context) {
    const view = context.getExtensions?.<{ slug: string }>("airalogy.inventory/lot-views")
      .some(({ data }) => context.menuId === "project_" + data.slug);
    return (view ? lotPage : mainPage).mount(container, context);
  },
};
export default page;
