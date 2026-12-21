/**
 * Organization reimbursements backed by isolated relational tables in `plugin_finance`.
 */

import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import {
  commandsManifest,
  definePlugin,
  extension,
  newUlidId,
  officialManifest,
  OperationError,
  utcNowIso,
  type OperationContext,
  type OperationHandler,
  type PluginDefinition,
  type PluginStorageTx,
  type PreviewResult,
} from "@airalogy/plugin-sdk";
import { FINANCE_SQL_MIGRATIONS } from "./migrations.js";

function nonBlankStr(limit = 128): Record<string, unknown> {
  return { type: "string", minLength: 1, maxLength: limit, pattern: "\\S" };
}

function strictObj(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    properties,
    required,
  };
}

function arraySchema(items: Record<string, unknown>): Record<string, unknown> {
  return { type: "array", minItems: 1, maxItems: 100, items };
}

const MONEY: Record<string, unknown> = { type: "integer", minimum: 1, maximum: 10 ** 12 };
const CURRENCY: Record<string, unknown> = {
  type: "string",
  minLength: 2,
  maxLength: 12,
  pattern: "^[A-Z0-9]{2,12}$",
};
const DATE: Record<string, unknown> = { type: "string", format: "date" };
const LINE = strictObj(
  {
    description: nonBlankStr(300),
    amount: MONEY,
    project: nonBlankStr(),
    fund_id: nonBlankStr(),
    date: DATE,
  },
  ["description", "amount", "date"],
);
const EVIDENCE = strictObj(
  { filename: nonBlankStr(), data: nonBlankStr(4_000_000) },
  ["filename", "data"],
);
const RECEIVING_STATUSES = ["pending", "partial", "received", "discrepancy"] as const;
const RECEIVING_SCHEMA = strictObj(
  {
    ordered_qty: { type: "number", minimum: 0, maximum: 1_000_000_000 },
    received_qty: { type: "number", minimum: 0, maximum: 1_000_000_000 },
    rejected_qty: { type: "number", minimum: 0, maximum: 1_000_000_000 },
    rejection_reason: { type: "string", maxLength: 500 },
    linked_lot_ids: { type: "array", maxItems: 100, items: { type: "string", maxLength: 128 } },
    status: { enum: [...RECEIVING_STATUSES] },
    inspected_at: { type: "string", maxLength: 64 },
  },
  ["ordered_qty", "received_qty"],
);
const PART = strictObj(
  {
    claim_id: nonBlankStr(),
    line: { type: "integer", minimum: 0 },
    amount: MONEY,
  },
  ["claim_id", "line", "amount"],
);

interface FundReceipt {
  date: string;
  amount: number;
  by: string;
}

interface InternalFund {
  id: string;
  name: string;
  budget: number;
  currency: string;
  project_id: string | null;
  owner: string | null;
  deadline: string | null;
  receipts: FundReceipt[];
  _revision: number;
}

interface ClaimLine {
  description: string;
  amount: number;
  date: string;
  project?: string;
  fund_id?: string;
  approved: number;
  paid: number;
  pending: number;
}

interface ClaimHistoryEntry {
  action: string;
  at: string;
  by: string;
  note: string;
}

interface ClaimEvidenceMeta {
  filename: string;
  sha256: string;
}

interface ClaimReceiving {
  ordered_qty: number;
  received_qty: number;
  rejected_qty: number;
  rejection_reason?: string;
  linked_lot_ids: string[];
  status: "pending" | "partial" | "received" | "discrepancy";
  inspected_at: string;
  inspected_by: string;
}

interface InternalClaim {
  id: string;
  kind: string;
  currency: string;
  original_currency?: string;
  original_amount?: number;
  exchange_rate?: number;
  receiving?: ClaimReceiving;
  payee: string;
  invoice: string;
  owner: string;
  status: string;
  evidence: ClaimEvidenceMeta | null;
  history: ClaimHistoryEntry[];
  lines: ClaimLine[];
  voucher?: string;
  booked_on?: string;
  _revision: number;
}

interface PaymentAllocation {
  claim_id: string;
  line: number;
  amount: number;
}

interface InternalPayment {
  id: string;
  status: string;
  currency: string;
  by: string;
  payee: string;
  allocations: PaymentAllocation[];
  at: string;
  amount: number;
  reference?: string;
  date?: string;
  reason?: string;
  _revision: number;
}

interface BankBalance {
  date: string;
  amount: number;
  by: string;
}

function requireCond(condition: unknown, message: string, forbidden = false): asserts condition {
  if (!condition) {
    throw new OperationError(
      forbidden ? "insufficient_scope" : "invalid_input",
      message,
      { statusCode: forbidden ? 403 : 422 },
    );
  }
}

async function checkFinanceProject(ctx: OperationContext, projectId: string): Promise<void> {
  const project = await ctx.host.coreRead.getProject(projectId);
  requireCond(project && project.org_id === ctx.orgId, "Project unavailable.", true);
}

function rowToFund(row: Record<string, unknown>): InternalFund {
  return {
    id: String(row.fund_id),
    name: String(row.name),
    budget: Number(row.budget),
    currency: typeof row.currency === "string" && row.currency ? row.currency : "CNY",
    project_id: row.project_id !== null && row.project_id !== undefined ? String(row.project_id) : null,
    owner: row.owner !== null && row.owner !== undefined ? String(row.owner) : null,
    deadline: row.deadline !== null && row.deadline !== undefined ? String(row.deadline) : null,
    receipts: JSON.parse(String(row.receipts_json)) as FundReceipt[],
    _revision: Number(row.revision),
  };
}

function rowToClaim(row: Record<string, unknown>): InternalClaim {
  const claim: InternalClaim = {
    id: String(row.claim_id),
    kind: String(row.kind),
    currency: typeof row.currency === "string" && row.currency ? row.currency : "CNY",
    payee: String(row.payee),
    invoice: String(row.invoice),
    owner: String(row.owner),
    status: String(row.status),
    evidence: row.evidence_json
      ? (JSON.parse(String(row.evidence_json)) as ClaimEvidenceMeta)
      : null,
    history: JSON.parse(String(row.history_json)) as ClaimHistoryEntry[],
    lines: JSON.parse(String(row.lines_json)) as ClaimLine[],
    _revision: Number(row.revision),
  };
  if (row.voucher !== null && row.voucher !== undefined) {
    claim.voucher = String(row.voucher);
    claim.booked_on =
      row.booked_on !== null && row.booked_on !== undefined ? String(row.booked_on) : undefined;
  }
  if (typeof row.original_currency === "string" && row.original_currency) {
    claim.original_currency = row.original_currency;
  }
  if (row.original_amount !== null && row.original_amount !== undefined) {
    claim.original_amount = Number(row.original_amount);
  }
  if (row.exchange_rate !== null && row.exchange_rate !== undefined) {
    claim.exchange_rate = Number(row.exchange_rate);
  }
  if (typeof row.receiving_json === "string" && row.receiving_json.trim()) {
    try {
      claim.receiving = JSON.parse(row.receiving_json) as ClaimReceiving;
    } catch {
      // ignore malformed legacy payload
    }
  }
  return claim;
}

