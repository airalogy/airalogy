import type { Database, SqlExecutor } from "./db.js";

export interface WorkspaceEventMessage {
  event_id: string;
  recipient?: string;
  type: "follow.changed" | "approval.decided" | "approval.refreshed" | "protocol.published" |
    "record.mutated" | "timeline.updated" | "workspace.mutated";
  org_id: string;
  project_id: string | null;
  payload: Record<string, unknown>;
  at: string;
}

type EventInput = {
  type: WorkspaceEventMessage["type"];
  orgId: string;
  projectId?: string | null;
  recipient?: string;
  payload?: Record<string, unknown>;
};

// Allocate a position under a per-lab row lock in the same transaction as
// the mutation. An ordinary sequence can commit out of order and skip events.
export async function publishWorkspaceEvent(db: Database, event: EventInput): Promise<void> {
  await db.transaction(async tx => {
    const org = event.orgId;
    const cursor = await tx.queryOne<{ seq: string | number }>(
      `INSERT INTO core_workspace_streams (org_id,seq) VALUES (:org,1)
       ON CONFLICT(org_id) DO UPDATE SET seq=core_workspace_streams.seq+1 RETURNING seq`, { org });
    const seq = String(cursor!.seq);
    const message: WorkspaceEventMessage = {
      event_id: "we_" + seq, type: event.type, org_id: org,
      project_id: event.projectId ?? null, recipient: event.recipient,
      payload: event.payload ?? {}, at: new Date().toISOString(),
    };
    await tx.execute("INSERT INTO core_workspace_events(org_id,seq,message) VALUES (:org,:seq,:data)",
      { org, seq, data: JSON.stringify(message) });
    if (BigInt(seq) % 128n === 0n) {
      await tx.execute("DELETE FROM core_workspace_events WHERE org_id=:org AND seq<=:cut",
        { org, cut: String(BigInt(seq) - 2048n) });
    }
  });
}

export async function notifyOperation(db: Database, ticket: Record<string, unknown>, updated = false) {
  const operation = String(ticket.operation_spec_id);
  const status = String(ticket.status);
  const scope = { orgId: String(ticket.org_id), projectId: ticket.project_id ? String(ticket.project_id) : null };
  if (updated || status === "pending_approval") {
    await publishWorkspaceEvent(db, {
      ...scope, type: status === "pending_approval" ? "approval.refreshed" : "approval.decided",
      payload: { operation_id: ticket.operation_id, operation_spec_id: operation, status, decision: status },
    });
  }
  if (status !== "executed") return;
  const type = operation === "protocols.publish" ? "protocol.published" :
    operation.startsWith("records.") ? "record.mutated" :
    operation.startsWith("timeline.") ? "timeline.updated" : null;
  if (type) await publishWorkspaceEvent(db, { ...scope, type, payload: { operation_spec_id: operation, status } });
}

export async function eventCursor(db: SqlExecutor, org: string, lastId?: string) {
  const head = await db.queryOne("SELECT seq FROM core_workspace_streams WHERE org_id=:org", { org });
  const high = BigInt(String(head?.seq ?? 0));
  const previous = lastId?.match(/^we_(\d{1,19})$/)?.[1];
  return previous && BigInt(previous) <= high ? BigInt(previous) : high;
}

export function workspaceStream(
  db: SqlExecutor, org: string, project: string | null, cursor: bigint,
  signal: AbortSignal, authorize: () => Promise<(message: WorkspaceEventMessage) => boolean>,
) {
  const encode = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let abort: () => void;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (chunk: string) => {
        if (!stopped) controller.enqueue(encode.encode(chunk));
      };
      const frame = (type: string, message: unknown) =>
        send("id: we_" + cursor + "\nevent: " + type + "\ndata: " + JSON.stringify(message) + "\n\n");
      abort = () => {
        if (!stopped) controller.close();
        stop();
      };
      if (signal.aborted) return abort();
      signal.addEventListener("abort", abort, { once: true });
      frame("connected", { org_id: org, project_id: project });
      let lastCheck = Date.now();
      const poll = async () => {
        if (stopped) return;
        try {
          // Bound the queue and disconnect slow clients. EventSource resumes
          // from the last delivered ID. No polling while no one is listening.
          if ((controller.desiredSize ?? 0) <= 0) throw Error("Slow event subscriber");
          const rows = await db.queryAll<{ seq: string | number; message: string }>(
            `SELECT seq,message FROM core_workspace_events
              WHERE org_id=:org AND seq>:cursor ORDER BY seq LIMIT 64`, { org, cursor: String(cursor) });
          if (rows.length || Date.now() - lastCheck >= 15000) {
            const allowed = await authorize();
            if (stopped) return;
            lastCheck = Date.now();
            if (!rows.length) send(": keepalive\n\n");
            for (const row of rows) {
              const seq = BigInt(row.seq);
              if (seq > cursor + 1n) {
                cursor = seq - 1n;
                frame("workspace.mutated", { resync: true });
              }
              cursor = seq;
              const message = JSON.parse(row.message) as WorkspaceEventMessage;
              if (project && message.project_id && message.project_id !== project) continue;
              if (allowed(message)) frame(message.type, message);
            }
          }
          if (!stopped) timer = setTimeout(poll, rows.length === 64 ? 0 : 300);
        } catch {
          abort();
        }
      };
      timer = setTimeout(poll, 0);
    },
    cancel: stop,
  }, { highWaterMark: 128 });
}
