import { projectPage } from "@airalogy/plugin-sdk-web";

type Edge = { from: string; field?: string; op?: string; value?: unknown; bindings?: Record<string, string> };
type Step = { id: string; title: string; kind: string; protocol_id?: string; version?: string; after?: Edge[] };
type Version = { version: number; title: string; nodes: Step[] };
type Definition = { id: string; versions: Version[] };
type Receipt = {
  status: string;
  note?: string;
  by?: string;
  resume_after?: string;
  suspend_reason?: string;
  suspended_by?: string;
  record?: { record_id: string; revision: number };
  snapshot_id?: string;
  artifact?: { artifact_id: string; filename: string };
};
type Run = {
  run_id: string;
  workflow_id: string;
  title: string;
  version: number;
  status: string;
  steps: Record<string, Receipt>;
  at: string;
  reason?: string;
  reconstructed?:boolean;
};
type Field = { id: string; label?: string; type_uri: string; kind?: string };
type ExtNodeKind = {
  kind: string;
  title: string;
  plugin_id?: string;
  requires_note?: boolean;
  selector?: {
    field: string;
    label: string;
    list_operation: string;
    items_path?: string;
    id_field: string;
    label_field: string;
    meta_field?: string;
  };
};

function shortWorkflowId(raw?: string | null): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (/^run_[a-z0-9]{10,}$/i.test(s)) return `Run #${s.slice(-4)}`;
  if (/^snp_[a-z0-9]{10,}$/i.test(s)) return `Snapshot #${s.slice(-4)}`;
  if (/^rec_[a-z0-9]{10,}$/i.test(s)) return `Run #${s.slice(-6)}`;
  if (/^usr_[a-z0-9]{8,}$/i.test(s)) return `Member #${s.slice(-4)}`;
  return s;
}

