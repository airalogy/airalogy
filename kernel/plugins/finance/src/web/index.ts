import { projectPage } from "@airalogy/plugin-sdk-web";

type Line = {
  description: string;
  amount: number;
  approved: number;
  paid: number;
  pending: number;
  date: string;
  fund_id?: string;
  project?: string;
};
interface ClaimReceiving {
  ordered_qty: number;
  received_qty: number;
  rejected_qty: number;
  rejection_reason?: string;
  linked_lot_ids?: string[];
  status: string;
  inspected_at?: string;
  inspected_by?: string;
}
interface Claim {
  id: string;
  owner: string;
  kind: string;
  currency?: string;
  original_currency?: string;
  original_amount?: number;
  exchange_rate?: number;
  receiving?: ClaimReceiving;
  payee: string;
  invoice: string;
  status: string;
  lines: Line[];
  voucher?: string;
  evidence?: { filename: string };
  history: { at: string; by: string; action: string; note: string }[];
}
interface FundItem {
  id: string;
  name: string;
  currency?: string;
  project_id?: string | null;
  budget?: number;
  received?: number;
  approved?: number;
  paid?: number;
  available?: number;
  deadline?: string;
}
interface Data {
  actor: string;
  roles: string[];
  members: Record<string, string[]>;
  summary?: { balance?: { amount: number; date: string }; unpaid: number; available: number | null };
  funds: FundItem[];
  claims: Claim[];
  payments: {
    id: string;
    amount: number;
    currency?: string;
    payee: string;
    status: string;
    reference?: string;
    reason?: string;
  }[];
}

const CURRENCY_CHOICES: readonly (readonly [string, string])[] = [
  ["CNY", "CNY (¥)"],
  ["USD", "USD ($)"],
  ["EUR", "EUR (€)"],
  ["GBP", "GBP (£)"],
  ["JPY", "JPY (¥)"],
  ["FL", "FL (Florins / Gulden)"],
  ["THALER", "THALER (Prussian)"],
  ["SGR", "SGR (Silbergroschen)"],
  ["KR", "KR (Kreuzer)"],
];

function receivingTone(status?: string): string {
  if (status === "discrepancy") return "danger";
  if (status === "received") return "";
  return "warn";
}

function parseLotIds(raw?: string): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function money(minor?: number | null, currency = "CNY"): string {
  if (minor == null) return "—";
  const code = (currency || "CNY").toUpperCase();
  const num = (minor / 100).toFixed(2);
  if (code === "CNY") return `¥${num}`;
  if (code === "USD") return `$${num}`;
  if (code === "EUR") return `€${num}`;
  if (code === "GBP") return `£${num}`;
  if (code === "JPY") return `¥${num}`;
  return `${code} ${num}`;
}

function toMinorUnits(raw?: string, currency = "CNY") {
  if (!raw || !/^-?\d+(\.\d{1,2})?$/.test(raw)) {
    throw new Error(`Enter a valid ${currency} amount with at most two decimal places.`);
  }
  return Math.round(Number(raw) * 100);
}