function stripPrivate<T extends object>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!k.startsWith("_")) out[k] = v;
  }
  return out;
}

function rowToPayment(row: Record<string, unknown>): InternalPayment {
  const pay: InternalPayment = {
    id: String(row.payment_id),
    status: String(row.status),
    currency: typeof row.currency === "string" && row.currency ? row.currency : "CNY",
    by: String(row.created_by),
    payee: String(row.payee),
    allocations: JSON.parse(String(row.allocations_json)) as PaymentAllocation[],
    at: String(row.created_at),
    amount: Number(row.amount),
    _revision: Number(row.revision),
  };
  if (row.reference !== null && row.reference !== undefined) {
    pay.reference = String(row.reference);
  }
  if (row.paid_date !== null && row.paid_date !== undefined) {
    pay.date = String(row.paid_date);
  }
  if (row.reason !== null && row.reason !== undefined) {
    pay.reason = String(row.reason);
  }
  return pay;
}

async function resolveActorRoles(
  ctx: OperationContext,
  storageOrTx: Pick<PluginStorageTx, "queryRows">,
): Promise<[Set<string>, Record<string, string[]>]> {
  requireCond(
    ctx.readableDomains.has("plugin:airalogy.finance"),
    "Organization finance access required.",
    true,
  );
  if (ctx.projectId) {
    await checkFinanceProject(ctx, ctx.projectId);
  }
  const coreRole = await ctx.host.coreRead.getRole(ctx.orgId, ctx.actorId);
  requireCond(Boolean(coreRole), "Sign in to use organization finance.", true);

  const roleRows = await storageOrTx.queryRows(
    "SELECT email, roles_json FROM {{table:member_roles}} WHERE org_id = :org_id ORDER BY email ASC",
    { org_id: ctx.orgId },
  );
  const members: Record<string, string[]> = {};
  for (const r of roleRows) {
    members[String(r.email)] = JSON.parse(String(r.roles_json)) as string[];
  }
  // Archived delegations are evidence, never a current access grant.
  const roles = new Set<string>(ctx.asOf ? [] : members[ctx.actorId] ?? []);
  if (coreRole === "admin") {
    roles.add("admin");
    roles.add("review");
    roles.add("finance");
    roles.add("overview");
  }
  if (roles.has("finance")) {
    roles.add("overview");
  }
  return [roles, members];
}

function visible(claim: InternalClaim, ctx: OperationContext, roles: Set<string>): boolean {
  return claim.owner === ctx.actorId || roles.has("review") || roles.has("finance");
}

function computeTotals(
  fundsList: InternalFund[],
  claimsList: InternalClaim[],
  paymentsList: InternalPayment[],
  balance: BankBalance | null,
): [Array<Record<string, unknown>>, Record<string, unknown>] {
  const lines: ClaimLine[] = [];
  for (const c of claimsList) {
    if (c.status === "approved" || c.status === "archived") {
      lines.push(...c.lines);
    }
  }
  const unpaid = lines.reduce((acc, i) => acc + (i.approved - i.paid), 0);

  const funds: Array<Record<string, unknown>> = [];
  for (const fund of fundsList) {
    const pubFund = stripPrivate(fund);
    const costs = lines.filter((i) => i.fund_id === fund.id);
    const approved = costs.reduce((acc, i) => acc + i.approved, 0);
    const received = fund.receipts.reduce((acc, i) => acc + i.amount, 0);
    const paid = costs.reduce((acc, i) => acc + i.paid, 0);
    funds.push({
      ...pubFund,
      received,
      approved,
      paid,
      remaining_budget: fund.budget - approved,
      available: received - approved,
    });
  }

  let available: number | null = null;
  if (balance) {
    let receiptsAfter = 0;
    for (const f of funds) {
      for (const r of f.receipts as FundReceipt[]) {
        if (r.date > balance.date) receiptsAfter += r.amount;
      }
    }
    let paidAfter = 0;
    for (const p of paymentsList) {
      if (p.status === "paid" && (p.date ?? "") > balance.date) {
        paidAfter += p.amount;
      }
    }
    available = balance.amount + receiptsAfter - paidAfter - unpaid;
  }

  return [funds, { balance, unpaid, available }];
}

async function queryOrgSnapshot(
  storageOrTx: Pick<PluginStorageTx, "queryRows">,
  orgId: string,
): Promise<[InternalFund[], InternalClaim[], InternalPayment[], BankBalance | null]> {
  const p = { org_id: orgId };
  const fundRows = await storageOrTx.queryRows(
    "SELECT * FROM {{table:funds}} WHERE org_id = :org_id ORDER BY fund_order ASC",
    p,
  );
  const claimRows = await storageOrTx.queryRows(
    "SELECT * FROM {{table:claims}} WHERE org_id = :org_id ORDER BY claim_order ASC",
    p,
  );
  const payRows = await storageOrTx.queryRows(
    "SELECT * FROM {{table:payments}} WHERE org_id = :org_id ORDER BY pay_order ASC",
    p,
  );
  const balRows = await storageOrTx.queryRows(
    "SELECT * FROM {{table:bank_balances}} WHERE org_id = :org_id",
    p,
  );
  const balRow = balRows[0];
  const balance: BankBalance | null = balRow
    ? {
        date: String(balRow.balance_date),
        amount: Number(balRow.amount),
        by: String(balRow.recorded_by),
      }
    : null;
  return [
    fundRows.map(rowToFund),
    claimRows.map(rowToClaim),
    payRows.map(rowToPayment),
    balance,
  ];
}

function appendHistory(
  claim: InternalClaim,
  actorId: string,
  kind: string,
  note = "",
): void {
  claim.history.push({ action: kind, at: utcNowIso(), by: actorId, note });
}

