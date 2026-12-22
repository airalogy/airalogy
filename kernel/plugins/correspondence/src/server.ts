/**
 * Official L2 `airalogy.correspondence` Domain Plugin — Lab Mail & Correspondence.
 *
 * Self-contained, auditable correspondence ledger (local delivery + RFC 5322 `.eml` import/export)
 * with extensible `airalogy.correspondence/transports` point for external IMAP/SMTP/Gmail bridges:
 * - Isolated PostgreSQL schema `plugin_correspondence` (`threads` + `messages`)
 * - Historical `sent_at` and `received_at` timestamps (preserving delivery/postal lag)
 * - `correspondence.draft_reply` (`low` risk) lets Agents/collaborators stage drafts without sending
 * - `correspondence.send_message` (`medium` risk, `write_review`) routes through Global Approval Inbox
 *   when caller lacks direct medium-risk execution authority (e.g. AI agents or participants)
 * - Fail-Closed Blind-Leak Prevention Gate: when bound to an open `airalogy.analysis` blind panel
 *   (or explicit `redact_terms`), scans subject, body, and all attached artifact filenames, blocking
 *   with `422 blind_leak_detected` on any match (enforced in both `preview` and `send`).
 */

import {
  agentSkillSpec,
  commandsManifest,
  definePlugin,
  projectEvidenceProvider,
  extension,
  extensionPoint,
  newUlidId,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  strSchema,
  utcNowIso,
  type OperationContext,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";
import { sha256Jcs } from "@airalogy/spec";
import { parseEml, serializeEml, type ParsedEmlAttachment } from "./eml.js";

const evidence = projectEvidenceProvider("correspondence", {
  msg: { title: "Message", table: "messages", column: "message_id" },
  thd: { title: "Thread", table: "threads", column: "thread_id" },
});

const PLUGIN_ID = "airalogy.correspondence";
const RESOURCE_DOMAIN = `plugin:${PLUGIN_ID}`;
export const TRANSPORTS_POINT = "airalogy.correspondence/transports";

const FOLDERS = ["inbox", "sent", "draft", "archived"] as const;
const THREAD_STATUSES = ["open", "awaiting_reply", "resolved", "archived"] as const;
const DIRECTIONS = ["inbound", "outbound", "internal"] as const;
const ARTIFACT_ID_RE = /^art_[0-9a-hjkmnp-tv-z]{26}$/;
const ISO_DATE_OR_DT_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?$/;

export const TRANSPORT_EXT_SCHEMA: Record<string, unknown> = objSchema(
  {
    transport_id: { type: "string", pattern: "^[a-z][a-z0-9_-]{1,63}$" },
    title: strSchema(120),
    description: strSchema(400, 0),
    send_operation: { type: "string", pattern: "^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$", maxLength: 160 },
    inbound_supported: { type: "boolean" },
    config_menu_id: strSchema(64, 0),
  },
  ["transport_id", "title", "send_operation"],
);

export const SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_correspondence_threads_and_messages",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "plugin_correspondence"`,
      `CREATE TABLE IF NOT EXISTS "plugin_correspondence"."threads" (
        thread_id VARCHAR(64) PRIMARY KEY,
        org_id VARCHAR(128) NOT NULL,
        project_id VARCHAR(128) NOT NULL,
        subject VARCHAR(300) NOT NULL,
        folder VARCHAR(32) NOT NULL DEFAULT 'inbox',
        participants_json TEXT NOT NULL DEFAULT '[]',
        counterparty VARCHAR(240) NOT NULL DEFAULT '',
        status VARCHAR(32) NOT NULL DEFAULT 'open',
        unread_count INTEGER NOT NULL DEFAULT 0,
        linked_refs_json TEXT NOT NULL DEFAULT '[]',
        blind_panel_id VARCHAR(128),
        last_message_at VARCHAR(64) NOT NULL,
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_corr_threads_proj"
        ON "plugin_correspondence"."threads" (org_id, project_id, folder, last_message_at)`,
      `CREATE TABLE IF NOT EXISTS "plugin_correspondence"."messages" (
        message_id VARCHAR(64) PRIMARY KEY,
        thread_id VARCHAR(64) NOT NULL,
        org_id VARCHAR(128) NOT NULL,
        project_id VARCHAR(128) NOT NULL,
        direction VARCHAR(24) NOT NULL,
        status VARCHAR(32) NOT NULL,
        from_addr VARCHAR(240) NOT NULL,
        to_addrs_json TEXT NOT NULL DEFAULT '[]',
        cc_addrs_json TEXT NOT NULL DEFAULT '[]',
        subject VARCHAR(300) NOT NULL,
        body_text TEXT NOT NULL DEFAULT '',
        sent_at VARCHAR(64),
        received_at VARCHAR(64),
        internet_message_id VARCHAR(255),
        in_reply_to VARCHAR(255),
        attachment_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
        linked_refs_json TEXT NOT NULL DEFAULT '[]',
        redact_terms_json TEXT NOT NULL DEFAULT '[]',
        drafted_by VARCHAR(160) NOT NULL,
        approved_by VARCHAR(160),
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_corr_msgs_thread"
        ON "plugin_correspondence"."messages" (org_id, project_id, thread_id, sent_at)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_corr_msgs_msgid"
        ON "plugin_correspondence"."messages" (org_id, project_id, internet_message_id)`,
    ],
  },
];

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "correspondence",
  name: "Lab Mail & Correspondence",
  description:
    "Auditable project correspondence with RFC 5322 .eml import/export (auto-extracting attachments to Files), approval-gated outbound drafts, and fail-closed blind-panel leak prevention.",
  version: "1.0.0",
  kind: "domain",
  layer: "domain",
  trustTier: "official_isolated",
  deps: [
    pluginDep("airalogy.core", { versionRange: "^1.0.0" }),
    pluginDep("airalogy.analysis", { versionRange: "^1.0.0", optional: true }),
    pluginDep("airalogy.timeline", { versionRange: "^2.0.0", optional: true }),
  ],
  hostCaps: [
    "artifacts:read",
    "artifacts:write",
    "projects:read",
    "plugins:invoke",
    "events:publish",
    "storage:plugin:read",
    "storage:plugin:write",
  ],
  domains: [
    {
      domain_id: RESOURCE_DOMAIN,
      title: "Mail & Correspondence",
      description: "Read, import, draft, link, and send project correspondence with blind-panel leak guards.",
    },
  ],
  postgresSchema: "plugin_correspondence",
  migrationsDir: "migrations",
  extensionPoints: [
    extensionPoint(
      TRANSPORTS_POINT,
      "Correspondence External Mail Transports",
      TRANSPORT_EXT_SCHEMA,
      "Register optional outbound/inbound mail transport adapters (e.g. SMTP/IMAP, Gmail, webhook).",
    ),
  ],
  extensions: [
    ...evidence.extensions,
    extension("airalogy.core/entity-providers", "correspondence_thread", {
      entity_type: "correspondence.thread",
      title: "Correspondence Threads",
      list_operation: "correspondence.list_threads",
      items_path: "items",
      id_field: "thread_id",
      label_field: "subject",
      meta_field: "counterparty",
      org_scoped: false,
    }),
    extension("airalogy.core/project-pulse", "correspondence_pulse", {
      pulse_id: "correspondence",
      title: "Mail",
      unit_label: "threads",
      list_operation: "correspondence.list_threads",
      items_path: "items",
      title_field: "subject",
      meta_field: "counterparty",
      menu_id: "project_correspondence",
      org_scoped: false,
      order: 18,
    }),
    extension("airalogy.timeline/sources", "correspondence_threads", {
      source_id: "correspondence_threads",
      title: "Correspondence",
      kind: "milestone",
      list_operation: "correspondence.list_threads",
      items_path: "items",
      id_field: "thread_id",
      title_field: "subject",
      date_field: "last_message_at",
      meta_field: "counterparty",
      status_field: "status",
      target_menu_id: "project_correspondence",
    }),
  ],
  menus: [
    {
      id: "project_correspondence",
      slot: "project.sidebar",
      group: "collaboration",
      label: "Mail",
      icon: "mail",
      route_path: "/projects/:projectId/mail",
      order: 295,
    },
  ],
  webRoutes: [
    {
      path: "/projects/:projectId/mail",
      entry_esm: "@airalogy/plugin-correspondence",
      contract: "dom-mount-v1",
      required_domain: RESOURCE_DOMAIN,
    },
  ],
  agentSkills: [
    agentSkillSpec({
      id: "correspondence_review_and_drafting",
      title: "Correspondence Review & Guarded Reply Drafting",
      summary:
        "Read project mail threads and .eml imports, cross-check informal claims against structured lab records, and prepare outbound reply drafts for human approval.",
      whenToUse:
        "Use when checking supplier emails, collaborator updates, internal notes, or drafting replies to external counterparties.",
      recommendedOperations: [
        "correspondence.list_threads",
        "correspondence.get_thread",
        "correspondence.search",
        "correspondence.draft_reply",
        "correspondence.update_draft",
      ],
      guidanceMarkdown: [
        "1. Treat informal claims in emails (e.g. approximate counts or speculative explanations) as unverified leads until cross-checked against `records`, `inventory`, or `files`.",
        "2. Use `correspondence__draft_reply` (low risk) to stage outgoing letters or replies. Never assume an email has been sent until a human approves and executes `correspondence__send_message`.",
        "3. When a thread is linked to an open blind review panel, verify that neither the subject, body, nor attached artifact filenames reveal sensitive specimen labels or lot identifiers; the server blocks leaks fail-closed with `422 blind_leak_detected`.",
      ].join("\n"),
    }),
  ],
  hasCommands: true,
});