async function attachment(file: File) {
  if (file.size > 3000000) throw new Error("Max attachment size is 3 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let data = "";
  for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { filename: file.name, data: btoa(data) };
}

export default projectPage<Data>(
  "finance",
  "Finance",
  "Project & organization funds, multi-currency expense claims, and reconciliation.",
  ["Claims", "Funds", "Payments", "Access"],
  (
    data,
    { ctx, body, tab, node, section, form, input, select, button, send, tiles, row, table, details, notice },
  ) => {
    const { claims, roles, actor, funds, summary } = data;
    const cashier = roles.includes("finance");
    const isViewer = ctx.capabilities?.role === "viewer";
    const today = new Date().toLocaleDateString("sv-SE");
    const date = (name = "date", label = "Date") => input(name, label, "date", true, today);
    const amount = (name = "amount", title = "Amount", value = "") =>
      input(name, title, "number", true, value, "0.00");
    const optional = (name: string, label: string, placeholder = "") =>
      input(name, label, "text", false, "", placeholder);
    const download = async (id?: string) => {
      const res = await ctx.invokeCommand<{ data: string; filename?: string }>(
        id ? "finance.attachment" : "finance.export",
        id ? { claim_id: id } : {},
      );
      if (!res.result) return;
      const link = node("a");
      link.download = res.result.filename || "reconciliation.zip";
      link.href = URL.createObjectURL(
        new Blob([Uint8Array.from(atob(res.result.data), (c) => c.charCodeAt(0))], {
          type: "application/octet-stream",
        }),
      );
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };

    if (summary) {
      body.append(
        tiles({
          Balance: money(summary.balance?.amount),
          "Approved, unpaid": money(summary.unpaid),
          "Estimated available": money(summary.available),
        }),
      );
    }

    if (tab === "Access") {
      if (!roles.includes("admin")) {
        body.append(notice("Contact your organization administrator to change delegated finance roles."));
        return;
      }
      body.append(
        section(
          node("h3", "Member permissions"),
          node("p", "Delegate review, finance, or overview roles for organization members."),
          table(
            ["Member", "Roles"],
            Object.entries(data.members).map(([name, grants]) => [name, grants.join(", ") || "None"]),
            "No delegated finance roles assigned yet.",
          ),
        ),
        ...(isViewer ? [] : [details(
          "+ Update member roles",
          node("p", "Set the roles for a member. Leave all unchecked to revoke delegated access."),
          form(
            "Update roles",
            (v) =>
              send("roles", { email: v.email, roles: ["review", "finance", "overview"].filter((k) => v[k]) }),
            input("email", "Member email", "email"),
            input("review", "Business review ", "checkbox", false),
            input("finance", "Finance ", "checkbox", false),
            input("overview", "Overview ", "checkbox", false),
          ),
        )]),
      );
      return;
    }

    if (tab === "Funds") {
      if (!isViewer) {
        if (!cashier) {
          body.append(
            notice(
              "You can propose a new project fund below. Proposals are routed to the Approval Inbox for administrator or finance sign-off.",
            ),
          );
        }
        const fundBox = details(
          cashier ? "+ Create fund" : "+ Propose project fund (requires approval)",
          form(
            cashier ? "Create fund" : "Submit fund proposal",
            (v) => {
              const curr = (v.currency || "CNY").trim().toUpperCase();
              return send("fund", {
                name: v.name,
                budget: toMinorUnits(v.budget, curr),
                currency: curr,
                ...(v.project_id ? { project_id: v.project_id } : {}),
                ...(v.owner ? { owner: v.owner } : {}),
                ...(v.deadline ? { deadline: v.deadline } : {}),
              });
            },
            input("name", "Fund / Grant Name", "text", true, "", "e.g. Botanical Trial Fund (1854)"),
            select("currency", "Currency", CURRENCY_CHOICES, "CNY"),
            amount("budget", "Budget"),
            select(
              "project_id",
              "Scope",
              [
                [ctx.projectId, "Current project"],
                ["", "Organization-wide"],
              ],
              ctx.projectId,
            ),
            input("owner", "Owner email (optional)", "email", false, actor),
            input("deadline", "Deadline (optional)", "date", false),
          ),
        );
        fundBox.open = false;
        body.append(fundBox);
      }

      if (cashier && !isViewer) {
        body.append(
          details(
            "Reconcile closing balance" + (summary?.balance ? " · " + summary.balance.date : ""),
            form(
              "Save",
              (v) => send("balance", { date: v.date, amount: toMinorUnits(v.amount) }),
              date(),
              input("amount", "Closing balance"),
            ),
          ),
        );
      }

      body.append(
        section(
          table(
            ["Fund", "Currency", "Budget", "Received", "Approved", "Paid", "Available", "Deadline"],
            funds.map((f) => {
              const c = f.currency || "CNY";
              return [
                f.name,
                c,
                money(f.budget, c),
                money(f.received, c),
                money(f.approved, c),
                money(f.paid, c),
                money(f.available, c),
                f.deadline || "—",
              ];
            }),
            "No funds registered yet — create or propose a project fund above.",
          ),
        ),
      );

      if (cashier && !isViewer && funds.length) {
        body.append(
          section(
            node("h3", "Record incoming funds"),
            form(
              "Record receipt",
              (v) => {
                const chosen = funds.find((f) => f.id === v.fund_id);
                return send("receive", {
                  ...v,
                  amount: toMinorUnits(v.amount, chosen?.currency || "CNY"),
                });
              },
              select(
                "fund_id",
                "Fund",
                funds.map((f) => [f.id, `${f.name} (${f.currency || "CNY"})`]),
              ),
              date(),
              amount(),
            ),
          ),
        );
      }
      return;
    }

    if (tab === "Payments") {
      if (!cashier) {
        body.append(notice("Payments and bank reconciliation are restricted to organization finance stewards."));
        return;
      }
      if (!isViewer) body.append(
        section(
          button("Export reconciliation ZIP", () => download()),
          form(
            "Import bookings",
            async (_, el) => {
              const file = el.querySelector("input")!.files![0]!;
              await send("import_bookings", { csv: await file.text() });
            },
            input("bookings", "Accounting feedback CSV", "file"),
          ),
        ),
      );
      const due = claims
        .flatMap((c) => c.lines.map((l, i) => ({ c, l, i, due: l.approved - l.pending - l.paid })))
        .filter((p) => p.due > 0);
      if (due.length && !isViewer) {
        body.append(
          section(
            node("h3", "Register planned payment"),
            node(
              "p",
              "Enter amounts for one payee (same currency). This records a plan; confirm the bank outcome separately.",
            ),
            form(
              "Register",
              (v) =>
                send("schedule", {
                  allocations: due.flatMap(({ c, i }, k) =>
                    v[k] ? [{ claim_id: c.id, line: i, amount: toMinorUnits(v[k], c.currency || "CNY") }] : [],
                  ),
                }),
              ...due.map(({ c, l, due }, k) =>
                input(
                  String(k),
                  `${c.payee} · ${l.description} · ${money(due, c.currency || "CNY")}`,
                  "number",
                  false,
                ),
              ),
            ),
          ),
        );
      }
      for (const p of data.payments.slice().reverse()) {
        const pc = p.currency || "CNY";
        const card = section(
          node("h3", p.payee + " · " + money(p.amount, pc)),
          row(node("mark", p.status), p.reference || p.reason || ""),
        );
        if (!isViewer && p.status === "pending") {
          card.append(
            form(
              "Confirm paid",
              (v) => send("reconcile", { ...v, payment_id: p.id, success: true }),
              date(),
              input("reference", "Bank reference"),
            ),
            form(
              "Mark failed",
              (v) => send("reconcile", { ...v, payment_id: p.id, success: false }),
              input("note", "Failure reason"),
            ),
          );
        }
        body.append(card);
      }
      if (!due.length && !data.payments.length) body.append(section("No payments yet."));
      return;
    }

    // Claims Tab
    if (!isViewer) {
      if (!cashier) {
        body.append(
          notice(
            "Submitted expense claims enter business and finance review automatically. Track status or withdraw below.",
          ),
        );
      }
      const lines = node("div");
      let index = 0;
      function addLine() {
        const prefix = String(++index) + "_";
        const entry = row(
          date(prefix + "date"),
          input(prefix + "description", "Description", "text", true, "", "e.g. Seed varieties or reagents"),
          amount(prefix + "amount"),
          select(
            prefix + "project",
            "Allocate to",
            [
              [ctx.projectId, "Current project"],
              ["", "Organization"],
            ],
            ctx.projectId,
          ),
          select(
            prefix + "fund_id",
            "Fund",
            [["", "General"], ...funds.map((f) => [f.id, `${f.name} (${f.currency || "CNY"})`] as const)],
            "",
          ),
        );
        entry.dataset.prefix = prefix;
        const rmBtn = button("Remove", () => {
          if (lines.children.length > 1) {
            entry.remove();
            syncRemoveButtons();
          }
        });
        rmBtn.dataset.role = "remove-line";
        entry.append(rmBtn);
        lines.append(entry);
        syncRemoveButtons();
      }
      function syncRemoveButtons() {
        const onlyOne = lines.children.length <= 1;
        for (const btn of lines.querySelectorAll<HTMLButtonElement>("button[data-role=remove-line]")) {
          btn.hidden = onlyOne;
        }
      }
      addLine();
      const origCurrCtrl = select(
        "original_currency",
        "Invoice currency (optional)",
        [["", "Same as base"], ...CURRENCY_CHOICES],
        "",
      );
      const origCurrCustom = optional("original_currency_custom", "Or custom code", "e.g. CHF / DUCAT");
      const origAmtCtrl = input("original_amount", "Original invoice amount", "number", false, "", "0.00");
      const fxRateCtrl = input("exchange_rate", "Exchange rate (1 orig → base)", "number", false, "", "e.g. 1.50");
      const fxPreview = node("small", "Enter original amount and rate to auto-calculate base amount.");
      fxPreview.style.alignSelf = "center";
      fxPreview.style.fontVariantNumeric = "tabular-nums";
      const computeFx = () => {
        const oa = Number(origAmtCtrl.querySelector<HTMLInputElement>("input")!.value);
        const rt = Number(fxRateCtrl.querySelector<HTMLInputElement>("input")!.value);
        const oc = (
          origCurrCustom.querySelector<HTMLInputElement>("input")!.value.trim() ||
          origCurrCtrl.querySelector<HTMLSelectElement>("select")!.value.trim()
        ).toUpperCase();
        if (Number.isFinite(oa) && oa > 0 && Number.isFinite(rt) && rt > 0) {
          const converted = (oa * rt).toFixed(2);
          fxPreview.textContent = `Converted: ${oc || "ORIG"} ${oa.toFixed(2)} × ${rt} = ${converted}`;
          return converted;
        }
        fxPreview.textContent = "Enter original amount and rate to auto-calculate base amount.";
        return null;
      };
      origAmtCtrl.querySelector("input")!.addEventListener("input", computeFx);
      fxRateCtrl.querySelector("input")!.addEventListener("input", computeFx);
      origCurrCtrl.querySelector("select")!.addEventListener("change", computeFx);
      origCurrCustom.querySelector("input")!.addEventListener("input", computeFx);
      const applyFxBtn = button("Apply to line 1", () => {
        const val = computeFx();
        if (!val) return;
        const firstAmt = lines.querySelector<HTMLInputElement>('input[name="1_amount"]');
        if (firstAmt) firstAmt.value = val;
      });
      applyFxBtn.className = "pp-btn-sm";
      const fxDetails = details(
        "Foreign currency / FX conversion (optional)",
        row(origCurrCtrl, origCurrCustom, origAmtCtrl, fxRateCtrl, applyFxBtn),
        fxPreview,
      );

      const recvDetails = details(
        "Receiving reconciliation (optional · PO delivery check)",
        row(
          input("recv_ordered_qty", "Ordered qty", "number", false, "", "e.g. 14"),
          input("recv_received_qty", "Received sound", "number", false, "", "e.g. 13"),
          input("recv_rejected_qty", "Rejected / damaged", "number", false, "", "e.g. 1"),
        ),
        row(
          optional("recv_rejection_reason", "Discrepancy / rejection reason", "e.g. V05 damp corner (12/50 moldy)"),
          optional("recv_linked_lot_ids", "Linked inventory lot IDs", "stock_…, stock_…"),
        ),
      );

      const create = details(
        "+ Submit an expense",
        form(
          "Submit claim",
          async (v, el) => {
            const file = el.querySelector<HTMLInputElement>("input[type=file]")!.files?.[0];
            const curr = (v.currency_custom || v.currency || "CNY").trim().toUpperCase();
            const origCurr = (v.original_currency_custom || v.original_currency || "").trim().toUpperCase();
            const hasFx = Boolean(origCurr && v.original_amount && v.exchange_rate);
            const hasRecv = Boolean(v.recv_ordered_qty !== undefined || v.recv_received_qty !== undefined);
            const rows = Array.from(lines.children).map((entry) => {
              const key = (entry as HTMLElement).dataset.prefix!;
              return {
                date: v[key + "date"],
                description: v[key + "description"],
                amount: toMinorUnits(v[key + "amount"], curr),
                ...(v[key + "project"] ? { project: v[key + "project"] } : {}),
                ...(v[key + "fund_id"] ? { fund_id: v[key + "fund_id"] } : {}),
              };
            });
            await send("submit", {
              kind: v.kind,
              currency: curr,
              ...(hasFx
                ? {
                    original_currency: origCurr,
                    original_amount: toMinorUnits(v.original_amount, origCurr),
                    exchange_rate: Number(v.exchange_rate),
                  }
                : {}),
              ...(hasRecv
                ? {
                    receiving: {
                      ordered_qty: Number(v.recv_ordered_qty || 0),
                      received_qty: Number(v.recv_received_qty || 0),
                      rejected_qty: Number(v.recv_rejected_qty || 0),
                      ...(v.recv_rejection_reason ? { rejection_reason: v.recv_rejection_reason } : {}),
                      ...(v.recv_linked_lot_ids ? { linked_lot_ids: parseLotIds(v.recv_linked_lot_ids) } : {}),
                    },
                  }
                : {}),
              ...(v.payee ? { payee: v.payee } : {}),
              ...(v.invoice ? { invoice: v.invoice } : {}),
              ...(v.note ? { note: v.note } : {}),
              lines: rows,
              ...(file ? { attachment: await attachment(file) } : {}),
            });
          },
          select("kind", "Type", [
            ["reimbursement", "Reimbursement"],
            ["supplier", "Supplier payment"],
          ]),
          select("currency", "Base currency", CURRENCY_CHOICES, "CNY"),
          optional("currency_custom", "Custom base code", "e.g. CHF (optional)"),
          optional("payee", "Payee / Supplier", "e.g. Ernst Benary / Thermo Fisher"),
          optional("invoice", "Invoice number", "e.g. INV-1854-001"),
          optional("note", "Note", "Optional purpose or grant note"),
          input("attachment", "Evidence · up to 3 MB", "file", false),
          fxDetails,
          recvDetails,
          lines,
          button("+ Add line", addLine),
        ),
      );
      create.open = false;
      body.append(create);
    }

    let scopeMode: "project" | "all" = "project";
    const scopeCtrl = select(
      "claim_scope",
      "Scope",
      [
        ["project", "Current project"],
        ["all", "All visible claims"],
      ],
      scopeMode,
    );
    const scopeSel = scopeCtrl.querySelector<HTMLSelectElement>("select")!;
    const search = input(
      "search",
      "Find claims",
      "search",
      false,
      "",
      "Search by payee, invoice number, claim ID, or status…",
    );
    const list = node("div");
    list.className = "page-body";

    function renderList(query: string) {
      list.replaceChildren();
      const filtered = claims.filter((c) => {
        if (scopeMode === "project" && ctx.projectId) {
          const matchesProj = c.lines.some((l) => l.project === ctx.projectId);
          if (!matchesProj) return false;
        }
        return [c.id, c.payee, c.invoice, c.status, c.owner, c.currency ?? "CNY"]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase());
      });
      for (const c of filtered) {
        const curr = c.currency || "CNY";
        const totalMinor = c.lines.reduce((n, l) => n + l.amount, 0);
        const fxText =
          c.original_currency && c.original_amount != null
            ? `Orig ${money(c.original_amount, c.original_currency)}${c.exchange_rate != null ? ` @ ${c.exchange_rate}` : ""} → ${money(totalMinor, curr)}`
            : "";
        const card = section(
          row(
            node("h3", `${c.payee} · ${money(totalMinor, curr)}`),
            node("mark", c.status),
          ),
          (() => {
            const shortId = /^claim_[a-z0-9]{8,}$/i.test(c.id) ? `Claim #${c.id.slice(-4)}` : c.id;
            const meta = node("p", [c.owner, curr, fxText, c.invoice, shortId, c.voucher].filter(Boolean).join(" · "));
            meta.title = c.id;
            return meta;
          })(),
          table(
            ["Date", "Description", "Claim", "Approved", "Paid"],
            c.lines.map((l) => [
              l.date,
              l.description,
              money(l.amount, curr),
              money(l.approved, curr),
              money(l.paid, curr),
            ]),
          ),
        );
        if (c.receiving) {
          const r = c.receiving;
          const rLabel =
            r.rejected_qty > 0
              ? `${r.received_qty}/${r.ordered_qty} recv · -${r.rejected_qty} rej`
              : `${r.received_qty}/${r.ordered_qty} ${r.status}`;
          const rMark = node("mark", rLabel);
          rMark.className = receivingTone(r.status);
          const recvRow = node("div", rMark);
          recvRow.className = "pp-chip-row";
          recvRow.style.marginTop = "10px";
          if (r.rejection_reason) {
            recvRow.append(node("small", r.rejection_reason));
          }
          for (const lid of r.linked_lot_ids ?? []) {
            if (ctx.navigateTo) {
              const lBtn = button(`↗ ${lid}`, () => ctx.navigateTo?.({ view: "project_inventory" }));
              lBtn.className = "pp-chip-btn";
              lBtn.style.fontFamily = "var(--font-mono, ui-monospace, monospace)";
              recvRow.append(lBtn);
            } else {
              const lc = node("span", lid);
              lc.className = "pp-uri-chip";
              recvRow.append(lc);
            }
          }
          card.append(recvRow);
        }
        if (
          !isViewer &&
          c.kind === "supplier" &&
          !["withdrawn", "rejected", "archived"].includes(c.status) &&
          (c.owner === actor || roles.includes("review") || cashier)
        ) {
          const existing = c.receiving;
          card.append(
            details(
              existing ? "Update receiving inspection" : "Reconcile receiving",
              form(
                "Save receiving",
                (v) =>
                  send("reconcile_receiving", {
                    claim_id: c.id,
                    receiving: {
                      ordered_qty: Number(v.ordered_qty ?? existing?.ordered_qty ?? 0),
                      received_qty: Number(v.received_qty ?? existing?.received_qty ?? 0),
                      rejected_qty: Number(v.rejected_qty ?? existing?.rejected_qty ?? 0),
                      ...(v.rejection_reason ? { rejection_reason: v.rejection_reason } : {}),
                      ...(v.linked_lot_ids ? { linked_lot_ids: parseLotIds(v.linked_lot_ids) } : {}),
                    },
                    ...(v.note ? { note: v.note } : {}),
                  }),
                input("ordered_qty", "Ordered qty", "number", true, existing ? String(existing.ordered_qty) : ""),
                input("received_qty", "Received sound", "number", true, existing ? String(existing.received_qty) : ""),
                input("rejected_qty", "Rejected qty", "number", false, existing ? String(existing.rejected_qty) : "0"),
                input("rejection_reason", "Rejection reason", "text", false, existing?.rejection_reason ?? ""),
                input("linked_lot_ids", "Linked lot IDs", "text", false, (existing?.linked_lot_ids ?? []).join(", ")),
                optional("note", "Audit note", "Optional inspection note"),
              ),
            ),
          );
        }
        if (c.evidence) card.append(button(c.evidence.filename, () => download(c.id)));
        const review = c.status === "submitted" && roles.includes("review");
        const approve = c.status === "reviewed" && cashier;
        if (!isViewer && c.owner === actor && ["submitted", "reviewed"].includes(c.status)) {
          card.append(row(button("Withdraw", () => send("withdraw", { claim_id: c.id }))));
        }
        if (!isViewer && c.owner !== actor && (review || approve)) {
          const act = review ? "review" : "approve";
          card.append(
            form(
              review ? "Approve for finance" : "Approve amounts",
              (v) =>
                send(act, {
                  claim_id: c.id,
                  accept: true,
                  ...(approve ? { amounts: c.lines.map((_, i) => toMinorUnits(v[i], curr)) } : {}),
                }),
              ...(approve
                ? c.lines.map((l, i) => amount(String(i), l.description, (l.amount / 100).toFixed(2)))
                : []),
            ),
            form(
              "Reject",
              (v) => send(act, { ...v, claim_id: c.id, accept: false }),
              input("note", "Reason for rejection"),
            ),
          );
        }
        if (cashier && c.status === "approved") {
          if (!c.voucher) {
            card.append(
              form(
                "Record booking",
                (v) => send("book", { ...v, claim_id: c.id }),
                date(),
                input("voucher", "Voucher"),
              ),
            );
          } else if (c.lines.every((l) => l.approved === l.paid)) {
            card.append(button("Archive", () => send("archive", { claim_id: c.id })));
          }
        }
        card.append(
          details(
            "History",
            ...c.history.map((h) =>
              node("p", [new Date(h.at).toLocaleString(), h.by, h.action, h.note].join(" · ")),
            ),
          ),
        );
        list.append(card);
      }
      if (!list.childElementCount) {
        const empty = section(
          node(
            "p",
            scopeMode === "project"
              ? "No claims allocated to this project yet."
              : "No matching claims.",
          ),
        );
        empty.querySelector("p")!.className = "empty-note";
        list.append(empty);
      }
    }

    const field = search.querySelector("input")!;
    field.oninput = () => renderList(field.value);
    scopeSel.onchange = () => {
      scopeMode = scopeSel.value === "all" ? "all" : "project";
      renderList(field.value);
    };
    renderList("");
    body.append(section(row(search, scopeCtrl)), list);
  },
  true,
);