function normalizeReceiving(
  raw: Record<string, unknown>,
  actor: string,
  ts: string,
): ClaimReceiving {
  const ordered = Number(raw.ordered_qty);
  const received = Number(raw.received_qty);
  const rejected = raw.rejected_qty !== undefined && raw.rejected_qty !== null ? Number(raw.rejected_qty) : 0;
  requireCond(Number.isFinite(ordered) && ordered >= 0, "ordered_qty must be a non-negative number.");
  requireCond(Number.isFinite(received) && received >= 0, "received_qty must be a non-negative number.");
  requireCond(Number.isFinite(rejected) && rejected >= 0, "rejected_qty must be a non-negative number.");
  let status: ClaimReceiving["status"];
  if (
    typeof raw.status === "string" &&
    (RECEIVING_STATUSES as readonly string[]).includes(raw.status)
  ) {
    status = raw.status as ClaimReceiving["status"];
  } else if (rejected > 0 || received + rejected > ordered) {
    status = "discrepancy";
  } else if (ordered > 0 && received === ordered) {
    status = "received";
  } else if (received > 0) {
    status = "partial";
  } else {
    status = "pending";
  }
  const linkedLots = Array.isArray(raw.linked_lot_ids)
    ? [...new Set(raw.linked_lot_ids.map((v) => String(v).trim()).filter(Boolean))]
    : [];
  const reason = typeof raw.rejection_reason === "string" ? raw.rejection_reason.trim() : "";
  const inspectedAt =
    typeof raw.inspected_at === "string" && raw.inspected_at.trim() ? raw.inspected_at.trim() : ts;
  return {
    ordered_qty: ordered,
    received_qty: received,
    rejected_qty: rejected,
    ...(reason ? { rejection_reason: reason } : {}),
    linked_lot_ids: linkedLots,
    status,
    inspected_at: inspectedAt,
    inspected_by: actor,
  };
}

async function persistClaimUpdate(
  tx: PluginStorageTx,
  orgId: string,
  claim: InternalClaim,
  conflict: OperationError,
): Promise<void> {
  const updated = await tx.executeSql(
    "UPDATE {{table:claims}} SET " +
      "status = :status, voucher = :voucher, booked_on = :booked_on, " +
      "receiving_json = :receiving_json, " +
      "lines_json = :lines_json, history_json = :history_json, revision = revision + 1 " +
      "WHERE org_id = :org_id AND claim_id = :claim_id AND revision = :expected_rev",
    {
      status: claim.status,
      voucher: claim.voucher ?? null,
      booked_on: claim.booked_on ?? null,
      receiving_json: claim.receiving ? JSON.stringify(claim.receiving) : null,
      lines_json: JSON.stringify(claim.lines),
      history_json: JSON.stringify(claim.history),
      org_id: orgId,
      claim_id: claim.id,
      expected_rev: claim._revision,
    },
  );
  if (updated !== 1) {
    throw conflict;
  }
  claim._revision += 1;
}

function decodeStrictBase64(raw: string): Uint8Array | null {
  if (typeof raw !== "string") return null;
  if (raw.length === 0) return new Uint8Array(0);
  if (raw.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    return null;
  }
  const buf = Buffer.from(raw, "base64");
  if (buf.toString("base64") !== raw) {
    return null;
  }
  return new Uint8Array(buf);
}

function isValidIsoDate(raw: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return false;
  const year = Number.parseInt(m[1]!, 10);
  const month = Number.parseInt(m[2]!, 10);
  const day = Number.parseInt(m[3]!, 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i += 1;
    } else if (ch === ",") {
      row.push(field);
      field = "";
      i += 1;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") {
        rows.push(row);
      }
      row = [];
      i += 1;
    } else {
      field += ch;
      i += 1;
    }
  }

  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return "";
  let text = String(val);
  if (typeof val === "string") {
    const trimmed = text.trimStart();
    if (
      trimmed.startsWith("=") ||
      trimmed.startsWith("+") ||
      trimmed.startsWith("-") ||
      trimmed.startsWith("@")
    ) {
      text = `'${text}`;
    }
  }
  if (text.includes(",") || text.includes('"') || text.includes("\n") || text.includes("\r")) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function formatCsvTable(headers: string[], rows: unknown[][]): Uint8Array {
  const lines: string[] = [headers.map((h) => escapeCsvCell(h)).join(",")];
  for (const row of rows) {
    lines.push(row.map((cell) => escapeCsvCell(cell)).join(","));
  }
  return strToU8(`\ufeff${lines.join("\r\n")}\r\n`);
}

async function overview(
  ctx: OperationContext,
  _args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const [roles, members] = await resolveActorRoles(ctx, ctx.host.storage);
  const [fundsRaw, claimsRaw, paymentsRaw, balance] = await queryOrgSnapshot(
    ctx.host.storage,
    ctx.orgId,
  );
  const [funds, summary] = computeTotals(fundsRaw, claimsRaw, paymentsRaw, balance);
  return {
    actor: ctx.actorId,
    roles: [...roles].sort(),
    members: roles.has("admin") ? members : {},
    summary: roles.has("overview") ? summary : null,
    funds: funds.map((f) =>
      roles.has("finance") || f.owner === ctx.actorId
        ? f
        : { id: f.id, name: f.name, currency: f.currency, project_id: f.project_id },
    ),
    claims: [...claimsRaw]
      .reverse()
      .filter((c) => visible(c, ctx, roles))
      .map(stripPrivate),
    payments: roles.has("finance") ? paymentsRaw.map(stripPrivate) : [],
  };
}

async function evidence(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const [roles] = await resolveActorRoles(ctx, ctx.host.storage);
  const rows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:claims}} WHERE org_id = :org_id AND claim_id = :claim_id",
    { org_id: ctx.orgId, claim_id: String(args.claim_id) },
  );
  const claim = rows[0] ? rowToClaim(rows[0]) : null;
  requireCond(claim && visible(claim, ctx, roles), "Unavailable claim.", true);
  requireCond(claim.evidence, "No attachment.");
  const evRows = await ctx.host.storage.queryRows(
    "SELECT data_b64 FROM {{table:evidence_files}} WHERE org_id = :org_id AND sha256 = :sha",
    { org_id: ctx.orgId, sha: claim.evidence.sha256 },
  );
  requireCond(evRows.length > 0, "Attachment data missing.");
  return { ...claim.evidence, data: String(evRows[0]!.data_b64) };
}

