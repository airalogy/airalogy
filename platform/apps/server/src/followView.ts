import { randomUUID } from "node:crypto";
import { OperationError, type LoopbackStageTarget } from "@airalogy/plugin-sdk";
import type { ExtensionHost } from "@airalogy/extension-host";
import type { Database } from "./db.js";
import { publishWorkspaceEvent } from "./events.js";
import { deriveStageTargetForOperation } from "./loopbackTokens.js";

type Data = Record<string, unknown>;
type Status = "pending" | "following" | "paused";
interface Channel {
  id: string;
  org: string;
  project: string;
  owner: string;
  token: string;
  name: string;
  run?: string;
  grant: Data;
  expires: number;
  heartbeat: number;
  tab?: string;
  state: Status;
  revision: number;
  seq: number;
  view?: string;
  target?: LoopbackStageTarget;
  targetView?: string;
  focusExpires?: number;
  focus?: Data;
  targets?: string[];
  shown?: Data;
}
function deny(message = "Follow View is unavailable for this connection."): never {
  throw new OperationError("insufficient_scope", message, { statusCode: 403 });
}
const ident = (v: unknown) => typeof v === "string" && /^[\p{L}\p{N}_.:@/-]{1,170}$/u.test(v) ? v : undefined;
const privateRef = /password|secret|api[-_]?key|token|credential/i;
const label = (v: unknown) => typeof v === "string"
  ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/(?:aira2_|sk-|Bearer\s)\S+/gi, "…").slice(0, 88)
  : undefined;

// Volatile, per lab. A developer key requests access, the key's owner chooses
// exactly one tab. SSE is only a wake-up, never a transport for page content.
export class FollowViewHub {
  private readonly channels = new Map<string, Channel>();
  constructor(private readonly db: Database, private readonly host: ExtensionHost) {}

  private active(c: Channel) {
    return c.expires > Date.now() && (!c.tab || Date.now() - c.heartbeat < 35_000);
  }
  private sweep() {
    for (const [id, c] of this.channels) if (!this.active(c)) this.channels.delete(id);
  }
  private wake(c: Channel) {
    this.db.afterCommit(() => publishWorkspaceEvent(this.db, {
      type: "follow.changed", orgId: c.org, projectId: c.project, recipient: c.owner,
    }).catch(() => { /* An ephemeral pairing also refreshes on reconnect. */ }));
  }
  private remove(c: Channel) {
    if (this.channels.get(c.token) !== c) return;
    this.channels.delete(c.token);
    if (!c.run) this.wake(c);
  }

  private async credential(id: string, org: string) {
    const row = await this.db.queryOne<{ created_by: string; name: string; grant_json: string; voucher_kind: string | null }>(
      "SELECT created_by, name, grant_json, voucher_kind FROM core_scoped_tokens WHERE token_id=:id AND org_id=:org AND revoked_at IS NULL",
      { id, org },
    );
    if (!row) return;
    const grant = JSON.parse(row.grant_json) as Data;
    if (grant.token_id !== id || grant.organization_id !== org ||
        (grant.expires_at && !(Date.parse(String(grant.expires_at)) > Date.now()))) return;
    return { ...row, grant };
  }

  private allowed(c: Channel, view: string): boolean {
    if (view === "project_overview") return true;
    const grants = c.grant.domain_grants as Record<string, string> | undefined;
    const canRead = (domain: string) => ["read", "write_review", "write_verified", "write_direct"].includes(grants?.[domain] ?? "");
    if (view === "project_protocols") return canRead("protocols");
    if (view === "project_records") return canRead("records");
    const menus = (this.host.uiBootstrapPayload().menus as {project_sidebar?: Data[]})?.project_sidebar;
    const page = menus?.find(m => m.id === view && m.group !== "tools" && m.group !== "migration");
    return !!page && !["admin", "account", "plugins", "tokens", "projects", "approvals", "agent_chat"].includes(view) && canRead("plugin:" + String(page.plugin_id));
  }

  // Internal tasks already have consent and a private, signed-in Co-Pilot turn.
  beginRun(grant: Data, run: string, owner: string, project: string) {
    this.sweep();
    const token = String(grant.token_id);
    this.channels.set(token, { id: randomUUID(), org: String(grant.organization_id), token, run, owner, project,
      name: "Co-Pilot", grant, expires: Date.parse(String(grant.expires_at)), heartbeat: Date.now(),
      state: "following", revision: 0, seq: 0 });
  }
  endRun(token: string) { this.channels.delete(token); }

