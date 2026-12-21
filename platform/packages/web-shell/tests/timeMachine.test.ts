import { mount, flushPromises } from "@vue/test-utils";
import { it, expect, vi } from "vitest";
import { invokeCommand } from "../src/api.js";
import { worldUrl } from "../src/world.js";
import { timeWheel } from "../src/utils/timeWheel.js";
import WorldBar from "../src/components/WorldBar.vue";
import WorldRuler from "../src/components/WorldRuler.vue";
import { previousDates, shiftDay, timeScale } from "../src/utils/timeScale.js";
import TimeMachineView from "../src/views/TimeMachineView.vue";
import { parseHashDeepLink } from "../src/composables/useShellNavigation.js";

vi.mock("../src/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api.js")>()),
  invokeCommand: vi.fn(),
}));

it("rewinds a record deep link and drops editing intent on both transitions", () => {
  const time = { until: "2022-04-03T12:25:00.000Z", clock: "effective" as const };
  const then = new URL(
    worldUrl("http://localhost/?lang=zh#records?protocol=guide&record=rev&mode=revise", time, "lab", "p1"),
  );
  expect(Object.fromEntries(then.searchParams)).toEqual({
    lang: "zh",
    asOf: time.until,
    clock: "effective",
    lab: "lab",
  });
  expect(then.hash).toBe("#records?protocol=guide&record=rev&project=p1");
  const other = new URL(worldUrl(then.href, time, "second", "p2", "labs"));
  expect(other.searchParams.get("lab")).toBe("second");
  expect(other.hash).toBe("#labs?project=p2");
  const now = new URL(worldUrl(then.href + "&mode=revise", undefined, "lab", "p1"));
  expect(now.search).toBe("?lang=zh");
  expect(now.hash).toBe(then.hash);
});

it("keeps the actual UTC instant visible while editing a pending jump", async () => {
  const time = { until: "2022-04-03T12:25:00.000Z", clock: "effective" as const };
  const wrapper = mount(WorldBar, { props: { time, lab: "lab", project: "p1" } });
  try {
    const input = wrapper.get("input");
    expect(input.element.value).toBe("2022-04-03T12:25");
    expect(wrapper.find('[data-testid="return-live"]').exists()).toBe(true);
    await input.setValue("2022-04-04T09:15");
    expect(wrapper.text()).toContain("2022-04-03 12:25");
    await input.setValue("2999-01-01T00:00");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
  } finally {
    wrapper.unmount();
  }
});

it("opens the linked UTC event, matches historical names across roles and preserves the cutoff on clock switch", async () => {
  const at = "2022-09-13T15:00:00.000Z";
  const project_id = "p1";
  const link = parseHashDeepLink("#history?project=p1&at=" + encodeURIComponent(at));
  expect(link.params.at).toBe(at);
  const query = vi.mocked(invokeCommand);
  const data = {
    until: at,
    items: [],
    matched: 0,
    admin: true,
    lab_projects: [],
    summary: { total: 0, states: {} },
    frames: [
      {
        kind: "member",
        action: "baseline",
        entity_id: "usr_x",
        occurred_at: at,
        document: { role: "researcher", member_name: null },
      },
      {
        kind: "principal",
        action: "baseline",
        entity_id: "usr_x",
        occurred_at: at,
        document: { stewardship: "participant", display_name: "Li" },
      },
    ],
    streams: [
      {
        title: "Logistics",
        available: true,
        changes: [],
        items: [{ at, name: "Field package", id: "L", state: "held" }],
      },
    ],
  };
  query
    .mockResolvedValueOnce({ status: "ok", result: data })
    .mockResolvedValueOnce({ status: "ok", result: { ...data, frames: [], streams: [] } });
  const wrapper = mount(TimeMachineView, { props: { projectId: project_id, initialTime: link.params.at } });
  try {
    await flushPromises();
    expect(query).toHaveBeenCalledWith(
      "history.inspect",
      expect.objectContaining({ until: at, project_id, clock: "effective", include_sources: true }),
    );
    expect(wrapper.get(".tm-event.current").text()).toContain("Field package");
    const tabs = wrapper.findAll('[role="tablist"]');
    await tabs.at(-1)!.findAll('[role="tab"]')[1]!.trigger("click");
    expect(wrapper.findAll(".tm-person strong").map((e) => e.text())).toEqual(["Li"]);
    expect(wrapper.text()).not.toContain("usr_x");
    await tabs[0]!.findAll('[role="tab"]')[1]!.trigger("click");
    await flushPromises();
    expect(query).toHaveBeenLastCalledWith(
      "history.inspect",
      expect.objectContaining({ until: at, clock: "recorded" }),
    );
    expect(wrapper.findAll(".tm-person")).toHaveLength(0);
  } finally {
    wrapper.unmount();
  }
});