async function mutate(
  ctx: OperationContext,
  args: Record<string, unknown>,
  action: string,
): Promise<Record<string, unknown>> {
  const [roles] = await resolveActorRoles(ctx, ctx.host.storage);
  const actor = ctx.actorId;
  const note = typeof args.note === "string" ? args.note : "";
  const ts = utcNowIso();
  const conflict = new OperationError("revision_conflict", "Changes detected. Refresh and retry.", {
    statusCode: 409,
  });

  if (action === "roles") {
    requireCond(roles.has("admin"), "Administrator required.", true);
    const user = String(args.email).trim().toLowerCase();
    const exists = await ctx.host.coreRead.getRole(ctx.orgId, user);
    requireCond(Boolean(exists), "Unknown member.");
    await ctx.host.storage.executeSql(
      "INSERT INTO {{table:member_roles}} (org_id, email, roles_json, updated_at) " +
        "VALUES (:org_id, :email, :roles_json, :updated_at) " +
        "ON CONFLICT (org_id, email) DO UPDATE " +
        "SET roles_json = EXCLUDED.roles_json, updated_at = EXCLUDED.updated_at",
      {
        org_id: ctx.orgId,
        email: user,
        roles_json: JSON.stringify(args.roles),
        updated_at: ts,
      },
    );
    return {};
  }

  if (action === "submit") {
    for (const rawLine of args.lines as Array<Record<string, unknown>>) {
      if (typeof rawLine.project === "string" && rawLine.project) {
        await checkFinanceProject(ctx, rawLine.project);
      }
    }
  }
  if (action === "fund" && typeof args.project_id === "string" && args.project_id) {
    await checkFinanceProject(ctx, args.project_id);
  }
  if (ctx.dryRun) {
    return { dry_run: true, action };
  }

  const result: Record<string, unknown> = {};
  await ctx.host.storage.transaction(async (tx) => {
    if (action === "submit") {
      const kind = String(args.kind);
      const payee = kind === "reimbursement" ? actor : String(args.payee ?? "").trim();
      requireCond(payee, "Enter a supplier name.");
      const invoice = String(args.invoice ?? "").trim().toUpperCase();
      const file = args.attachment as { filename: string; data: string } | undefined;
      let meta: ClaimEvidenceMeta | null = null;

      if (file) {
        const raw = decodeStrictBase64(file.data);
        requireCond(raw !== null, "Invalid file encoding.");
        requireCond(
          raw.byteLength > 0 && raw.byteLength <= 3_000_000,
          "Attachments must be 1 byte to 3 MB.",
        );
        const digest = createHash("sha256").update(raw).digest("hex");
        meta = { filename: file.filename, sha256: digest };
      }

      if (invoice) {
        const dupInv = await tx.queryRows(
          "SELECT claim_id FROM {{table:claims}} " +
            "WHERE org_id = :org_id AND invoice = :invoice AND status NOT IN ('rejected', 'withdrawn')",
          { org_id: ctx.orgId, invoice },
        );
        requireCond(dupInv.length === 0, "Duplicate invoice.");
      }

      if (meta) {
        const dupEv = await tx.queryRows(
          "SELECT claim_id FROM {{table:claims}} " +
            "WHERE org_id = :org_id AND evidence_sha256 = :sha AND status NOT IN ('rejected', 'withdrawn')",
          { org_id: ctx.orgId, sha: meta.sha256 },
        );
        requireCond(dupEv.length === 0, "Duplicate attachment.");
      }

      const rawLines = args.lines as Array<Record<string, unknown>>;
      const fundIds = new Set<string>();
      for (const line of rawLines) {
        if (typeof line.fund_id === "string" && line.fund_id) {
          fundIds.add(line.fund_id);
        }
      }
      for (const fid of fundIds) {
        const fRows = await tx.queryRows(
          "SELECT fund_id FROM {{table:funds}} WHERE org_id = :org_id AND fund_id = :fid",
          { org_id: ctx.orgId, fid },
        );
        requireCond(fRows.length > 0, "Unknown fund.");
      }

      if (meta && file) {
        await tx.executeSql(
          "INSERT INTO {{table:evidence_files}} (org_id, sha256, filename, data_b64, created_at) " +
            "VALUES (:org_id, :sha256, :filename, :data_b64, :created_at) " +
            "ON CONFLICT (org_id, sha256) DO NOTHING",
          {
            org_id: ctx.orgId,
            sha256: meta.sha256,
            filename: meta.filename,
            data_b64: file.data,
            created_at: ts,
          },
        );
      }

      const ordRows = await tx.queryRows(
        "SELECT COALESCE(MAX(claim_order), 0) AS max_ord FROM {{table:claims}} WHERE org_id = :org_id",
        { org_id: ctx.orgId },
      );
      const claimId = newUlidId("claim");
      const currency =
        typeof args.currency === "string" && args.currency.trim()
          ? args.currency.trim().toUpperCase()
          : "CNY";
      const originalCurrency =
        typeof args.original_currency === "string" && args.original_currency.trim()
          ? args.original_currency.trim().toUpperCase()
          : null;
      const originalAmount =
        args.original_amount !== undefined && args.original_amount !== null
          ? Number(args.original_amount)
          : null;
      const exchangeRate =
        args.exchange_rate !== undefined && args.exchange_rate !== null
          ? Number(args.exchange_rate)
          : null;
      const receiving =
        args.receiving && typeof args.receiving === "object" && !Array.isArray(args.receiving)
          ? normalizeReceiving(args.receiving as Record<string, unknown>, actor, ts)
          : null;
      const lines: ClaimLine[] = rawLines.map((line) => ({
        description: String(line.description),
        amount: Number(line.amount),
        date: String(line.date),
        ...(typeof line.project === "string" ? { project: line.project } : {}),
        ...(typeof line.fund_id === "string" ? { fund_id: line.fund_id } : {}),
        approved: 0,
        paid: 0,
        pending: 0,
      }));
      const hist: ClaimHistoryEntry[] = [{ action: "submitted", at: ts, by: actor, note }];
      await tx.executeSql(
        "INSERT INTO {{table:claims}} " +
          "(claim_id, org_id, claim_order, kind, currency, original_currency, original_amount, exchange_rate, receiving_json, " +
          "payee, invoice, owner, status, voucher, booked_on, " +
          "evidence_sha256, evidence_json, lines_json, history_json, revision, created_at) " +
          "VALUES (:claim_id, :org_id, :claim_order, :kind, :currency, :original_currency, :original_amount, :exchange_rate, :receiving_json, " +
          ":payee, :invoice, :owner, 'submitted', NULL, NULL, " +
          ":evidence_sha256, :evidence_json, :lines_json, :history_json, 1, :created_at)",
        {
          claim_id: claimId,
          org_id: ctx.orgId,
          claim_order: Number(ordRows[0]?.max_ord ?? 0) + 1,
          kind,
          currency,
          original_currency: originalCurrency,
          original_amount: originalAmount,
          exchange_rate: exchangeRate,
          receiving_json: receiving ? JSON.stringify(receiving) : null,
          payee,
          invoice,
          owner: actor,
          evidence_sha256: meta ? meta.sha256 : null,
          evidence_json: meta ? JSON.stringify(meta) : null,
          lines_json: JSON.stringify(lines),
          history_json: JSON.stringify(hist),
          created_at: ts,
        },
      );
      result.claim_id = claimId;
      result.currency = currency;
      if (receiving) result.receiving = receiving;
    } else if (
      action === "review" ||
      action === "withdraw" ||
      action === "approve" ||
      action === "book" ||
      action === "archive" ||
      action === "reconcile_receiving"
    ) {
      const rows = await tx.queryRows(
        "SELECT * FROM {{table:claims}} WHERE org_id = :org_id AND claim_id = :claim_id",
        { org_id: ctx.orgId, claim_id: String(args.claim_id) },
      );
      requireCond(rows.length > 0, "Unknown claim.");
      const claim = rowToClaim(rows[0]!);

      if (action === "reconcile_receiving") {
        requireCond(
          actor === claim.owner || roles.has("review") || roles.has("finance"),
          "Only the applicant, reviewer, or finance steward may reconcile receiving.",
          true,
        );
        requireCond(
          claim.status !== "withdrawn" && claim.status !== "rejected",
          "Cannot reconcile a withdrawn or rejected claim.",
        );
        const rec = normalizeReceiving(args.receiving as Record<string, unknown>, actor, ts);
        claim.receiving = rec;
        result.claim_id = claim.id;
        result.receiving = rec;
      } else if (action === "withdraw") {
        requireCond(actor === claim.owner, "Only the applicant may withdraw.", true);
        requireCond(
          claim.status === "submitted" || claim.status === "reviewed",
          "Already reviewed by finance.",
        );
        claim.status = "withdrawn";
      } else if (action === "review" || action === "approve") {
        requireCond(actor !== claim.owner, "Applicants cannot approve their own claims.", true);
        const first = action === "review";
        requireCond(
          roles.has(first ? "review" : "finance"),
          "Reviewer role required.",
          true,
        );
        requireCond(
          claim.status === (first ? "submitted" : "reviewed"),
          "Unexpected review stage.",
        );
        if (!args.accept) {
          requireCond(note, "Give a rejection reason.");
          claim.status = "rejected";
        } else if (first) {
          claim.status = "reviewed";
        } else {
          const amounts = Array.isArray(args.amounts)
            ? (args.amounts as number[])
            : claim.lines.map((i) => i.amount);
          const totalApproved = amounts.reduce((a, b) => a + b, 0);
          requireCond(
            amounts.length === claim.lines.length && totalApproved > 0,
            "Check line amounts.",
          );
          for (let i = 0; i < claim.lines.length; i += 1) {
            const amount = Number(amounts[i]!);
            const line = claim.lines[i]!;
            requireCond(amount <= line.amount, "Cannot increase a claim.");
            line.approved = amount;
          }
          claim.status = "approved";
        }
      } else {
        requireCond(roles.has("finance"), "Finance role required.", true);
        requireCond(claim.status === "approved", "Claim must be approved.");
        if (action === "book") {
          requireCond(claim.voucher === undefined, "Already booked.");
          claim.voucher = String(args.voucher);
          claim.booked_on = String(args.date);
        } else {
          requireCond(
            Boolean(claim.voucher) && claim.lines.every((i) => i.approved === i.paid),
            "Complete payment and booking before archiving.",
          );
          claim.status = "archived";
        }
      }

      appendHistory(
        claim,
        actor,
        action === "book"
          ? "book"
          : action === "reconcile_receiving"
            ? "receiving_reconciled"
            : claim.status,
        note || (action === "reconcile_receiving" && claim.receiving ? `${claim.receiving.status}: ${claim.receiving.received_qty}/${claim.receiving.ordered_qty} (rejected ${claim.receiving.rejected_qty})` : ""),
      );
      await persistClaimUpdate(tx, ctx.orgId, claim, conflict);
    } else {
      requireCond(roles.has("finance"), "Finance role required.", true);

      if (action === "fund") {
        const ordRows = await tx.queryRows(
          "SELECT COALESCE(MAX(fund_order), 0) AS max_ord FROM {{table:funds}} WHERE org_id = :org_id",
          { org_id: ctx.orgId },
        );
        const key = newUlidId("fund");
        const currency =
          typeof args.currency === "string" && args.currency.trim()
            ? args.currency.trim().toUpperCase()
            : "CNY";
        const projectId =
          typeof args.project_id === "string" && args.project_id.trim()
            ? args.project_id.trim()
            : null;
        await tx.executeSql(
          "INSERT INTO {{table:funds}} " +
            "(fund_id, org_id, fund_order, name, budget, currency, project_id, owner, deadline, receipts_json, revision, created_at) " +
            "VALUES (:fund_id, :org_id, :fund_order, :name, :budget, :currency, :project_id, :owner, :deadline, '[]', 1, :created_at)",
          {
            fund_id: key,
            org_id: ctx.orgId,
            fund_order: Number(ordRows[0]?.max_ord ?? 0) + 1,
            name: String(args.name),
            budget: Number(args.budget),
            currency,
            project_id: projectId,
            owner: typeof args.owner === "string" ? args.owner : null,
            deadline: typeof args.deadline === "string" ? args.deadline : null,
            created_at: ts,
          },
        );
        result.fund_id = key;
        result.currency = currency;
      } else if (action === "receive") {
        const fRows = await tx.queryRows(
          "SELECT * FROM {{table:funds}} WHERE org_id = :org_id AND fund_id = :fund_id",
          { org_id: ctx.orgId, fund_id: String(args.fund_id) },
        );
        requireCond(fRows.length > 0, "Unknown fund.");
        const fund = rowToFund(fRows[0]!);
        fund.receipts.push({
          date: String(args.date),
          amount: Number(args.amount),
          by: actor,
        });
        const updated = await tx.executeSql(
          "UPDATE {{table:funds}} SET receipts_json = :receipts_json, revision = revision + 1 " +
            "WHERE org_id = :org_id AND fund_id = :fund_id AND revision = :expected_rev",
          {
            receipts_json: JSON.stringify(fund.receipts),
            org_id: ctx.orgId,
            fund_id: fund.id,
            expected_rev: fund._revision,
          },
        );
        if (updated !== 1) throw conflict;
      } else if (action === "balance") {
        await tx.executeSql(
          "INSERT INTO {{table:bank_balances}} (org_id, balance_date, amount, recorded_by, updated_at) " +
            "VALUES (:org_id, :balance_date, :amount, :recorded_by, :updated_at) " +
            "ON CONFLICT (org_id) DO UPDATE SET " +
            "balance_date = EXCLUDED.balance_date, amount = EXCLUDED.amount, " +
            "recorded_by = EXCLUDED.recorded_by, updated_at = EXCLUDED.updated_at",
          {
            org_id: ctx.orgId,
            balance_date: String(args.date),
            amount: Number(args.amount),
            recorded_by: actor,
            updated_at: ts,
          },
        );
      } else if (action === "schedule") {
        const payees = new Set<string>();
        const loadedClaims = new Map<string, InternalClaim>();
        const allocations = args.allocations as PaymentAllocation[];

        for (const part of allocations) {
          const cid = String(part.claim_id);
          if (!loadedClaims.has(cid)) {
            const cRows = await tx.queryRows(
              "SELECT * FROM {{table:claims}} WHERE org_id = :org_id AND claim_id = :cid",
              { org_id: ctx.orgId, cid },
            );
            if (cRows[0]) {
              loadedClaims.set(cid, rowToClaim(cRows[0]));
            }
          }
          const claim = loadedClaims.get(cid);
          requireCond(
            claim && claim.status === "approved" && part.line < claim.lines.length,
            "Invalid claim or line.",
          );
          payees.add(claim.payee);
          const line = claim.lines[part.line]!;
          line.pending += Number(part.amount);
          requireCond(
            line.paid + line.pending <= line.approved,
            "Payment exceeds available amount.",
          );
          appendHistory(claim, actor, "scheduled", note);
        }
        requireCond(payees.size === 1, "Batch payments require the same payee.");
        for (const claim of loadedClaims.values()) {
          await persistClaimUpdate(tx, ctx.orgId, claim, conflict);
        }

        const ordRows = await tx.queryRows(
          "SELECT COALESCE(MAX(pay_order), 0) AS max_ord FROM {{table:payments}} WHERE org_id = :org_id",
          { org_id: ctx.orgId },
        );
        const key = newUlidId("pay");
        const singlePayee = [...payees][0]!;
        const currencies = new Set([...loadedClaims.values()].map((c) => c.currency));
        requireCond(currencies.size === 1, "Batch payments require claims in the same currency.");
        const payCurrency = [...currencies][0] ?? "CNY";
        const totalAmt = allocations.reduce((acc, p) => acc + Number(p.amount), 0);
        await tx.executeSql(
          "INSERT INTO {{table:payments}} " +
            "(payment_id, org_id, pay_order, status, currency, created_by, payee, amount, reference, paid_date, reason, allocations_json, revision, created_at) " +
            "VALUES (:payment_id, :org_id, :pay_order, 'pending', :currency, :created_by, :payee, :amount, NULL, NULL, NULL, :allocations_json, 1, :created_at)",
          {
            payment_id: key,
            org_id: ctx.orgId,
            pay_order: Number(ordRows[0]?.max_ord ?? 0) + 1,
            currency: payCurrency,
            created_by: actor,
            payee: singlePayee,
            amount: totalAmt,
            allocations_json: JSON.stringify(allocations),
            created_at: ts,
          },
        );
        result.payment_id = key;
      } else if (action === "reconcile") {
        const pRows = await tx.queryRows(
          "SELECT * FROM {{table:payments}} WHERE org_id = :org_id AND payment_id = :pid",
          { org_id: ctx.orgId, pid: String(args.payment_id) },
        );
        const pay = pRows[0] ? rowToPayment(pRows[0]) : null;
        requireCond(pay && pay.status === "pending", "No pending payment found.");

        if (args.success) {
          requireCond(args.reference && args.date, "Bank reference and date required.");
          const dupRef = await tx.queryRows(
            "SELECT payment_id FROM {{table:payments}} WHERE org_id = :org_id AND reference = :ref",
            { org_id: ctx.orgId, ref: String(args.reference) },
          );
          requireCond(dupRef.length === 0, "Duplicate reference.");
          pay.status = "paid";
          pay.reference = String(args.reference);
          pay.date = String(args.date);
        } else {
          requireCond(note, "Give a failure reason.");
          pay.status = "failed";
          pay.reason = note;
        }

        const updatedPay = await tx.executeSql(
          "UPDATE {{table:payments}} SET " +
            "status = :status, reference = :reference, paid_date = :paid_date, reason = :reason, revision = revision + 1 " +
            "WHERE org_id = :org_id AND payment_id = :pid AND revision = :expected_rev",
          {
            status: pay.status,
            reference: pay.reference ?? null,
            paid_date: pay.date ?? null,
            reason: pay.reason ?? null,
            org_id: ctx.orgId,
            pid: pay.id,
            expected_rev: pay._revision,
          },
        );
        if (updatedPay !== 1) throw conflict;

        const loadedClaims = new Map<string, InternalClaim>();
        for (const part of pay.allocations) {
          const cid = String(part.claim_id);
          if (!loadedClaims.has(cid)) {
            const cRows = await tx.queryRows(
              "SELECT * FROM {{table:claims}} WHERE org_id = :org_id AND claim_id = :cid",
              { org_id: ctx.orgId, cid },
            );
            loadedClaims.set(cid, rowToClaim(cRows[0]!));
          }
          const claim = loadedClaims.get(cid)!;
          const line = claim.lines[part.line]!;
          line.pending -= Number(part.amount);
          if (args.success) {
            line.paid += Number(part.amount);
          }
          appendHistory(claim, actor, pay.status, note);
        }
        for (const claim of loadedClaims.values()) {
          await persistClaimUpdate(tx, ctx.orgId, claim, conflict);
        }
      } else if (action === "import_bookings") {
        const rawCsv = String(args.csv).replace(/^\ufeff/, "");
        const parsedRows = parseCsvRows(rawCsv);
        const headerRow = parsedRows[0] ?? [];
        const headerIdx = new Map<string, number>();
        headerRow.forEach((col, idx) => {
          headerIdx.set(col, idx);
        });
        requireCond(
          headerIdx.has("claim_id") && headerIdx.has("voucher") && headerIdx.has("date"),
          "Invalid booking CSV headers.",
        );

        const loadedClaims = new Map<string, InternalClaim>();
        const dirtyClaims = new Set<string>();
        const cidIdx = headerIdx.get("claim_id")!;
        const voucherIdx = headerIdx.get("voucher")!;
        const dateIdx = headerIdx.get("date")!;

        for (let r = 1; r < parsedRows.length; r += 1) {
          const row = parsedRows[r]!;
          const voucherVal = row[voucherIdx] ?? "";
          const dateVal = row[dateIdx] ?? "";
          if (!voucherVal && !dateVal) continue;

          const cid = row[cidIdx] ?? "";
          if (cid && !loadedClaims.has(cid)) {
            const cRows = await tx.queryRows(
              "SELECT * FROM {{table:claims}} WHERE org_id = :org_id AND claim_id = :cid",
              { org_id: ctx.orgId, cid },
            );
            if (cRows[0]) {
              loadedClaims.set(cid, rowToClaim(cRows[0]));
            }
          }
          const claim = loadedClaims.get(cid);
          requireCond(claim && voucherVal && dateVal, "Invalid booking row.");
          requireCond(isValidIsoDate(dateVal), "Invalid booking date.");
          if (claim.voucher !== undefined) {
            requireCond(
              claim.voucher === voucherVal && claim.booked_on === dateVal,
              "Booking conflict.",
            );
            continue;
          }
          requireCond(claim.status === "approved", "Unapproved booking.");
          claim.voucher = voucherVal;
          claim.booked_on = dateVal;
          appendHistory(claim, actor, "book");
          dirtyClaims.add(cid);
        }
        for (const cid of dirtyClaims) {
          await persistClaimUpdate(tx, ctx.orgId, loadedClaims.get(cid)!, conflict);
        }
      }
    }
  });

  return result;
}