  async agent(grant: Data, args: Data): Promise<Data> {
    this.sweep();
    const token = String(grant.token_id);
    const project = String(args.project_id);
    const org = String(grant.organization_id);
    let c = this.channels.get(token);
    if (c && (c.project !== project || c.org !== org)) deny("Disconnect from the previous project first.");
    if (!c && args.action === "connect") {
      if (grant.ephemeral || grant.actor_kind !== "external_agent" || grant.resource_constraints && Object.keys(grant.resource_constraints).length) deny();
      const key = await this.credential(token, org);
      if (!key || key.voucher_kind !== "api_token" || key.grant.actor_kind !== "external_agent") deny();
      if (this.channels.has(token) || this.channels.size >= 256) deny("A Follow View request is already pending. Check its status.");
      c = { id: randomUUID(), org, project, owner: key.created_by, token, name: label(key.name) || "External agent",
        grant, expires: Date.now() + 120_000, heartbeat: Date.now(), state: "pending", revision: 1, seq: 0 };
      this.channels.set(token, c);
      this.wake(c);
    }
    if (!c) return { state: "disconnected" };
    if (args.action === "disconnect") {
      this.remove(c);
      return { state: "disconnected" };
    }
    // Bounded wait lets CLI/MCP clients receive human focus while a task is running.
    const since = Number(args.since ?? c.revision);
    const until = Date.now() + Math.min(15_000, Number(args.wait_ms ?? 0));
    while ((args.action !== "connect" || c.state === "pending") &&
        Date.now() < until && since === c.revision && this.channels.get(token) === c && this.active(c)) {
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    if (args.wait_ms && !await this.credential(token, org)) this.remove(c);
    if (this.channels.get(token) !== c || !this.active(c)) return { state: "disconnected" };
    if (c.focusExpires && Date.now() > c.focusExpires) c.focus = undefined;
    return { state: c.state, revision: c.revision, ...(c.state === "following" && c.tab
      ? { focus: c.focus ?? null, shown: c.shown ?? null,
          ...(c.view && c.targets ? { page: { view_id: c.view, targets: c.targets } } : {}) } : {}) };
  }

  // Projected actions use the very same router as internal chat activities.
  // Never fan out source queries, private panels, drafts, write payloads or failed calls.
  observe(grant: Data, operationId: string, args: Data, result: Data) {
    const c = this.channels.get(String(grant.token_id));
    if (!c || c.run || c.state !== "following" || !this.active(c) || c.org !== grant.organization_id ||
        c.project !== args.project_id || operationId.startsWith("ui.") || result.status === "pending_approval") return;
    try {
      const target = deriveStageTargetForOperation({ host: this.host, args, operationId, result, status: "executed" });
      // A background lookup must not replace an explicit, unacknowledged pointer.
      if (c.target?.cue && (c.target.cue.target_ref || c.target.cue.target_label)) return;
      if (target && !target.mode && target.project_id === c.project && this.allowed(c, target.view_id)) {
        this.deliver(c, target);
      }
    } catch {
      // A missing page or a plugin unloading must never turn a committed operation into a retry.
    }
  }

  // A paired cue never falls back to the most recently shared Visual Lens tab.
  cue(grant: Data, args: Data): Data | null {
    const c = this.channels.get(String(grant.token_id));
    if (!c) return null;
    if (c.run && grant.parent_run_id !== c.run) deny();
    if (c.state !== "following" || !this.active(c) || c.org !== grant.organization_id ||
        (args.project_id ?? (c.run ? c.project : null)) !== c.project || args.session_id ||
        (!c.run && (args.kind === "suggest_values" || args.suggested_values)) ||
        typeof args.message !== "string" || !args.message.trim() || args.message.length > 300 ||
        (args.target_ref && (!ident(args.target_ref) || privateRef.test(String(args.target_ref))))) deny();
    const target = deriveStageTargetForOperation({
      host: this.host, args, operationId: "ui.send_cue", status: "executed", fallbackProjectId: c.project,
    });
    if (!target?.cue || target.project_id !== c.project || target.mode) deny();
    const ref = target.cue.target_ref;
    if (ref && (!ident(ref) || privateRef.test(ref))) deny();
    if (target.cue.kind === "highlight" && !ref && !target.cue.target_label?.trim()) {
      throw new OperationError("invalid_input", "Choose a target from Follow View or send a navigation cue.", {statusCode: 400});
    }
    if (target.view_id === "current") {
      if (args.deep_link || args.kind === "navigate" || (!c.run && (!c.view || !this.allowed(c, c.view)))) deny();
    } else if (!this.allowed(c, target.view_id)) deny();
    // Coalesce navigate → point if the agent is faster than the browser.
    // Never apply the second cue to whatever happened to be on screen before it.
    const pending = c.target;
    this.deliver(c, !c.run && target.view_id === "current" && pending && pending.view_id !== "current"
      ? { ...pending, cue: target.cue, label: target.label } : target);
    return { cue: { ...target.cue, project_id: c.project }, delivered_to_session: false, queued_for_follow: true, sequence: c.seq };
  }
  private deliver(c: Channel, target: LoopbackStageTarget) {
    c.seq++;
    c.target = target;
    c.targetView = target.view_id === "current" ? c.view : target.view_id;
    c.shown = undefined;
    // Co-Pilot receives the same target in its run activity stream.
    if (!c.run) this.wake(c);
  }

  async browser(owner: string, org: string, project: string, tab: string, args: Data): Promise<Data> {
    this.sweep();
    const run = ident(args.run_id);
    const c = [...this.channels.values()].find(x => x.owner === owner && x.org === org && x.project === project &&
      (run ? x.run === run : !x.run && (args.id ? args.id === x.id : x.state === "pending")));
    if (!c || (c.tab && c.tab !== tab)) return { state: "disconnected" };
    const key = await this.credential(c.token, org);
    if (!key) this.remove(c);
    if (this.channels.get(c.token) !== c || (c.tab && c.tab !== tab)) return { state: "disconnected" };
    const action = args.action;
    if (action === "stop" && args.id === c.id && !run) {
      this.remove(c);
      return { state: "disconnected" };
    }
    if (!run && c.state === "pending" && action === "accept" && args.id === c.id) {
      c.tab = tab;
      c.state = "following";
      c.expires = Date.now() + 30 * 60_000;
      c.revision++;
      this.wake(c);
    }
    if (run && !c.tab) c.tab = tab;
    const summary = () => ({ state: c.state, id: c.id, name: c.name });
    if (c.tab !== tab) return summary();
    c.heartbeat = Date.now();
    if ((action === "pause" && c.state === "following") || (action === "resume" && c.state === "paused")) {
      c.state = action === "pause" ? "paused" : "following";
      c.target = c.focus = c.shown = c.targets = undefined;
      c.revision++;
    }
    if (c.state !== "following") return summary();
    const view = ident(args.view_id);
    if (view && view !== c.view) {
      if (c.view) c.revision++;
      c.view = view;
      c.focus = c.targets = undefined;
    }
    if (view && Array.isArray(args.targets) && this.allowed(c, view)) {
      // Only pre-declared structural references. Never send text or a list of row IDs.
      const refs = new Set<string>();
      for (const value of args.targets.slice(0, 80)) {
        const ref = ident(value);
        if (ref && !privateRef.test(ref) && (/^(action|section|tab):./.test(ref) ||
            (["project_protocols","project_records"].includes(view) && /^(protocol|step|column):./.test(ref)) ||
            (view !== "project_overview" && /^field:./.test(ref)))) refs.add(ref);
      }
      const next = [...refs];
      if (JSON.stringify(next) !== JSON.stringify(c.targets)) {
        c.targets = next;
        c.revision++;
      }
    }
    if (action === "focus") {
      const ref = ident(args.target_ref);
      // No input values, text selections, arbitrary URLs or DOM snapshots.
      c.focusExpires = Date.now() + 120_000;
      c.focus = view && ref && !privateRef.test(ref) && this.allowed(c, view) ? {
        view_id: view, target_ref: ref, label: label(args.label),
        protocol_id: ident(args.protocol_id), protocol_version: ident(args.protocol_version),
        record_id: view === "project_records" ? ident(args.record_id) : undefined,
        captured_at: new Date().toISOString(),
      } : undefined;
      c.revision++;
    }
    if (action === "ack" && c.target && c.seq === args.seq) {
      const confirmed = view && this.allowed(c, view) && (!c.targetView || c.targetView === view);
      c.shown = { seq: c.seq, view_id: confirmed ? view : null,
        ...(confirmed && c.target.cue?.target_ref ? {target_ref: c.target.cue.target_ref} : {}),
        outcome: args.outcome === "shown" && confirmed ? "shown" : args.outcome === "busy" ? "busy" : "not_found" };
      c.target = undefined;
      c.revision++;
    }
    return { ...summary(), ...(!run && c.target ? { target: c.target, seq: c.seq, target_view: c.targetView } : {}) };
  }
}
