import {
  domEl,
  humanizePluginError,
  mountChoiceControl,
  mountInShadowDom,
  PROJECT_PAGE_CSS,
  type DomPageDefinition,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";
import type { Entry, Reference } from "../model.js";

const css =
  PROJECT_PAGE_CSS +
  `
.airalogy-plugin-shadow-root{container-type:inline-size;font-variant-numeric:tabular-nums}
.j-controls,.j-row,.j-links{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}
.j-controls{margin:0 0 14px}.j-controls input{flex:1 1 170px;min-width:0}
.j-row{justify-content:space-between}.j-choice{max-width:100%;min-width:min(100%,130px)}
.j-book{display:grid;grid-template-columns:minmax(228px,29%) minmax(0,1fr);padding:0;overflow:hidden}
.j-index{max-height:clamp(410px,70vh,870px);overflow:auto;background:var(--paper-warm);border-right:1px solid var(--border-subtle);overscroll-behavior:contain}
.j-index .j-item{display:block;width:100%;text-align:left;white-space:normal;height:auto;padding:13px 16px;border:0;border-radius:0;border-bottom:1px solid var(--border-subtle);background:transparent;line-height:1.55;overflow-wrap:anywhere}
.j-item[aria-current=true]{background:var(--paper-anodized);box-shadow:inset 3px 0 var(--accent-teal)}
.j-item small{display:block;font-weight:450;margin-top:3px}
.j-kicker{font-size:12px;letter-spacing:.02em;font-weight:600;color:var(--accent-teal)}
.j-section{padding:15px 16px 6px}.j-pane{min-width:0;padding:20px clamp(16px,3cqw,34px);overflow-wrap:anywhere}
.j-pane h2{font:600 22px/1.4 var(--font-editorial);margin:6px 0}
.j-event{border-top:1px solid var(--border-subtle);margin-top:14px;padding-top:14px}
.j-event p{font-size:14px;line-height:1.75;white-space:pre-line;margin:9px 0;color:var(--text-primary)}
.j-pane .j-task{color:var(--text-secondary);font-size:13px;padding-left:10px;border-left:2px solid var(--border-default)}
.j-held{color:var(--warn);font-weight:600}
.j-pane .j-link{font-size:12px;color:var(--accent-teal);border:0;padding:0;background:none;white-space:normal;overflow-wrap:anywhere;text-align:left;height:auto;min-height:24px;justify-content:flex-start}
.j-pane .j-link[aria-expanded=true]{text-decoration:underline;text-underline-offset:4px}
.j-proofs{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:0 22px}
.j-paper{min-width:0;margin-top:12px;padding:12px 0;border-top:1px solid var(--border-subtle);white-space:pre-wrap}
.j-fields{display:grid;grid-template-columns:minmax(70px,24%) minmax(0,1fr);font-size:13px;line-height:1.6;gap:6px 14px;margin:12px 0}
.j-fields dd{margin:0}.j-fields dt{color:var(--text-muted)}
.j-footer{border-top:1px solid var(--border-subtle);padding-top:16px;margin-top:14px}
.j-form{max-width:var(--measure-reading,1040px);margin:0 auto}.j-form textarea{min-height:104px;width:100%}
.j-alert{color:var(--danger);margin:10px 0;overflow-wrap:anywhere}
.j-tech{font-family:var(--font-mono);font-size:12px;color:var(--text-muted)}
@container(max-width:760px){.j-book{grid-template-columns:minmax(0,1fr)}.j-index{max-height:180px;border-right:0;border-bottom:1px solid var(--border-default)}.j-controls>*{flex:1 1 162px}.j-controls .j-choice{min-width:0}}
`;
type RecordRow = {
  record_id: string;
  revision: number;
  data: Record<string, unknown>;
  integrity: { revision_digest: string };
  protocol_ref: { ir_digest: string };
};
type Choice = { value: string; label: string; meta?: string };
export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/journal",
  mount(container, initial) {
    const doc = container.ownerDocument;
    const shadow = mountInShadowDom(container, css, () => {});
    const root = shadow.mountPoint;
    let ctx: PluginPageContext = initial,
      stopped = false,
      generation = 0,
      selected = "",
      query = "",
      section = "",
      status = "",
      one = false,
      shown = 1;
    let threads: Entry[][] = [],
      controls: ReturnType<typeof mountChoiceControl>[] = [];
    const t = (en: string, zh: string) => (ctx.language?.preferences.ui === "zh-CN" ? zh : en);
    function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") {
      return domEl(doc, tag, { className: cls, text });
    }
    function button(text: string, fn: () => void, cls = "") {
      const b = el("button", text, cls);
      b.type = "button";
      b.onclick = fn;
      return b;
    }
    function choice(
      parent: HTMLElement,
      label: string,
      options: Choice[],
      value: string,
      onChange: (value: string) => void,
    ) {
      const box = el("div", "", "j-choice");
      parent.append(box);
      const c = mountChoiceControl(box, {
        label,
        mode: "editor",
        clearable: !value,
        disabled: false,
        readonly: false,
        presentation: options.length >= 8 ? "combobox" : "select",
        options,
        value,
        placeholder: label,
        onChange: (next) => onChange(next ?? ""),
      });
      controls.push(c);
      return c;
    }
    function reset() {
      controls.forEach((c) => c.unmount());
      controls = [];
      root.replaceChildren();
    }
    function canWrite() {
      const grant = ctx.capabilities?.domain_grants["plugin:airalogy.journal"];
      return ctx.capabilities?.role !== "viewer" && grant !== "read" && grant !== "none";
    }
    const stateLabel = (s: Entry["state"]) =>
      s === "closed" ? t("Closed", "已复核") : s === "returned" ? t("Returned", "待补证据") : t("Open", "交接中");
    const label = (p: string) => ctx.protocols.find((x) => x.protocol_id === p)?.title ?? t("Record", "记录");
    async function read<T>(op: string, params: Record<string, unknown> = {}) {
      const res = await ctx.invokeCommand<T>(op, { project_id: ctx.projectId, ...params });
      if (!res.result) throw new Error(t("Reload to check access to this project.", "请刷新并检查项目权限。"));
      return res.result;
    }
    async function load() {
      const stamp = ++generation;
      reset();
      root.append(el("p", t("Reading the team journal…", "正在读取团队日志…")));
      try {
        const { items } = await read<{ items: Entry[] }>("journal.list");
        if (stopped || stamp !== generation) return;
        const groups = new Map<string, Entry[]>();
        for (const entry of items) {
          const entries = groups.get(entry.thread_id) ?? [];
          entries.push(entry);
          groups.set(entry.thread_id, entries);
        }
        threads = Array.from(groups.values());
        render();
      } catch (e) {
        if (!stopped && stamp === generation) {
          reset();
          root.append(el("p", humanizePluginError(e), "j-alert"), button(t("Retry", "重试"), load));
        }
      }
    }
    async function fieldLabels(ref: Reference) {
      const labels = new Map<string, string>();
      if (ctx.capabilities?.domain_grants.protocols === "none") return labels;
      try {
        const protocol = await read<{
          ir_digest: string;
          ir: { fields: { vars: { id: string; label?: string }[] } };
        }>("protocols.get", { protocol_id: ref.protocol_id, version: ref.version });
        if (protocol.ir_digest === ref.ir_digest)
          for (const field of protocol.ir.fields.vars) if (field.label) labels.set(field.id, field.label);
      } catch {
        // The reader may have record access without permission to load the protocol.
      }
      return labels;
    }
    // Compare only the revisions explicitly cited in this handoff. A later
    // correction must not silently change the evidence the reader sees here.
    async function evidence(box: HTMLElement, refs: Reference[]) {
      const first = refs[0]!;
      const key = refs.map((r) => r.digest).join(",");
      box.dataset.key = key;
      box.replaceChildren();
      box.append(el("small", t("Checking revision history…", "正在核查版本链…")));
      try {
        const [result, labels] = await Promise.all([
          read<{ revisions: RecordRow[]; chain_verified: boolean }>("records.list_revisions", {
            record_id: first.record_id,
          }),
          fieldLabels(first),
        ]);
        if (box.dataset.key !== key) return;
        const sheets = refs.map((ref) => {
          const row = result.revisions.find((r) => r.revision === ref.revision);
          if (
            !row ||
            !result.chain_verified ||
            row.record_id !== ref.record_id ||
            row.integrity.revision_digest !== ref.digest ||
            row.protocol_ref.ir_digest !== ref.ir_digest
          )
            throw new Error(
              t(
                "Could not verify this revision. Review its history in Records.",
                "未能验证引用版本，请核查原始修订历史。",
              ),
            );
          const sheet = el("div", "", "j-paper");
          sheet.append(
            el("strong", label(ref.protocol_id)),
            el(
              "p",
              t("Verified revision", "已核验修订") +
                " " +
                ref.revision +
                " / " +
                result.revisions.length +
                " · " +
                t("Protocol", "方案") +
                " v" +
                ref.version,
              "j-kicker",
            ),
          );
          const fields = el("dl", "", "j-fields");
          for (const [key, value] of Object.entries(row.data))
            fields.append(
              el("dt", (ref.ir_digest === first.ir_digest && labels.get(key)) || key),
              el("dd", typeof value === "object" ? JSON.stringify(value, null, 2) : String(value)),
            );
          const tech = el("details");
          tech.append(
            el("summary", t("Technical details", "技术详情")),
            el("div", [ref.record_id, ref.digest, ref.ir_digest].join("\n"), "j-tech"),
          );
          sheet.append(fields, tech);
          return sheet;
        });
        box.replaceChildren(...sheets);
      } catch (e) {
        if (box.dataset.key === key) box.replaceChildren(el("p", humanizePluginError(e), "j-alert"));
      }
    }
    function render() {
      reset();
      const header = el("header"),
        titles = el("div"),
        actions = el("div", "", "j-links");
      titles.append(
        el("h1", t("Team Journal", "团队日志")),
        el(
          "p",
          t(
            "Follow each handoff from the first observation to the reviewer's decision.",
            "从第一笔观察追到复核决定，查看每一位同事的交接。",
          ),
        ),
      );
      actions.append(button(t("Refresh", "刷新"), load));
      if (canWrite()) actions.append(button(t("New handoff", "新建交接"), () => compose(), "primary"));
      header.append(titles, actions);
      root.append(header);
      if (!threads.length) {
        const empty = el("section");
        empty.append(
          el("h3", t("No handoffs yet", "还没有交接记录")),
          el(
            "p",
            canWrite()
              ? t(
                  "Start a handoff with an observation and the question your colleague should check.",
                  "记下观察和想请同事核查的问题。",
                )
              : t("Project contributors can start the first handoff.", "项目协作者可发起第一条交接。"),
          ),
        );
        root.append(empty);
        return;
      }
      const bar = el("div", "", "j-controls"),
        book = el("section", "", "j-book"),
        list = el("div", "", "j-index"),
        pane = el("article", "", "j-pane");
      const search = el("input");
      search.type = "search";
      search.value = query;
      search.placeholder = t("Search people, materials, files or findings…", "查找成员、材料、附件或结论…");
      search.setAttribute("aria-label", search.placeholder);
      search.oninput = () => {
        query = search.value;
        shown = 1;
        draw();
      };
      bar.append(search);
      const sections = [...new Set(threads.map((a) => a[0]!.section).filter(Boolean))];
      if (sections.length)
        choice(
          bar,
          t("Section", "分组"),
          [
            { value: "*", label: t("All sections", "所有分组") },
            ...sections.map((value) => ({ value, label: value })),
          ],
          section || "*",
          (v) => {
            section = v === "*" ? "" : v;
            shown = 1;
            draw();
          },
        );
      choice(
        bar,
        t("Review status", "审阅状态"),
        [
          { value: "*", label: t("All handoffs", "全部交接") + " · " + threads.length },
          ...(["open", "returned", "closed"] as const).map((value) => ({
            value,
            label: stateLabel(value) + " · " + threads.filter((a) => a.at(-1)!.state === value).length,
          })),
        ],
        status || "*",
        (v) => {
          status = v === "*" ? "" : v;
          shown = 1;
          draw();
        },
      );
      const mode = button("", () => {
        one = !one;
        shown = 1;
        draw();
      });
      bar.append(mode);
      book.append(list, pane);
      root.append(bar, book);
      function draw() {
        const words = query.trim().toLocaleLowerCase().split(/\s+/);
        const found = threads.filter(
          (a) =>
            (!section || a[0]!.section === section) &&
            (!status || a.at(-1)!.state === status) &&
            words.every((term) =>
              a.some((e) =>
                [
                  e.author,
                  e.title,
                  e.body,
                  e.site,
                  e.occurred_at,
                  e.next_step,
                  e.section,
                  ...e.references.map((r) => r.title),
                  ...e.materials.map((f) => f.filename),
                ]
                  .join(" ")
                  .toLocaleLowerCase()
                  .includes(term),
              ),
            ),
        );
        mode.textContent = one ? t("Show all entries", "展开全部签记") : t("Read step by step", "逐条揭晓");
        mode.setAttribute("aria-pressed", String(one));
        const visible = found.find((a) => a[0]!.thread_id === selected) ?? found[0];
        list.replaceChildren();
        pane.replaceChildren();
        if (!visible) {
          pane.append(
            el("p", t("No matching handoffs in this project.", "项目内没有匹配的交接。")),
            button(t("Clear filters", "重置筛选"), () => {
              status = section = query = "";
              render();
            }),
          );
          return;
        }
        const first = visible[0]!,
          latest = visible.at(-1)!;
        selected = first.thread_id;
        const idx = found.indexOf(visible);
        let active: HTMLElement | undefined;
        const pick = (a: Entry[]) => {
          selected = a[0]!.thread_id;
          shown = 1;
          draw();
          if (pane.getBoundingClientRect().top < 0) pane.scrollIntoView({ block: "start" });
        };
        let group = "";
        for (const a of found) {
          const opening = a[0]!,
            tail = a.at(-1)!;
          if (group !== opening.section) {
            group = opening.section;
            if (group) list.append(el("div", group, "j-section j-kicker"));
          }
          const item = button("", () => pick(a), "j-item");
          item.append(
            el("span", opening.title),
            el(
              "small",
              opening.occurred_at.slice(0, 10) +
                " · " +
                (one ? opening.site || opening.author : stateLabel(tail.state)),
              !one && tail.state === "returned" ? "j-held" : "",
            ),
          );
          item.setAttribute("aria-current", String(opening.thread_id === selected));
          list.append(item);
          if (opening.thread_id === selected) active = item;
        }
        const meta = el("div", "", "j-row"),
          move = el("div", "", "j-links");
        const back = button("←", () => pick(found[idx - 1]!), "pp-btn-sm"),
          next = button("→", () => pick(found[idx + 1]!), "pp-btn-sm");
        back.disabled = idx === 0;
        next.disabled = idx === found.length - 1;
        back.setAttribute("aria-label", t("Previous thread", "上一条交接"));
        next.setAttribute("aria-label", t("Next thread", "下一条交接"));
        move.append(back, el("small", idx + 1 + " / " + found.length), next);
        meta.append(el("span", first.section || first.site, "j-kicker"), move);
        pane.append(
          meta,
          el("h2", first.title),
          el(
            "small",
            [
              first.site,
              first.simulation
                ? t("Teaching simulation · Sources linked retrospectively", "教学模拟 · 原件供回顾核对")
                : "",
              t("UTC", "UTC 时间"),
            ]
              .filter(Boolean)
              .join(" · "),
          ),
        );
        const entries = one ? visible.slice(0, shown) : visible;
        for (const e of entries) {
          const note = el("div", "", "j-event"),
            line = el("div", "", "j-row"),
            links = el("div", "", "j-links"),
            box = el("div", "", "j-proofs");
          line.append(el("strong", e.author), el("small", e.occurred_at.slice(0, 16).replace("T", " ")));
          note.append(line, el("p", e.body));
          if (e.next_step) note.append(el("p", e.next_step, "j-task"));
          let expanded: HTMLButtonElement | undefined;
          const addLink = (caption: string, refs: Reference[]) => {
            const link = button(
              caption,
              () => {
                expanded?.setAttribute("aria-expanded", "false");
                if (expanded === link) {
                  delete box.dataset.key;
                  box.replaceChildren();
                  expanded = undefined;
                  return;
                }
                expanded = link;
                link.setAttribute("aria-expanded", "true");
                void evidence(box, refs);
              },
              "j-link",
            );
            link.setAttribute("aria-expanded", "false");
            links.append(link);
          };
          for (const [i, r] of e.references.entries()) {
            const name =
              i === 0 && e.simulation && r.title?.startsWith(e.title + " · ")
                ? t("Signed entry", "当班签记")
                : r.title || label(r.protocol_id);
            addLink(name + " · v" + r.revision, [r]);
            const related = e.references.filter((p) => p.record_id === r.record_id);
            if (related.length > 1 && related.at(-1) === r) {
              related.sort((a, b) => a.revision - b.revision);
              addLink(t("Compare", "对照") + " " + related.map((p) => "v" + p.revision).join(" / "), related);
            }
          }
          note.append(links, box);
          if (e.materials.length) {
            const original = el("details");
            original.append(el("summary", t("Original files", "原始附件") + " · " + e.materials.length));
            for (const f of e.materials) {
              const row = el("div");
              row.append(
                button(
                  f.filename,
                  () =>
                    ctx.openEvidence
                      ? ctx.openEvidence(f.artifact_id)
                      : doc.defaultView?.open(ctx.getArtifactUrl(f.artifact_id), "_blank", "noopener"),
                  "j-link",
                ),
              );
              original.append(row);
            }
            note.append(original);
          }
          pane.append(note);
        }
        const footer = el("div", "", "j-row j-footer");
        if (entries.length < visible.length)
          footer.append(
            button(t("Read next entry", "阅读下一条签记") + " →", () => {
              shown++;
              draw();
            }),
          );
        else {
          footer.append(
            el("strong", stateLabel(latest.state), latest.state === "returned" ? "j-held" : "j-kicker"),
          );
          if (canWrite() && latest.state !== "closed")
            footer.append(button(t("Respond", "补充签记"), () => compose(latest)));
          if (!next.disabled)
            footer.append(button(t("Next handoff", "下一条交接") + " →", () => pick(found[idx + 1]!)));
        }
        pane.append(footer);
        if (active) {
          const pos = active.getBoundingClientRect(),
            frame = list.getBoundingClientRect();
          if (pos.bottom > frame.bottom || pos.top < frame.top) list.scrollTop += pos.top - frame.top - 44;
        }
      }
      draw();
    }
    function compose(parent?: Entry) {
      reset();
      const stamp = ++generation;
      const form = el("form", "", "pp-form j-form"),
        header = el("header"),
        heading = el("div");
      heading.append(
        el("h1", parent?.title ?? t("New handoff", "新建交接")),
        el(
          "p",
          parent?.next_step ||
            t("Record what you saw and what a colleague should check.", "记录观察结果和同事需要核查的问题。"),
        ),
      );
      header.append(heading);
      const alert = el("p", "", "j-alert");
      alert.setAttribute("role", "alert");
      const fields = el("div", "", "pp-form-fields");
      const input = (caption: string, limit: number, multi = false) => {
        const label = el("label", caption),
          field = multi ? el("textarea") : el("input");
        field.maxLength = limit;
        label.append(field);
        if (multi) label.className = "pp-span-full";
        fields.append(label);
        return field;
      };
      const title = parent ? null : input(t("Question or task", "问题或任务"), 160);
      if (title) title.required = true;
      const sectionName = parent ? null : input(t("Section (optional)", "分组（可选）"), 100);
      const place = input(t("Location", "地点"), 100);
      place.value = parent?.site ?? "";
      const body = input(t("Observation or review", "观察或复核意见"), 4000, true);
      body.required = true;
      const step = input(t("Who takes over and what to check", "谁接手、需要核查什么"), 600, true);
      step.required = true;
      const refArea = el("div", "", "j-links");
      let action = "open",
        record: RecordRow | undefined,
        revChoice: ReturnType<typeof mountChoiceControl> | undefined,
        seq = 0;
      if (parent) {
        const choices: Choice[] = [
          { value: "open", label: t("Add evidence", "补充证据") },
          { value: "returned", label: t("Return for evidence", "退回待补") },
        ];
        if (parent.state !== "returned")
          choices.push({ value: "closed", label: t("Close with review", "复核结项") });
        choice(refArea, t("Decision", "决定"), choices, action, (v) => {
          action = v;
          step.required = v !== "closed";
        });
      }
      const picks = el("div", "", "j-choice");
      const protocols = [
        ...new Map(ctx.protocols.map((p) => [p.protocol_id, { value: p.protocol_id, label: p.title }])).values(),
      ];
      choice(
        refArea,
        t("Link a protocol record", "关联方案记录"),
        [{ value: "*", label: t("Select evidence…", "选取证据…") }, ...protocols],
        "*",
        async (value) => {
          record = undefined;
          const n = ++seq;
          revChoice?.unmount();
          picks.replaceChildren();
          alert.textContent = "";
          if (!value || value === "*") return;
          picks.textContent = t("Loading records…", "加载记录…");
          try {
            const result = await read<{ items: RecordRow[] }>("records.list", {
              protocol_id: value,
              lifecycle_state: "committed",
            });
            if (n !== seq || stopped || stamp !== generation) return;
            picks.replaceChildren();
            if (!result.items.length) {
              picks.textContent = t("No committed records in this protocol.", "此方案还没有已提交的记录。");
              return;
            }
            revChoice = choice(
              picks,
              t("Choose a record", "选择记录"),
              result.items.map((r, i) => ({
                value: r.record_id,
                label: String(
                  r.data.title ||
                    Object.values(r.data).find((x) => typeof x === "string") ||
                    t("Record", "记录") + " " + (i + 1),
                ),
                meta: [label(value), "v" + r.revision, r.record_id.slice(-6)].join(" · "),
              })),
              "",
              (key) => {
                record = result.items.find((r) => r.record_id === key);
              },
            );
          } catch (err) {
            if (n === seq) {
              picks.replaceChildren();
              alert.textContent = humanizePluginError(err);
            }
          }
        },
      );
      const controlsRow = el("div", "", "pp-form-actions");
      const submit = el("button", t("Save entry", "保存签记"), "primary");
      submit.type = "submit";
      const cancel = button(t("Cancel", "取消"), () => {
        generation++;
        render();
      });
      controlsRow.append(cancel, submit);
      const guidance = el(
        "small",
        t(
          "An independent reviewer and a linked record are required to close. Returned work needs fresh evidence first.",
          "结项需由另一人复核并关联记录。退回后请先补充新证据。",
        ),
      );
      form.append(fields, refArea, picks, guidance, alert, controlsRow);
      root.append(header, form);
      (title ?? body).focus();
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (submit.disabled) return;
        if ((action === "closed" || parent?.state === "returned") && !record) {
          alert.textContent = t("Choose a committed record first.", "请先选择已提交的记录。");
          return;
        }
        submit.disabled = cancel.disabled = true;
        alert.textContent = "";
        try {
          const res = await ctx.invokeCommand<Entry>("journal.append", {
            project_id: ctx.projectId,
            request_key: "jr_" + crypto.randomUUID(),
            ...(parent
              ? { previous_id: parent.entry_id }
              : {
                  title: title!.value.trim(),
                  ...(sectionName?.value.trim() ? { section: sectionName.value.trim() } : {}),
                }),
            ...(place.value.trim() ? { site: place.value.trim() } : {}),
            state: action,
            body: body.value.trim(),
            ...(step.value.trim() ? { next_step: step.value.trim() } : {}),
            records: record ? [{ record_id: record.record_id, revision: record.revision }] : [],
          });
          if (stopped || stamp !== generation) return;
          if (res.status === "executed" && res.result) {
            selected = res.result.thread_id;
            one = false;
            query = section = status = "";
            ctx.notify("success", t("Journal entry saved.", "团队签记已保存。"));
            ctx.emitChanged();
            void load();
          } else if (res.status === "pending_approval") {
            ctx.notify("info", t("Waiting for approval.", "等待审批。"));
            render();
          } else
            alert.textContent = t(
              "Entry was not saved. Check access and try again.",
              "签记未保存，请检查权限后重试。",
            );
        } catch (err) {
          alert.textContent = humanizePluginError(err);
        } finally {
          submit.disabled = cancel.disabled = false;
        }
      };
    }
    void load();
    return {
      update(next: PluginPageContext) {
        const reload =
          next.projectId !== ctx.projectId ||
          next.orgId !== ctx.orgId ||
          next.capabilities?.role !== ctx.capabilities?.role;
        const lang = next.language !== ctx.language;
        ctx = next;
        if (reload) {
          threads = [];
          query = section = status = selected = "";
          one = false;
          shown = 1;
          void load();
        } else if (lang && !root.querySelector("form") && threads.length) render();
      },
      unmount() {
        stopped = true;
        generation++;
        reset();
        shadow.cleanup();
      },
    };
  },
};
export default page;