async function exportZip(
  ctx: OperationContext,
  _args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const [roles, members] = await resolveActorRoles(ctx, ctx.host.storage);
  requireCond(roles.has("finance"), "Finance role required.", true);
  const [fundsRaw, claimsRaw, paymentsRaw, balance] = await queryOrgSnapshot(
    ctx.host.storage,
    ctx.orgId,
  );
  const evRows = await ctx.host.storage.queryRows(
    "SELECT sha256, data_b64 FROM {{table:evidence_files}} WHERE org_id = :org_id",
    { org_id: ctx.orgId },
  );
  const filesBySha = new Map<string, string>();
  for (const r of evRows) {
    filesBySha.set(String(r.sha256), String(r.data_b64));
  }

  const claims = claimsRaw.map(stripPrivate);
  const payments = paymentsRaw.map(stripPrivate);
  const funds = fundsRaw.map(stripPrivate);

  const claimRows: unknown[][] = [];
  for (const c of claimsRaw) {
    c.lines.forEach((line, idx) => {
      claimRows.push([
        c.id,
        idx,
        c.payee,
        line.description,
        line.amount,
        line.approved,
        line.paid,
        c.voucher ?? null,
      ]);
    });
  }

  const paymentRows: unknown[][] = [];
  for (const p of paymentsRaw) {
    for (const alloc of p.allocations) {
      paymentRows.push([
        p.id,
        p.status,
        p.reference ?? null,
        alloc.claim_id,
        alloc.line,
        alloc.amount,
      ]);
    }
  }

  const bookingRows: unknown[][] = [];
  for (const c of claimsRaw) {
    if (c.status === "approved") {
      bookingRows.push([c.id, c.booked_on ?? null, c.voucher ?? null]);
    }
  }

  const fundsById: Record<string, unknown> = {};
  for (const f of funds) fundsById[String(f.id)] = f;
  const claimsById: Record<string, unknown> = {};
  for (const c of claims) claimsById[String(c.id)] = c;
  const paymentsById: Record<string, unknown> = {};
  for (const p of payments) paymentsById[String(p.id)] = p;

  const ledgerExport: Record<string, unknown> = {
    roles: members,
    funds: fundsById,
    claims: claimsById,
    payments: paymentsById,
    ...(balance ? { balance } : {}),
  };

  const entries: Record<string, Uint8Array> = {
    "claims.csv": formatCsvTable(
      ["claim_id", "line", "payee", "description", "amount", "approved", "paid", "voucher"],
      claimRows,
    ),
    "payments.csv": formatCsvTable(
      ["payment_id", "status", "reference", "claim_id", "line", "amount"],
      paymentRows,
    ),
    "bookings.csv": formatCsvTable(["claim_id", "date", "voucher"], bookingRows),
    "ledger.json": strToU8(JSON.stringify(ledgerExport)),
  };

  for (const c of claimsRaw) {
    if (c.evidence) {
      const b64 = filesBySha.get(c.evidence.sha256);
      if (b64 !== undefined) {
        entries[`attachments/${c.id}`] = new Uint8Array(Buffer.from(b64, "base64"));
      }
    }
  }

  const zipped = zipSync(entries, { level: 6 });
  return { data: Buffer.from(zipped).toString("base64") };
}