const ARTIFACT_ID_LIST_SCHEMA: Record<string, unknown> = {
  type: "array",
  maxItems: 20,
  items: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
};

export const COMMAND_MANIFEST: Record<string, unknown> = commandsManifest(PLUGIN_ID, [
    evidence.spec,
  operationSpec({
    id: "correspondence.list_threads",
    kind: "query",
    title: "List Correspondence Threads",
    description: "List mail/correspondence threads in a project, optionally filtered by folder, status, or query.",
    domain: RESOURCE_DOMAIN,
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        folder: { enum: [...FOLDERS] },
        status: { enum: [...THREAD_STATUSES] },
        query: strSchema(200, 0),
        include_archived: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      ["project_id"],
    ),
    outputSchema: { type: "object", required: ["items", "counts"] },
    eventType: "correspondence.threads_listed",
    recordPayloadDigest: false,
  }),
  operationSpec({
    id: "correspondence.get_thread",
    kind: "query",
    title: "Read Correspondence Thread",
    description: "Retrieve a thread with all chronological messages and resolved attachment metadata.",
    domain: RESOURCE_DOMAIN,
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        thread_id: strSchema(64),
      },
      ["project_id", "thread_id"],
    ),
    outputSchema: { type: "object", required: ["thread", "messages"] },
    eventType: "correspondence.thread_read",
    recordPayloadDigest: false,
  }),
  operationSpec({
    id: "correspondence.get_message",
    kind: "query",
    title: "Get Correspondence Message",
    description: "Retrieve a single message by message_id along with thread metadata and resolved attachments.",
    domain: RESOURCE_DOMAIN,
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        message_id: strSchema(64),
      },
      ["project_id", "message_id"],
    ),
    outputSchema: { type: "object", required: ["message"] },
    eventType: "correspondence.message_read",
    recordPayloadDigest: false,
  }),
  operationSpec({
    id: "correspondence.search",
    kind: "query",
    title: "Search Correspondence",
    description: "Search across message subjects, bodies, senders, recipients, and counterparties.",
    domain: RESOURCE_DOMAIN,
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        query: strSchema(200),
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      ["project_id", "query"],
    ),
    outputSchema: { type: "object", required: ["items"] },
    eventType: "correspondence.searched",
    recordPayloadDigest: false,
  }),
  operationSpec({
    id: "correspondence.import_eml",
    kind: "command",
    title: "Import RFC 5322 .eml Message",
    description:
      "Parse a raw RFC 5322 .eml message, store multipart base64 attachments into SHA-256 artifacts, and group into an existing thread via In-Reply-To / References when present.",
    domain: RESOURCE_DOMAIN,
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        raw_eml: { type: "string", minLength: 1, maxLength: 30_000_000 },
        direction: { enum: [...DIRECTIONS] },
        folder: { enum: [...FOLDERS] },
        received_at: { type: ["string", "null"], maxLength: 64 },
        linked_refs: { type: "array", maxItems: 50, items: strSchema(160) },
        blind_panel_id: { type: ["string", "null"], maxLength: 128 },
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "raw_eml"],
    ),
    outputSchema: { type: "object", required: ["thread_id", "message_id", "attachment_artifact_ids"] },
    eventType: "correspondence.eml_imported",
  }),
  operationSpec({
    id: "correspondence.record_inbound",
    kind: "command",
    title: "Record Inbound or Internal Message",
    description: "Record an inbound external letter/email or internal benchtop note directly into a thread.",
    domain: RESOURCE_DOMAIN,
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        thread_id: { type: ["string", "null"], maxLength: 64 },
        from_addr: strSchema(240),
        to_addrs: { type: "array", maxItems: 30, items: strSchema(240) },
        cc_addrs: { type: "array", maxItems: 30, items: strSchema(240) },
        subject: strSchema(300),
        body_text: strSchema(100000, 0),
        direction: { enum: [...DIRECTIONS] },
        sent_at: { type: ["string", "null"], maxLength: 64 },
        received_at: { type: ["string", "null"], maxLength: 64 },
        internet_message_id: { type: ["string", "null"], maxLength: 255 },
        in_reply_to: { type: ["string", "null"], maxLength: 255 },
        attachment_artifact_ids: ARTIFACT_ID_LIST_SCHEMA,
        linked_refs: { type: "array", maxItems: 50, items: strSchema(160) },
        blind_panel_id: { type: ["string", "null"], maxLength: 128 },
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "from_addr", "subject"],
    ),
    outputSchema: { type: "object", required: ["thread_id", "message_id"] },
    eventType: "correspondence.inbound_recorded",
  }),
  operationSpec({
    id: "correspondence.export_eml",
    kind: "query",
    title: "Export Message as RFC 5322 .eml",
    description: "Serialize a stored correspondence message (with optional base64 attachments) as standard RFC 5322 .eml text.",
    domain: RESOURCE_DOMAIN,
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        message_id: strSchema(64),
        include_attachments: { type: "boolean" },
      },
      ["project_id", "message_id"],
    ),
    outputSchema: { type: "object", required: ["filename", "media_type", "raw_eml"] },
    eventType: "correspondence.eml_exported",
    recordPayloadDigest: false,
  }),
  operationSpec({
    id: "correspondence.draft_reply",
    kind: "command",
    title: "Draft Outbound Message or Reply",
    description:
      "Stage an outbound email/letter strictly as status='draft' (never sends). Safe for AI agents and collaborators to prepare proposals for human review.",
    domain: RESOURCE_DOMAIN,
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        thread_id: { type: ["string", "null"], maxLength: 64 },
        from_addr: strSchema(240, 0),
        to_addrs: { type: "array", maxItems: 30, items: strSchema(240) },
        cc_addrs: { type: "array", maxItems: 30, items: strSchema(240) },
        subject: strSchema(300, 0),
        body_text: strSchema(100000, 0),
        sent_at: { type: ["string", "null"], maxLength: 64 },
        attachment_artifact_ids: ARTIFACT_ID_LIST_SCHEMA,
        linked_refs: { type: "array", maxItems: 50, items: strSchema(160) },
        blind_panel_id: { type: ["string", "null"], maxLength: 128 },
        redact_terms: { type: "array", maxItems: 50, items: strSchema(120) },
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "body_text"],
    ),
    outputSchema: { type: "object", required: ["thread_id", "message_id", "status"] },
    eventType: "correspondence.draft_created",
  }),
  operationSpec({
    id: "correspondence.update_draft",
    kind: "command",
    title: "Update Outbound Draft",
    description: "Edit recipients, subject, body, attachments, linked refs, or blind redaction terms on an unsent draft.",
    domain: RESOURCE_DOMAIN,
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        message_id: strSchema(64),
        to_addrs: { type: "array", maxItems: 30, items: strSchema(240) },
        cc_addrs: { type: "array", maxItems: 30, items: strSchema(240) },
        subject: strSchema(300, 0),
        body_text: strSchema(100000, 0),
        sent_at: { type: ["string", "null"], maxLength: 64 },
        attachment_artifact_ids: ARTIFACT_ID_LIST_SCHEMA,
        linked_refs: { type: "array", maxItems: 50, items: strSchema(160) },
        blind_panel_id: { type: ["string", "null"], maxLength: 128 },
        redact_terms: { type: "array", maxItems: 50, items: strSchema(120) },
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "message_id"],
    ),
    outputSchema: { type: "object", required: ["message_id", "status", "message"] },
    eventType: "correspondence.draft_updated",
  }),
  operationSpec({
    id: "correspondence.link_refs",
    kind: "command",
    title: "Link References or Blind Panel to Thread",
    description: "Update linked_refs, optional blind_panel_id guard, status, or unread count on a correspondence thread.",
    domain: RESOURCE_DOMAIN,
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        thread_id: strSchema(64),
        linked_refs: { type: "array", maxItems: 50, items: strSchema(160) },
        blind_panel_id: { type: ["string", "null"], maxLength: 128 },
        status: { enum: [...THREAD_STATUSES] },
        unread_count: { type: "integer", minimum: 0, maximum: 1000 },
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "thread_id"],
    ),
    outputSchema: { type: "object", required: ["thread"] },
    eventType: "correspondence.thread_updated",
  }),
  operationSpec({
    id: "correspondence.archive_thread",
    kind: "command",
    title: "Archive or Restore Thread",
    description: "Move a correspondence thread to or from the Archived folder.",
    domain: RESOURCE_DOMAIN,
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        thread_id: strSchema(64),
        archived: { type: "boolean" },
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "thread_id"],
    ),
    outputSchema: { type: "object", required: ["thread_id", "folder"] },
    eventType: "correspondence.thread_archived",
  }),
  operationSpec({
    id: "correspondence.send_message",
    kind: "command",
    title: "Send Draft Correspondence (Approval- & Blind-Gated)",
    description:
      "Send a staged outbound draft via the local auditable ledger (or a configured transport plugin). Enforces medium-risk approval routing and fail-closed blind-panel leak detection across subject, body, and attachment filenames (422 blind_leak_detected).",
    domain: RESOURCE_DOMAIN,
    minimumAccess: "write_review",
    riskLevel: "medium",
    directExecutionAllowed: true,
    producesDiff: true,
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        message_id: strSchema(64),
        sent_at: { type: ["string", "null"], maxLength: 64 },
        blind_panel_id: { type: ["string", "null"], maxLength: 128 },
        redact_terms: { type: "array", maxItems: 50, items: strSchema(120) },
        transport_id: { type: ["string", "null"], maxLength: 64 },
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "message_id"],
    ),
    outputSchema: { type: "object", required: ["message_id", "thread_id", "status", "sent_at"] },
    eventType: "correspondence.message_sent",
    errorCodes: [
      "not_found",
      "invalid_state",
      "invalid_input",
      "blind_leak_detected",
      "blind_panel_unverifiable",
      "insufficient_scope",
    ],
  }),
  operationSpec({
    id: "correspondence.list_transports",
    kind: "query",
    title: "List Correspondence Transports",
    description: "List the built-in local auditable transport plus any registered external mail transport plugins.",
    domain: RESOURCE_DOMAIN,
    targetLevel: "organization",
    inputSchema: objSchema({}, []),
    outputSchema: { type: "object", required: ["transports"] },
    eventType: "correspondence.transports_listed",
    recordPayloadDigest: false,
  }),
]);

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function cleanStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => String(v ?? "").trim()).filter(Boolean))];
}

