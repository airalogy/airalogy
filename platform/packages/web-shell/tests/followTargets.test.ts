import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearPoint, editingOnPage, findLandmark, focusAt, followDirectory, locateTarget, registerFollowGrid } from "../src/utils/followTargets.js";

let stage: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = `<div data-aira-view="project_protocols" data-aira-project-id="p">
    <main class="page-container"><div class="view-stage" data-follow-view="project_protocols">
      <section data-aira-protocol-id="s" data-aira-protocol-version="2.0"></section>
    </div></main></div>`;
  stage = document.querySelector("section")!;
  const box = new DOMRect(32, 100, 100, 24);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([box] as unknown as DOMRectList);
  let hit: HTMLElement;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    hit = this;
    return box;
  });
  vi.spyOn(document, "elementFromPoint").mockImplementation(() => hit);
});
afterEach(() => {
  clearPoint();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});
function hit(el: HTMLElement, view = "project_protocols") {
  let focus;
  el.addEventListener("click", e => { focus = focusAt(e, view); }, {once: true});
  el.dispatchEvent(new MouseEvent("click", {composed: true, bubbles: true}));
  return focus;
}

it("points at the deepest annotated field without reading the user's value or hidden text", () => {
  stage.innerHTML = `<div data-step-id="one"><div data-field-id="volume" data-follow-label="Volume">
    <input value="personal value"><input type="password"><span data-private>private</span></div></div>`;
  const input = stage.querySelector("input")!;
  expect(hit(input)).toEqual({view_id: "project_protocols", target_ref: "field:volume", label: "Volume",
    protocol_id: "s", protocol_version: "2.0", record_id: undefined});
  expect(hit(stage.querySelectorAll("input")[1]!)).toBeUndefined();
  expect(hit(stage.querySelector("span")!)).toBeUndefined();
  input.focus();
  expect(editingOnPage()).toBe(true);
  expect(hit(stage.querySelector("div")!)).toMatchObject({target_ref:"step:one"});
});

it("round-trips exact shadow widget and canvas references, skipping ambiguous and private targets", () => {
  const root = stage.attachShadow({mode: "open"});
  root.innerHTML = '<div data-canvas-entry-id="a.b"><button>Click</button></div>';
  expect(hit(root.querySelector("button")!)).toMatchObject({target_ref:"field:a.b"});
  expect(findLandmark("field:a.b")).toBe(root.firstElementChild);
  expect(findLandmark("field:a.b] *")).toBeUndefined();
  const other = document.createElement("div");
  other.dataset.fieldId = "a.b";
  stage.parentElement!.append(other);
  expect(findLandmark("field:a.b")).toBeUndefined();
  stage.setAttribute("data-private", "");
  expect(findLandmark("field:a.b")).toBe(other);
});

it("uses stable record and column identifiers across table sorting and a teleported notebook", () => {
  stage.innerHTML = '<div class="ag-records-shell"><div row-id="rec1"><div col-id="var_count">99</div></div></div>';
  const cell = stage.querySelector<HTMLElement>("[col-id]")!;
  expect(hit(cell, "project_records")).toMatchObject({record_id:"rec1",target_ref:"cell:rec1:count"});
  expect(findLandmark("cell:rec1:count")).toBe(cell);
  document.body.insertAdjacentHTML("beforeend", '<div class="drawer-panel" data-follow-record="rec1" data-aira-record-id="rec1"><span data-field-id="count">99</span></div>');
  const drawerField = document.querySelector("span")!;
  expect(hit(drawerField,"project_records")).toBeUndefined();
  stage.dataset.airaRecordId = "rec1";
  expect(hit(drawerField,"project_records")).toMatchObject({record_id:"rec1",target_ref:"field:count"});
  expect(findLandmark("field:count")).toBe(drawerField);
  expect(findLandmark("cell:rec1:count")).toBeUndefined();
});

it("waits for a matching version and a delayed widget, does not take input focus and cancels stale requests", async () => {
  stage.innerHTML = '<div data-field-id="slope"><input></div>';
  const node = stage.firstElementChild as HTMLElement;
  const target = { view_id:"project_protocols", protocol_id:"s", protocol_version:"3.0", project_id:"p",
    deep_link:"#protocols", label:"Slope", cue:{kind:"highlight" as const, tone:"info" as const, message:"Slope", target_ref:"field:slope"} };
  const controller = new AbortController();
  const pending = locateTarget(target, controller.signal);
  await new Promise(resolve => setTimeout(resolve, 110));
  expect(node.dataset.followPoint).toBeUndefined();
  stage.dataset.airaProtocolVersion = "3.0";
  stage.dataset.followReady = "false";
  await new Promise(resolve => setTimeout(resolve, 110));
  expect(node.dataset.followPoint).toBeUndefined();
  stage.dataset.followReady = "true";
  expect(await pending).toBe(true);
  expect(node.dataset.followPoint).toBe("true");
  expect(document.activeElement).not.toBe(node.firstElementChild);
  clearPoint();
  expect(node.dataset.followPoint).toBeUndefined();
  controller.abort();
  expect(await locateTarget(target, controller.signal)).toBe(false);
});

