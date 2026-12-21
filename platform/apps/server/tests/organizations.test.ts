import { seedLab, adminPassword, viewerPassword } from "./labFixture.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";

describe("Lab memberships", () => {
  it("isolates roles, project scopes and active sessions for the same account", async () => {
    const root = mkdtempSync(join(tmpdir(), "airalogy-labs-"));
    const handle = createApp({
      databaseUrl: `sqlite:///${join(root, "labs.db")}`, storageDir: root, authRequired: true,
    });
    const { app, runtime } = handle;
    const request = (cookie: string, path: string, body?: object, method = body ? "POST" : "GET") =>
      app.request("/api/" + path, {
        method, headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
      });
    const login = async (email: string, password: string) => {
      const response = await request("", "auth/login", { email, password });
      expect(response.status).toBe(200);
      return response.headers.get("set-cookie")!.split(";")[0]!;
    };
    const bootstrap = async (cookie: string) => (await (await request(cookie, "ui/bootstrap")).json()) as {
      organization: { id: string };
      organizations: { id: string; role: string }[];
      auth: { user: { user_id: string; role: string } | null };
      capabilities: { can_manage_org: boolean };
    };
    const createProject = async (cookie: string, name: string) => {
      const res = await request(cookie, "commands/org.create_project", {
        request_key: "rk_shared_slug", slug: "shared_slug", name,
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { result: { project_id: string } }).result.project_id;
    };

    try {
      await handle.startup();
      await seedLab(handle, true);
      const admin = await login("admin@demo.lab", adminPassword);
      const otherDevice = await login("admin@demo.lab", adminPassword);
      const founder = await login("viewer@demo.lab", viewerPassword);
      const home = await bootstrap(admin);
      const a = home.organization.id;
      const uid = home.auth.user!.user_id;
      const projectA = await createProject(admin, "A only");
      const projectPath = `orgs/${a}/projects/${projectA}`;
      const readProject = () => runtime.db.queryOne("SELECT * FROM core_projects WHERE id = :id", { id: projectA });
      const original = await readProject();
      expect((await request(founder, projectPath, { name: "Viewer rename" }, "PATCH")).status).toBe(403);
      for (const name of ["   ", "豆".repeat(201), null, 12]) {
        expect((await request(admin, projectPath, { name }, "PATCH")).status).toBe(422);
      }
      expect(await readProject()).toEqual(original);
      const rename = await request(admin, projectPath, { name: "  豌豆实验  " }, "PATCH");
      expect(rename.status).toBe(200);
      expect(await rename.json()).toMatchObject({ project_id: projectA, slug: "shared_slug", name: "豌豆实验" });
      expect(await readProject()).toEqual({ ...original, name: "豌豆实验" });
      expect((await request("", "orgs", { name: "Anonymous" })).status).toBe(401);
      expect((await request(founder, "orgs", { name: "  " })).status).toBe(422);
      const create = await request(founder, "orgs", { name: "  Collaborators  " });
      expect(create.status).toBe(201);
      const b = (await bootstrap(founder)).organization.id;
      expect(b).not.toBe(a);
      expect((await bootstrap(founder)).auth.user?.role).toBe("admin");
      expect((await request(founder, "plugins/airalogy.core/disable", {})).status).toBe(400);
      expect((await request(founder, "orgs/" + a, { name: "Wrong" }, "PATCH")).status).toBe(403);
      expect((await request(founder, "orgs/" + a + "/projects")).status).toBe(403);
      expect((await request(founder, "auth/users/" + uid, { disabled: true }, "PATCH")).status).toBe(404);
      expect((await request(founder, "tokens", { organization_id: a })).status).toBe(403);
      expect((await request(founder, "commands/protocols.list", { project_id: projectA })).status).toBe(403);
      const projectB = await createProject(founder, "B only");
      expect(projectB).not.toBe(projectA);
      const directory = async (cookie: string) => {
        const result = await request(cookie, "orgs/directory");
        expect(result.status).toBe(200);
        return (await result.json() as { items: { id: string; projects: { project_id: string }[] }[] }).items;
      };
      expect((await request("", "orgs/directory")).status).toBe(401);
      for (const extra of [{ "X-Airalogy-Pass": "limited" }, { Authorization: "Bearer limited" }]) {
        expect((await app.request("/api/orgs/directory", { headers: { Cookie: admin, ...extra } })).status).toBe(403);
      }
      expect((await app.request("/api/orgs/directory", { headers: { Cookie: admin, "X-Airalogy-Org": b } })).status).toBe(409);
      expect((await directory(admin)).map(lab => lab.id)).toEqual([a]);
      const switchLab = (cookie: string, id: string) => request(cookie, "orgs/" + id + "/switch", {});
      expect((await switchLab(admin, b)).status).toBe(403);
      expect((await bootstrap(admin)).organizations).toHaveLength(1);
      const add = (role: string) => request(founder, "auth/invitations", { email: " ADMIN@demo.lab ", role });
      expect((await add("owner")).status).toBe(422);
      const invited = await add("researcher");
      expect(invited.status).toBe(201);
      const invitation = await invited.json() as { code: string };
      const accept = (cookie: string) => request(cookie, "auth/invitations/accept", invitation);
      expect((await accept(founder)).status).toBe(403);
      expect((await accept(admin)).status).toBe(200);
      expect((await accept(otherDevice)).status).toBe(403);
      expect((await add("admin")).status).toBe(409);
      const memberName = "Joseph Lindenthal（约瑟夫·林登塔尔修士）";
      await runtime.db.execute(
        "UPDATE core_org_memberships SET member_name = :name WHERE org_id = :org AND user_id = :uid",
        { name: memberName, org: b, uid },
      );
      // The same person is an admin in A and a researcher in B. Previewing B
      // from A must never inherit A's role or change the active session.
      await runtime.db.execute("UPDATE core_projects SET visibility = 'restricted' WHERE id = :id", { id: projectB });
      const previewB = async (cookie: string) => (await directory(cookie)).find(lab => lab.id === b);
      expect(await previewB(otherDevice)).toMatchObject({ role: "researcher", member_count: 2, member_name: memberName, projects: [] });
      expect(await previewB(founder)).toMatchObject({ role: "admin", projects: [{ name: "B only" }] });
      await runtime.db.execute(
        `INSERT INTO core_project_principals (id, org_id, project_id, principal_id, lineage_root, added_by, created_at)
         VALUES ('directory_test', :org, :pid, :uid, 'test', 'test', '2026-01-01')`,
        { org: b, pid: projectB, uid },
      );
      expect((await previewB(otherDevice))?.projects).toEqual([
        { project_id: projectB, slug: "shared_slug", name: "B only", protocol_count: 0, record_count: 0 },
      ]);
      expect((await bootstrap(otherDevice)).organization.id).toBe(a);
      await runtime.db.execute("DELETE FROM core_project_principals WHERE id = 'directory_test'");
      await runtime.db.execute("UPDATE core_projects SET visibility = 'open' WHERE id = :id", { id: projectB });
      expect((await previewB(otherDevice))?.projects[0]?.project_id).toBe(projectB);
      expect((await switchLab(admin, b)).status).toBe(200);
      const collaborator = await bootstrap(admin);
      expect(collaborator.organizations).toHaveLength(2);
      expect(collaborator.auth.user).toMatchObject({
        user_id: uid, role: "researcher", display_name: "Lab Admin", member_name: memberName,
      });
      expect(await runtime.auth.listUsers(b)).toContainEqual(expect.objectContaining({
        user_id: uid, display_name: memberName, email: "admin@demo.lab",
      }));
      expect((await request(founder, "auth/users/" + uid, { display_name: "Changed" }, "PATCH")).status).toBe(403);
      expect(collaborator.capabilities.can_manage_org).toBe(false);
      expect((await request(admin, `orgs/${b}/projects/${projectB}`, { name: "Participant" }, "PATCH")).status).toBe(403);
      expect(await runtime.coreRead.getRole(b, "admin@demo.lab")).toBe("researcher");
      expect(await runtime.coreRead.getRole(a, "admin@demo.lab")).toBe("admin");
      expect((await bootstrap(otherDevice)).auth.user?.role).toBe("admin");
      expect((await request(admin, "auth/invitations", {})).status).toBe(403);
      expect(await (await request(admin, "orgs/" + b + "/projects")).json()).toMatchObject({
        items: [{ project_id: projectB, name: "B only" }],
      });
      expect(await (await request(admin, "auth/me", { display_name: "Shared name" }, "PATCH")).json())
        .toMatchObject({ user: { org_id: b, role: "researcher", display_name: "Shared name", member_name: memberName } });
      expect((await bootstrap(otherDevice)).auth.user).toMatchObject({ display_name: "Shared name", member_name: null });
      expect(await runtime.auth.listUsers(a)).toContainEqual(expect.objectContaining({ user_id: uid, display_name: "Shared name" }));
      expect((await app.request("/api/auth/users", { headers: { Cookie: admin, "X-Airalogy-Org": a } })).status).toBe(409);
      expect(await (await request(founder, "auth/users/" + uid, { role: "viewer" }, "PATCH")).json())
        .toMatchObject({ user: { display_name: memberName, role: "viewer" } });
      expect((await bootstrap(admin)).auth.user?.role).toBe("viewer");
      expect((await switchLab(admin, a)).status).toBe(200);
      expect((await bootstrap(admin)).auth.user?.role).toBe("admin");
      expect((await switchLab(admin, b)).status).toBe(200);
      expect((await request(founder, "auth/users/" + uid, { disabled: true }, "PATCH")).status).toBe(200);
      expect((await request(admin, "ui/bootstrap")).status).toBe(401);
      expect(await previewB(otherDevice)).toBeUndefined();
      expect((await bootstrap(otherDevice)).auth.user?.role).toBe("admin");
      expect((await switchLab(otherDevice, b)).status).toBe(403);
      await runtime.auth.migrateMemberships();
      expect((await bootstrap(otherDevice)).organizations).toHaveLength(1);
      expect((await request(founder, "auth/users/" + uid, { disabled: false }, "PATCH")).status).toBe(200);
      expect((await switchLab(otherDevice, b)).status).toBe(200);
      expect((await bootstrap(otherDevice)).auth.user?.role).toBe("viewer");

      // A new account provisioned in B must not implicitly join the default lab.
      const newcomer = { email: "member@other.lab", password: "lab-b-only-password", role: "researcher" };
      const link = await request(founder, "auth/invitations", { email: newcomer.email, role: newcomer.role });
      const provision = await request("", "auth/register", {
        email: newcomer.email, password: newcomer.password, invite: (await link.json() as { code: string }).code,
      });
      expect(provision.status).toBe(201);
      const member = await login(newcomer.email, newcomer.password);
      const memberHome = await bootstrap(member);
      expect(memberHome.organizations).toMatchObject([{ id: b, role: "researcher" }]);
      expect((await switchLab(member, a)).status).toBe(403);
      const homeAdmin = await login("admin@demo.lab", adminPassword);
      expect(await (await request(homeAdmin, "auth/users")).text()).not.toContain(newcomer.email);
      const nextLink = await request(homeAdmin, "auth/invitations", { email: newcomer.email, role: "viewer" });
      expect((await request(member, "auth/invitations/accept", await nextLink.json() as object)).status).toBe(200);
      expect((await request(founder, "auth/users/" + memberHome.auth.user!.user_id, { disabled: true }, "PATCH")).status).toBe(200);
      await runtime.auth.migrateMemberships();
      const fallback = await login(newcomer.email, newcomer.password);
      expect((await bootstrap(fallback)).organizations).toMatchObject([{ id: a, role: "viewer" }]);
      expect((await switchLab(fallback, b)).status).toBe(403);
    } finally {
      await handle.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