function normalizeIsoDate(raw: unknown, fallback: string | null = null): string | null {
  if (raw === null || raw === undefined) return fallback;
  const text = String(raw).trim();
  if (!text) return fallback;
  if (!ISO_DATE_OR_DT_RE.test(text)) {
    throw new OperationError(
      "invalid_input",
      "Timestamp must use YYYY-MM-DD or ISO-8601 format.",
      { statusCode: 422 },
    );
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text}T09:00:00Z`;
  const norm = text.replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(norm)) return `${norm}:00Z`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(norm)) return `${norm}Z`;
  return norm;
}

// A thread is a projection. Mutable labels, unread flags, drafts, reference
// links and attachments cannot be reconstructed from today's thread header.
async function mailAt(ctx: OperationContext, project: string, thread?: string) {
  const rows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:messages}} WHERE org_id=:org AND project_id=:pid" +
      (thread ? " AND thread_id=:tid" : ""),
    { org: ctx.orgId, pid: project, ...(thread ? { tid: thread } : {}) },
  );
  const at = (r: Record<string, unknown>) => (r.direction === "inbound" ? r.received_at || r.sent_at : r.sent_at);
  const stamp = (r: Record<string, unknown>) =>
    String(ctx.asOf?.clock === "effective" && at(r) ? at(r) : r.updated_at || r.created_at);
  const threads = new Map<string, Record<string, unknown>[]>();
  for (const row of rows
    .filter((r) => r.status !== "draft")
    .sort((a, b) => Date.parse(stamp(a)) - Date.parse(stamp(b)))) {
    const id = String(row.thread_id);
    const messages = threads.get(id) ?? [];
    messages.push(
      messageRowToDoc(
        {
          ...row,
          linked_refs_json: "[]",
          attachment_artifact_ids_json: "[]",
          redact_terms_json: "[]",
          created_at: stamp(row),
          updated_at: stamp(row),
        },
        [],
      ),
    );
    threads.set(id, messages);
  }
  return [...threads.values()]
    .map((messages) => {
      const first = messages[0]!,
        last = messages.at(-1)!;
      const participants = [
        ...new Set(
          messages.flatMap((m) => [String(m.from_addr), ...(m.to_addrs as string[]), ...(m.cc_addrs as string[])]),
        ),
      ];
      return {
        thread: threadRowToDoc(
          {
            ...first,
            participants_json: JSON.stringify(participants),
            folder: last.direction === "outbound" ? "sent" : "inbox",
            status: "open",
            counterparty: last.direction === "outbound" ? (last.to_addrs as string[])[0] : last.from_addr,
            last_message_at: last.updated_at,
            updated_at: last.updated_at,
          },
          messages.length,
        ),
        messages,
      };
    })
    .reverse()
    .sort((a, b) => Date.parse(String(b.thread.last_message_at)) - Date.parse(String(a.thread.last_message_at)));
}

function threadRowToDoc(row: Record<string, unknown>, messageCount?: number): Record<string, unknown> {
  return {
    thread_id: String(row.thread_id),
    org_id: String(row.org_id),
    project_id: String(row.project_id),
    subject: String(row.subject),
    folder: String(row.folder ?? "inbox"),
    participants: parseJson<string[]>(row.participants_json, []),
    counterparty: String(row.counterparty ?? ""),
    status: String(row.status ?? "open"),
    unread_count: Number(row.unread_count ?? 0),
    linked_refs: parseJson<string[]>(row.linked_refs_json, []),
    blind_panel_id: row.blind_panel_id ? String(row.blind_panel_id) : null,
    last_message_at: String(row.last_message_at ?? ""),
    ...(messageCount !== undefined ? { message_count: messageCount } : {}),
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

function messageRowToDoc(
  row: Record<string, unknown>,
  attachments?: Array<Record<string, unknown>>,
): Record<string, unknown> {
  return {
    message_id: String(row.message_id),
    thread_id: String(row.thread_id),
    org_id: String(row.org_id),
    project_id: String(row.project_id),
    direction: String(row.direction),
    status: String(row.status),
    from_addr: String(row.from_addr),
    to_addrs: parseJson<string[]>(row.to_addrs_json, []),
    cc_addrs: parseJson<string[]>(row.cc_addrs_json, []),
    subject: String(row.subject),
    body_text: String(row.body_text ?? ""),
    sent_at: row.sent_at ? String(row.sent_at) : null,
    received_at: row.received_at ? String(row.received_at) : null,
    internet_message_id: row.internet_message_id ? String(row.internet_message_id) : null,
    in_reply_to: row.in_reply_to ? String(row.in_reply_to) : null,
    attachment_artifact_ids: parseJson<string[]>(row.attachment_artifact_ids_json, []),
    linked_refs: parseJson<string[]>(row.linked_refs_json, []),
    redact_terms: parseJson<string[]>(row.redact_terms_json, []),
    drafted_by: String(row.drafted_by ?? ""),
    approved_by: row.approved_by ? String(row.approved_by) : null,
    ...(attachments !== undefined ? { attachments } : {}),
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

async function ensureProject(ctx: OperationContext, projectId: string): Promise<void> {
  const proj = await ctx.host.coreRead.getProject(projectId);
  if (!proj || proj.org_id !== ctx.orgId) {
    throw new OperationError("project_not_found", `Project '${projectId}' not found.`, {
      statusCode: 404,
    });
  }
}

async function verifyAndResolveAttachments(
  ctx: OperationContext,
  projectId: string,
  artifactIdsRaw: unknown,
): Promise<{ ids: string[]; metas: Array<Record<string, unknown>> }> {
  const ids = cleanStrings(artifactIdsRaw);
  const metas: Array<Record<string, unknown>> = [];
  for (const aid of ids) {
    if (!ARTIFACT_ID_RE.test(aid)) {
      throw new OperationError("invalid_input", `Malformed artifact_id '${aid}'.`, { statusCode: 422 });
    }
    const meta = await ctx.host.artifacts.getMeta(aid);
    if (!meta || meta.org_id !== ctx.orgId || meta.project_id !== projectId) {
      throw new OperationError("invalid_input", `Attachment artifact '${aid}' not found in project.`, {
        statusCode: 400,
      });
    }
    metas.push({
      artifact_id: String(meta.artifact_id),
      filename: String(meta.filename),
      media_type: String(meta.media_type),
      size_bytes: Number(meta.size_bytes ?? 0),
      sha256: String(meta.sha256 ?? ""),
    });
  }
  return { ids, metas };
}

async function resolveAttachmentsBestEffort(
  ctx: OperationContext,
  ids: string[],
): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for (const aid of ids) {
    try {
      const meta = await ctx.host.artifacts.getMeta(aid);
      if (meta && meta.org_id === ctx.orgId) {
        out.push({
          artifact_id: String(meta.artifact_id),
          filename: String(meta.filename),
          media_type: String(meta.media_type),
          size_bytes: Number(meta.size_bytes ?? 0),
        });
      }
    } catch {
      out.push({ artifact_id: aid, filename: aid, media_type: "application/octet-stream", size_bytes: 0 });
    }
  }
  return out;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectTermVariants(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return [];
  const out = new Set<string>([trimmed]);
  // Also extract standalone alphanumeric codes like "V03" or "LOT-12" from descriptive labels
  const tokens = trimmed.match(/\b[A-Za-z]{1,4}[-_]?\d{1,6}\b/g) ?? [];
  for (const tok of tokens) {
    if (tok.length >= 2) out.add(tok);
  }
  return [...out];
}

function findTermMatch(haystack: string, term: string): string | null {
  if (!haystack || term.length < 2) return null;
  const rx = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(term)}(?![A-Za-z0-9])`, "i");
  const m = rx.exec(haystack);
  if (!m) return null;
  const start = Math.max(0, m.index - 24);
  const end = Math.min(haystack.length, m.index + m[0].length + 24);
  return haystack.slice(start, end).replace(/\s+/g, " ").trim();
}