function buildFinanceOperations(): {
  specs: Array<Record<string, unknown>>;
  handlers: Record<string, OperationHandler>;
} {
  const specs: Array<Record<string, unknown>> = [];
  const handlers: Record<string, OperationHandler> = {};

  function add(
    action: string,
    title: string,
    props: Record<string, unknown>,
    required: string[],
    queryHandler?: OperationHandler,
    opts?: {
      minimumAccess?: "read" | "write_review" | "write_verified" | "write_direct";
      riskLevel?: "low" | "medium" | "high";
      previewSupported?: boolean;
      redactPaths?: string[];
    },
  ): void {
    const isQuery = Boolean(queryHandler);
    const id = `finance.${action}`;
    const baseFields: Record<string, unknown> = isQuery
      ? {}
      : { request_key: { ...nonBlankStr(), minLength: 4 } };
    const inputProps: Record<string, unknown> = {
      ...baseFields,
      ...props,
      ...(isQuery ? {} : { dry_run: { type: "boolean" } }),
    };
    const inputRequired = [...Object.keys(baseFields), ...required];
    const redactPaths = opts?.redactPaths ?? (!isQuery ? Object.keys(props).filter((k) => k === "attachment" || k === "csv") : []);
    const audit: Record<string, unknown> = {
      event_type: id,
      record_payload_digest: !isQuery,
      ...(redactPaths.length > 0 ? { redact_input_paths: redactPaths } : {}),
    };

    const spec: Record<string, unknown> = {
      id,
      title,
      description: title,
      target_level: "organization",
      resource_domain: "plugin:airalogy.finance",
      kind: isQuery ? "query" : "command",
      minimum_access: isQuery ? "read" : (opts?.minimumAccess ?? "write_verified"),
      input_schema: strictObj(inputProps, inputRequired),
      output_schema: { type: "object" },
      audit,
      error_codes: ["insufficient_scope", "invalid_input", "revision_conflict"],
    };

    if (!isQuery) {
      spec.mutation_policy = {
        risk_level: opts?.riskLevel ?? "medium",
        idempotency: { required: true, key_field: "request_key", ttl_seconds: 86_400 },
        preview: {
          supported: opts?.previewSupported ?? true,
          produces_diff: false,
          bind_digest_kind: "payload_jcs_digest",
          ttl_seconds: 900,
        },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      };
    }

    specs.push(spec);
    handlers[id] = queryHandler ?? ((ctx, args) => mutate(ctx, args, action));
  }

  function claimOp(
    action: string,
    title: string,
    props: Record<string, unknown>,
    required: string[] = [],
    opts?: {
      minimumAccess?: "write_review" | "write_verified" | "write_direct";
      riskLevel?: "low" | "medium" | "high";
    },
  ): void {
    add(action, title, { claim_id: nonBlankStr(), ...props }, ["claim_id", ...required], undefined, opts);
  }

  add("list", "Organization funds and my claims", {}, [], overview);
  add("export", "Download reconciliation ZIP", {}, [], exportZip);
  add("attachment", "Download claim attachment", { claim_id: nonBlankStr() }, ["claim_id"], evidence);
  add(
    "roles",
    "Assign finance permissions",
    {
      email: nonBlankStr(),
      roles: {
        type: "array",
        uniqueItems: true,
        items: { enum: ["finance", "review", "overview"] },
      },
    },
    ["email", "roles"],
  );
  add(
    "fund",
    "Create or propose fund",
    {
      name: nonBlankStr(),
      budget: MONEY,
      currency: CURRENCY,
      project_id: nonBlankStr(),
      deadline: DATE,
      owner: nonBlankStr(),
    },
    ["name", "budget"],
    undefined,
    { minimumAccess: "write_review", riskLevel: "high", previewSupported: true },
  );
  add(
    "receive",
    "Record receipts",
    { fund_id: nonBlankStr(), amount: MONEY, date: DATE },
    ["fund_id", "amount", "date"],
  );
  add(
    "balance",
    "Reconcile balance",
    { amount: { ...MONEY, minimum: -(10 ** 12) }, date: DATE },
    ["amount", "date"],
  );
  add(
    "submit",
    "Submit expense",
    {
      kind: { enum: ["supplier", "reimbursement"] },
      currency: CURRENCY,
      original_currency: CURRENCY,
      original_amount: MONEY,
      exchange_rate: { type: "number", exclusiveMinimum: 0, maximum: 1_000_000 },
      receiving: RECEIVING_SCHEMA,
      payee: nonBlankStr(),
      invoice: nonBlankStr(),
      lines: arraySchema(LINE),
      note: nonBlankStr(500),
      attachment: EVIDENCE,
    },
    ["kind", "lines"],
    undefined,
    { minimumAccess: "write_review", riskLevel: "low", previewSupported: true },
  );

  claimOp("review", "Business review", { accept: { type: "boolean" }, note: nonBlankStr(500) }, [
    "accept",
  ]);
  claimOp(
    "approve",
    "Finance review",
    {
      accept: { type: "boolean" },
      note: nonBlankStr(500),
      amounts: arraySchema({ ...MONEY, minimum: 0 }),
    },
    ["accept"],
  );
  claimOp("withdraw", "Withdraw claim", {}, [], { minimumAccess: "write_review", riskLevel: "low" });
  claimOp(
    "reconcile_receiving",
    "Record PO receiving inspection",
    { receiving: RECEIVING_SCHEMA, note: nonBlankStr(500) },
    ["receiving"],
    { minimumAccess: "write_review", riskLevel: "low" },
  );
  claimOp("book", "Record voucher", { voucher: nonBlankStr(), date: DATE }, ["voucher", "date"]);
  claimOp("archive", "Archive claim", {});
  add("schedule", "Register planned payment", { allocations: arraySchema(PART) }, ["allocations"]);
  add(
    "reconcile",
    "Register bank outcome",
    {
      payment_id: nonBlankStr(),
      success: { type: "boolean" },
      reference: nonBlankStr(),
      date: DATE,
      note: nonBlankStr(500),
    },
    ["payment_id", "success"],
  );
  add("import_bookings", "Import bookings CSV", { csv: nonBlankStr(1_000_000) }, ["csv"]);

  return { specs, handlers };
}

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "finance",
  version: "1.1.0",
  name: "Finance",
  description: "Project & organization funds, multi-currency expense claims, and reconciliation.",
  kind: "domain",
  layer: "domain",
  hostCaps: ["storage:plugin:read", "storage:plugin:write", "org:read"],
  domains: [
    {
      domain_id: "plugin:airalogy.finance",
      title: "Finance",
      description: "Project & organization funds, multi-currency expense claims, and reconciliation.",
    },
  ],
  postgresSchema: "plugin_finance",
  menus: [
    {
      id: "project_finance",
      slot: "project.sidebar",
      group: "collaboration",
      label: "Finance",
      icon: "wallet",
      route_path: "/projects/:projectId/finance",
      order: 320,
    },
  ],
  webRoutes: [
    {
      path: "/projects/:projectId/finance",
      entry_esm: "@airalogy/plugin-finance",
      contract: "dom-mount-v1",
      required_domain: "plugin:airalogy.finance",
    },
  ],
  extensions: [
    extension("airalogy.core/entity-providers", "finance_fund", {
      entity_type: "finance.fund",
      title: "Organization Funds",
      list_operation: "finance.list",
      items_path: "funds",
      id_field: "id",
      label_field: "name",
      org_scoped: true,
    }),
    extension("airalogy.core/project-pulse", "finance_pulse", {
      pulse_id: "finance",
      title: "Finance",
      unit_label: "claims",
      list_operation: "finance.list",
      items_path: "claims",
      title_field: "payee",
      meta_field: "status",
      menu_id: "project_finance",
      org_scoped: true,
      order: 40,
    }),
  ],
  hasCommands: true,
});

