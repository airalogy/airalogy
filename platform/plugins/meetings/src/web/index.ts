import {
  controls,
  humanizePluginError,
  mountInShadowDom,
  PROJECT_PAGE_CSS,
  type DomPageDefinition,
  type PluginArtifactMeta,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";

type ActionItem = {
  text: string;
  owner?: string;
  due_date?: string;
  done?: boolean;
};

type MeetingItem = {
  meeting_id: string;
  title: string;
  held_at: string;
  location?: string;
  attendees?: string[];
  summary?: string;
  decisions?: string[];
  action_items?: ActionItem[];
  linked_refs?: string[];
  archived?: boolean;
  revision?: number;
  created_by: string;
  materials?: Array<{ artifact_id: string; filename: string }>;
};

function splitCsv(raw?: string): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function splitLines(raw?: string): string[] {
  return (raw ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseActionLines(raw?: string): ActionItem[] {
  return splitLines(raw).map((line) => {
    const done = /^\[x\]\s*/i.test(line);
    const cleaned = line.replace(/^\[[ x]\]\s*/i, "").trim();
    const parts = cleaned.split("|").map((s) => s.trim());
    return {
      text: parts[0] || cleaned,
      owner: parts[1] || "",
      due_date: parts[2] || "",
      done,
    };
  });
}

function formatActionLines(items?: ActionItem[]): string {
  return (items ?? [])
    .map((it) => {
      const prefix = it.done ? "[x] " : "";
      const suffix = [it.owner, it.due_date].filter(Boolean).join(" | ");
      return suffix ? `${prefix}${it.text} | ${suffix}` : `${prefix}${it.text}`;
    })
    .join("\n");
}

function extractDatePart(iso?: string): string {
  if (!iso) return new Date().toISOString().slice(0, 10);
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  return m ? m[1]! : new Date().toISOString().slice(0, 10);
}

function extractTimePart(iso?: string): string {
  if (!iso) return "10:00";
  const m = /T(\d{2}:\d{2})/.exec(iso);
  return m ? m[1]! : "10:00";
}

function combineDateAndTime(dateStr?: string, timeStr?: string): string {
  const d = (dateStr ?? "").trim() || new Date().toISOString().slice(0, 10);
  const t = (timeStr ?? "").trim() || "10:00";
  return `${d}T${t}:00Z`;
}

function refTargetView(ref: string): string | null {
  const clean = ref.trim();
  const last = clean.includes("/") ? clean.slice(clean.lastIndexOf("/") + 1) : clean;
  if (last.startsWith("knw_")) return "project_knowledge";
  if (last.startsWith("mtg_")) return "project_meetings";
  if (last.startsWith("stock_")) return "project_inventory";
  if (last.startsWith("rec_") || last.startsWith("snp_")) return "project_records";
  if (last.startsWith("ana_")) return "project_analysis";
  if (last.startsWith("fund_") || last.startsWith("claim_") || last.startsWith("pay_")) return "project_finance";
  if (last.startsWith("op_")) return "approvals";
  if (last.startsWith("zon_") || last.startsWith("zone_") || last.startsWith("slot_")) return "project_spatial_layout";
  return null;
}

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/meetings",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root } = mountInShadowDom(container, PROJECT_PAGE_CSS, () => {});
    let ctx: PluginPageContext = initialCtx;
    let destroyed = false;
    let seq = 0;
    let meetings: MeetingItem[] = [];
    let query = "";
    let showArchived = false;
    let showNewForm = false;
    let editingMeetingId: string | null = null;
    let draftMaterials: PluginArtifactMeta[] = [];

    const errorBanner = doc.createElement("aside");
    errorBanner.setAttribute("role", "alert");

    function report(err: unknown) {
      if (destroyed) return;
      const msg = humanizePluginError(err);
      errorBanner.textContent = msg;
      ctx.notify("error", msg);
    }

    const ui = controls(doc, report);
    const { node, section, button, form, input, textarea, tiles, row, markdown } = ui;

    const canWrite = () => {
      const role = ctx.capabilities?.role;
      const grant = ctx.capabilities?.domain_grants?.["plugin:airalogy.meetings"];
      if (role === "viewer" || grant === "read" || grant === "none") return false;
      return true;
    };

    async function load() {
      const current = ++seq;
      if (!ctx.projectId) {
        meetings = [];
        render();
        return;
      }
      errorBanner.textContent = "";
      try {
        const res = await ctx.invokeCommand<{ items: MeetingItem[] }>("meetings.list", {
          project_id: ctx.projectId,
          include_archived: showArchived,
        });
        if (destroyed || current !== seq) return;
        meetings = res.result?.items ?? [];
      } catch (err) {
        if (!destroyed && current === seq) report(err);
      } finally {
        if (!destroyed && current === seq) render();
      }
    }

    function render() {
      const visible = meetings.filter((m) => {
        if (!query.trim()) return true;
        const q = query.trim().toLowerCase();
        const hay = [
          m.title,
          m.held_at,
          m.location ?? "",
          m.summary ?? "",
          ...(m.attendees ?? []),
          ...(m.decisions ?? []),
          ...(m.action_items ?? []).map((a) => `${a.text} ${a.owner ?? ""}`),
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      });

      const openActions = meetings.reduce(
        (acc, m) => acc + (m.archived ? 0 : (m.action_items ?? []).filter((a) => !a.done).length),
        0,
      );
      const decisionCount = meetings.reduce(
        (acc, m) => acc + (m.archived ? 0 : (m.decisions ?? []).length),
        0,
      );

      const headerActions = node("div");
      headerActions.className = "pp-actions-inline";
      if (canWrite()) {
        const addBtn = button(
          showNewForm ? "Close Form" : "+ New Meeting",
          () => {
            showNewForm = !showNewForm;
            editingMeetingId = null;
            draftMaterials = [];
            render();
          },
          !showNewForm,
        );
        addBtn.dataset.testid = "new-meeting-btn";
        headerActions.append(addBtn);
      }

      const header = node(
        "header",
        node(
          "div",
          node("h1", "Lab Meetings & Materials"),
          node("p", "Structured meeting dates, attendees, recorded decisions, action items, and verified attachments."),
        ),
        headerActions,
      );

      const body = node("div");
      body.className = "page-body";
      body.setAttribute("data-testid", "domain-meetings-view");

      body.append(
        tiles({
          Meetings: meetings.filter((m) => !m.archived).length,
          Decisions: decisionCount,
          "Open action items": openActions,
        }),
      );

      if (showNewForm && canWrite()) {
        const uploadWrap = node("div");
        uploadWrap.className = "pp-span-full";
        const fileLbl = input("upload_file", "Attach Slides / Transcripts (SHA-256 verified)", "file", false);
        const fileEl = fileLbl.querySelector<HTMLInputElement>("input")!;
        const chipsWrap = node("div");
        chipsWrap.className = "pp-chip-row";
        chipsWrap.style.marginTop = "6px";
        const drawMaterialChips = () => {
          chipsWrap.replaceChildren(
            ...draftMaterials.map((m) => {
              const chip = node("span", m.filename);
              chip.className = "pp-uri-chip";
              return chip;
            }),
          );
        };
        drawMaterialChips();
        fileEl.addEventListener("change", async () => {
          const f = fileEl.files?.[0];
          if (!f) return;
          try {
            const meta = await ctx.uploadArtifact(f, ctx.orgId, ctx.projectId);
            draftMaterials = [...draftMaterials, meta];
            ctx.notify("success", `Uploaded ${meta.filename}.`);
            drawMaterialChips();
          } catch (err) {
            report(err);
          } finally {
            fileEl.value = "";
          }
        });
        uploadWrap.append(fileLbl, chipsWrap);

        const todayIso = new Date().toISOString().slice(0, 10);
        const addForm = form(
          "Save Meeting",
          async (v) => {
            const res = await ctx.invokeCommand("meetings.create", {
              request_key: crypto.randomUUID(),
              project_id: ctx.projectId,
              title: v.title ?? "",
              held_at: combineDateAndTime(v.held_date, v.held_time),
              location: v.location ?? "",
              attendees: splitCsv(v.attendees),
              summary: v.summary ?? "",
              decisions: splitLines(v.decisions),
              action_items: parseActionLines(v.action_items),
              linked_refs: splitCsv(v.linked_refs),
              artifact_ids: draftMaterials.map((m) => m.artifact_id),
            });
            ctx.notify(
              res.status === "executed" ? "success" : "info",
              res.status === "executed" ? "Saved meeting." : "Meeting queued for approval.",
            );
            draftMaterials = [];
            showNewForm = false;
            ctx.emitChanged();
            await load();
          },
          input("title", "Meeting Title *", "text", true, "", "e.g. Kickoff: Garden Plot & Seed Trial"),
          input("held_date", "Meeting Date *", "date", true, todayIso),
          input("held_time", "Time (UTC)", "time", false, "10:00"),
          input("location", "Location (optional)", "text", false, "", "e.g. Abbey Library / Bench Room B"),
          input("attendees", "Attendees (comma-separated)", "text", false, "", "e.g. Abbot Cyrill Napp, Friar Lindenthal"),
          textarea("summary", "Summary & Minutes (Markdown supported)", false, "", "Key discussion points and background…", 4),
          textarea("decisions", "Decisions (one per line)", false, "", "Allocate 35m x 7m plot for two-year trial\nProcure 34 commercial Pisum varieties", 3),
          textarea("action_items", "Action Items (one per line · optional: Task | Owner | YYYY-MM-DD)", false, "", "Order 34 seed packets | Gregor Mendel | 1854-03-01", 3),
          input("linked_refs", "Linked IDs / URIs (comma-separated)", "text", false, "", "e.g. knw_…, op_…, fund_…"),
          uploadWrap,
        );
        const titleEl = addForm.querySelector<HTMLInputElement>('input[name="title"]');
        if (titleEl) titleEl.dataset.testid = "meeting-title-input";
        const dateEl = addForm.querySelector<HTMLInputElement>('input[name="held_date"]');
        if (dateEl) dateEl.dataset.testid = "meeting-date-input";
        const attEl = addForm.querySelector<HTMLInputElement>('input[name="attendees"]');
        if (attEl) attEl.dataset.testid = "meeting-attendees-input";
        const sumEl = addForm.querySelector<HTMLTextAreaElement>('textarea[name="summary"]');
        if (sumEl) sumEl.dataset.testid = "meeting-summary-input";
        const saveBtn = addForm.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (saveBtn) saveBtn.dataset.testid = "save-meeting-btn";

        body.append(section(node("h3", "Record Lab Meeting"), addForm));
      }

      // Live search & archive toggle
      const searchLbl = input("q", "Find meetings", "search", false, query, "Filter by title, date, attendee, or decision…");
      const searchEl = searchLbl.querySelector<HTMLInputElement>("input")!;
      searchEl.addEventListener("input", () => {
        query = searchEl.value;
        renderListOnly();
      });
      const archLbl = input("show_archived", "Show archived", "checkbox", false);
      const archChk = archLbl.querySelector<HTMLInputElement>("input")!;
      archChk.checked = showArchived;
      archChk.addEventListener("change", () => {
        showArchived = archChk.checked;
        void load();
      });
      body.append(section(row(searchLbl, archLbl)));

      const listHost = node("div");
      listHost.className = "page-body";

      const renderListOnly = () => {
        const filtered = meetings.filter((m) => {
          if (!query.trim()) return true;
          const q = query.trim().toLowerCase();
          const hay = [
            m.title,
            m.held_at,
            m.location ?? "",
            m.summary ?? "",
            ...(m.attendees ?? []),
            ...(m.decisions ?? []),
            ...(m.action_items ?? []).map((a) => `${a.text} ${a.owner ?? ""}`),
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(q);
        });
        listHost.replaceChildren();
        if (filtered.length === 0) {
          const empty = section(
            node("p", query ? "No meetings match your search." : 'No lab meetings recorded yet — click "+ New Meeting" above.'),
          );
          empty.querySelector("p")!.className = "empty-note";
          listHost.append(empty);
          return;
        }
        for (const m of filtered) {
          const isEditing = editingMeetingId === m.meeting_id;
          const card = section();

          const actions = node("div");
          actions.className = "pp-actions-inline";
          const dateChip = node("span", String(m.held_at).slice(0, 16).replace("T", " ") + "Z");
          dateChip.className = "pp-chip is-teal";
          actions.append(dateChip);
          if (m.archived) {
            const ac = node("span", "Archived");
            ac.className = "pp-chip";
            actions.append(ac);
          }
          if (canWrite()) {
            const editBtn = button(isEditing ? "Cancel" : "Edit", () => {
              editingMeetingId = isEditing ? null : m.meeting_id;
              render();
            });
            editBtn.className = "pp-btn-sm";
            editBtn.dataset.testid = `edit-meeting-${m.meeting_id}`;
            const archBtn = button(m.archived ? "Restore" : "Archive", async () => {
              await ctx.invokeCommand("meetings.archive", {
                request_key: crypto.randomUUID(),
                project_id: ctx.projectId,
                meeting_id: m.meeting_id,
                archived: !m.archived,
              });
              ctx.notify("success", m.archived ? "Meeting restored." : "Meeting archived.");
              ctx.emitChanged();
              await load();
            });
            archBtn.className = m.archived ? "pp-btn-sm" : "pp-btn-sm pp-btn-danger";
            actions.append(editBtn, archBtn);
          }

          const head = node(
            "div",
            node(
              "div",
              node("h3", m.title),
              (() => {
                const meta = node(
                  "div",
                  [m.location, `Recorded by ${m.created_by}`, `v${m.revision ?? 1}`]
                    .filter(Boolean)
                    .join(" · "),
                );
                meta.className = "pp-card-meta";
                return meta;
              })(),
            ),
            actions,
          );
          head.className = "pp-card-head";
          card.append(head);

          if (isEditing) {
            const editForm = form(
              "Save Changes",
              async (v) => {
                await ctx.invokeCommand("meetings.update", {
                  request_key: crypto.randomUUID(),
                  project_id: ctx.projectId,
                  meeting_id: m.meeting_id,
                  title: v.title ?? m.title,
                  held_at: combineDateAndTime(v.held_date, v.held_time),
                  location: v.location ?? "",
                  attendees: splitCsv(v.attendees),
                  summary: v.summary ?? "",
                  decisions: splitLines(v.decisions),
                  action_items: parseActionLines(v.action_items),
                  linked_refs: splitCsv(v.linked_refs),
                });
                ctx.notify("success", "Updated meeting.");
                editingMeetingId = null;
                ctx.emitChanged();
                await load();
              },
              input("title", "Meeting Title *", "text", true, m.title),
              input("held_date", "Meeting Date *", "date", true, extractDatePart(m.held_at)),
              input("held_time", "Time (UTC)", "time", false, extractTimePart(m.held_at)),
              input("location", "Location (optional)", "text", false, m.location ?? ""),
              input("attendees", "Attendees (comma-separated)", "text", false, (m.attendees ?? []).join(", ")),
              textarea("summary", "Summary & Minutes", false, m.summary ?? "", "", 4),
              textarea("decisions", "Decisions (one per line)", false, (m.decisions ?? []).join("\n"), "", 3),
              textarea("action_items", "Action Items (one per line)", false, formatActionLines(m.action_items), "", 3),
              input("linked_refs", "Linked IDs / URIs (comma-separated)", "text", false, (m.linked_refs ?? []).join(", "), "e.g. knw_…, op_…, fund_…"),
            );
            card.append(editForm);
          } else {
            if ((m.attendees?.length ?? 0) > 0) {
              const attRow = node("div");
              attRow.className = "pp-chip-row";
              attRow.style.marginTop = "10px";
              for (const person of m.attendees!) {
                const chip = node("span", person);
                chip.className = "pp-chip";
                attRow.append(chip);
              }
              card.append(attRow);
            }

            if (m.summary) {
              const md = markdown(m.summary);
              md.style.marginTop = "12px";
              card.append(md);
            }

            if ((m.decisions?.length ?? 0) > 0) {
              const decBlock = section(
                node("h3", "Recorded Decisions"),
                node("ul", ...m.decisions!.map((d) => node("li", d))),
              );
              decBlock.querySelector("ul")!.className = "pp-md-list";
              card.append(decBlock);
            }

            if ((m.action_items?.length ?? 0) > 0) {
              const actBlock = section(node("h3", "Action Items"));
              const actList = node("div");
              actList.style.display = "flex";
              actList.style.flexDirection = "column";
              actList.style.gap = "6px";
              actList.style.marginTop = "8px";
              m.action_items!.forEach((item, idx) => {
                const chk = doc.createElement("input");
                chk.type = "checkbox";
                chk.checked = Boolean(item.done);
                chk.disabled = !canWrite();
                chk.addEventListener("change", async () => {
                  const nextItems = (m.action_items ?? []).map((a, i) =>
                    i === idx ? { ...a, done: chk.checked } : a,
                  );
                  try {
                    await ctx.invokeCommand("meetings.update", {
                      request_key: crypto.randomUUID(),
                      project_id: ctx.projectId,
                      meeting_id: m.meeting_id,
                      action_items: nextItems,
                    });
                    ctx.emitChanged();
                    await load();
                  } catch (err) {
                    chk.checked = !chk.checked;
                    report(err);
                  }
                });
                const textSpan = node("span", item.text);
                if (item.done) textSpan.style.textDecoration = "line-through";
                const metaText = [item.owner, item.due_date].filter(Boolean).join(" · ");
                const lbl = node(
                  "label",
                  chk,
                  textSpan,
                  metaText ? node("small", ` (${metaText})`) : null,
                );
                lbl.style.flexDirection = "row";
                lbl.style.alignItems = "center";
                lbl.style.gap = "8px";
                lbl.style.fontWeight = "450";
                actList.append(lbl);
              });
              actBlock.append(actList);
              card.append(actBlock);
            }

            if ((m.materials?.length ?? 0) > 0 || (m.linked_refs?.length ?? 0) > 0) {
              const matRow = node("div");
              matRow.className = "pp-chip-row";
              matRow.style.marginTop = "10px";
              for (const mat of m.materials ?? []) {
                const link = node("a", mat.filename);
                link.href = ctx.getArtifactUrl(mat.artifact_id);
                link.target = "_blank";
                link.rel = "noopener";
                link.className = "pp-uri-chip";
                matRow.append(link);
              }
              for (const ref of m.linked_refs ?? []) {
                const target = refTargetView(ref);
                if (target && ctx.navigateTo) {
                  const btn = button(`↗ ${ref}`, () => ctx.navigateTo?.({ view: target }));
                  btn.className = "pp-chip-btn";
                  btn.style.fontFamily = "var(--font-mono, ui-monospace, monospace)";
                  btn.title = `Open ${ref}`;
                  matRow.append(btn);
                } else {
                  const chip = node("span", ref);
                  chip.className = "pp-uri-chip";
                  matRow.append(chip);
                }
              }
              card.append(matRow);
            }
          }

          listHost.append(card);
        }
      };

      renderListOnly();
      body.append(listHost);
      root.replaceChildren(header, errorBanner, body);
    }

    render();
    void load();

    return {
      update(nextCtx) {
        const reload = nextCtx.projectId !== ctx.projectId || nextCtx.orgId !== ctx.orgId;
        ctx = nextCtx;
        if (reload) {
          editingMeetingId = null;
          showNewForm = false;
          void load();
        } else {
          render();
        }
      },
      unmount() {
        destroyed = true;
        root.replaceChildren();
      },
    };
  },
};

export default page;