async function enforceBlindLeakGate(params: {
  ctx: OperationContext;
  projectId: string;
  blindPanelId: string | null;
  explicitTerms: string[];
  subject: string;
  bodyText: string;
  attachments: Array<Record<string, unknown>>;
}): Promise<{ checkedTermsCount: number; panelStatus: string | null }> {
  const { ctx, projectId, blindPanelId, explicitTerms, subject, bodyText, attachments } = params;
  const sensitiveTerms = new Set<string>();
  for (const t of explicitTerms) {
    for (const v of collectTermVariants(t)) sensitiveTerms.add(v);
  }

  let panelStatus: string | null = null;
  if (blindPanelId) {
    let panel: Record<string, unknown> | undefined;
    try {
      const res = (await ctx.host.plugins.query("analysis.list_blind_panels", {
        project_id: projectId,
      })) as { items?: Array<Record<string, unknown>> };
      panel = (res.items ?? []).find((p) => String(p.panel_id) === blindPanelId);
    } catch (err) {
      if (sensitiveTerms.size === 0) {
        throw new OperationError(
          "blind_panel_unverifiable",
          `Cannot verify bound blind panel '${blindPanelId}' before sending (${err instanceof Error ? err.message : String(err)}). Provide explicit redact_terms or have the panel creator send after review.`,
          { statusCode: 422, details: { blind_panel_id: blindPanelId } },
        );
      }
    }

    if (panel) {
      panelStatus = String(panel.status ?? "open");
      if (panelStatus === "open") {
        const items = Array.isArray(panel.items)
          ? (panel.items as Array<Record<string, unknown>>)
          : [];
        let revealedAnyKey = false;
        for (const it of items) {
          if (typeof it.true_label === "string" && it.true_label.trim()) {
            revealedAnyKey = true;
            for (const v of collectTermVariants(it.true_label)) sensitiveTerms.add(v);
          }
          if (typeof it.source_lot_id === "string" && it.source_lot_id.trim()) {
            revealedAnyKey = true;
            for (const v of collectTermVariants(it.source_lot_id)) sensitiveTerms.add(v);
          }
          if (typeof it.prompt === "string" && it.prompt.trim()) {
            // Only extract explicit lot/accession codes inside prompts if any
            const codes = it.prompt.match(/\b(?:stock|lot)_[0-9a-zA-Z]{6,}\b/g) ?? [];
            for (const c of codes) sensitiveTerms.add(c);
          }
        }
        // Fail closed when a non-creator attempts to send against an open panel with redacted keys
        if (!revealedAnyKey && items.length > 0 && !panel.is_creator && sensitiveTerms.size === 0) {
          throw new OperationError(
            "blind_panel_unverifiable",
            `Bound blind panel '${blindPanelId}' is still open and its true labels are redacted for this caller. Only the panel creator/steward can verify and send.`,
            { statusCode: 422, details: { blind_panel_id: blindPanelId } },
          );
        }
      }
    }
  }

  if (sensitiveTerms.size === 0) {
    return { checkedTermsCount: 0, panelStatus };
  }

  const leaks: Array<{ location: string; term: string; excerpt: string }> = [];
  const termsSorted = [...sensitiveTerms].sort((a, b) => b.length - a.length);
  for (const term of termsSorted) {
    const subjHit = findTermMatch(subject, term);
    if (subjHit) leaks.push({ location: "subject", term, excerpt: subjHit });
    const bodyHit = findTermMatch(bodyText, term);
    if (bodyHit) leaks.push({ location: "body", term, excerpt: bodyHit });
    for (const att of attachments) {
      const fn = String(att.filename ?? "");
      const fnHit = findTermMatch(fn, term);
      if (fnHit) {
        leaks.push({
          location: `attachment:${String(att.artifact_id ?? fn)}`,
          term,
          excerpt: fn,
        });
      }
    }
  }

  if (leaks.length > 0) {
    const summary = leaks
      .slice(0, 6)
      .map((l) => `${l.location} matched "${l.term}"`)
      .join("; ");
    throw new OperationError(
      "blind_leak_detected",
      `Outbound message blocked by blind-panel leak guard (${leaks.length} match${leaks.length === 1 ? "" : "es"}): ${summary}. Redact subject/body and rename attachments before sending.`,
      {
        statusCode: 422,
        details: {
          blind_panel_id: blindPanelId,
          leak_count: leaks.length,
          leaks,
        },
      },
    );
  }

  return { checkedTermsCount: sensitiveTerms.size, panelStatus };
}

