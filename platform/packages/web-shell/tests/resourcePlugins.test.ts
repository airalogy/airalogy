import { expect, it, vi } from "vitest";
import { ResourceGraph, type PluginPageContext, type ProjectResource } from "@airalogy/plugin-sdk-web";
import { pluginPageLoaders } from "virtual:airalogy-plugin-pages";
import gallery from "../../../../kernel/examples/resource-registers/gallery/plugin.manifest.json";
import { parseHashDeepLink } from "../src/composables/useShellNavigation.js";

function node(id: string, fields: Partial<ProjectResource>): ProjectResource {
  return { id, key: "demo:" + id, provider: "demo", title: id, category: "demo", ...fields };
}
it("resolves nested locations and connections without selecting ambiguous or circular targets", () => {
  const parent = (target: string) => [{ rel: "parent" as const, target }];
  const a = node("a", { anchors: ["A"], point: { latitude: 2, longitude: 3 } }),
    b = node("b", { anchors: ["B"], links: parent("A") }),
    c = node("c", { anchors: ["shared"], links: parent("B") }),
    d = node("d", { anchors: ["shared"], point: { latitude: 1, longitude: -2 } }),
    loop = node("loop", { anchors: ["loop"], links: parent("loop") }),
    route = node("route", {
      links: [
        { rel: "origin", target: "B" },
        { rel: "destination", target: "shared" },
      ],
    });
  const graph = new ResourceGraph({ items: [a, b, c, d, loop, route], unavailable: [] });
  expect(graph.location(c)).toBe(a);
  expect(graph.location(loop)).toBeUndefined();
  expect(graph.route(route)).toEqual([a, undefined]);
  expect(graph.related(c)).toEqual([b, d]);
  expect(graph.related(a)).toEqual([b]);
  expect(
    parseHashDeepLink("#collection?project=alpha&resource=" + encodeURIComponent(b.key)).params.resource,
  ).toBe(b.key);
});

function context(menuId: string, invokeCommand: PluginPageContext["invokeCommand"]): PluginPageContext {
  return {
    menuId,
    routePath: "/",
    orgId: "org",
    projectId: "blank",
    protocols: [],
    invokeCommand,
    notify: vi.fn(),
    uploadArtifact: vi.fn(),
    emitChanged: vi.fn(),
    getArtifactUrl: vi.fn(),
    navigateTo: vi.fn(),
  };
}
it("creates a gallery form from the example pack without loading an executable from it", async () => {
  const renderer = await pluginPageLoaders["@airalogy/plugin-facilities"]!();
  const command = vi.fn(async (op: string) => ({
    status: "executed",
    result:
      op === "resources.index"
        ? { items: [], unavailable: [] }
        : op === "facilities.list"
          ? { items: [], catalog: [], events: [] }
          : { entity_id: "g1" },
  }));
  const ctx = context("project_collection", command as PluginPageContext["invokeCommand"]);
  ctx.getExtensions = <T>(point: string) =>
    gallery.contributes.extensions
      .filter((e) => e.point === point)
      .map((e) => ({ ...e, plugin_id: gallery.id, data: e.data as T }));
  const el = document.createElement("div"),
    handle = renderer.default!.mount(el, ctx);
  try {
    const root = el.shadowRoot!;
    const button = (label: string) =>
      Array.from(root.querySelectorAll("button")).find((b) => b.textContent === label);
    await vi.waitFor(() => expect(button("Add Gallery")).toBeDefined());
    button("Add Gallery")!.click();
    for (const [name, value] of Object.entries({ name: "South", x: "1", y: "2", note: "Preparation" }))
      root.querySelector<HTMLInputElement>('input[name="' + name + '"]')!.value = value;
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() =>
      expect(command).toHaveBeenCalledWith(
        "facilities.append",
        expect.objectContaining({ kind: "gallery", project_id: "blank", x: 1, y: 2, name: "South" }),
      ),
    );
  } finally {
    handle.unmount();
  }
});

