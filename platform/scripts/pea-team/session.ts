import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { hashPassword, type ServerAppHandle } from "../../apps/server/src/index.js";
import { newUlidId, utcNowIso } from "../../packages/plugin-sdk/src/types.js";
import { crew, type Scientist } from "./story.js";

export type Row = Record<string, unknown>;
export type Command = <T extends Row = Row>(who: Scientist, op: string, input: Row) => Promise<T>;
export type Context = {
  pid: string;
  org: string;
  handle: ServerAppHandle;
  cmd: Command;
  accounts: Map<Scientist, string>;
};
export const newcomers: Scientist[] = ["norwich", "field", "bench", "compute", "audit", "ops"];

// Only called against a private copy. No reusable credentials or staging sessions leave this lab.
export async function rehearse(handle: ServerAppHandle, org: string, pid: string, existingTeam = false) {
  const {
    runtime: { db, auth },
    app,
  } = handle;
  const accounts = new Map<Scientist, string>(),
    sessions = new Map<Scientist, string>();
  const base = newUlidId("replay");
  let seq = 0,
    reviewed = 0;
  for (const role of ["host", "archives", "stats", ...newcomers] as Scientist[]) {
    const p = crew[role],
      name = p.name + "（" + p.title + "）";
    const password = randomUUID();
    let uid: string;
    if (!existingTeam && newcomers.includes(role)) {
      uid = (
        await auth.createUserByAdmin({
          orgId: org,
          email: p.email,
          displayName: name,
          password,
          role: "researcher",
        })
      ).user_id;
      await db.execute(
        `INSERT INTO core_project_principals (id,org_id,project_id,principal_id,principal_kind,display_name,stewardship,lineage_root,can_attest_facts_json,domain_overrides_json,direct_risk_ceiling,added_by,created_at)
        VALUES (:id,:org,:pid,:uid,'human',:name,'participant',:line,'[]','{}','low',:by,:at)`,
        {
          id: newUlidId("ppr"),
          org,
          pid,
          uid,
          name,
          line: "lin_user_" + uid,
          by: crew.host.email,
          at: utcNowIso(),
        },
      );
    } else {
      const user = await db.queryOne(
        `SELECT u.user_id,m.role FROM core_users u JOIN core_org_memberships m ON u.user_id=m.user_id JOIN core_project_principals p ON p.principal_id=u.user_id AND p.org_id=m.org_id
       WHERE u.email=:email AND m.org_id=:org AND p.project_id=:pid AND m.disabled_at IS NULL AND u.disabled_at IS NULL`,
        { email: p.email, org, pid },
      );
      assert(user?.user_id && user.role === (role === "host" ? "admin" : "researcher"));
      uid = String(user.user_id);
      await db.execute("UPDATE core_users SET password_hash=:h WHERE user_id=:uid", {
        h: hashPassword(password),
        uid,
      });
    }
    accounts.set(role, uid);
    const response = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: p.email, password }),
    });
    assert(response.ok, "Rehearsal sign-in failed: " + role);
    const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    if (((await response.json()) as { user: { org_id: string } }).user.org_id !== org) {
      assert(
        (await app.request("/api/orgs/" + org + "/switch", { method: "POST", headers: { Cookie: cookie } })).ok,
      );
    }
    sessions.set(role, cookie);
  }
  assert.equal(new Set(accounts.values()).size, 9);
  const cmd: Command = async <T extends Row = Row>(who: Scientist, op: string, input: Row) => {
    const headers = (key: Scientist) => ({
      Cookie: sessions.get(key)!,
      "Content-Type": "application/json",
      "X-Airalogy-Org": org,
    });
    const isRead = [
      "journal.list",
      "records.list_revisions",
      "timeline.get_agenda",
      "facilities.list",
      "inventory.lots",
      "history.inspect",
    ].includes(op);
    const payload = { ...(!isRead ? { request_key: base + "_" + ++seq } : {}), ...input, project_id: pid };
    let res = await app.request("/api/commands/" + op, {
      method: "POST",
      headers: headers(who),
      body: JSON.stringify(payload),
    });
    type Result = { status: string; result?: T; error?: unknown; operation_id?: string };
    let data = (await res.json()) as Result;
    if (res.ok && data.status === "pending_approval" && who !== "host") {
      const pending = await db.queryOne(
        "SELECT operation_id FROM core_operations WHERE operation_id=:id AND org_id=:org AND project_id=:pid AND actor_id=:actor AND request_key=:key AND operation_spec_id=:op AND status='pending_approval'",
        { id: data.operation_id, org, pid, actor: crew[who].email, key: payload.request_key, op },
      );
      assert(pending?.operation_id, "Only review new teaching operations");
      res = await app.request("/api/approvals/" + data.operation_id + "/approve-and-execute", {
        method: "POST",
        headers: headers("host"),
        body: JSON.stringify({ note: "教学模拟 · 沈知遥核对本场交接范围。仅限隔离演练中的新增资料。" }),
      });
      data = (await res.json()) as Result;
      reviewed++;
    }
    assert(
      res.ok && data.result && data.status === (isRead ? "ok" : "executed"),
      who + " " + op + " " + res.status + " " + JSON.stringify(data.error ?? data).slice(0, 500),
    );
    return data.result;
  };
  return { pid, org, handle, cmd, accounts, reviewed: () => reviewed };
}