function maxIso(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

async function loadSendContext(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<{
  projectId: string;
  messageId: string;
  msgDoc: Record<string, unknown>;
  threadDoc: Record<string, unknown>;
  attachments: Array<Record<string, unknown>>;
  blindPanelId: string | null;
  redactTerms: string[];
}> {
  const projectId = String(args.project_id);
  const messageId = String(args.message_id);
  await ensureProject(ctx, projectId);
  const mRows = await ctx.host.storage.queryRows(
    `SELECT * FROM {{table:messages}} WHERE message_id = :mid AND org_id = :org_id AND project_id = :pid`,
    { mid: messageId, org_id: ctx.orgId, pid: projectId },
  );
  if (!mRows[0]) {
    throw new OperationError("not_found", `Message '${messageId}' not found.`, { statusCode: 404 });
  }
  const msgDoc = messageRowToDoc(mRows[0]);
  if (msgDoc.status !== "draft" && msgDoc.status !== "pending_approval") {
    throw new OperationError(
      "invalid_state",
      `Message '${messageId}' has status '${String(msgDoc.status)}' and cannot be sent.`,
      { statusCode: 409 },
    );
  }
  const toAddrs = msgDoc.to_addrs as string[];
  if (toAddrs.length === 0) {
    throw new OperationError("invalid_input", "Cannot send a draft with no recipients (to_addrs).", {
      statusCode: 422,
    });
  }
  const tRows = await ctx.host.storage.queryRows(
    `SELECT * FROM {{table:threads}} WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
    { tid: String(msgDoc.thread_id), org_id: ctx.orgId, pid: projectId },
  );
  if (!tRows[0]) {
    throw new OperationError("not_found", `Parent thread '${String(msgDoc.thread_id)}' not found.`, {
      statusCode: 404,
    });
  }
  const threadDoc = threadRowToDoc(tRows[0]);
  const { metas } = await verifyAndResolveAttachments(ctx, projectId, msgDoc.attachment_artifact_ids);
  const blindPanelId =
    typeof args.blind_panel_id === "string" && args.blind_panel_id.trim()
      ? args.blind_panel_id.trim()
      : (threadDoc.blind_panel_id as string | null);
  const redactTerms = cleanStrings([
    ...(msgDoc.redact_terms as string[]),
    ...cleanStrings(args.redact_terms),
  ]);
  return {
    projectId,
    messageId,
    msgDoc,
    threadDoc,
    attachments: metas,
    blindPanelId,
    redactTerms,
  };
}

export function createPlugin(): PluginDefinition {
  return definePlugin({
    occurrence: {messages:["received_at","sent_at"]},
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    sqlMigrations: SQL_MIGRATIONS,
    previewHandlers: {
      "correspondence.send_message": async (ctx, args) => {
        const sc = await loadSendContext(ctx, args);
        const gate = await enforceBlindLeakGate({
          ctx,
          projectId: sc.projectId,
          blindPanelId: sc.blindPanelId,
          explicitTerms: sc.redactTerms,
          subject: String(sc.msgDoc.subject),
          bodyText: String(sc.msgDoc.body_text),
          attachments: sc.attachments,
        });
        const toAddrs = sc.msgDoc.to_addrs as string[];
        const boundDigest = sha256Jcs({
          message_id: sc.messageId,
          thread_id: sc.threadDoc.thread_id,
          subject: sc.msgDoc.subject,
          to_addrs: toAddrs,
          cc_addrs: sc.msgDoc.cc_addrs,
          body_text: sc.msgDoc.body_text,
          attachment_artifact_ids: sc.msgDoc.attachment_artifact_ids,
          attachment_filenames: sc.attachments.map((a) => a.filename),
          blind_panel_id: sc.blindPanelId,
          redact_terms: sc.redactTerms,
        });
        return {
          summary: `Send "${String(sc.msgDoc.subject)}" to ${toAddrs.join(", ")}`,
          bound_digest: boundDigest,
          diff: {
            message_id: sc.messageId,
            status: { from: sc.msgDoc.status, to: "sent" },
            recipients: toAddrs,
            attachment_count: sc.attachments.length,
          },
          details: {
            thread_id: sc.threadDoc.thread_id,
            subject: sc.msgDoc.subject,
            blind_panel_id: sc.blindPanelId,
            blind_panel_status: gate.panelStatus,
            blind_terms_checked: gate.checkedTermsCount,
          },
        };
      },
    },
    handlers: {
      ...evidence.handlers,
      "correspondence.list_threads": async (ctx, args) => {
        const projectId = String(args.project_id);
        await ensureProject(ctx, projectId);
        const reconstruct = ctx.asOf?.clock === "effective";
        const rows = reconstruct ? [] : await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:threads}}
           WHERE org_id = :org_id AND project_id = :pid
           ORDER BY last_message_at DESC, created_at DESC`,
          { org_id: ctx.orgId, pid: projectId },
        );
        const countRows = reconstruct ? [] : await ctx.host.storage.queryRows(
          `SELECT thread_id, COUNT(*) AS cnt,
                  SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draft_cnt
           FROM {{table:messages}}
           WHERE org_id = :org_id AND project_id = :pid
           GROUP BY thread_id`,
          { org_id: ctx.orgId, pid: projectId },
        );
        const msgCounts = new Map<string, number>();
        const draftThreadIds = new Set<string>();
        for (const cr of countRows) {
          msgCounts.set(String(cr.thread_id), Number(cr.cnt ?? 0));
          if (Number(cr.draft_cnt ?? 0) > 0) draftThreadIds.add(String(cr.thread_id));
        }

        const all = reconstruct
          ? (await mailAt(ctx, projectId)).map((t) => t.thread)
          : rows.map((r) => threadRowToDoc(r, msgCounts.get(String(r.thread_id)) ?? 0));
        const counts = {
          inbox: all.filter((t) => t.folder === "inbox").length,
          sent: all.filter((t) => t.folder === "sent").length,
          draft: all.filter((t) => t.folder === "draft" || draftThreadIds.has(String(t.thread_id))).length,
          archived: all.filter((t) => t.folder === "archived").length,
          unread: all.reduce((acc, t) => acc + Number(t.unread_count ?? 0), 0),
          total: all.length,
        };

        const folder = typeof args.folder === "string" ? args.folder : "";
        const status = typeof args.status === "string" ? args.status : "";
        const q = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        const includeArchived = Boolean(args.include_archived);
        const limit = Math.min(200, Math.max(1, Number(args.limit ?? 100)));

        const filtered = all.filter((t) => {
          if (folder === "draft") {
            if (t.folder !== "draft" && !draftThreadIds.has(String(t.thread_id))) return false;
          } else if (folder) {
            if (t.folder !== folder) return false;
          } else if (!includeArchived && t.folder === "archived") {
            return false;
          }
          if (status && t.status !== status) return false;
          if (q) {
            const hay = [
              String(t.subject),
              String(t.counterparty),
              ...(t.participants as string[]),
            ]
              .join(" ")
              .toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

        return { items: filtered.slice(0, limit), counts };
      },

      "correspondence.get_thread": async (ctx, args) => {
        const projectId = String(args.project_id);
        const threadId = String(args.thread_id);
        await ensureProject(ctx, projectId);
        if (ctx.asOf?.clock === "effective") {
          const result = (await mailAt(ctx, projectId, threadId))[0];
          if (!result) throw new OperationError("not_found", "Thread unavailable.", { statusCode: 404 });
          return result;
        }
        const tRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:threads}} WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
          { tid: threadId, org_id: ctx.orgId, pid: projectId },
        );
        if (!tRows[0]) {
          throw new OperationError("not_found", `Thread '${threadId}' not found.`, { statusCode: 404 });
        }
        const mRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:messages}}
           WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid
           ORDER BY COALESCE(sent_at, created_at) ASC, created_at ASC`,
          { tid: threadId, org_id: ctx.orgId, pid: projectId },
        );
        const messages: Array<Record<string, unknown>> = [];
        for (const mr of mRows) {
          const attIds = parseJson<string[]>(mr.attachment_artifact_ids_json, []);
          const atts = await resolveAttachmentsBestEffort(ctx, attIds);
          messages.push(messageRowToDoc(mr, atts));
        }
        return {
          thread: threadRowToDoc(tRows[0], messages.length),
          messages,
        };
      },

      "correspondence.get_message": async (ctx, args) => {
        const projectId = String(args.project_id);
        const messageId = String(args.message_id);
        await ensureProject(ctx, projectId);
        const mRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:messages}} WHERE message_id = :mid AND org_id = :org_id AND project_id = :pid`,
          { mid: messageId, org_id: ctx.orgId, pid: projectId },
        );
        if (!mRows[0]) {
          throw new OperationError("not_found", `Message '${messageId}' not found.`, { statusCode: 404 });
        }
        const attIds = parseJson<string[]>(mRows[0].attachment_artifact_ids_json, []);
        const atts = await resolveAttachmentsBestEffort(ctx, attIds);
        const tRows = await ctx.host.storage.queryRows(
          `SELECT subject FROM {{table:threads}} WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
          { tid: String(mRows[0].thread_id), org_id: ctx.orgId, pid: projectId },
        );
        return {
          message: messageRowToDoc(mRows[0], atts),
          thread_subject: tRows[0] ? String(tRows[0].subject) : String(mRows[0].subject),
        };
      },

      "correspondence.search": async (ctx, args) => {
        const projectId = String(args.project_id);
        const q = String(args.query ?? "").trim().toLowerCase();
        const limit = Math.min(100, Math.max(1, Number(args.limit ?? 30)));
        await ensureProject(ctx, projectId);
        const mRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:messages}}
           WHERE org_id = :org_id AND project_id = :pid
           ORDER BY COALESCE(sent_at, created_at) DESC LIMIT 500`,
          { org_id: ctx.orgId, pid: projectId },
        );
        const matched = mRows
          .map((r) => messageRowToDoc(r))
          .filter((m) => {
            const hay = [
              String(m.subject),
              String(m.body_text),
              String(m.from_addr),
              ...(m.to_addrs as string[]),
            ]
              .join(" ")
              .toLowerCase();
            return hay.includes(q);
          })
          .slice(0, limit);
        return { items: matched };
      },

      "correspondence.import_eml": async (ctx, args) => {
        const projectId = String(args.project_id);
        await ensureProject(ctx, projectId);
        const parsed = parseEml(String(args.raw_eml ?? ""));
        const now = utcNowIso();
        const direction =
          typeof args.direction === "string" && (DIRECTIONS as readonly string[]).includes(args.direction)
            ? args.direction
            : "inbound";
        const defaultFolder = direction === "outbound" ? "sent" : "inbox";
        const folder = typeof args.folder === "string" ? args.folder : defaultFolder;
        const sentAt = parsed.dateIso ?? now;
        const receivedAt = normalizeIsoDate(args.received_at, direction === "inbound" ? sentAt : null);

        // Match existing thread via In-Reply-To or References
        let threadRow: Record<string, unknown> | null = null;
        const refIds = cleanStrings([
          ...(parsed.inReplyTo ? [parsed.inReplyTo] : []),
          ...parsed.references,
        ]);
        for (const refMsgId of refIds) {
          const hit = await ctx.host.storage.queryRows(
            `SELECT thread_id FROM {{table:messages}}
             WHERE org_id = :org_id AND project_id = :pid AND internet_message_id = :imid LIMIT 1`,
            { org_id: ctx.orgId, pid: projectId, imid: refMsgId },
          );
          if (hit[0]) {
            const tr = await ctx.host.storage.queryRows(
              `SELECT * FROM {{table:threads}} WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
              { tid: String(hit[0].thread_id), org_id: ctx.orgId, pid: projectId },
            );
            if (tr[0]) {
              threadRow = tr[0];
              break;
            }
          }
        }

        const storedAttachments: Array<Record<string, unknown>> = [];
        const attachmentIds: string[] = [];
        if (!ctx.dryRun) {
          for (const att of parsed.attachments) {
            const meta = await ctx.host.artifacts.putBytes(att.bytes, {
              filename: att.filename,
              mediaType: att.mediaType,
              orgId: ctx.orgId,
              projectId,
              uploadedBy: ctx.actorId,
            });
            attachmentIds.push(String(meta.artifact_id));
            storedAttachments.push({
              artifact_id: String(meta.artifact_id),
              filename: String(meta.filename),
              media_type: String(meta.media_type),
              size_bytes: Number(meta.size_bytes ?? att.bytes.byteLength),
            });
          }
        }

        const matchedExisting = Boolean(threadRow);
        const threadId = threadRow ? String(threadRow.thread_id) : newUlidId("thd");
        const messageId = newUlidId("msg");
        const linkedRefs = cleanStrings(args.linked_refs);
        const participants = cleanStrings([parsed.from, ...parsed.to, ...parsed.cc]);
        const counterparty = direction === "outbound" ? parsed.to[0] ?? parsed.from : parsed.from;
        const blindPanelId =
          typeof args.blind_panel_id === "string" && args.blind_panel_id.trim()
            ? args.blind_panel_id.trim()
            : threadRow?.blind_panel_id
              ? String(threadRow.blind_panel_id)
              : null;

        if (!ctx.dryRun) {
          if (threadRow) {
            const prevParticipants = parseJson<string[]>(threadRow.participants_json, []);
            const prevRefs = parseJson<string[]>(threadRow.linked_refs_json, []);
            const nextLast = maxIso(String(threadRow.last_message_at ?? ""), sentAt);
            const nextUnread =
              Number(threadRow.unread_count ?? 0) + (direction === "inbound" ? 1 : 0);
            await ctx.host.storage.executeSql(
              `UPDATE {{table:threads}}
               SET participants_json = :parts, linked_refs_json = :refs, blind_panel_id = :bp,
                   unread_count = :unread, last_message_at = :last_at, updated_at = :now
               WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
              {
                parts: JSON.stringify(cleanStrings([...prevParticipants, ...participants])),
                refs: JSON.stringify(cleanStrings([...prevRefs, ...linkedRefs])),
                bp: blindPanelId,
                unread: nextUnread,
                last_at: nextLast,
                now,
                tid: threadId,
                org_id: ctx.orgId,
                pid: projectId,
              },
            );
          } else {
            await ctx.host.storage.executeSql(
              `INSERT INTO {{table:threads}}
                (thread_id, org_id, project_id, subject, folder, participants_json, counterparty,
                 status, unread_count, linked_refs_json, blind_panel_id, last_message_at, created_at, updated_at)
               VALUES
                (:tid, :org_id, :pid, :subject, :folder, :parts, :cp,
                 'open', :unread, :refs, :bp, :last_at, :now, :now)`,
              {
                tid: threadId,
                org_id: ctx.orgId,
                pid: projectId,
                subject: parsed.subject.slice(0, 300),
                folder,
                parts: JSON.stringify(participants),
                cp: counterparty.slice(0, 240),
                unread: direction === "inbound" ? 1 : 0,
                refs: JSON.stringify(linkedRefs),
                bp: blindPanelId,
                last_at: sentAt,
                now,
              },
            );
          }

          await ctx.host.storage.executeSql(
            `INSERT INTO {{table:messages}}
              (message_id, thread_id, org_id, project_id, direction, status, from_addr, to_addrs_json,
               cc_addrs_json, subject, body_text, sent_at, received_at, internet_message_id, in_reply_to,
               attachment_artifact_ids_json, linked_refs_json, redact_terms_json, drafted_by, approved_by,
               created_at, updated_at)
             VALUES
              (:mid, :tid, :org_id, :pid, :dir, :status, :from_addr, :to_json,
               :cc_json, :subject, :body, :sent_at, :recv_at, :imid, :irt,
               :att_json, :refs, '[]', :actor, NULL, :now, :now)`,
            {
              mid: messageId,
              tid: threadId,
              org_id: ctx.orgId,
              pid: projectId,
              dir: direction,
              status: direction === "outbound" ? "sent" : "received",
              from_addr: parsed.from.slice(0, 240),
              to_json: JSON.stringify(parsed.to),
              cc_json: JSON.stringify(parsed.cc),
              subject: parsed.subject.slice(0, 300),
              body: parsed.bodyText,
              sent_at: sentAt,
              recv_at: receivedAt,
              imid: parsed.messageId,
              irt: parsed.inReplyTo,
              att_json: JSON.stringify(attachmentIds),
              refs: JSON.stringify(linkedRefs),
              actor: ctx.actorId,
              now,
            },
          );
        }

        return {
          thread_id: threadId,
          message_id: messageId,
          subject: parsed.subject,
          from_addr: parsed.from,
          sent_at: sentAt,
          attachment_artifact_ids: attachmentIds,
          attachments: ctx.dryRun
            ? parsed.attachments.map((a) => ({
                filename: a.filename,
                media_type: a.mediaType,
                size_bytes: a.bytes.byteLength,
              }))
            : storedAttachments,
          matched_existing_thread: matchedExisting,
        };
      },

      "correspondence.record_inbound": async (ctx, args) => {
        const projectId = String(args.project_id);
        await ensureProject(ctx, projectId);
        const now = utcNowIso();
        const direction = typeof args.direction === "string" ? args.direction : "inbound";
        const fromAddr = String(args.from_addr).trim();
        const toAddrs = cleanStrings(args.to_addrs);
        const ccAddrs = cleanStrings(args.cc_addrs);
        const subject = String(args.subject).trim();
        const bodyText = typeof args.body_text === "string" ? args.body_text : "";
        const sentAt = normalizeIsoDate(args.sent_at, now)!;
        const receivedAt = normalizeIsoDate(args.received_at, sentAt);
        const linkedRefs = cleanStrings(args.linked_refs);
        const { ids: attachmentIds } = await verifyAndResolveAttachments(
          ctx,
          projectId,
          args.attachment_artifact_ids,
        );
        const requestedThreadId =
          typeof args.thread_id === "string" && args.thread_id.trim() ? args.thread_id.trim() : null;

        let threadRow: Record<string, unknown> | null = null;
        if (requestedThreadId) {
          const hit = await ctx.host.storage.queryRows(
            `SELECT * FROM {{table:threads}} WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
            { tid: requestedThreadId, org_id: ctx.orgId, pid: projectId },
          );
          if (!hit[0]) {
            throw new OperationError("not_found", `Thread '${requestedThreadId}' not found.`, {
              statusCode: 404,
            });
          }
          threadRow = hit[0];
        }

        const threadId = threadRow ? String(threadRow.thread_id) : newUlidId("thd");
        const messageId = newUlidId("msg");
        const participants = cleanStrings([fromAddr, ...toAddrs, ...ccAddrs]);
        const blindPanelId =
          typeof args.blind_panel_id === "string" && args.blind_panel_id.trim()
            ? args.blind_panel_id.trim()
            : threadRow?.blind_panel_id
              ? String(threadRow.blind_panel_id)
              : null;

        if (!ctx.dryRun) {
          if (threadRow) {
            const prevParts = parseJson<string[]>(threadRow.participants_json, []);
            const prevRefs = parseJson<string[]>(threadRow.linked_refs_json, []);
            await ctx.host.storage.executeSql(
              `UPDATE {{table:threads}}
               SET participants_json = :parts, linked_refs_json = :refs, blind_panel_id = :bp,
                   unread_count = :unread, last_message_at = :last_at, status = 'open', folder = 'inbox', updated_at = :now
               WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
              {
                parts: JSON.stringify(cleanStrings([...prevParts, ...participants])),
                refs: JSON.stringify(cleanStrings([...prevRefs, ...linkedRefs])),
                bp: blindPanelId,
                unread: Number(threadRow.unread_count ?? 0) + 1,
                last_at: maxIso(String(threadRow.last_message_at ?? ""), sentAt),
                now,
                tid: threadId,
                org_id: ctx.orgId,
                pid: projectId,
              },
            );
          } else {
            await ctx.host.storage.executeSql(
              `INSERT INTO {{table:threads}}
                (thread_id, org_id, project_id, subject, folder, participants_json, counterparty,
                 status, unread_count, linked_refs_json, blind_panel_id, last_message_at, created_at, updated_at)
               VALUES
                (:tid, :org_id, :pid, :subject, 'inbox', :parts, :cp,
                 'open', 1, :refs, :bp, :last_at, :now, :now)`,
              {
                tid: threadId,
                org_id: ctx.orgId,
                pid: projectId,
                subject: subject.slice(0, 300),
                parts: JSON.stringify(participants),
                cp: fromAddr.slice(0, 240),
                refs: JSON.stringify(linkedRefs),
                bp: blindPanelId,
                last_at: sentAt,
                now,
              },
            );
          }

          await ctx.host.storage.executeSql(
            `INSERT INTO {{table:messages}}
              (message_id, thread_id, org_id, project_id, direction, status, from_addr, to_addrs_json,
               cc_addrs_json, subject, body_text, sent_at, received_at, internet_message_id, in_reply_to,
               attachment_artifact_ids_json, linked_refs_json, redact_terms_json, drafted_by, approved_by,
               created_at, updated_at)
             VALUES
              (:mid, :tid, :org_id, :pid, :dir, 'received', :from_addr, :to_json,
               :cc_json, :subject, :body, :sent_at, :recv_at, :imid, :irt,
               :att_json, :refs, '[]', :actor, NULL, :now, :now)`,
            {
              mid: messageId,
              tid: threadId,
              org_id: ctx.orgId,
              pid: projectId,
              dir: direction,
              from_addr: fromAddr.slice(0, 240),
              to_json: JSON.stringify(toAddrs),
              cc_json: JSON.stringify(ccAddrs),
              subject: subject.slice(0, 300),
              body: bodyText,
              sent_at: sentAt,
              recv_at: receivedAt,
              imid: typeof args.internet_message_id === "string" ? args.internet_message_id : null,
              irt: typeof args.in_reply_to === "string" ? args.in_reply_to : null,
              att_json: JSON.stringify(attachmentIds),
              refs: JSON.stringify(linkedRefs),
              actor: ctx.actorId,
              now,
            },
          );
        }

        return { thread_id: threadId, message_id: messageId, status: "received", sent_at: sentAt };
      },

      "correspondence.export_eml": async (ctx, args) => {
        const projectId = String(args.project_id);
        const messageId = String(args.message_id);
        const includeAttachments = args.include_attachments !== false;
        await ensureProject(ctx, projectId);
        const mRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:messages}} WHERE message_id = :mid AND org_id = :org_id AND project_id = :pid`,
          { mid: messageId, org_id: ctx.orgId, pid: projectId },
        );
        if (!mRows[0]) {
          throw new OperationError("not_found", `Message '${messageId}' not found.`, { statusCode: 404 });
        }
        const doc = messageRowToDoc(mRows[0]);
        const attachments: ParsedEmlAttachment[] = [];
        if (includeAttachments) {
          for (const aid of doc.attachment_artifact_ids as string[]) {
            const meta = await ctx.host.artifacts.getMeta(aid);
            if (!meta || meta.org_id !== ctx.orgId) continue;
            const bytes = await ctx.host.artifacts.readBytes(aid);
            attachments.push({
              filename: String(meta.filename),
              mediaType: String(meta.media_type),
              bytes,
            });
          }
        }
        const rawEml = serializeEml({
          from: String(doc.from_addr),
          to: doc.to_addrs as string[],
          cc: doc.cc_addrs as string[],
          subject: String(doc.subject),
          dateIso: doc.sent_at as string | null,
          messageId: (doc.internet_message_id as string | null) ?? `<${messageId}@airalogy.local>`,
          inReplyTo: doc.in_reply_to as string | null,
          bodyText: String(doc.body_text),
          attachments,
        });
        const slug = String(doc.subject)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 48);
        return {
          filename: `${slug || messageId}.eml`,
          media_type: "message/rfc822",
          raw_eml: rawEml,
        };
      },

      "correspondence.draft_reply": async (ctx, args) => {
        const projectId = String(args.project_id);
        await ensureProject(ctx, projectId);
        const now = utcNowIso();
        const requestedThreadId =
          typeof args.thread_id === "string" && args.thread_id.trim() ? args.thread_id.trim() : null;
        let threadRow: Record<string, unknown> | null = null;
        if (requestedThreadId) {
          const hit = await ctx.host.storage.queryRows(
            `SELECT * FROM {{table:threads}} WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
            { tid: requestedThreadId, org_id: ctx.orgId, pid: projectId },
          );
          if (!hit[0]) {
            throw new OperationError("not_found", `Thread '${requestedThreadId}' not found.`, {
              statusCode: 404,
            });
          }
          threadRow = hit[0];
        }

        const fromAddr =
          typeof args.from_addr === "string" && args.from_addr.trim()
            ? args.from_addr.trim()
            : ctx.actorId;
        const toAddrs = cleanStrings(args.to_addrs);
        const effectiveTo =
          toAddrs.length > 0
            ? toAddrs
            : threadRow && String(threadRow.counterparty ?? "").trim()
              ? [String(threadRow.counterparty).trim()]
              : [];
        if (effectiveTo.length === 0) {
          throw new OperationError("invalid_input", "At least one recipient (to_addrs) is required.", {
            statusCode: 422,
          });
        }
        const ccAddrs = cleanStrings(args.cc_addrs);
        const rawSubject = typeof args.subject === "string" ? args.subject.trim() : "";
        const subject = rawSubject
          ? rawSubject
          : threadRow
            ? /^re:/i.test(String(threadRow.subject))
              ? String(threadRow.subject)
              : `Re: ${String(threadRow.subject)}`
            : "(No subject)";
        const bodyText = String(args.body_text ?? "");
        const sentAt = normalizeIsoDate(args.sent_at, null);
        const { ids: attachmentIds } = await verifyAndResolveAttachments(
          ctx,
          projectId,
          args.attachment_artifact_ids,
        );
        const linkedRefs = cleanStrings(args.linked_refs);
        const redactTerms = cleanStrings(args.redact_terms);
        const blindPanelId =
          typeof args.blind_panel_id === "string" && args.blind_panel_id.trim()
            ? args.blind_panel_id.trim()
            : threadRow?.blind_panel_id
              ? String(threadRow.blind_panel_id)
              : null;

        const threadId = threadRow ? String(threadRow.thread_id) : newUlidId("thd");
        const messageId = newUlidId("msg");
        const participants = cleanStrings([fromAddr, ...effectiveTo, ...ccAddrs]);

        if (!ctx.dryRun) {
          if (threadRow) {
            const prevParts = parseJson<string[]>(threadRow.participants_json, []);
            const prevRefs = parseJson<string[]>(threadRow.linked_refs_json, []);
            await ctx.host.storage.executeSql(
              `UPDATE {{table:threads}}
               SET participants_json = :parts, linked_refs_json = :refs, blind_panel_id = :bp, updated_at = :now
               WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
              {
                parts: JSON.stringify(cleanStrings([...prevParts, ...participants])),
                refs: JSON.stringify(cleanStrings([...prevRefs, ...linkedRefs])),
                bp: blindPanelId,
                now,
                tid: threadId,
                org_id: ctx.orgId,
                pid: projectId,
              },
            );
          } else {
            await ctx.host.storage.executeSql(
              `INSERT INTO {{table:threads}}
                (thread_id, org_id, project_id, subject, folder, participants_json, counterparty,
                 status, unread_count, linked_refs_json, blind_panel_id, last_message_at, created_at, updated_at)
               VALUES
                (:tid, :org_id, :pid, :subject, 'draft', :parts, :cp,
                 'open', 0, :refs, :bp, :last_at, :now, :now)`,
              {
                tid: threadId,
                org_id: ctx.orgId,
                pid: projectId,
                subject: subject.slice(0, 300),
                parts: JSON.stringify(participants),
                cp: effectiveTo[0]!.slice(0, 240),
                refs: JSON.stringify(linkedRefs),
                bp: blindPanelId,
                last_at: sentAt ?? now,
                now,
              },
            );
          }

          await ctx.host.storage.executeSql(
            `INSERT INTO {{table:messages}}
              (message_id, thread_id, org_id, project_id, direction, status, from_addr, to_addrs_json,
               cc_addrs_json, subject, body_text, sent_at, received_at, internet_message_id, in_reply_to,
               attachment_artifact_ids_json, linked_refs_json, redact_terms_json, drafted_by, approved_by,
               created_at, updated_at)
             VALUES
              (:mid, :tid, :org_id, :pid, 'outbound', 'draft', :from_addr, :to_json,
               :cc_json, :subject, :body, :sent_at, NULL, :imid, NULL,
               :att_json, :refs, :redact, :actor, NULL, :now, :now)`,
            {
              mid: messageId,
              tid: threadId,
              org_id: ctx.orgId,
              pid: projectId,
              from_addr: fromAddr.slice(0, 240),
              to_json: JSON.stringify(effectiveTo),
              cc_json: JSON.stringify(ccAddrs),
              subject: subject.slice(0, 300),
              body: bodyText,
              sent_at: sentAt,
              imid: `<${messageId}@airalogy.local>`,
              att_json: JSON.stringify(attachmentIds),
              refs: JSON.stringify(linkedRefs),
              redact: JSON.stringify(redactTerms),
              actor: ctx.actorId,
              now,
            },
          );
        }

        return {
          thread_id: threadId,
          message_id: messageId,
          status: "draft",
          subject,
          to_addrs: effectiveTo,
          blind_panel_id: blindPanelId,
        };
      },

      "correspondence.update_draft": async (ctx, args) => {
        const projectId = String(args.project_id);
        const messageId = String(args.message_id);
        await ensureProject(ctx, projectId);
        const mRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:messages}} WHERE message_id = :mid AND org_id = :org_id AND project_id = :pid`,
          { mid: messageId, org_id: ctx.orgId, pid: projectId },
        );
        if (!mRows[0]) {
          throw new OperationError("not_found", `Message '${messageId}' not found.`, { statusCode: 404 });
        }
        const prev = messageRowToDoc(mRows[0]);
        if (prev.status !== "draft") {
          throw new OperationError("invalid_state", "Only draft messages can be edited.", {
            statusCode: 409,
          });
        }
        const toAddrs = args.to_addrs !== undefined ? cleanStrings(args.to_addrs) : (prev.to_addrs as string[]);
        const ccAddrs = args.cc_addrs !== undefined ? cleanStrings(args.cc_addrs) : (prev.cc_addrs as string[]);
        const subject = typeof args.subject === "string" && args.subject.trim() ? args.subject.trim() : String(prev.subject);
        const bodyText = typeof args.body_text === "string" ? args.body_text : String(prev.body_text);
        const sentAt =
          args.sent_at !== undefined ? normalizeIsoDate(args.sent_at, null) : (prev.sent_at as string | null);
        const { ids: attachmentIds } =
          args.attachment_artifact_ids !== undefined
            ? await verifyAndResolveAttachments(ctx, projectId, args.attachment_artifact_ids)
            : { ids: prev.attachment_artifact_ids as string[] };
        const linkedRefs =
          args.linked_refs !== undefined ? cleanStrings(args.linked_refs) : (prev.linked_refs as string[]);
        const redactTerms =
          args.redact_terms !== undefined ? cleanStrings(args.redact_terms) : (prev.redact_terms as string[]);
        const now = utcNowIso();

        if (!ctx.dryRun) {
          await ctx.host.storage.executeSql(
            `UPDATE {{table:messages}}
             SET to_addrs_json = :to_json, cc_addrs_json = :cc_json, subject = :subject, body_text = :body,
                 sent_at = :sent_at, attachment_artifact_ids_json = :att_json, linked_refs_json = :refs,
                 redact_terms_json = :redact, updated_at = :now
             WHERE message_id = :mid AND org_id = :org_id AND project_id = :pid`,
            {
              to_json: JSON.stringify(toAddrs),
              cc_json: JSON.stringify(ccAddrs),
              subject: subject.slice(0, 300),
              body: bodyText,
              sent_at: sentAt,
              att_json: JSON.stringify(attachmentIds),
              refs: JSON.stringify(linkedRefs),
              redact: JSON.stringify(redactTerms),
              now,
              mid: messageId,
              org_id: ctx.orgId,
              pid: projectId,
            },
          );
          if (args.blind_panel_id !== undefined) {
            const bp =
              typeof args.blind_panel_id === "string" && args.blind_panel_id.trim()
                ? args.blind_panel_id.trim()
                : null;
            await ctx.host.storage.executeSql(
              `UPDATE {{table:threads}} SET blind_panel_id = :bp, updated_at = :now
               WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
              { bp, now, tid: String(prev.thread_id), org_id: ctx.orgId, pid: projectId },
            );
          }
        }
        const updated = {
          ...prev,
          to_addrs: toAddrs,
          cc_addrs: ccAddrs,
          subject,
          body_text: bodyText,
          sent_at: sentAt,
          attachment_artifact_ids: attachmentIds,
          linked_refs: linkedRefs,
          redact_terms: redactTerms,
          updated_at: now,
        };
        return { message_id: messageId, status: "draft", message: updated };
      },

      "correspondence.link_refs": async (ctx, args) => {
        const projectId = String(args.project_id);
        const threadId = String(args.thread_id);
        await ensureProject(ctx, projectId);
        const tRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:threads}} WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
          { tid: threadId, org_id: ctx.orgId, pid: projectId },
        );
        if (!tRows[0]) {
          throw new OperationError("not_found", `Thread '${threadId}' not found.`, { statusCode: 404 });
        }
        const prev = threadRowToDoc(tRows[0]);
        const nextRefs =
          args.linked_refs !== undefined ? cleanStrings(args.linked_refs) : (prev.linked_refs as string[]);
        const nextBp =
          args.blind_panel_id !== undefined
            ? typeof args.blind_panel_id === "string" && args.blind_panel_id.trim()
              ? args.blind_panel_id.trim()
              : null
            : (prev.blind_panel_id as string | null);
        const nextStatus = typeof args.status === "string" ? args.status : String(prev.status);
        const nextUnread =
          args.unread_count !== undefined ? Math.max(0, Number(args.unread_count)) : Number(prev.unread_count);
        const now = utcNowIso();

        if (!ctx.dryRun) {
          await ctx.host.storage.executeSql(
            `UPDATE {{table:threads}}
             SET linked_refs_json = :refs, blind_panel_id = :bp, status = :status, unread_count = :unread, updated_at = :now
             WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
            {
              refs: JSON.stringify(nextRefs),
              bp: nextBp,
              status: nextStatus,
              unread: nextUnread,
              now,
              tid: threadId,
              org_id: ctx.orgId,
              pid: projectId,
            },
          );
        }
        return {
          thread: {
            ...prev,
            linked_refs: nextRefs,
            blind_panel_id: nextBp,
            status: nextStatus,
            unread_count: nextUnread,
            updated_at: now,
          },
        };
      },

      "correspondence.archive_thread": async (ctx, args) => {
        const projectId = String(args.project_id);
        const threadId = String(args.thread_id);
        await ensureProject(ctx, projectId);
        const tRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:threads}} WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
          { tid: threadId, org_id: ctx.orgId, pid: projectId },
        );
        if (!tRows[0]) {
          throw new OperationError("not_found", `Thread '${threadId}' not found.`, { statusCode: 404 });
        }
        const archived = args.archived !== false;
        const nextFolder = archived ? "archived" : "inbox";
        const nextStatus = archived ? "archived" : "open";
        const now = utcNowIso();
        if (!ctx.dryRun) {
          await ctx.host.storage.executeSql(
            `UPDATE {{table:threads}} SET folder = :folder, status = :status, updated_at = :now
             WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
            { folder: nextFolder, status: nextStatus, now, tid: threadId, org_id: ctx.orgId, pid: projectId },
          );
        }
        return { thread_id: threadId, folder: nextFolder, status: nextStatus };
      },

      "correspondence.send_message": async (ctx, args) => {
        const sc = await loadSendContext(ctx, args);
        await enforceBlindLeakGate({
          ctx,
          projectId: sc.projectId,
          blindPanelId: sc.blindPanelId,
          explicitTerms: sc.redactTerms,
          subject: String(sc.msgDoc.subject),
          bodyText: String(sc.msgDoc.body_text),
          attachments: sc.attachments,
        });

        const now = utcNowIso();
        const sentAt = normalizeIsoDate(args.sent_at, (sc.msgDoc.sent_at as string | null) ?? now)!;
        const transportId =
          typeof args.transport_id === "string" && args.transport_id.trim()
            ? args.transport_id.trim()
            : "local_ledger";

        if (!ctx.dryRun) {
          if (transportId !== "local_ledger") {
            const transports = ctx.host.extensions.list(TRANSPORTS_POINT);
            const ext = transports.find((e) => String(e.data.transport_id) === transportId);
            if (!ext || typeof ext.data.send_operation !== "string") {
              throw new OperationError(
                "invalid_input",
                `Unknown mail transport '${transportId}'.`,
                { statusCode: 422 },
              );
            }
            await ctx.host.plugins.execute(String(ext.data.send_operation), {
              request_key: `${ctx.requestKey ?? sc.messageId}_transport`,
              project_id: sc.projectId,
              message_id: sc.messageId,
              from_addr: sc.msgDoc.from_addr,
              to_addrs: sc.msgDoc.to_addrs,
              cc_addrs: sc.msgDoc.cc_addrs,
              subject: sc.msgDoc.subject,
              body_text: sc.msgDoc.body_text,
              attachment_artifact_ids: sc.msgDoc.attachment_artifact_ids,
            });
          }

          await ctx.host.storage.executeSql(
            `UPDATE {{table:messages}}
             SET status = 'sent', sent_at = :sent_at, approved_by = :approver, updated_at = :now
             WHERE message_id = :mid AND org_id = :org_id AND project_id = :pid`,
            {
              sent_at: sentAt,
              approver: ctx.actorId,
              now,
              mid: sc.messageId,
              org_id: ctx.orgId,
              pid: sc.projectId,
            },
          );
          await ctx.host.storage.executeSql(
            `UPDATE {{table:threads}}
             SET folder = 'sent', status = 'awaiting_reply', last_message_at = :last_at, updated_at = :now
             WHERE thread_id = :tid AND org_id = :org_id AND project_id = :pid`,
            {
              last_at: maxIso(String(sc.threadDoc.last_message_at ?? ""), sentAt),
              now,
              tid: String(sc.threadDoc.thread_id),
              org_id: ctx.orgId,
              pid: sc.projectId,
            },
          );
        }

        return {
          message_id: sc.messageId,
          thread_id: String(sc.threadDoc.thread_id),
          status: "sent",
          sent_at: sentAt,
          transport_id: transportId,
          approved_by: ctx.actorId,
        };
      },

      "correspondence.list_transports": async (ctx) => {
        const contributed = ctx.host.extensions.list(TRANSPORTS_POINT).map((e) => ({
          plugin_id: e.plugin_id,
          transport_id: String(e.data.transport_id),
          title: String(e.data.title),
          description: String(e.data.description ?? ""),
          send_operation: String(e.data.send_operation),
          inbound_supported: Boolean(e.data.inbound_supported),
          builtin: false,
        }));
        return {
          transports: [
            {
              plugin_id: PLUGIN_ID,
              transport_id: "local_ledger",
              title: "Local Auditable Ledger (.eml)",
              description: "Self-contained project mail ledger with RFC 5322 .eml import and export.",
              send_operation: "correspondence.send_message",
              inbound_supported: true,
              builtin: true,
            },
            ...contributed,
          ],
        };
      },
    },
  });
}

export { createPlugin as createCorrespondencePlugin };
export default createPlugin;
