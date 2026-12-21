export type Reference = {
  title?: string;
  record_id: string;
  protocol_id: string;
  version: string;
  revision: number;
  digest: string;
  ir_digest: string;
};
export type Entry = {
  entry_id: string;
  thread_id: string;
  previous_id: string | null;
  title: string;
  section: string;
  site: string;
  simulation: boolean;
  occurred_at: string;
  logged_at: string;
  author: string;
  actor_id: string;
  state: "open" | "returned" | "closed";
  body: string;
  next_step: string;
  references: Reference[];
  materials: { artifact_id: string; filename: string; sha256: string }[];
};