it("keeps a distant era legible and uses UTC calendar boundaries, including leap days", () => {
  const now = new Date("2026-04-06T11:55:01.000Z");
  const old = timeScale(now, new Date("1856-09-19T09:15Z"), "1854-06-01");
  expect(old.ticks[0]?.year).toBe(1854);
  expect(old.months).toBeLessThan(60);
  const long = timeScale(now, new Date("2024-02-20T10:12Z"), "1854-06-01");
  expect(long.ticks.length).toBeLessThan(130);
  expect(long.endOfMonth(long.selected).toISOString()).toBe("2024-02-29T23:59:59.999Z");
  expect(long.endOfMonth(long.months)).toEqual(now);
  expect(shiftDay(new Date("2024-03-01T00:00:00.002Z"), -1).toISOString()).toBe("2024-02-29T00:00:00.002Z");
});

it("orders the stack by earlier activity days, falling back to the calendar when no index exists", () => {
  const at = new Date("2022-09-13T08:15:00.000Z");
  expect(
    previousDates(at, ["2022-09-13", "2022-08-01", "2022-09-12", "2022-09-12", "2022-10-05"], 4).map((date) =>
      date.toISOString(),
    ),
  ).toEqual(["2022-09-12T23:59:59.999Z", "2022-08-01T23:59:59.999Z"]);
  expect(previousDates(at, [], 2)).toEqual([shiftDay(at, -1), shiftDay(at, -2)]);
});

it("previews dates before committing a single jump by keyboard or dragging", async () => {
  const now = new Date("2024-07-15T09:20:00.000Z");
  const wrapper = mount(WorldRuler, {
    props: { now, focus: new Date("2024-03-01T02:12Z"), first: "2022-03-03", historical: true },
  });
  try {
    const rail = wrapper.get('[role="slider"]');
    const key = (key: string) => rail.trigger("keydown", { key });
    await key("ArrowUp");
    await key("Escape");
    await key("Enter");
    expect(wrapper.emitted("jump")).toBeUndefined();
    await key("ArrowUp");
    await key("Enter");
    expect(wrapper.emitted("jump")).toEqual([[new Date("2024-02-29T23:59:59.999Z")]]);
    vi.spyOn(rail.element, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 120, 600));
    await rail.trigger("pointerdown", { pointerId: 1, button: 0, clientY: 20 });
    await rail.trigger("pointermove", { pointerId: 1, clientY: 120 });
    expect(wrapper.emitted("jump")).toHaveLength(1);
    await rail.trigger("pointerup", { pointerId: 1, clientY: 620 });
    expect(wrapper.emitted("jump")?.[1]).toEqual([now]);
  } finally {
    wrapper.unmount();
  }
});

it("keeps the historical workspace isolated from live activity and only emits a comparison request in the live chooser", async () => {
  const query = vi.mocked(invokeCommand);
  query.mockClear();
  const time = { until: "2022-04-03T12:25:00.000Z", clock: "recorded" as const };
  const replay = mount(WorldBar, { props: { time, lab: "lab", project: "p1", canInspect: true } });
  expect(replay.find(".time-inspect").exists()).toBe(false);
  expect(query).not.toHaveBeenCalled();
  replay.unmount();
  query.mockResolvedValueOnce({
    status: "ok",
    result: { summary: { earliest: "2019-01-04", latest: "2022-02-03" }, items: [{ at: "2022-02-03T06:01Z" }] },
  });
  const live = mount(WorldBar, { props: { lab: "lab", project: "p1", canInspect: true } });
  try {
    await flushPromises();
    expect(query).toHaveBeenCalledTimes(1);
    expect(live.get(".time-stack").text()).toContain("2022");
    await live.get(".time-inspect").trigger("click");
    expect(live.emitted("inspect")).toHaveLength(1);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(live.emitted("close")).toHaveLength(1);
  } finally {
    live.unmount();
  }
});