it("discovers virtual columns before a user click and follows the ID through grid remounts", async () => {
  const shell = stage.closest<HTMLElement>("[data-aira-view]")!;
  shell.dataset.airaView = "project_records";
  stage.parentElement!.dataset.followView = "project_records";
  stage.innerHTML = '<div class="ag-records-shell"><div row-id="r"><div col-id="var_left">private value</div></div></div>';
  const grid = stage.firstElementChild as HTMLElement;
  const reveal = vi.fn(() => {
    if (!grid.querySelector(".ag-header-cell")) {
      grid.insertAdjacentHTML("afterbegin", '<div class="ag-header-cell" col-id="var_right">Right</div>');
      grid.querySelector("[row-id]")!.insertAdjacentHTML("beforeend", '<div col-id="var_right">42</div>');
    }
    return true;
  });
  const unregister = registerFollowGrid(grid, {
    columns: () => [{id:"right", label:"Right"}, {id:"api_key",label:"Secret"}], reveal,
  });
  expect(followDirectory("project_records")).toEqual(["column:right"]);
  const target = {view_id:"project_records", label:"Right", deep_link:"#records?protocol=s",
    cue:{kind:"navigate" as const,tone:"info" as const, message:"Here",target_ref:"cell:r:right"}};
  const ac = new AbortController();
  expect(await locateTarget(target, ac.signal)).toBe(true);
  expect(reveal).toHaveBeenCalledWith("right", "r", ac.signal);
  expect(hit(grid.firstElementChild as HTMLElement,"project_records")).toMatchObject({target_ref:"column:right", label:"Right"});
  const cell = grid.querySelector<HTMLElement>("[data-follow-point]")!;
  expect(hit(cell,"project_records")).toMatchObject({target_ref:"cell:r:right",label:"Right"});
  const copy = cell.cloneNode(false) as HTMLElement;
  copy.removeAttribute("data-follow-point");
  cell.replaceWith(copy);
  await new Promise(resolve => setTimeout(resolve, 25));
  expect(copy.dataset.followPoint).toBe("true");
  ac.abort();
  expect(copy.dataset.followPoint).toBeUndefined();
  expect(await locateTarget({...target, cue:undefined, deep_link:"#records?field=right"}, new AbortController().signal)).toBe(true);
  expect(grid.querySelector("[data-follow-point]")).toBe(grid.firstElementChild);
  unregister();
});

it("follows deep links to steps and never acknowledges an empty highlight or leaks hidden fields", async () => {
  stage.innerHTML = '<div data-step-id="measure" data-follow-label="Measure"><input value="hidden value"></div><span data-field-id="token"></span><div data-private><div data-field-id="secret2"></div></div>';
  const target = {view_id:"project_protocols",label:"Measure",deep_link:"#protocols?step=measure"};
  expect(followDirectory("project_protocols")).toEqual(["step:measure"]);
  expect(await locateTarget(target, new AbortController().signal)).toBe(true);
  expect(stage.querySelector("[data-follow-point]")).toBe(stage.firstElementChild);
  expect(await locateTarget({...target,deep_link:"",cue:{kind:"highlight",tone:"info",message:"Check"}}, new AbortController().signal)).toBe(false);
});

it("scrolls past a covering element before confirming, and rejects an occluded target on cancellation", async () => {
  stage.innerHTML = '<button data-follow-ref="action:edit">Edit</button>';
  const item = stage.firstElementChild as HTMLElement;
  const target = {view_id:"project_protocols", label:"Edit", deep_link:"#protocols?target_ref=action:edit"};
  const ac = new AbortController();
  const hit = vi.mocked(document.elementFromPoint).mockReturnValue(document.body);
  const scroll = vi.spyOn(item,"scrollIntoView").mockImplementation(() => { hit.mockReturnValue(item); });
  expect(await locateTarget(target,ac.signal)).toBe(true);
  expect(scroll).toHaveBeenCalledTimes(1);
  clearPoint();
  hit.mockReturnValue(document.body);
  scroll.mockImplementation(() => ac.abort());
  expect(await locateTarget(target,ac.signal)).toBe(false);
  expect(item.dataset.followPoint).toBeUndefined();
});