it("shows a stock category supplied by a pack with no equipment, map or location provider", async () => {
  const renderer = await pluginPageLoaders["@airalogy/plugin-inventory"]!();
  const command = vi.fn(async (op: string) => ({
    status: "executed",
    result: op === "resources.index" ? { items: [], unavailable: [] } : { items: [], events: [] },
  }));
  const ctx = context("project_prints", command as PluginPageContext["invokeCommand"]);
  ctx.getExtensions = <T>(point: string) =>
    point === "airalogy.inventory/lot-views"
      ? [
          {
            point,
            id: "prints",
            plugin_id: "example.prints",
            data: { slug: "prints", category: "consumable", label: "Art prints" } as T,
          },
        ]
      : [];
  const el = document.createElement("div"),
    handle = renderer.default!.mount(el, ctx);
  try {
    await vi.waitFor(() => expect(el.shadowRoot!.querySelector("h1")?.textContent).toBe("Art prints"));
    expect(command).toHaveBeenCalledWith("inventory.lots", { project_id: "blank", category: "consumable" });
    expect(command.mock.calls.map((c) => c[0]).sort()).toEqual(["inventory.lots", "resources.index"]);
  } finally {
    handle.unmount();
  }
});

it("opens the historical workflow on progress and hides unavailable mail state and actions", async () => {
  const at = { until: "2022-09-13T23:00:00.000Z", clock: "effective" as const };
  for (const slug of ["workflows", "correspondence"]) {
    const renderer = await pluginPageLoaders["@airalogy/plugin-" + slug]!();
    const command = vi.fn(async () => ({
      status: "ok",
      result: slug === "workflows" ? { definitions: [], runs: [] } : { items: [] },
    }));
    const ctx = context("project_" + slug, command as PluginPageContext["invokeCommand"]);
    const el = document.createElement("div");
    const handle = renderer.default!.mount(el, { ...ctx, asOf: at });
    try {
      const root = el.shadowRoot!;
      const expected = slug === "workflows" ? "No runs had started" : "Select a thread to read the messages.";
      await vi.waitFor(() => expect(root.textContent).toContain(expected));
      expect(root.textContent).not.toMatch(/Compose Draft|Import .eml|New workflow|Start run|Unread|Drafts \(/);
      expect(root.querySelector("form")).toBeNull();
      expect(command).toHaveBeenCalledTimes(1);
    } finally {
      handle.unmount();
    }
  }
});

it("keeps timeline selection on refresh and discards stale project responses after navigation and unmount", async () => {
  const renderer = await pluginPageLoaders["@airalogy/plugin-timeline"]!();
  const pending: Array<(name: string) => void> = [];
  const command = vi.fn((operation: string) => {
    if (operation !== "timeline.get_agenda") return Promise.resolve({ result: {} });
    return new Promise(resolve => pending.push(title => resolve({ result: {
      scheduled_runs: [], checkpoints: [], cohorts: [],
      federated_events: [{ event_id: "id", at: "2024-03-12T15:30:00Z", title, source_title: "Records" }],
      summary: { overdue: 0, due_today: 0, upcoming_14d: 0, planned_runs: 0, active_cohorts: 0, federated_count: 1 },
    } })));
  });
  const ctx = context("project_timeline", command as PluginPageContext["invokeCommand"]);
  const el = document.createElement("div");
  const handle = renderer.default!.mount(el, ctx);
  const root = el.shadowRoot!;
  const click = (id: string) => root.querySelector<HTMLButtonElement>('[data-testid="' + id + '"]')!.click();
  const refresh = () => [...root.querySelectorAll("button")].find(b => b.textContent === "Refresh")!.click();
  try {
    handle.update({ ...ctx, projectId: "next" });
    pending[1]!("Current");
    await vi.waitFor(() => expect(root.textContent).toContain("Current"));
    pending[0]!("Stale");
    await new Promise(resolve => setTimeout(resolve, 0));
    click("timeline-tab-cohorts");
    expect(root.textContent).not.toContain("Stale");
    root.querySelector<HTMLButtonElement>(".tl-mile-pin")!.click();
    click("tl-axis-zoom-day");
    expect(root.querySelector(".tl-mile-pin.is-selected")?.textContent).toContain("Current");
    refresh();
    pending[2]!("Updated");
    await vi.waitFor(() => expect(root.querySelector(".tl-mile-pin.is-selected")?.textContent).toContain("Updated"));
    handle.update({ ...ctx, projectId: "third" });
    expect(root.textContent).not.toContain("Updated");
    pending[3]!("Third");
    await vi.waitFor(() => expect(root.textContent).toContain("Third"));
    expect(root.querySelector(".tl-mile-pin.is-selected")).toBeNull();
    refresh();
  } finally {
    handle.unmount();
  }
  pending[4]!("Unmounted");
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(root.textContent).not.toContain("Unmounted");
  expect(ctx.notify).not.toHaveBeenCalled();
});