it("promotes an already loaded historical document, retains the module and reverses to the exact cutoff", async () => {
  const time = { until: "2020-08-20T14:35:42.024Z", clock: "effective" as const };
  const original = location.href;
  const hash = "#correspondence?project=p1";
  history.replaceState(null, "", worldUrl(location.origin + "/" + hash, time, "lab", "p1"));
  const wrapper = mount(WorldBar, { props: { time, lab: "lab", project: "p1", viewer: "user" } });
  const pane = (n: number) => wrapper.get(`[data-depth="${n}"] iframe`).element;
  const notify = async (el: Element) => {
    el.dispatchEvent(
      new CustomEvent("world-page", {
        detail: {
          lab: "lab",
          project: "p1",
          hash,
          dates: ["2020-06-24", "2020-03-18", "2020-03-16", "2019-11-04"],
        },
      }),
    );
    await flushPromises();
  };
  try {
    const start = pane(0);
    await notify(start);
    const older = pane(1);
    expect(older.hasAttribute("inert")).toBe(true);
    await notify(older);
    expect(wrapper.findAll("iframe")).toHaveLength(3);
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
    await flushPromises();
    expect(pane(0)).toBe(older);
    expect(older.hasAttribute("inert")).toBe(false);
    expect(pane(-1)).toBe(start);
    expect(start.hasAttribute("inert")).toBe(true);
    expect(location.hash).toBe(hash);
    expect(new URL(location.href).searchParams.get("asOf")).toBe("2020-06-24T23:59:59.999Z");
    expect(wrapper.findAll("iframe")).toHaveLength(4);
    for (const frame of wrapper.findAll("iframe")) {
      const url = new URL(frame.attributes("src")!);
      expect(url.hash).toBe(hash);
      expect(url.origin).toBe(location.origin);
      expect(url.searchParams.get("clock")).toBe("effective");
      expect(url.searchParams.get("lab")).toBe("lab");
    }
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
    await flushPromises();
    expect(pane(0)).toBe(start);
    expect(new URL(location.href).searchParams.get("asOf")).toBe(time.until);
  } finally {
    wrapper.unmount();
    history.replaceState(null, "", original);
  }
});

it("keeps wheel scrolling inside a long page and protects zoom, form controls and horizontal gestures", () => {
  const step = vi.fn();
  const scroll = timeWheel(step);
  const pane = document.createElement("div");
  pane.style.overflowY = "auto";
  Object.defineProperties(pane, { scrollHeight: { value: 800 }, clientHeight: { value: 200 } });
  const input = document.createElement("input");
  pane.appendChild(input);
  document.body.append(pane);
  pane.addEventListener("wheel", scroll);
  const send = (deltaY: number, opts: WheelEventInit = {}, node: Element = pane) => {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY, ...opts });
    // happy-dom omits modifier keys on WheelEvent.
    if (opts.ctrlKey) Object.defineProperty(event, "ctrlKey", { value: true });
    return node.dispatchEvent(event);
  };
  try {
    expect(send(100)).toBe(true);
    expect(send(-100, { ctrlKey: true })).toBe(true);
    expect(send(-100, { deltaX: 120 })).toBe(true);
    expect(send(-100, {}, input)).toBe(true);
    expect(step).not.toHaveBeenCalled();
    expect(send(-20)).toBe(false);
    send(-24);
    send(-56);
    expect(step.mock.calls).toEqual([[-1]]);
    send(80);
    expect(step.mock.calls).toEqual([[-1], [1]]);
    expect(send(-100, {}, input)).toBe(true);
  } finally {
    pane.remove();
  }
});