export default projectPage<{ definitions: Definition[]; runs: Run[]; node_kinds?: ExtNodeKind[] }>(
  "workflows",
  "Workflows",
  "Publish a sequence of steps, then track each run against its original version.",
  ["Definitions", "Runs"],
  (
    { definitions, runs, node_kinds = [] },
    { ctx, body, tab, show, send, form, input, button, select, row, details, section, node, tiles },
  ) => {
    const project_id = ctx.projectId;
    const label = (en: string, zh: string) => ctx.language?.preferences.ui === "zh-CN" ? zh : en;
    const stateLabel = (value: string) => label(value, ({
      running: "进行中", ready: "就绪", waiting: "等待中", pending: "待开始", blocked: "待前序步骤完成", suspended: "暂缓",
      completed: "已完成", cancelled: "已取消", skipped: "已跳过",
    } as Record<string, string>)[value] ?? value);
    const extKinds: ExtNodeKind[] =
      node_kinds.length > 0
        ? node_kinds
        : (ctx.getExtensions?.<ExtNodeKind>("airalogy.workflows/node-kinds") ?? []).map((e) => ({
            ...e.data,
            plugin_id: e.plugin_id,
          }));
    const extByKind = new Map(extKinds.map((k) => [k.kind, k]));
    if (tab === "Runs") {
      const active = runs.filter((r) => r.status === "running");
      const suspendedCount = active
        .flatMap((r) => Object.values(r.steps))
        .filter((s) => s.status === "suspended").length;
      body.append(
        tiles({
          [label("Active", "进行中")]: active.length,
          [label("Ready steps", "就绪步骤")]: active.flatMap((r) => Object.values(r.steps)).filter((s) => s.status === "ready").length,
          [label("Suspended (hold)", "暂缓步骤")]: suspendedCount,
          [label("Completed", "已完成")]: runs.filter((r) => r.status === "completed").length,
        }),
      );
      if (!runs.length) {
        body.append(
          section(
            node("p", ctx.asOf
              ? label("No runs had started by this time.", "此时还没有启动的工作流。")
              : "No workflow runs recorded yet. Pick a published workflow to start a run."),
            button(label("Go to Definitions →", "查看工作流定义 →"), () => show("Definitions"), true),
          ),
        );
      }
      for (const run of runs) {
        const version = definitions.find((d) => d.id === run.workflow_id)!.versions.find(v=>v.version===run.version)!;
        const rail = node("div");
        rail.className = "pp-chip-row";
        rail.style.margin = "10px 0 4px";
        version.nodes.forEach((stNode, idx) => {
          const st = run.steps[stNode.id];
          const pill = node(
            "mark",
            `${idx + 1}. ${stNode.title}${st?.status === "suspended" && st.resume_after ? ` (→ ${st.resume_after.slice(0, 10)})` : ""}`,
          );
          if (st?.status === "completed") pill.className = "";
          else if (st?.status === "ready") pill.className = "warn";
          else if (st?.status === "suspended") pill.className = "danger";
          else pill.className = "neutral";
          rail.append(pill);
          if (idx < version.nodes.length - 1) {
            const arrow = node("span", "→");
            arrow.style.color = "var(--text-muted, #71717a)";
            arrow.style.fontSize = "11px";
            rail.append(arrow);
          }
        });
        const runMeta = node("p", `${new Date(run.at).toLocaleString()} · ${shortWorkflowId(run.run_id)}`);
        if(run.reconstructed)runMeta.append(ctx.language?.preferences.ui==="zh-CN"?" · 据已关联记录复原":" · Reconstructed from linked records");
        runMeta.title = run.run_id;
        const card = section(
          row(node("h3", run.title + " · v" + run.version), node("mark", stateLabel(run.status))),
          runMeta,
          rail,
          run.reason,
        );
        for (const step of version.nodes) {
          const state = run.steps[step.id]!;
          const stMark = node("mark", stateLabel(state.status));
          if (state.status === "suspended") stMark.className = "warn";
          const suspendInfo =
            state.status === "suspended"
              ? `Suspended${state.resume_after ? ` until ${state.resume_after.slice(0, 10)}` : ""}${state.suspend_reason ? ` — ${state.suspend_reason}` : ""}`
              : "";
          const line = section(
            row(stMark, step.title),
            node(
              "p",
              [
                step.kind !== "manual" && step.kind !== "protocol" ? `[${step.kind}]` : "",
                step.protocol_id,
                step.version,
                suspendInfo,
                shortWorkflowId(state.by),
                state.note,
                shortWorkflowId(state.snapshot_id),
                state.record && `${shortWorkflowId(state.record.record_id)} rev ${state.record.revision}`,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          );
          if (state.artifact) {
            const link = node("a", state.artifact.filename);
            link.href = ctx.getArtifactUrl(state.artifact.artifact_id);
            line.append(link);
          }
          if (!ctx.asOf && state.status === "ready" && run.status === "running") {
            const selector = node("div");
            const protocol = step.kind === "protocol";
            const extSpec = extByKind.get(step.kind);
            async function choices() {
              try {
                if (protocol) {
                  const res = await ctx.invokeCommand<{ items: { record_id: string; revision: number }[] }>(
                    "records.list",
                    {
                      project_id,
                      protocol_id: step.protocol_id,
                      protocol_version: step.version,
                      lifecycle_state: "committed",
                    },
                  );
                  const options = (res.result?.items ?? []).map(
                    (r) => [r.record_id + "@" + r.revision, r.record_id + " · rev " + r.revision] as const,
                  );
                  selector.append(
                    options.length
                      ? select("record", "Committed revision", options)
                      : node("p", "Commit a record for this version in Protocols, then refresh."),
                  );
                } else if (extSpec?.selector) {
                  const sel = extSpec.selector;
                  const res = await ctx.invokeCommand<Record<string, unknown>>(sel.list_operation, { project_id });
                  const rawList = res.result?.[sel.items_path || "items"];
                  const items = Array.isArray(rawList) ? (rawList as Record<string, unknown>[]) : [];
                  const options = items.map(
                    (item) =>
                      [
                        String(item[sel.id_field] ?? ""),
                        sel.meta_field
                          ? `${String(item[sel.label_field] ?? "")} · ${String(item[sel.meta_field] ?? "")}`
                          : String(item[sel.label_field] ?? ""),
                      ] as const,
                  );
                  selector.append(
                    options.length
                      ? select(sel.field, sel.label, options)
                      : node("p", `No ${sel.label.toLowerCase()} available in this project yet.`),
                  );
                }
              } catch (err) {
                selector.textContent = String(err);
              }
            }
            void choices();
            line.append(
              form(
                "Complete",
                async (v, el) => {
                  const [record_id, revision] = (v.record || "").split("@");
                  const selField = extSpec?.selector?.field;
                  if ((protocol && !record_id) || (selField && !v[selField]))
                    throw new Error("Select a result before completing the step.");
                  const file = el.querySelector<HTMLInputElement>("input[type=file]")!.files?.[0];
                  const artifact = file && (await ctx.uploadArtifact(file, ctx.orgId, project_id));
                  const stepParams = selField ? { [selField]: v[selField] } : undefined;
                  await send("complete", {
                    run_id: run.run_id,
                    node_id: step.id,
                    note: v.note,
                    artifact_id: artifact?.artifact_id,
                    ...(record_id ? { record_id, revision: Number(revision) } : {}),
                    ...(selField === "snapshot_id" ? { snapshot_id: v.snapshot_id } : {}),
                    ...(stepParams ? { step_params: stepParams } : {}),
                  });
                },
                selector,
                input(
                  "note",
                  protocol ? "Note (optional)" : extSpec?.requires_note === false ? "Note (optional)" : "Findings or note",
                  "text",
                  !protocol && extSpec?.requires_note !== false,
                ),
                input("file", "Attachment", "file", false),
              ),
              details(
                "Suspend step (cross-season hold)",
                form(
                  "Suspend step",
                  (v) =>
                    send("suspend", {
                      run_id: run.run_id,
                      node_id: step.id,
                      reason: v.reason,
                      ...(v.resume_after ? { resume_after: v.resume_after } : {}),
                    }),
                  input("resume_after", "Resume after (optional)", "date", false),
                  input("reason", "Suspension reason *", "text", true, "", "e.g. Awaiting spring 1855 re-sowing"),
                ),
              ),
            );
          } else if (!ctx.asOf && state.status === "suspended" && run.status === "running") {
            line.append(
              form(
                "Resume step",
                (v) =>
                  send("resume", {
                    run_id: run.run_id,
                    node_id: step.id,
                    ...(v.note ? { note: v.note } : {}),
                  }),
                input("note", "Resume note (optional)", "text", false, "", "e.g. Spring 1855 re-sowing initiated"),
              ),
            );
          }
          card.append(line);
        }
        if (!ctx.asOf && run.status === "running")
          card.append(
            details(
              "Cancel run",
              form(
                "Confirm cancellation",
                (v) => send("cancel", { run_id: run.run_id, note: v.note }),
                input("note", "Reason"),
              ),
            ),
          );
        body.append(card);
      }
      return;
    }

    function editor(def?: Definition) {
      const latest = def?.versions.at(-1);
      // A revision gets fresh protocol digests from the host on publish.
      const steps: Step[] = latest
        ? latest.nodes.map(({ id, title, kind, protocol_id, version, after }) => ({
            id,
            title,
            kind,
            protocol_id,
            version,
            after: structuredClone(after ?? []),
          }))
        : [];
      const list = node("div");
      const protos = ctx.protocols;
      const fields = new Map<string, Field[]>();
      const types = [
        ["manual", "Manual review"],
        ...extKinds.map((k) => [k.kind, k.title] as [string, string]),
        ...protos.map((p, i) => [String(i), p.title + " · " + p.version] as [string, string]),
      ] as [string, string][];
      const add = () => {
        const defaultProto = protos[0];
        const useProtoFirst = !steps.length && !!defaultProto;
        steps.push({
          id: "s_" + crypto.randomUUID().slice(0, 8),
          title: "",
          kind: useProtoFirst ? "protocol" : "manual",
          ...(useProtoFirst ? { protocol_id: defaultProto.protocol_id, version: defaultProto.version } : {}),
          after: steps.length ? [{ from: steps.at(-1)!.id }] : [],
        });
        draw();
      };
      function draw() {
        list.replaceChildren();
        steps.forEach((s, i) => {
          const name = input("title" + i, "Step " + (i + 1), "text", true, "", "e.g. Primary QC Screening");
          const text = name.querySelector("input")!;
          text.value = s.title;
          text.oninput = () => {
            s.title = text.value;
          };
          const idx = protos.findIndex((p) => p.protocol_id === s.protocol_id && p.version === s.version);
          const kind = select("kind" + i, "Action", types, s.kind === "protocol" ? String(idx) : s.kind);
          const choice = kind.querySelector("select")!;
          choice.onchange = () => {
            const p = protos[Number(choice.value)];
            s.kind = p ? "protocol" : choice.value;
            s.protocol_id = p?.protocol_id;
            s.version = p?.version;
            fields.delete(s.id);
            for (const step of steps)
              for (const edge of step.after ?? []) {
                if (edge.from === s.id) {
                  delete edge.field;
                  delete edge.op;
                  delete edge.value;
                }
                if (step === s || edge.from === s.id) delete edge.bindings;
              }
            draw();
          };
          const box = section(
            row(
              name,
              kind,
              button("Remove", () => {
                steps.splice(i, 1);
                steps.forEach((t) => (t.after = t.after?.filter((e) => e.from !== s.id)));
                draw();
              }),
            ),
          );
          if (i) box.append(node("p", "Wait for selected predecessors. Leave unchecked to run in parallel."));
          for (const [j, parent] of steps.slice(0, i).entries()) {
            const link = input(
              s.id + parent.id,
              " " + (j + 1) + " · " + (parent.title || "Untitled"),
              "checkbox",
              false,
            );
            const tick = link.querySelector("input")!;
            const edge = s.after?.find((e) => e.from === parent.id);
            tick.checked = !!edge;
            tick.onchange = () => {
              s.after = (s.after ?? []).filter((e) => e.from !== parent.id);
              if (tick.checked) s.after.push({ from: parent.id });
              draw();
            };
            const parts = row(link);
            box.append(parts);
            if (!edge || parent.kind !== "protocol") continue;
            async function catalog(step: Step) {
              if (!fields.has(step.id)) {
                const key = step.protocol_id,
                  version = step.version;
                const res = await ctx.invokeCommand<{ ir: { fields: { vars: Field[] } } }>("protocols.get", {
                  project_id,
                  protocol_id: key,
                  version,
                });
                if (key === step.protocol_id && version === step.version)
                  fields.set(step.id, res.result?.ir.fields.vars || []);
              }
              return fields.get(step.id) || [];
            }
            void (async () => {
              const vars = await catalog(parent);
              const scalar = vars.filter(
                (f) => f.kind === "scalar" || /^airalogy\.core\/(decimal|integer|string|boolean|enum)$/.test(f.type_uri),
              );
              const field = select(
                "field",
                "Condition",
                [["", "Always"], ...scalar.map((f) => [f.id, f.label || f.id] as const)],
                edge.field,
              );
              const control = field.querySelector("select")!;
              control.onchange = () => {
                if (control.value) {
                  edge.field = control.value;
                  edge.op = "eq";
                } else {
                  delete edge.field;
                  delete edge.op;
                }
                delete edge.value;
                draw();
              };
              parts.append(field);
              if (edge.field) {
                const type = scalar.find((f) => f.id === edge.field)?.type_uri.split("/")[1];
                const numeric = type === "decimal" || type === "integer";
                const operators = select(
                  "op",
                  "Comparison",
                  numeric
                    ? [
                        ["eq", "= Equals"],
                        ["ne", "≠ Not equal"],
                        ["gt", "> Greater than"],
                        ["ge", "≥ At least"],
                        ["lt", "< Less than"],
                        ["le", "≤ At most"],
                      ]
                    : [
                        ["eq", "= Equals"],
                        ["ne", "≠ Not equal"],
                      ],
                  edge.op,
                );
                const op = operators.querySelector("select")!;
                op.onchange = () => (edge.op = op.value);
                const value = input(
                  "value",
                  type === "boolean" ? "true / false" : "Value",
                  numeric ? "number" : "text",
                  true,
                  String(edge.value ?? ""),
                );
                const v = value.querySelector("input")!;
                v.removeAttribute("min");
                v.oninput = () =>
                  (edge.value = numeric
                    ? v.valueAsNumber
                    : type === "boolean" && ["true", "false"].includes(v.value)
                      ? v.value === "true"
                      : v.value);
                parts.append(operators, value);
              }
              if (s.kind === "protocol") {
                const targets = await catalog(s);
                const bindings = details("Match input values");
                for (const src of vars) {
                  const options = targets.filter((f) => f.type_uri === src.type_uri);
                  if (!options.length) continue;
                  const field = select(
                    "target",
                    src.label || src.id,
                    [["", "Skip"], ...options.map((f) => [f.id, f.label || f.id] as const)],
                    edge.bindings?.[src.id],
                  );
                  const dest = field.querySelector("select")!;
                  dest.onchange = () => {
                    edge.bindings ??= {};
                    if (dest.value) edge.bindings[src.id] = dest.value;
                    else delete edge.bindings[src.id];
                  };
                  bindings.append(field);
                }
                parts.append(bindings);
              }
            })().catch((err) => parts.append(String(err)));
          }
          list.append(box);
        });
      }
      if (!steps.length) add();
      else draw();
      return form(
        latest ? "Publish new version" : "Publish workflow",
        (v) =>
          send("publish", { title: v.title, nodes: steps, workflow_id: def?.id, base_version: latest?.version }),
        input("title", "Workflow name", "text", true, latest?.title ?? "", "e.g. Sample QC & Review Pipeline"),
        list,
        button("+ Add step", add),
      );
    }
    if(!ctx.asOf) {
      const add = details("＋ New workflow", editor());
      add.open = false;
      body.append(add);
    }else if(!definitions.length)body.append(section(node("p",ctx.language?.preferences.ui==="zh-CN"?"此时没有可查看的工作流。":"No workflows available at this time.")));
    for (const def of definitions) {
      const latest = def.versions.at(-1)!;
      const versions = select(
        "version",
        "Version",
        def.versions.map((v) => [String(v.version), "v" + v.version]),
        String(latest.version),
      );
      const field = versions.querySelector("select")!;
      const preview = node("div");
      const edit = details("Edit as new version");
      edit.ontoggle = () => {
        if (edit.open && !edit.querySelector("form")) edit.append(editor(def));
      };
      const render = () => {
        const v = def.versions.find(v=>v.version===Number(field.value))!;
        preview.replaceChildren(
          ...v.nodes.map((s) =>
            row(
              node("mark", s.kind),
              s.title,
              s.version ? " · v" + s.version : "",
              node(
                "small",
                s.after?.length
                  ? "After " +
                      s.after
                        .map((e) => {
                          const parentTitle = v.nodes.find((n) => n.id === e.from)?.title || e.from;
                          return e.field ? `${parentTitle} (if ${e.field} ${e.op} ${String(e.value)})` : parentTitle;
                        })
                        .join(", ")
                  : "Start",
              ),
            ),
          ),
        );
      };
      field.onchange = render;
      render();
      body.append(
        section(
          node("h3", latest.title),
          preview,
          ctx.asOf ? versions : row(
            versions,
            button(
              "Start run",
              async () => {
                await send("start", { workflow_id: def.id, version: Number(field.value) }, "Runs");
              },
              true,
            ),
          ),
          ctx.asOf ? "" : edit,
        ),
      );
    }
  },
  false,
  {
    initialTab: "Runs",
    subtitle: (ctx) => ctx.language?.preferences.ui === "zh-CN"
      ? "按当时的工作流版本和已留存的执行记录还原各步骤进度。"
      : "Step progress is reconstructed from the workflow version and receipts available at this time.",
  },
);
