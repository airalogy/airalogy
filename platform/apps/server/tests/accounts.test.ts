import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/index.js";

const cookie = (response: Response) => response.headers.get("set-cookie")!.split(";")[0]!;
const credentials = (name: string) => ({ email: name + "@example.invalid", password: randomUUID() });

async function withAccounts(check: (ctx: ReturnType<typeof setup>) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "airalogy-accounts-"));
  const ctx = setup(root);
  try {
    await ctx.handle.startup();
    await check(ctx);
  } finally {
    await ctx.handle.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
}

function setup(root: string) {
  const handle = createApp({ databaseUrl: "sqlite:///" + join(root, "test.db"), storageDir: root });
  const request = (path: string, session = "", body?: object, headers = {}, method = body ? "POST" : "GET") =>
    handle.app.request("/api/" + path, {
      method, headers: { "Content-Type": "application/json", Cookie: session, ...headers },
      body: body && JSON.stringify(body),
    });
  return { handle, request };
}

it("rejects unsafe replica settings before starting an embedded instance", () => {
  const storageDir = mkdtempSync(join(tmpdir(), "airalogy-replica-"));
  const options = { multiInstance: true, databaseUrl: join(storageDir, "test.db"), storageDir };
  try {
    const master = randomUUID();
    vi.stubEnv("AIRALOGY_SECRET_KEY", master);
    vi.stubEnv("AIRALOGY_SANDBOX_HMAC_SECRET", "");
    expect(() => createApp(options)).toThrow(/shared/);
    expect(() => createApp({ ...options, sandboxHmacSecret: master })).toThrow(/distinct/);
    expect(() => createApp({ ...options, sandboxHmacSecret: randomUUID() })).toThrow(/PostgreSQL/);
  } finally {
    vi.unstubAllEnvs();
    rmSync(storageDir, { recursive: true, force: true });
  }
});

it("requires an account by default, isolates registration and rotates sessions on password changes", async () => {
  await withAccounts(async ({ request, handle }) => {
    for (const path of ["ui/bootstrap", "plugins", "auth/users", "auth/sessions", "tokens", "orgs", "approvals"]) {
      expect((await request(path)).status, path).toBe(401);
    }
    expect(await (await request("auth/me")).json()).toMatchObject({ authenticated: false, auth_required: true });
    expect(await handle.runtime.db.queryOne("SELECT user_id FROM core_users")).toBeNull();
    const account = credentials("owner");
    expect((await request("auth/register", "", account, { Origin: "https://foreign.invalid" })).status).toBe(403);
    expect((await request("auth/register", "", { ...account, role: "admin" })).status).toBe(403);
    expect((await request("auth/register", "", { ...account, org_id: "org_demo_lab" })).status).toBe(403);
    expect((await request("auth/register", "", { ...account, password: "short" })).status).toBe(422);
    const created = await request("auth/register", "", account);
    expect(created.status).toBe(201);
    expect(created.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect(created.headers.get("set-cookie")).toMatch(/SameSite=Lax/i);
    expect(created.headers.get("cache-control")).toContain("no-store");
    const result = await created.json() as { user: { org_id: string; role: string } };
    expect(result.user.role).toBe("admin");
    expect(result.user.org_id).not.toBe("org_demo_lab");
    expect(JSON.stringify(result)).not.toMatch(/password|aira2_ses_/);
    const first = cookie(created);
    expect((await request("orgs/org_demo_lab/projects", first)).status).toBe(403);
    expect((await request("ui/bootstrap", first, undefined, { "X-Airalogy-User": "somebody-else" })).status).toBe(409);
    const second = cookie(await request("auth/login", "", account));
    const update = await request("auth/me", first, {
      current_password: account.password, new_password: randomUUID(),
    }, {}, "PATCH");
    expect(update.status).toBe(200);
    const fresh = cookie(update);
    for (const old of [first, second]) expect((await request("ui/bootstrap", old)).status).toBe(401);
    expect((await request("ui/bootstrap", fresh)).status).toBe(200);
    expect((await request("auth/login", "", account)).status).toBe(401);
    const { code } = await handle.runtime.auth.issueLink({ purpose: "reset", email: account.email });
    const reset = { code, password: randomUUID() };
    expect((await request("auth/reset", "", reset)).status).toBe(200);
    expect((await request("auth/reset", "", reset)).status).toBe(403);
    expect((await request("ui/bootstrap", fresh)).status).toBe(401);
    const renewed = cookie(await request("auth/login", "", { email: account.email, password: reset.password }));
    expect((await request("auth/logout", renewed, {})).status).toBe(200);
    expect((await request("ui/bootstrap", renewed)).status).toBe(401);
    for (let i = 0; i < 8; i++) await handle.runtime.auth.limitAttempts("test-limit");
    await expect(handle.runtime.auth.limitAttempts("test-limit")).rejects.toThrow(/Too many attempts/);
  });
}, 20_000);

it("separates web invitations from API keys, binds the first recipient and redacts operation history", async () => {
  await withAccounts(async ({ request, handle }) => {
    const owner = cookie(await request("auth/register", "", credentials("issuer")));
    const guest = cookie(await request("auth/register", "", credentials("guest")));
    const other = cookie(await request("auth/register", "", credentials("other")));
    const project = await request("commands/org.create_project", owner, {
      request_key: "rk_invitation", name: "Shared Lab", slug: "shared-lab",
    });
    expect(project.status).toBe(200);
    const { result: { project_id } } = await project.json() as { result: { project_id: string } };
    const body = { request_key: "rk_web", name: "Shared pass", project_id, preset: "peer_review_readonly", account_link: true };
    const issue = () => request("commands/capabilities.issue_handoff", owner, body);
    const issued = await issue();
    expect(issued.status).toBe(200);
    const { result } = await issued.json() as { result: { token_id: string; deep_link: string } };
    expect(result).not.toHaveProperty("bearer_token");
    const code = new URLSearchParams(result.deep_link.split("?")[1]).get("pass")!;
    expect(code).toMatch(/^invite_/);
    const history = await handle.runtime.db.queryOne("SELECT result_payload_json FROM core_operations WHERE request_key = 'rk_web'");
    expect(history).toBeTruthy();
    expect(JSON.stringify(history)).not.toContain(code);
    expect(await (await issue()).text()).not.toContain(code);
    const inspect = (account: string) => request("capabilities/inspect", account, undefined, { "X-Airalogy-Pass": result.token_id });
    expect((await request("capabilities/inspect", "", undefined, { Authorization: "Bearer " + code })).status).toBe(401);
    expect((await request("auth/project-pass", "", { code })).status).toBe(401);
    expect((await request("auth/project-pass", owner, { code })).status).toBe(200);
    expect((await inspect(guest)).status).toBe(401);
    expect((await request("auth/project-pass", guest, { code })).status).toBe(200);
    expect((await inspect(guest)).status).toBe(200);
    expect((await inspect(other)).status).toBe(401);
    expect((await request("auth/project-pass", other, { code })).status).toBe(401);
    expect((await request("tokens/" + result.token_id + "/revoke", owner, {})).status).toBe(200);
    expect((await inspect(guest)).status).toBe(401);
  });
}, 20_000);
