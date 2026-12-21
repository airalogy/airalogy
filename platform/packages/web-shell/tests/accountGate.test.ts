import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { captureLiveBrowserVisualSnapshot } from "../src/utils/agentVisualLens.js";
import AccountGate from "../src/components/AccountGate.vue";
import SidebarAccountMenu from "../src/components/SidebarAccountMenu.vue";
import { fetchBootstrap, logoutApi, setActiveExternalPassId, setExpectedAccount, setExpectedOrganization } from "../src/api.js";

vi.mock("../src/App.vue", () => ({ default: { template: "<div>Private workspace</div>" } }));
const user = { user_id: "usr_alex", email: "alex@example.invalid", org_id: "org_alex", role: "admin" };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

afterEach(() => {
  vi.unstubAllGlobals();
  setExpectedAccount();
  setExpectedOrganization();
  setActiveExternalPassId(null);
  history.replaceState(null, "", "#projects");
});

it("shows the current lab's member name and falls back to the account name after switching", async () => {
  const account = { ...user, display_name: "Lab Admin" };
  const auth = { authenticated: true, auth_required: true, user: account };
  const view = mount(SidebarAccountMenu, {
    props: {
      auth: { ...auth, user: { ...account, org_id: "org_example", member_name: "Cyrill Napp（纳普院长）" } },
      active: false, collapsed: false, showTechDetails: false,
    },
  });
  try {
    const button = view.get('[data-testid="sidebar-auth-btn"]');
    expect(button.text()).toContain("Cyrill Napp（纳普院长）");
    expect(button.get(".sidebar-account-avatar").text()).toBe("CN");
    await view.setProps({ auth });
    expect(button.attributes("title")).toBe(`Lab Admin (${user.email})`);
    expect(button.get(".sidebar-account-avatar").text()).toBe("LA");
    expect(view.text()).not.toContain("Cyrill Napp");
  } finally {
    view.unmount();
  }
});

it("shows an empty login form before mounting a workspace and unmounts on sign-out", async () => {
  const api = vi.fn().mockResolvedValueOnce(response({ authenticated: false, user: null }))
    .mockResolvedValueOnce(response({ authenticated: true, user }))
    .mockResolvedValueOnce(response({ authenticated: false }));
  vi.stubGlobal("fetch", api);
  const view = mount(AccountGate, { attachTo: document.body });
  try {
    await flushPromises();
    expect(api).toHaveBeenCalledTimes(1);
    expect(view.text()).not.toContain("Private workspace");
    expect(view.get<HTMLInputElement>('input[type="password"]').element.value).toBe("");
    expect(view.get<HTMLInputElement>('input[name="email"]').element.value).toBe("");
    await view.get('input[name="email"]').setValue(user.email);
    await view.get('input[name="password"]').setValue("a private test password");
    await view.get('[aria-label="Show password"]').trigger("click");
    expect(() => captureLiveBrowserVisualSnapshot()).toThrow(/unavailable/);
    await view.get("form").trigger("submit");
    await flushPromises();
    expect(view.text()).toContain("Private workspace");
    await logoutApi();
    await flushPromises();
    expect(view.text()).toContain("Sign in to Airalogy");
    expect(view.text()).not.toContain("Private workspace");
  } finally { view.unmount(); }
});

it("uses an invitation without displaying its code or offering a role selector", async () => {
  history.replaceState(null, "", "#join?code=private-link");
  const api = vi.fn().mockResolvedValueOnce(response({ authenticated: false, user: null }))
    .mockResolvedValueOnce(response({ authenticated: true, user }, 201));
  vi.stubGlobal("fetch", api);
  const view = mount(AccountGate);
  try {
    await flushPromises();
    expect(location.hash).not.toContain("private-link");
    await view.get("footer button").trigger("click");
    expect(view.html()).not.toMatch(/private-link|Administrator|name="lab"|name="role"/);
    await view.get('input[name="email"]').setValue(user.email);
    await view.get('input[name="name"]').setValue("Alex");
    await view.get('input[name="password"]').setValue("a private test password");
    await view.get("form").trigger("submit");
    await flushPromises();
    const payload = JSON.parse(api.mock.calls[1]![1].body);
    expect(payload.invite).toBe("private-link");
    expect(payload).not.toHaveProperty("role");
    expect(view.text()).toContain("Private workspace");
  } finally { view.unmount(); }
});

it("waits for consent before binding a project pass and keeps only a public id for reload", async () => {
  history.replaceState(null, "", "#records?project=p1&pass=invite_private");
  const api = vi.fn().mockResolvedValueOnce(response({ authenticated: true, user }))
    .mockResolvedValueOnce(response({ token_id: "cap_public" }))
    .mockResolvedValueOnce(response({ token_id: "cap_public", project_id: "p1" }))
    .mockResolvedValueOnce(response({}, 401));
  vi.stubGlobal("fetch", api);
  const view = mount(AccountGate);
  try {
    await flushPromises();
    expect(location.hash).toBe("#records?project=p1");
    expect(api).toHaveBeenCalledTimes(1);
    expect(view.text()).toContain(user.email);
    expect(view.html()).not.toContain("invite_private");
    await view.get("form").trigger("submit");
    await flushPromises();
    expect(api.mock.calls[1]![0]).toBe("/api/auth/project-pass");
    const headers = api.mock.calls[2]![1].headers as Headers;
    expect(headers.get("X-Airalogy-Pass")).toBe("cap_public");
    expect(headers.has("Authorization")).toBe(false);
    expect(sessionStorage.getItem("airalogy.externalPassBearer")).toBeNull();
    expect(sessionStorage.getItem("airalogy.externalPassId")).toBe("cap_public");
    await expect(fetchBootstrap()).rejects.toThrow();
    expect(view.text()).not.toContain("Private workspace");
    expect(sessionStorage.getItem("airalogy.externalPassId")).toBeNull();
  } finally { view.unmount(); }
});