const BUILT_OPS = buildFinanceOperations();

export const COMMAND_MANIFEST: Record<string, unknown> = commandsManifest(
  "airalogy.finance",
  BUILT_OPS.specs,
);

async function previewFund(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<PreviewResult> {
  if (typeof args.project_id === "string" && args.project_id) {
    await checkFinanceProject(ctx, args.project_id);
  }
  const name = String(args.name ?? "").trim();
  const budgetMinor = Number(args.budget ?? 0);
  const currency =
    typeof args.currency === "string" && args.currency.trim()
      ? args.currency.trim().toUpperCase()
      : "CNY";
  const formatted = `${currency} ${(budgetMinor / 100).toFixed(2)}`;
  const canonicalPayload = JSON.stringify({
    name,
    budget: budgetMinor,
    currency,
    project_id: typeof args.project_id === "string" ? args.project_id : null,
    owner: typeof args.owner === "string" ? args.owner : null,
    deadline: typeof args.deadline === "string" ? args.deadline : null,
  });
  const digest = `sha256:${createHash("sha256").update(canonicalPayload, "utf8").digest("hex")}`;
  return {
    summary: `Create fund '${name}' (${formatted})`,
    bound_digest: digest,
    diff: {
      fund_name: name,
      currency,
      budget: formatted,
      ...(typeof args.project_id === "string" && args.project_id ? { project_id: args.project_id } : {}),
      ...(typeof args.owner === "string" && args.owner ? { owner: args.owner } : {}),
      ...(typeof args.deadline === "string" && args.deadline ? { deadline: args.deadline } : {}),
    },
    details: {
      name,
      currency,
      budget_minor: budgetMinor,
      budget_formatted: formatted,
      project_id: typeof args.project_id === "string" ? args.project_id : null,
      owner: typeof args.owner === "string" ? args.owner : null,
      deadline: typeof args.deadline === "string" ? args.deadline : null,
    },
  };
}

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    handlers: BUILT_OPS.handlers,
    previewHandlers: {
      "finance.fund": previewFund,
    },
    sqlMigrations: FINANCE_SQL_MIGRATIONS,
  });
}

export { FINANCE_SQL_MIGRATIONS };
