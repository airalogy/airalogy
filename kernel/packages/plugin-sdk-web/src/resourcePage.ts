import { domEl, mountInShadowDom, type DomPageDefinition, type PluginPageContext } from "./registry.js";
import { PROJECT_PAGE_CSS, humanizePluginError } from "./projectPage.js";
import { ResourceGraph } from "./resources.js";
import { css } from "./resourceStyle.js";
import type { ResourceIndex, ProjectResource } from "@airalogy/spec";
type Pin = { record_id: string; revision: number; digest: string; title: string };
type View = { menu_id: string; label: string; label_zh?: string; applies: "located" | "any" | "provide_points" };
type Listing<T> = {
  id: (r: T) => string;
  title: (r: T) => string;
  subtitle: (r: T) => string;
  group?: (r: T) => string;
  describe: (side: HTMLElement, r: T) => void;
};
function controls(root: HTMLElement, ctx: PluginPageContext) {
  const doc = root.ownerDocument;
  const t = (en: string, zh?: string) => (ctx.language?.preferences.ui === "zh-CN" && zh ? zh : en);
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") =>
    domEl(doc, tag, { className, text });
  function button(name: string, run: () => void, cls = "") {
    const b = el("button", name, cls);
    b.type = "button";
    b.onclick = run;
    return b;
  }

  async function read<T>(op: string, args: Record<string, unknown> = {}) {
    const r = await ctx.invokeCommand<T>(op, { project_id: ctx.projectId, ...args });
    if (!r.result) throw Error(t("Check access to this project.", "请检查项目权限。"));
    return r.result;
  }

  const paper = (node: HTMLElement, meta: Record<string, unknown>) => {
    if (typeof meta.source === "string" && typeof meta.artifact_id === "string") {
      const id = meta.artifact_id;
      node.append(
        button(t("Source", "原文") + " · " + meta.source + " ↗", () => ctx.openEvidence?.(id), "f-link f-line"),
      );
    }
  };
  function proof(node: HTMLElement, p: Partial<Pin>) {
    if (!p.record_id || !p.revision || !p.digest) return;
    const box = el("div"),
      b = button(
        (p.title ?? t("View linked record", "查看领用记录")) + " · v" + p.revision,
        async () => {
          if (box.childNodes.length) {
            box.replaceChildren();
            b.setAttribute("aria-expanded", "false");
            return;
          }
          b.setAttribute("aria-expanded", "true");
          box.append(el("small", t("Verifying…", "核验中…")));
          try {
            const r = await read<{
              chain_verified: boolean;
              revisions: {
                revision: number;
                integrity: { revision_digest: string };
                data: Record<string, unknown>;
              }[];
            }>("records.list_revisions", { record_id: p.record_id });
            const rev = r.revisions.find((x) => x.revision === p.revision);
            if (!r.chain_verified || !rev || rev.integrity.revision_digest !== p.digest)
              throw Error(t("Could not verify the cited revision.", "未能验证所引版本。"));
            if (!box.childNodes.length) return;
            box.replaceChildren(el("small", t("Verified", "已核验") + " · " + p.record_id));
            const list = el("dl", "", "f-info");
            for (const [k, v] of Object.entries(rev.data))
              list.append(el("dt", k), el("dd", typeof v === "object" ? JSON.stringify(v) : String(v)));
            box.append(list);
          } catch (e) {
            box.replaceChildren(el("small", humanizePluginError(e), "f-error"));
          }
        },
        "f-link f-line",
      );
    b.setAttribute("aria-expanded", "false");
    node.append(b, box);
  }
  function replay(line: HTMLElement, at: string) {
    if (!Number.isFinite(Date.parse(at))) return;
    line.append(
      button(
        t("View project at this time", "回看此刻的项目") + " ↗",
        () => ctx.navigateTo?.({ view: "project_history", at: new Date(at).toISOString() }),
        "f-link f-line",
      ),
    );
  }

  const info = (side: HTMLElement, fields: [string, string | undefined][]) => {
    const list = el("dl", "", "f-info");
    for (const [k, v] of fields) if (v) list.append(el("dt", k), el("dd", v));
    side.append(list);
  };

  return { t, el, button, read, paper, proof, replay, info };
}
export type ResourcePage = ReturnType<typeof controls> & {
  ctx: PluginPageContext;
  root: HTMLElement;
  graph: ResourceGraph;
  focus: string;
  heading: (name: string, description: string, simulated: boolean) => HTMLElement;
  related: (side: HTMLElement, n?: ProjectResource) => void;
  list: <T>(rows: T[], options: Listing<T>) => void;
  editor: (mount: (finish: (id?: string) => void) => () => void) => void;
  refresh: (id?: string) => void;
};
/** Common renderer lifecycle. A failed optional resource source does not block local editing. */
export function resourcePage<T>(
  path: string,
  load: (ui: ReturnType<typeof controls>, ctx: PluginPageContext) => Promise<T>,
  render: (ui: ResourcePage, data: T) => void,
  styles = "",
): DomPageDefinition {
  return {
    contract: "dom-mount-v1",
    routePath: "/projects/:projectId/" + path,
    mount(container, initial) {
      const shadow = mountInShadowDom(container, PROJECT_PAGE_CSS + css + styles, () => {}),
        root = shadow.mountPoint;
      let ctx = initial,
        focus = ctx.resourceId ?? "",
        stopped = false,
        stamp = 0,
        cleanup: (() => void) | undefined;
      const reset = () => {
        cleanup?.();
        cleanup = undefined;
        root.replaceChildren();
      };
      function refresh(id?: string) {
        if (id) focus = id;
        void start();
      }
      async function start() {
        const count = ++stamp;
        reset();
        const ui = controls(root, ctx),
          { read, t, el, button } = ui;
        root.append(el("p", t("Loading…", "正在载入…")));
        try {
          const [data, index] = await Promise.all([
            load(ui, ctx),
            read<ResourceIndex>("resources.index").catch(() => ({ items: [], unavailable: ["resources.index"] })),
          ]);
          if (stopped || stamp !== count) return;
          const graph = new ResourceGraph(index);
          reset();
          const page: ResourcePage = {
            ...ui,
            graph,
            root,
            ctx,
            focus,
            refresh,
            heading(name, description, simulated) {
              const header = el("header"),
                intro = el("div"),
                tools = el("div", "", "f-tools");
              intro.append(el("h1", name), el("p", description));
              tools.append(
                button(t("Time Machine", "时间机器") + " ↗", () => ctx.navigateTo?.({ view: "project_history" })),
                button(t("Refresh", "刷新"), () => refresh()),
              );
              header.append(intro, tools);
              root.append(header);
              if (simulated)
                root.append(
                  el(
                    "p",
                    t(
                      "Includes simulated entries. Check each entry for its source.",
                      "包含模拟条目，来源以各条目标注为准。",
                    ),
                    "f-note",
                  ),
                );
              if (graph.unavailable.length)
                root.append(
                  el(
                    "p",
                    t("Some linked resources are unavailable. ", "部分关联资源不可用。 ") +
                      graph.unavailable.join(" · "),
                    "f-warn",
                  ),
                );
              return tools;
            },
            editor(mount) {
              reset();
              cleanup = mount((id) => {
                if (id) refresh(id);
                else {
                  reset();
                  render(page, data);
                }
              });
            },
            related(side, n) {
              if (!n) return;
              const views = ctx.getExtensions?.<View>("airalogy.core/resource-views") ?? [];
              const located = graph.location(n) || graph.route(n).some(Boolean);
              for (const { data: v } of views) {
                if (
                  v.applies === "provide_points" ||
                  v.menu_id === ctx.menuId ||
                  !ctx.projectMenus?.includes(v.menu_id) ||
                  (v.applies === "located" && !located)
                )
                  continue;
                side.append(
                  button(
                    t(v.label, v.label_zh) + " ↗",
                    () => ctx.navigateTo?.({ view: v.menu_id, resourceId: n.key }),
                    "f-link f-line",
                  ),
                );
              }
              const nodes = graph.related(n);
              if (!nodes.length) return;
              side.append(el("h3", t("Related resources", "关联资源") + " · " + nodes.length));
              for (const target of nodes) {
                const text = [
                  t(target.category, target.label_zh),
                  target.title,
                  t(target.state ?? "", target.state_zh),
                ]
                  .filter(Boolean)
                  .join(" · ");
                side.append(
                  target.menu_id && ctx.projectMenus?.includes(target.menu_id)
                    ? button(
                        text + " ↗",
                        () => ctx.navigateTo?.({ view: target.menu_id!, resourceId: target.id }),
                        "f-link f-line",
                      )
                    : el("p", text),
                );
              }
            },
            list<TItem>(rows: TItem[], options: Listing<TItem>) {
              const bar = el("div", "", "f-bar"),
                input = el("input"),
                nav = el("nav"),
                book = el("section", "", "f-book"),
                list = el("div", "", "f-index"),
                side = el("div", "", "f-side");
              input.type = "search";
              input.placeholder = t("Search by name, location or code…", "搜索名称、地点或编号…");
              let group = "";
              const groups = options.group ? [...new Set(rows.map(options.group))] : [];
              function display() {
                list.replaceChildren();
                side.replaceChildren();
                nav.replaceChildren();
                const q = input.value.trim().toLowerCase(),
                  visible = rows.filter(
                    (row) =>
                      (!group || options.group?.(row) === group) &&
                      (options.title(row) + " " + options.subtitle(row)).toLowerCase().includes(q),
                  );
                if (groups.length > 1)
                  for (const g of ["", ...groups]) {
                    const btn = button(g || t("All", "全部"), () => {
                      group = g;
                      display();
                    });
                    btn.setAttribute("aria-pressed", String(g === group));
                    nav.append(btn);
                  }
                const chosen = visible.find((row) => options.id(row) === focus) ?? visible[0];
                if (!chosen) {
                  list.append(
                    el(
                      "p",
                      rows.length ? t("No matches.", "没有符合条件的条目。") : t("No entries yet.", "暂无条目。"),
                      "f-entry",
                    ),
                  );
                  return;
                }
                focus = options.id(chosen);
                page.focus = focus;
                let active: HTMLElement | undefined;
                for (const row of visible) {
                  const btn = button(
                    "",
                    () => {
                      focus = options.id(row);
                      display();
                    },
                    "f-item",
                  );
                  btn.setAttribute("aria-current", String(row === chosen));
                  btn.append(el("strong", options.title(row)), el("small", options.subtitle(row)));
                  list.append(btn);
                  if (row === chosen) active = btn;
                }
                if (active) {
                  const offset = active.getBoundingClientRect().top - list.getBoundingClientRect().top;
                  if (offset < 0 || offset + active.offsetHeight > list.clientHeight) list.scrollTop += offset;
                }
                side.scrollTop = 0;
                options.describe(side, chosen);
              }
              bar.append(input, nav);
              book.append(list, side);
              root.append(bar, book);
              input.oninput = display;
              display();
            },
          };
          render(page, data);
        } catch (error) {
          if (stopped || stamp !== count) return;
          root.replaceChildren(
            el("p", humanizePluginError(error), "f-error"),
            button(t("Retry", "重试"), () => refresh()),
          );
        }
      }
      refresh();
      return {
        update(next) {
          const reload =
            next.orgId !== ctx.orgId ||
            next.projectId !== ctx.projectId ||
            next.menuId !== ctx.menuId ||
            next.resourceId !== ctx.resourceId ||
            next.capabilities?.role !== ctx.capabilities?.role ||
            next.language?.preferences.ui !== ctx.language?.preferences.ui;
          ctx = next;
          if (reload) {
            focus = next.resourceId ?? "";
            refresh();
          }
        },
        unmount() {
          stopped = true;
          stamp++;
          reset();
          shadow.cleanup();
        },
      };
    },
  };
}