it("opens the selected preview in place, protects normal page scrolling and restores the stack", async () => {
  const time = { until: "2025-07-13T23:59:59.999Z", clock: "effective" as const };
  const original = location.href;
  const hash = "#overview?project=p1";
  history.replaceState(null, "", worldUrl(location.origin + "/" + hash, time, "lab", "p1"));
  const wrapper = mount(WorldBar, { props: { time, lab: "lab", viewer: "user" } });
  const front = () => wrapper.get('[data-depth="0"] iframe').element;
  async function report(el: Element, route: string) {
    el.dispatchEvent(
      new CustomEvent("world-page", {
        detail: {
          lab: "lab",
          project: "p1",
          hash: route,
          dates: ["2025-04-28", "2025-04-25", "2025-04-23"],
        },
      }),
    );
    await flushPromises();
  }
  try {
    await report(front(), hash);
    const preview = wrapper.get('[data-depth="1"] iframe').element;
    await report(preview, hash);
    await wrapper.get('[data-depth="1"] button').trigger("click");
    await flushPromises();
    expect(wrapper.findAll("iframe")).toHaveLength(1);
    expect(front()).toBe(preview);
    expect(front().hasAttribute("inert")).toBe(false);
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    expect(wrapper.get(".time-instant time").attributes("datetime")).toBe("2025-04-28T23:59:59.999Z");
    expect(new URL(location.href).searchParams.get("timeView")).toBe("workspace");
    expect(new URL(front().getAttribute("src")!).searchParams.has("timeView")).toBe(false);
    const mail = "#correspondence?project=p1";
    await report(preview, mail);
    const currentUrl = location.href;
    expect(location.hash).toBe(mail);
    expect(new URL(currentUrl).searchParams.get("timeView")).toBe("workspace");
    for (const deltaY of [-130, 120]) {
      expect(window.dispatchEvent(new WheelEvent("wheel", { deltaY, cancelable: true }))).toBe(true);
    }
    await flushPromises();
    expect(location.href).toBe(currentUrl);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(front()).toBe(preview);
    expect(wrapper.find('[role="slider"]').exists()).toBe(true);
    expect(new URL(location.href).searchParams.has("timeView")).toBe(false);
    expect(location.hash).toBe(mail);
    expect(new URL(wrapper.get('[data-depth="-1"] iframe').attributes("src")!).searchParams.get("asOf")).toBe(
      time.until,
    );
    await wrapper.get('[data-testid="enter-time"]').trigger("click");
    expect(front()).toBe(preview);
    expect(location.href).toBe(currentUrl);
    await wrapper.get('[data-testid="browse-time"]').trigger("click");
    expect(front()).toBe(preview);
  } finally {
    wrapper.unmount();
    history.replaceState(null, "", original);
  }
});

it("opens precise selections and clears the presentation mode on return to now", async () => {
  const original = location.href;
  const time = { until: "2022-05-13T09:15:15.125Z", clock: "recorded" as const };
  const at = "2021-03-18T14:35:42.024Z";
  const hash = "#records?protocol=guide&record=r1&project=p1";
  history.replaceState(null, "", worldUrl(location.origin + "/?lang=zh" + hash, time, "lab", "p1"));
  const wrapper = mount(WorldBar, { props: { time, lab: "lab" } });
  try {
    await wrapper.get("input").setValue(at.slice(0, -1));
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.get(".time-instant").text()).toContain("14:35:42.024 UTC");
    expect(Object.fromEntries(new URL(location.href).searchParams)).toEqual({
      lang: "zh",
      asOf: at,
      clock: "recorded",
      lab: "lab",
      timeView: "workspace",
    });
    expect(location.hash).toBe(hash);
    expect(worldUrl(location.href, undefined, "lab", "p1")).toBe(location.origin + "/?lang=zh" + hash);
  } finally {
    wrapper.unmount();
    history.replaceState(null, "", original);
  }
});

it("restores a workspace link and opens a month selected on the timeline", async () => {
  const original = location.href;
  const at = "2021-03-18T14:35:42.024Z";
  const time = { until: at, clock: "recorded" as const };
  const hash = "#records?protocol=guide&record=r1&project=p1";
  history.replaceState(
    null,
    "",
    worldUrl(location.origin + "/" + hash, time, "lab", "p1", undefined, "workspace"),
  );
  const reopened = mount(WorldBar, { props: { time, lab: "lab" } });
  try {
    expect(reopened.findAll("iframe")).toHaveLength(1);
    expect(reopened.get(".time-instant time").attributes("datetime")).toBe(at);
    const restored = new URL(reopened.get("iframe").attributes("src")!);
    expect(restored.hash).toBe(hash);
    expect(restored.searchParams.get("asOf")).toBe(at);
    expect(restored.searchParams.has("timeView")).toBe(false);
    await reopened.get('[data-testid="browse-time"]').trigger("click");
    await reopened.get('[role="slider"]').trigger("keydown", { key: "ArrowUp" });
    await reopened.get('[role="slider"]').trigger("keydown", { key: "Enter" });
    expect(reopened.get(".time-instant time").attributes("datetime")).toBe("2021-02-28T23:59:59.999Z");
  } finally {
    reopened.unmount();
    history.replaceState(null, "", original);
  }
});
