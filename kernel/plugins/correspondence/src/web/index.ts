import {
  controls,
  readingView,
  domEl,
  humanizePluginError,
  mountInShadowDom,
  PROJECT_PAGE_CSS,
  type DomPageDefinition,
  type PluginArtifactMeta,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";
import { messages } from "./messages.js";

type MailAttachment = {
  artifact_id: string;
  filename: string;
  media_type?: string;
  size_bytes?: number;
};

type MailThread = {
  thread_id: string;
  subject: string;
  folder: string;
  participants: string[];
  counterparty: string;
  status: string;
  unread_count: number;
  linked_refs: string[];
  blind_panel_id: string | null;
  last_message_at: string;
  message_count?: number;
};

type MailMessage = {
  message_id: string;
  thread_id: string;
  direction: string;
  status: string;
  from_addr: string;
  to_addrs: string[];
  cc_addrs: string[];
  subject: string;
  body_text: string;
  sent_at: string | null;
  received_at: string | null;
  attachment_artifact_ids: string[];
  attachments?: MailAttachment[];
  linked_refs: string[];
  redact_terms: string[];
  drafted_by: string;
  approved_by: string | null;
  created_at: string;
};

const MAIL_CSS = [
  PROJECT_PAGE_CSS,
  ".ml-split{display:grid;grid-template-columns:minmax(260px,0.72fr) minmax(0,1.28fr);gap:16px;align-items:start}",
  "@media(max-width:900px){.ml-split{grid-template-columns:1fr}}",
  ".ml-thread-btn{display:flex!important;flex-direction:column!important;align-items:flex-start!important;text-align:left!important;width:100%!important;height:auto!important;gap:3px!important;padding:11px 12px!important;border:0!important;border-bottom:1px solid var(--border-subtle,rgba(24,24,27,.08))!important;border-radius:0!important;background:transparent!important;white-space:normal!important}",
  ".ml-thread-btn:last-child{border-bottom:0!important}",
  ".ml-thread-btn.is-active{background:var(--paper-anodized,#f4f3ef)!important}",
  ".ml-thread-top{display:flex;align-items:baseline;justify-content:space-between;gap:8px;width:100%}",
  ".ml-thread-top>span:first-child{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".ml-thread-subj{font-size:13.5px;font-weight:620;color:var(--text-primary,#18181b);overflow-wrap:anywhere}",
  ".ml-dot{width:7px;height:7px;border-radius:999px;background:var(--braun-orange,#d9531e);flex:0 0 auto}",
  ".ml-msg{padding:14px 0;border-bottom:1px solid var(--border-subtle,rgba(24,24,27,.09));display:flex;flex-direction:column;gap:8px}",
  ".ml-msg:last-child{border-bottom:0;padding-bottom:0}",
  ".ml-msg-body{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13.5px;line-height:1.6;color:var(--text-primary,#18181b);font-family:var(--font-sans,'Inter',sans-serif)}",
  ".ml-msg .ml-lag,.ml-msg strong,.ml-split .pp-card-meta{white-space:normal;overflow-wrap:anywhere;min-width:0}",
  ".ml-lag{font-size:11.5px;color:var(--text-muted,#71717a);font-family:var(--font-mono,ui-monospace,monospace);white-space:nowrap;flex-shrink:0}",
].join("");

function parseCommaList(raw?: string): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatDateShort(iso?: string | null): string {
  if (!iso) return "";
  return iso.slice(0, 16).replace("T", " ");
}

function downloadTextFile(doc: Document, filename: string, content: string, mime = "message/rfc822") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = doc.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/mail",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root } = mountInShadowDom(container, MAIL_CSS, () => {});
    let ctx: PluginPageContext = initialCtx;
    const msg = (key: string) => ctx.language?.t(key, key, messages) ?? key;
    const title = (text: string) => ctx.language?.display("title", text) ?? text;
    let destroyed = false;
    let seq = 0;

    let folder: "inbox" | "sent" | "draft" | "archived" = "inbox";
    let query = "";
    let threads: MailThread[] = [];
    let counts = { inbox: 0, sent: 0, draft: 0, archived: 0, unread: 0, total: 0 };
    let selectedThreadId: string | null = null;
    let activeThread: MailThread | null = null;
    let activeMessages: MailMessage[] = [];
    let showCompose = false;
    let showImport = false;
    let showGuardForm = false;
    let editingDraftId: string | null = null;
    let composeAttachments: PluginArtifactMeta[] = [];
    let replyAttachments: PluginArtifactMeta[] = [];
    let rawEmlText = "";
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
    const { node, section, button, form, input, textarea, tiles, row } = ui;

    const canWrite = () => {
      const role = ctx.capabilities?.role;
      const grant = ctx.capabilities?.domain_grants?.["plugin:airalogy.correspondence"];
      return !ctx.asOf && !(role === "viewer" || grant === "read" || grant === "none");
    };

    async function loadThread(threadId: string) {
      if (!ctx.projectId || !threadId) {
        activeThread = null;
        activeMessages = [];
        return;
      }
      try {
        const res = await ctx.invokeCommand<{ thread: MailThread; messages: MailMessage[] }>(
          "correspondence.get_thread",
          { project_id: ctx.projectId, thread_id: threadId },
        );
        if (destroyed) return;
        activeThread = res.result?.thread ?? null;
        activeMessages = res.result?.messages ?? [];
      } catch (err) {
        if (!destroyed) report(err);
      }
    }

    async function load() {
      const current = ++seq;
      if (!ctx.projectId) {
        threads = [];
        activeThread = null;
        activeMessages = [];
        render();
        return;
      }
      errorBanner.textContent = "";
      try {
        const payload: Record<string, unknown> = {
          project_id: ctx.projectId,
          folder,
          limit: 200,
        };
        if (query.trim()) payload.query = query.trim();
        const res = await ctx.invokeCommand<{ items: MailThread[]; counts: typeof counts }>(
          "correspondence.list_threads",
          payload,
        );
        if (destroyed || current !== seq) return;
        threads = res.result?.items ?? [];
        if (res.result?.counts) counts = res.result.counts;
        if (selectedThreadId && !threads.some((t) => t.thread_id === selectedThreadId)) {
          selectedThreadId = threads[0]?.thread_id ?? null;
        } else if (!selectedThreadId && threads.length > 0) {
          selectedThreadId = threads[0]!.thread_id;
        }
        if (selectedThreadId) {
          await loadThread(selectedThreadId);
        } else {
          activeThread = null;
          activeMessages = [];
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

    function buildUploader(
      getList: () => PluginArtifactMeta[],
      setList: (next: PluginArtifactMeta[]) => void,
    ): HTMLElement {
      const wrap = node("div");
      wrap.className = "pp-span-full";
      const lbl = input("att_file", msg("Attach file (SHA-256 verified)"), "file", false);
      const fi = lbl.querySelector<HTMLInputElement>("input")!;
      const chips = node("div");
      chips.className = "pp-chip-row";
      chips.style.marginTop = "6px";
      const draw = () => {
        chips.replaceChildren(
          ...getList().map((m) => {
            const rm = button(`${m.filename} ×`, () => {
              setList(getList().filter((x) => x.artifact_id !== m.artifact_id));
              draw();
            });
            rm.className = "pp-chip-btn";
            return rm;
          }),
        );
      };
      draw();
      fi.addEventListener("change", async () => {
        const f = fi.files?.[0];
        fi.value = "";
        if (!f) return;
        try {
          const meta = await ctx.uploadArtifact(f, ctx.orgId, ctx.projectId);
          setList([...getList(), meta]);
          ctx.notify("success", `Attached ${meta.filename}.`);
          draw();
        } catch (err) {
          report(err);
        }
      });
      wrap.append(lbl, chips);
      return wrap;
    }

    function openRef(refId: string) {
      if (ctx.openEvidence) {
        ctx.openEvidence(refId);
      } else if (refId.startsWith("art_")) {
        window.open(ctx.getArtifactUrl(refId), "_blank", "noopener");
      }
    }

    function render() {
      const headerActions = node("div");
      headerActions.className = "pp-actions-inline";
      if (canWrite()) {
        const impBtn = button(showImport ? msg("Close Import") : msg("Import .eml"), () => {
          showImport = !showImport;
          showCompose = false;
          render();
        });
        const compBtn = button(
          showCompose ? msg("Close Compose") : msg("+ Compose Draft"),
          () => {
            showCompose = !showCompose;
            showImport = false;
            render();
          },
          !showCompose,
        );
        compBtn.dataset.testid = "mail-compose-btn";
        headerActions.append(impBtn, compBtn);
      }

      const header = node(
        "header",
        node(
          "div",
          node("h1", msg("Mail & Correspondence")),
          node("p", msg(ctx.asOf?.clock === "effective"
            ? "Threads are grouped by their last message at this time. Drafts and read status are unavailable."
            : "Auditable project letters and emails with RFC 5322 .eml import/export, approval-gated sends, and blind-panel leak guards.")),
        ),
        headerActions,
      );

      const nav = node("nav");
      const folderTabs: Array<[typeof folder, string]> = [
        ["inbox", `${msg("Inbox")} (${counts.inbox})`],
        ["draft", `${msg("Drafts")} (${counts.draft})`],
        ["sent", `${msg("Sent")} (${counts.sent})`],
        ["archived", `${msg("Archived")} (${counts.archived})`],
      ];
      for (const [id, lbl] of folderTabs) {
        if (ctx.asOf?.clock === "effective" && (id === "draft" || id === "archived")) continue;
        const tb = button(
          lbl,
          () => {
            folder = id;
            selectedThreadId = null;
            void load();
          },
          folder === id,
        );
        tb.dataset.testid = `mail-folder-${id}`;
        nav.append(tb);
      }

      const body = node("div");
      body.className = "page-body";
      body.dataset.testid = "domain-correspondence-view";

      if (!ctx.asOf) body.append(
        tiles({
          [msg("Inbox")]: counts.inbox,
          [msg("Unread")]: counts.unread,
          [msg("Drafts")]: counts.draft,
          [msg("Sent")]: counts.sent,
        }),
      );

      if (showImport && canWrite()) {
        const emlFileInput = doc.createElement("input");
        emlFileInput.type = "file";
        emlFileInput.accept = ".eml,message/rfc822,text/plain";
        emlFileInput.addEventListener("change", async () => {
          const f = emlFileInput.files?.[0];
          emlFileInput.value = "";
          if (!f) return;
          rawEmlText = await f.text();
          render();
        });
        const importForm = form(
          "Import .eml Message",
          async (v) => {
            const raw = v.raw_eml || rawEmlText;
            if (!raw.trim()) return;
            const res = await ctx.invokeCommand<{ thread_id: string; attachment_artifact_ids: string[] }>(
              "correspondence.import_eml",
              {
                request_key: crypto.randomUUID(),
                project_id: ctx.projectId,
                raw_eml: raw,
                ...(v.blind_panel_id ? { blind_panel_id: v.blind_panel_id } : {}),
              },
            );
            const attCount = res.result?.attachment_artifact_ids?.length ?? 0;
            ctx.notify(
              "success",
              `Imported .eml${attCount > 0 ? ` (${attCount} attachment${attCount === 1 ? "" : "s"} saved to Files)` : ""}.`,
            );
            rawEmlText = "";
            showImport = false;
            folder = "inbox";
            selectedThreadId = res.result?.thread_id ?? null;
            ctx.emitChanged();
            await load();
          },
          input("blind_panel_id", "Bind blind panel ID (optional)", "text", false, "", "blp_…"),
          textarea("raw_eml", "Raw RFC 5322 .eml content *", true, rawEmlText, "From: …\nTo: …\nSubject: …\nDate: …\n\nBody…", 8),
        );
        body.append(section(node("h3", "Import RFC 5322 .eml"), emlFileInput, importForm));
      }

      if (showCompose && canWrite()) {
        const up = buildUploader(
          () => composeAttachments,
          (next) => {
            composeAttachments = next;
          },
        );
        const composeForm = form(
          "Save Outbound Draft",
          async (v) => {
            const res = await ctx.invokeCommand<{ thread_id: string }>("correspondence.draft_reply", {
              request_key: crypto.randomUUID(),
              project_id: ctx.projectId,
              to_addrs: parseCommaList(v.to_addrs),
              cc_addrs: parseCommaList(v.cc_addrs),
              subject: v.subject ?? "",
              body_text: v.body_text ?? "",
              ...(v.sent_at ? { sent_at: v.sent_at } : {}),
              ...(v.blind_panel_id ? { blind_panel_id: v.blind_panel_id } : {}),
              redact_terms: parseCommaList(v.redact_terms),
              attachment_artifact_ids: composeAttachments.map((a) => a.artifact_id),
            });
            ctx.notify("success", "Saved outbound draft.");
            composeAttachments = [];
            showCompose = false;
            folder = "draft";
            selectedThreadId = res.result?.thread_id ?? null;
            ctx.emitChanged();
            await load();
          },
          input("to_addrs", msg("To (comma-separated) *"), "text", true, "", "collaborator@institute.org"),
          input("cc_addrs", msg("Cc (optional)"), "text", false, ""),
          input("subject", msg("Subject *"), "text", true, "", "Sample handoff instructions"),
          input("sent_at", msg("Date (optional)"), "date", false),
          input("blind_panel_id", "Blind panel guard ID (optional)", "text", false, "", "blp_…"),
          input("redact_terms", "Extra redact terms (comma-separated)", "text", false, "", "e.g. lot-A, control-03"),
          textarea("body_text", msg("Message body *"), true, "", msg("Write draft message…"), 6),
          up,
        );
        body.append(section(node("h3", msg("New Outbound Draft")), composeForm));
      }

      const searchLbl = input("q", msg("Search"), "search", false, query, msg("Filter by subject or counterparty…"));
      const searchEl = searchLbl.querySelector<HTMLInputElement>("input")!;
      searchEl.addEventListener("input", () => {
        query = searchEl.value;
        scheduleLoad();
      });
      body.append(section(row(searchLbl)));

      const listSec = section(node("h3", `${msg(folder.charAt(0).toUpperCase() + folder.slice(1))} (${threads.length})`));
      if (threads.length === 0) {
        listSec.append(domEl(doc, "p", { className: "empty-note", text: msg("No threads in this folder.") }));
      } else {
        const listWrap = node("div");
        for (const t of threads) {
          const btn = button("", async () => {
            selectedThreadId = t.thread_id;
            editingDraftId = null;
            showGuardForm = false;
            await loadThread(t.thread_id);
            render();
          });
          btn.className = `ml-thread-btn${t.thread_id === selectedThreadId ? " is-active" : ""}`;
          btn.dataset.testid = `mail-thread-${t.thread_id}`;
          const top = node(
            "div",
            domEl(doc, "span", {
              className: "ml-lag",
              text: t.counterparty || "(unknown)",
            }),
            domEl(doc, "span", {
              className: "ml-lag",
              text: t.last_message_at.slice(0, 10),
            }),
          );
          top.className = "ml-thread-top";
          const subjRow = node(
            "div",
            ...(t.unread_count > 0 ? [domEl(doc, "span", { className: "ml-dot" })] : []),
            domEl(doc, "span", { className: "ml-thread-subj", text: title(t.subject) }),
          );
          subjRow.className = "pp-actions-inline";
          const foot = domEl(doc, "span", {
            className: "ml-lag",
            text: `${t.message_count ?? 1} ${msg("msg")}${ctx.asOf?.clock === "effective" ? "" : " · " + msg(t.status)}${t.blind_panel_id ? " · blind-guarded" : ""}`,
          });
          btn.replaceChildren(top, subjRow, foot);
          listWrap.append(btn);
        }
        listSec.append(listWrap);
      }

      const detailSec = section();
      if (!activeThread) {
        detailSec.append(domEl(doc, "p", { className: "empty-note", text: msg(ctx.asOf ? "Select a thread to read the messages." : "Select a thread to read messages and draft replies.") }));
      } else {
        const t = activeThread;
        const tActions = node("div");
        tActions.className = "pp-actions-inline";
        if (ctx.askCopilot) {
          const askBtn = button(msg("Ask Agent"), () => {
            ctx.askCopilot?.({
              prompt: `Review correspondence thread "${t.subject}" (${t.thread_id}), cross-check any factual claims against project records, and suggest a reply draft if appropriate.`,
              refs: [t.thread_id],
              autoSend: false,
            });
          });
          askBtn.className = "pp-btn-sm";
          tActions.append(askBtn);
        }
        if (canWrite()) {
          if (t.unread_count > 0) {
            const readBtn = button(msg("Mark Read"), async () => {
              await ctx.invokeCommand("correspondence.link_refs", {
                request_key: crypto.randomUUID(),
                project_id: ctx.projectId,
                thread_id: t.thread_id,
                unread_count: 0,
              });
              await load();
            });
            readBtn.className = "pp-btn-sm";
            tActions.append(readBtn);
          }
          const guardBtn = button(showGuardForm ? msg("Close Guard") : msg("Links / Blind Guard"), () => {
            showGuardForm = !showGuardForm;
            render();
          });
          guardBtn.className = "pp-btn-sm";
          const isArch = t.folder === "archived";
          const archBtn = button(isArch ? msg("Restore") : msg("Archive"), async () => {
            await ctx.invokeCommand("correspondence.archive_thread", {
              request_key: crypto.randomUUID(),
              project_id: ctx.projectId,
              thread_id: t.thread_id,
              archived: !isArch,
            });
            ctx.notify("success", isArch ? "Thread restored." : "Thread archived.");
            await load();
          });
          archBtn.className = "pp-btn-sm";
          tActions.append(guardBtn, archBtn);
        }

        const tHead = node(
          "div",
          node(
            "div",
            node("h3", title(t.subject)),
            domEl(doc, "div", {
              className: "pp-card-meta",
              text: `${t.thread_id} · ${t.participants.join(", ")}`,
            }),
          ),
          tActions,
        );
        tHead.className = "pp-card-head";
        detailSec.append(tHead);

        const chips = node("div");
        chips.className = "pp-chip-row";
        if (ctx.asOf?.clock !== "effective") chips.append(domEl(doc, "span", { className: "pp-chip", text: msg(t.status) }));
        if (t.blind_panel_id) {
          const bpMark = node("mark", `Blind guard: ${t.blind_panel_id}`);
          bpMark.className = "warn";
          chips.append(bpMark);
        }
        for (const r of t.linked_refs) {
          const rb = button(`↗ ${r}`, () => openRef(r));
          rb.className = "pp-chip-btn";
          rb.style.fontFamily = "var(--font-mono, ui-monospace, monospace)";
          chips.append(rb);
        }
        detailSec.append(chips);

        if (showGuardForm && canWrite()) {
          detailSec.append(
            form(
              "Save Thread Links",
              async (v) => {
                await ctx.invokeCommand("correspondence.link_refs", {
                  request_key: crypto.randomUUID(),
                  project_id: ctx.projectId,
                  thread_id: t.thread_id,
                  linked_refs: parseCommaList(v.linked_refs),
                  blind_panel_id: v.blind_panel_id || null,
                });
                ctx.notify("success", "Updated thread links and blind guard.");
                showGuardForm = false;
                await load();
              },
              input("blind_panel_id", "Blind panel ID (optional)", "text", false, t.blind_panel_id ?? "", "blp_…"),
              input("linked_refs", "Linked refs (comma-separated)", "text", false, t.linked_refs.join(", "), "rec_…, art_…, knw_…"),
            ),
          );
        }

        for (const m of activeMessages) {
          const mDiv = node("article");
          mDiv.className = "ml-msg";
          const mActions = node("div");
          mActions.className = "pp-actions-inline";
          mActions.append(node("mark", msg(m.status)));
          const expBtn = button(msg("Export .eml"), async () => {
            const res = await ctx.invokeCommand<{ filename: string; raw_eml: string }>(
              "correspondence.export_eml",
              { project_id: ctx.projectId, message_id: m.message_id, include_attachments: true },
            );
            if (res.result?.raw_eml) {
              downloadTextFile(doc, res.result.filename || `${m.message_id}.eml`, res.result.raw_eml);
            }
          });
          expBtn.className = "pp-btn-sm";
          if(!ctx.asOf)mActions.append(expBtn);

          if (m.status === "draft" && canWrite()) {
            const editBtn = button(editingDraftId === m.message_id ? "Cancel" : msg("Edit Draft"), () => {
              editingDraftId = editingDraftId === m.message_id ? null : m.message_id;
              render();
            });
            editBtn.className = "pp-btn-sm";
            const sendBtn = button(
              msg("Send Message"),
              async () => {
                errorBanner.textContent = "";
                const res = await ctx.invokeCommand("correspondence.send_message", {
                  request_key: crypto.randomUUID(),
                  project_id: ctx.projectId,
                  message_id: m.message_id,
                });
                ctx.notify(
                  res.status === "pending_approval" ? "info" : "success",
                  res.status === "pending_approval"
                    ? "Message queued in Approval Inbox for sign-off."
                    : "Message sent and recorded in ledger.",
                );
                ctx.emitChanged();
                await load();
              },
              true,
            );
            sendBtn.className = "primary pp-btn-sm";
            sendBtn.dataset.testid = `mail-send-${m.message_id}`;
            mActions.append(editBtn, sendBtn);
          }

          const dateLabel = formatDateShort(m.sent_at ?? m.created_at);
          const lagNote =
            m.received_at && m.sent_at && m.received_at.slice(0, 10) !== m.sent_at.slice(0, 10)
              ? ` · received ${formatDateShort(m.received_at)}`
              : "";

          const mHead = node(
            "div",
            node(
              "div",
              domEl(doc, "strong", { text: m.from_addr }),
              domEl(doc, "div", {
                className: "ml-lag",
                text: `${msg("To")}: ${m.to_addrs.join(", ")}${m.cc_addrs.length ? ` · ${msg("Cc")}: ${m.cc_addrs.join(", ")}` : ""} · ${dateLabel}${lagNote}`,
              }),
            ),
            mActions,
          );
          mHead.className = "pp-card-head";
          mDiv.append(mHead);

          if (editingDraftId === m.message_id && m.status === "draft" && canWrite()) {
            mDiv.append(
              form(
                "Save Draft Changes",
                async (v) => {
                  await ctx.invokeCommand("correspondence.update_draft", {
                    request_key: crypto.randomUUID(),
                    project_id: ctx.projectId,
                    message_id: m.message_id,
                    to_addrs: parseCommaList(v.to_addrs),
                    cc_addrs: parseCommaList(v.cc_addrs),
                    subject: v.subject ?? m.subject,
                    body_text: v.body_text ?? m.body_text,
                    redact_terms: parseCommaList(v.redact_terms),
                  });
                  ctx.notify("success", "Updated draft.");
                  editingDraftId = null;
                  await loadThread(t.thread_id);
                  render();
                },
                input("to_addrs", "To *", "text", true, m.to_addrs.join(", ")),
                input("cc_addrs", "Cc", "text", false, m.cc_addrs.join(", ")),
                input("subject", msg("Subject *"), "text", true, m.subject),
                input("redact_terms", "Redact terms", "text", false, m.redact_terms.join(", ")),
                textarea("body_text", "Body *", true, m.body_text, "", 5),
              ),
            );
          } else {
            const bodyText = domEl(doc, "pre", { className: "ml-msg-body", text: m.body_text });
            mDiv.append(m.status === "draft" || t.blind_panel_id || m.redact_terms?.length
              ? bodyText : readingView(doc, ctx.language, m.body_text, bodyText));
          }

          const atts = m.attachments ?? m.attachment_artifact_ids.map((id) => ({ artifact_id: id, filename: id }));
          if (atts.length > 0) {
            const attRow = node("div");
            attRow.className = "pp-chip-row";
            for (const a of atts) {
              const ab = button(`📎 ${a.filename}`, () => openRef(a.artifact_id));
              ab.className = "pp-chip-btn";
              attRow.append(ab);
            }
            mDiv.append(attRow);
          }
          detailSec.append(mDiv);
        }

        if (canWrite()) {
          const replyUp = buildUploader(
            () => replyAttachments,
            (next) => {
              replyAttachments = next;
            },
          );
          const replyForm = form(
            msg("Save Reply Draft"),
            async (v) => {
              await ctx.invokeCommand("correspondence.draft_reply", {
                request_key: crypto.randomUUID(),
                project_id: ctx.projectId,
                thread_id: t.thread_id,
                to_addrs: parseCommaList(v.to_addrs),
                body_text: v.body_text ?? "",
                attachment_artifact_ids: replyAttachments.map((a) => a.artifact_id),
              });
              ctx.notify("success", "Saved reply draft. Review and click Send Message when ready.");
              replyAttachments = [];
              await load();
            },
            input("to_addrs", msg("Reply to *"), "text", true, t.counterparty || t.participants[0] || ""),
            textarea("body_text", msg("Reply draft *"), true, "", msg("Draft your reply…"), 4),
            replyUp,
          );
          detailSec.append(section(node("h3", msg("Draft Reply")), replyForm));
        }
      }

      const split = node("div", listSec, detailSec);
      split.className = "ml-split";
      body.append(split);

      root.replaceChildren(header, nav, errorBanner, body);
    }

    render();
    void load();

    return {
      update(nextCtx) {
        const reload = nextCtx.projectId !== ctx.projectId || nextCtx.orgId !== ctx.orgId;
        ctx = nextCtx;
        if (reload) {
          selectedThreadId = null;
          activeThread = null;
          activeMessages = [];
          editingDraftId = null;
          showCompose = false;
          showImport = false;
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
