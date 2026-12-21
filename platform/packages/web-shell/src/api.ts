import { worldTime,worldLab } from "./world.js";
import type { SavedAccountKey, PluginPageContext } from "@airalogy/plugin-sdk-web";
import type { LanguagePreferences } from "@airalogy/spec/language";
import type { ActiveExtensionEntry, FactAttestation, PluginLayer } from "@airalogy/spec";

export interface MenuSlotItem {
  id: string;
  slot: "project.sidebar" | "org.sidebar" | "settings.nav";
  group?: string;
  label: string;
  label_zh?: string;
  icon?: string;
  route_path: string;
  order: number;
  plugin_id: string;
}

export interface PermissionDomain {
  domain_id: string;
  title: string;
  description: string;
  plugin_id: string;
}

export interface PluginDependencyInfo {
  id: string;
  version_range: string;
  optional: boolean;
  enabled: boolean;
}

export interface PluginDependentInfo {
  id: string;
  optional: boolean;
  enabled: boolean;
}

export interface PluginExtensionPointInfo {
  id: string;
  title: string;
  description?: string;
}

export interface PluginExtensionRef {
  point: string;
  id: string;
}

export interface PluginSummary {
  id: string;
  version: string;
  name: string;
  description: string;
  icon?: string | null;
  kind: string;
  layer?: PluginLayer;
  trust_tier: string;
  enabled: boolean;
  storage_schema: string | null;
  dependencies?: PluginDependencyInfo[];
  dependents?: PluginDependentInfo[];
  extension_points?: PluginExtensionPointInfo[];
  contributed_extensions?: PluginExtensionRef[];
  contributions?: {
    pages: string[];
    has_routes: boolean;
    operation_count: number;
    job_count: number;
    extension_point_count?: number;
    extension_count?: number;
    components: { uri: string; kind: "type" | "block"; title: string | null; extends?: string }[];
  };
}

export type WorkspaceProfilePreset = "academic_minimal" | "wet_lab" | "enterprise_rd" | "full";

export interface ProjectStudyMetadata {
  start_date?: string;
  target_end_date?: string;
  location?: string;
  tags?: string[];
  workspace_profile?: WorkspaceProfilePreset;
  pinned_menu_ids?: string[];
}

export interface BootstrapCapabilities {
  role: string;
  is_org_admin: boolean;
  is_project_steward: boolean;
  can_manage_org: boolean;
  can_manage_plugins?: boolean;
  can_manage_project: boolean;
  direct_risk_ceiling: string;
  domain_grants: Record<string, string>;
}

export type HistoricalPerson={name:string;role:string};
export interface ProjectSummary {
  team?:HistoricalPerson[];
  days?:Array<{date:string;count:number;until:string}>;
  simulation?:boolean;
  protocol_counts?:Record<string,number>;
  recent?:Array<{record_id:string;revision:number;protocol_id:string;protocol_version:string;at:string;state:string;title:string}>;
  project_id: string;
  org_id: string;
  slug: string;
  name: string;
  description: string;
  direct_risk_ceiling: string;
  visibility?: "open" | "restricted";
  metadata?: ProjectStudyMetadata;
  my_stewardship?: "steward" | "participant" | null;
  restricted_protocols?: string[];
  principal_count?: number;
  steward_count?: number;
  created_at: string;
  protocol_count?: number;
  record_count?: number;
  secret_count?: number;
  last_activity_at?: string;
}

export interface ProjectPrincipalItem {
  id: string;
  principal_id: string;
  principal_kind: "human" | "external_agent" | "in_container_agent" | "instrument" | "handoff_guest" | string;
  display_name: string;
  stewardship: "steward" | "participant";
  lineage_root: string;
  can_attest_facts: string[];
  domain_overrides: Record<string, string>;
  direct_risk_ceiling: string;
  added_by: string;
  created_at: string;
}

export interface ProtocolSummary {
  protocol_id: string;
  reference_only?: boolean;
  description?: string;
  version: string;
  ir_digest: string;
  title: string;
  csv_compatible: boolean;
  published_by: string;
  created_at: string;
}

export interface AuthUser {
  user_id: string;
  org_id: string;
  email: string;
  display_name: string;
  member_name?: string | null;
  role: "admin" | "researcher" | "viewer" | string;
}

export interface AuthState {
  authenticated: boolean;
  auth_required: boolean;
  user: AuthUser | null;
}

export interface WebRouteItem {
  plugin_version?: string;
  path: string;
  entry_esm: string;
  contract: "dom-mount-v1";
  sandbox_mode?: "shadow-dom" | "csp-iframe";
  required_domain?: string;
  plugin_id: string;
  menu_id: string | null;
}

export interface UtilityManifestDescriptor {
  utility_uri: string;
  utility_version: number;
  title: string;
  description?: string;
  icon?: string;
  category: "timing" | "calculation" | "conversion" | "training" | "reference";
  entry_esm: string;
  contract: "utility-mount-v1";
  css_isolation: "scoped" | "shadow-dom";
  config_schema: Record<string, unknown>;
  telemetry_schema?: Record<string, unknown>;
  pinnable: boolean;
  multi_instance: boolean;
  topbar_pill_capable: boolean;
  plugin_id: string;
  plugin_name: string;
}

export interface OrganizationMembership {
  id: string;
  name: string;
  slug: string;
  role: string;
}

export interface LabPreview extends OrganizationMembership {
  member_name: string | null;
  member_count: number;
  projects: (Pick<ProjectSummary, "project_id" | "slug" | "name"> & {
    protocol_count: number;
    record_count: number;
  })[];
}

export interface UiBootstrapPayload {
  world?: import("@airalogy/spec").WorldTime & {
    lab?: { name: string };
    projects: ProjectSummary[];
    members: HistoricalPerson[];
    pages: string[];
  };
  language?: LanguagePreferences;
  organizations?: OrganizationMembership[];
  organization: { id: string; name: string; slug?: string; example_intro?: string };
  auth?: AuthState;
  plugins: PluginSummary[];
  menus: {
    project_sidebar: MenuSlotItem[];
    org_sidebar: MenuSlotItem[];
    settings_nav: MenuSlotItem[];
  };
  web_routes?: WebRouteItem[];
  permission_domains: PermissionDomain[];
  types: Record<string, Record<string, unknown>>;
  utilities?: Record<string, UtilityManifestDescriptor>;
  aimd_blocks?: Record<string, Record<string, unknown>>;
  extensions?: Record<string, ActiveExtensionEntry[]>;
  capabilities?: BootstrapCapabilities;
  pending_approvals_count: number;
  project_pending_approvals_count?: number;
}

export interface ApprovalTicket {
  operation_id: string;
  operation_spec_id: string;
  plugin_id: string;
  resource_domain: string;
  risk_level: string;
  project_id: string | null;
  actor_id: string;
  source_channel: string;
  status: string;
  bound_digest: string;
  preview_summary: string;
  preview_diff: Record<string, unknown>;
  preview_details: Record<string, unknown>;
  created_at: string;
  expires_at: string;
  decided_by: string | null;
}

export interface IssuedTokenSummary {
  token_id: string;
  name: string;
  org_id: string;
  voucher_kind?: string;
  commits_used?: number;
  grant: Record<string, unknown>;
  created_by?: string;
  created_at: string;
  revoked_at: string | null;
}

export interface WorkspaceUser {
  user_id: string;
  org_id: string;
  email: string;
  display_name: string;
  role: "admin" | "researcher" | "viewer" | string;
  created_at: string;
  disabled_at: string | null;
}

export interface UserSessionSummary {
  session_id: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  is_current: boolean;
  active: boolean;
}

export interface SystemHealthInfo {
  status: string;
  version: string;
  runtime: string;
  dialect: string;
  auth_required: boolean;
  active_plugins: string[];
}

export interface AuditEventItem {
  event_id: string;
  event_type: string;
  actor_id: string;
  resource_domain: string;
  project_id: string | null;
  operation_id: string | null;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface ArtifactMeta {
  artifact_id: string;
  sha256: string;
  media_type: string;
  size_bytes: number;
  filename: string;
}

function humanizeApiErrorMessage(raw: string): string {
  const m =
    /Operation '([^']+)' requires '([^']+)' on domain '([^']+)', but capability has '([^']+)'/i.exec(raw);
  if (m) {
    const [, opId, required, domain, granted] = m;
    if (granted === "read" || granted === "none") {
      return `Your current role has read-only access to ${domain?.replace(/^plugin:airalogy\./, "") ?? "this module"} and cannot run ${opId}.`;
    }
    if (required === "write_direct") {
      return `Action '${opId}' requires direct steward or administrator authority.`;
    }
    return `Current permission (${granted}) does not allow '${opId}'.`;
  }
  return raw;
}

function extractApiError(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    const rec = data as {
      error?: { message?: unknown };
      message?: unknown;
      detail?: unknown;
    };
    if (typeof rec.error?.message === "string" && rec.error.message.trim()) {
      return humanizeApiErrorMessage(rec.error.message);
    }
    if (typeof rec.message === "string" && rec.message.trim()) {
      return rec.message;
    }
    if (typeof rec.detail === "string" && rec.detail.trim()) {
      return rec.detail;
    }
  }
  return fallback;
}

export interface ExternalPassInfo {
  token_id: string;
  name: string;
  voucher_kind: string;
  preset: "blind_sample_run" | "co_author_propose" | "peer_review_readonly" | "custom" | string;
  org_id: string;
  project_id: string | null;
  project_name: string | null;
  protocol_ids: string[];
  isolation_mode: "self_submitted_only" | "none" | string;
  commits_used: number;
  max_commits: number | null;
  expires_at: string | null;
  can_write_records: boolean;
  can_write_protocols: boolean;
  read_only: boolean;
  quota_exhausted?: boolean;
}

// Only a public identifier persists. Every request also requires the bound account's cookie.
const EXTERNAL_PASS_STORAGE_KEY = "airalogy.externalPassId";
let externalPassId: string | null = null;
try {
  sessionStorage.removeItem("airalogy.externalPassBearer");
  externalPassId = sessionStorage.getItem(EXTERNAL_PASS_STORAGE_KEY);
} catch { /* Storage is optional. */ }

export function getActiveExternalPassId(): string | null {
  return externalPassId;
}

export function setActiveExternalPassId(id: string | null): void {
  externalPassId = id;
  try {
    if (id) sessionStorage.setItem(EXTERNAL_PASS_STORAGE_KEY, id);
    else sessionStorage.removeItem(EXTERNAL_PASS_STORAGE_KEY);
  } catch { /* Keep the identifier in memory. */ }
}

// An expected scope guards against posting an old tab's form into a newly selected lab.
// Authentication and the active role always come from the server-side session.
let expectedAccount: string | undefined;
export function setExpectedAccount(id?: string) {
  expectedAccount = id;
}
let expectedOrganization: string | undefined;
export function setExpectedOrganization(id?: string) {
  expectedOrganization = id;
}

function sessionEnded() {
  setExpectedOrganization();
  setActiveExternalPassId(null);
  window.dispatchEvent(new Event("airalogy:signed-out"));
}

export async function sessionFetch(input: string, init?: RequestInit): Promise<Response> {
  if (worldTime || expectedOrganization || expectedAccount) {
    const headers = new Headers(init?.headers);
    if (worldTime) {
      headers.set("X-Airalogy-As-Of", worldTime.until);
      headers.set("X-Airalogy-Clock", String(worldTime.clock));
      if (worldLab) headers.set("X-Airalogy-Org", worldLab);
    }
    if (expectedOrganization && !worldLab) headers.set("X-Airalogy-Org", expectedOrganization);
    if (expectedAccount) headers.set("X-Airalogy-User", expectedAccount);
    init = { ...init, headers };
  }
  const response = await (init ? fetch(input, init) : fetch(input));
  if (response.status === 401 && !["/api/auth/login", "/api/auth/project-pass"].includes(input)
    && !(input === "/api/auth/me" && init?.method === "PATCH")) sessionEnded();
  return response;
}

async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  if(worldTime && externalPassId)throw new Error("Exit the project pass before viewing history.");
  if (!externalPassId) return sessionFetch(input, init);
  const headers = new Headers(init?.headers);
  headers.set("X-Airalogy-Pass", externalPassId);
  if (expectedAccount) headers.set("X-Airalogy-User", expectedAccount);
  const response = await fetch(input, { ...init, headers });
  if (response.status === 401) window.dispatchEvent(new Event("airalogy:pass-ended"));
  return response;
}

export async function inspectExternalPassApi(code?: string): Promise<ExternalPassInfo> {
  if (code) {
    const result = await accountAction<{ token_id: string }>("project-pass", { code });
    if (!result.token_id) throw new Error("This invitation is unavailable.");
    setActiveExternalPassId(result.token_id);
  }
  if (!externalPassId) throw new Error("No active project pass.");
  const res = await apiFetch("/api/capabilities/inspect");
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(extractApiError(data, `External pass is invalid, expired, or revoked (${res.status}).`));
  }
  return data as unknown as ExternalPassInfo;
}

export async function fetchBootstrap(projectId?: string): Promise<UiBootstrapPayload> {
  const qs = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
  const res = await apiFetch(`/api/ui/bootstrap${qs}`);
  if (!res.ok) throw new Error(`Bootstrap failed (${res.status})`);
  return (await res.json()) as UiBootstrapPayload;
}

export async function fetchOrganizations(): Promise<OrganizationMembership[]> {
  const res = await sessionFetch("/api/orgs");
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, "Could not load labs."));
  return data.items as OrganizationMembership[];
}

export async function fetchLabDirectory(): Promise<LabPreview[]> {
  const res = await apiFetch("/api/orgs/directory");
  if (!res.ok) throw new Error("Could not load the lab directory.");
  return ((await res.json()) as { items: LabPreview[] }).items;
}

async function postOrganization<T>(path: string, body: object): Promise<T> {
  const res = await sessionFetch("/api/orgs" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, "Could not update labs."));
  return data as T;
}

export async function createOrganizationApi(name: string): Promise<string> {
  const data = await postOrganization<{ organization: OrganizationMembership }>("", { name });
  return data.organization.id;
}

export async function switchOrganizationApi(orgId: string): Promise<string> {
  const data = await postOrganization<{ org_id: string }>("/" + encodeURIComponent(orgId) + "/switch", {});
  return data.org_id;
}

export async function fetchProjects(orgId: string): Promise<ProjectSummary[]> {
  const res = await apiFetch(`/api/orgs/${encodeURIComponent(orgId)}/projects`);
  if (!res.ok) throw new Error(`Failed to fetch projects (${res.status})`);
  const data = (await res.json()) as { items: ProjectSummary[] };
  return data.items;
}

export async function fetchApprovals(
  status = "pending_approval",
  projectId?: string,
): Promise<ApprovalTicket[]> {
  const sp = new URLSearchParams({ status });
  if (projectId) sp.set("project_id", projectId);
  const res = await sessionFetch(`/api/approvals?${sp.toString()}`);
  if (!res.ok) throw new Error(`Failed to fetch approvals (${res.status})`);
  const data = (await res.json()) as { items: ApprovalTicket[] };
  return data.items;
}

export async function decideApproval(
  operationId: string,
  action: "approve" | "reject" | "approve-and-execute",
  note?: string,
  attestation?: Partial<FactAttestation>,
): Promise<Record<string, unknown>> {
  const res = await sessionFetch(`/api/approvals/${encodeURIComponent(operationId)}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      approver_id: "user_lab_admin",
      note: note ?? null,
      ...(attestation ? { attestation } : {}),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Failed to ${action} operation (${res.status})`));
  return data;
}

export async function refreshApprovalPreview(
  operationId: string,
): Promise<{
  operation_id: string;
  status: string;
  unchanged: boolean;
  digest_changed: boolean;
  bound_digest: string;
  previous_digest: string;
  expires_at: string;
  ticket: ApprovalTicket;
}> {
  const res = await sessionFetch(`/api/approvals/${encodeURIComponent(operationId)}/refresh-preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(extractApiError(data, `Failed to refresh preview (${res.status})`));
  }
  return data as unknown as {
    operation_id: string;
    status: string;
    unchanged: boolean;
    digest_changed: boolean;
    bound_digest: string;
    previous_digest: string;
    expires_at: string;
    ticket: ApprovalTicket;
  };
}

export async function fetchTokens(
  scope: "all" | "mine" = "all",
  filters?: { projectId?: string; voucherKind?: string },
): Promise<IssuedTokenSummary[]> {
  const sp = new URLSearchParams();
  if (scope === "mine") sp.set("scope", "mine");
  if (filters?.projectId) sp.set("project_id", filters.projectId);
  if (filters?.voucherKind) sp.set("voucher_kind", filters.voucherKind);
  const qs = sp.toString() ? `?${sp.toString()}` : "";
  const res = await sessionFetch(`/api/tokens${qs}`);
  if (!res.ok) throw new Error(`Failed to fetch tokens (${res.status})`);
  const data = (await res.json()) as { items: IssuedTokenSummary[] };
  return data.items;
}

export async function createTokenApi(
  payload: Record<string, unknown>,
): Promise<{ token_id: string; bearer_token: string; grant: Record<string, unknown> }> {
  const res = await sessionFetch("/api/tokens", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Failed to issue token (${res.status})`));
  return data as { token_id: string; bearer_token: string; grant: Record<string, unknown> };
}

export async function revokeTokenApi(tokenId: string): Promise<void> {
  const res = await sessionFetch(`/api/tokens/${encodeURIComponent(tokenId)}/revoke`, { method: "POST" });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Failed to revoke token (${res.status})`));
}

export async function fetchSystemHealth(): Promise<SystemHealthInfo> {
  const res = await sessionFetch("/api/health");
  if (!res.ok) throw new Error(`Health check failed (${res.status})`);
  return (await res.json()) as SystemHealthInfo;
}

export async function fetchWorkspaceUsers(): Promise<WorkspaceUser[]> {
  const res = await sessionFetch("/api/auth/users");
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Failed to load members (${res.status})`));
  return (data.items as WorkspaceUser[]) ?? [];
}

export async function updateMemberApi(
  userId: string,
  patch: { role?: string; disabled?: boolean; display_name?: string },
): Promise<WorkspaceUser> {
  const res = await sessionFetch(`/api/auth/users/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Failed to update member (${res.status})`));
  return data.user as WorkspaceUser;
}

export async function saveLanguagePreferences(language: LanguagePreferences): Promise<LanguagePreferences> {
  const res = await sessionFetch("/api/auth/language", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(language),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(extractApiError(data, "Could not save your language preferences."));
  return data.language;
}

export async function updateProfileApi(patch: {
  display_name?: string;
  current_password?: string;
  new_password?: string;
}): Promise<AuthUser> {
  const res = await sessionFetch("/api/auth/me", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Failed to update profile (${res.status})`));
  return data.user as AuthUser;
}

export interface ConnectionProvider { plugin_id: string; provider: string; prefix: string }

export async function fetchPersonalKeys(): Promise<{ providers: ConnectionProvider[]; items: SavedAccountKey[] }> {
  const res = await sessionFetch("/api/auth/credentials");
  if (!res.ok) throw new Error("Couldn’t load your saved keys.");
  return res.json();
}

export async function savePersonalKey(plugin_id: string, api_key: string) {
  const { item } = await accountAction<{ item: SavedAccountKey }>("credentials", { plugin_id, api_key });
  return item;
}

export async function removePersonalKey(id: string) {
  const res = await sessionFetch("/api/auth/credentials/" + encodeURIComponent(id), { method: "DELETE" });
  if (!res.ok) throw new Error("Couldn’t remove the saved key. Try again.");
}

export async function revealPersonalKey(item: SavedAccountKey, password: string) {
  const result = await accountAction<{ api_key: string }>(
    "credentials/" + encodeURIComponent(item.id) + "/reveal", { plugin_id: item.plugin_id, password },
  );
  return result.api_key;
}

export function providerCredentials(plugin_id: string, org_id: string): PluginPageContext["accountCredentials"] {
  if (externalPassId || !expectedAccount) return undefined;
  return {
    async get() {
      const { items } = await fetchPersonalKeys();
      return items.find(item => item.plugin_id === plugin_id) ?? null;
    },
    save: key => savePersonalKey(plugin_id, key),
    async connect(id, options) {
      const { status } = await accountAction<{ status: string }>("credentials/" + encodeURIComponent(id) + "/connect", {
        plugin_id, org_id, share_with_lab: true, verify: options.verify, make_primary: options.makePrimary,
      });
      if (status !== "executed") throw new Error("The connection wasn’t applied. Check the approval inbox.");
    },
  };
}

export async function fetchMySessions(): Promise<UserSessionSummary[]> {
  const res = await sessionFetch("/api/auth/sessions");
  if (!res.ok) throw new Error(`Failed to fetch sessions (${res.status})`);
  const data = (await res.json()) as { items: UserSessionSummary[] };
  return data.items;
}

export async function revokeMySessionApi(sessionId: string): Promise<void> {
  const res = await sessionFetch(`/api/auth/sessions/${encodeURIComponent(sessionId)}/revoke`, {
    method: "POST",
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Failed to revoke session (${res.status})`));
}

export async function updateOrganizationApi(
  orgId: string,
  payload: { name: string },
): Promise<{ id: string; slug: string; name: string }> {
  const res = await sessionFetch(`/api/orgs/${encodeURIComponent(orgId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Failed to update organization (${res.status})`));
  return data as { id: string; slug: string; name: string };
}

export async function updateProjectPolicyApi(
  orgId: string,
  projectId: string,
  patch: { name?: string; description?: string; direct_risk_ceiling?: string; metadata?: ProjectStudyMetadata },
): Promise<ProjectSummary> {
  const res = await sessionFetch(
    `/api/orgs/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Failed to update project policy (${res.status})`));
  return data as unknown as ProjectSummary;
}

export async function uploadArtifactApi(
  file: File,
  orgId: string,
  projectId?: string,
): Promise<ArtifactMeta> {
  const form = new FormData();
  form.append("file", file);
  form.append("org_id", orgId);
  if (projectId) form.append("project_id", projectId);
  const res = await apiFetch("/api/artifacts", { method: "POST", body: form });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Artifact upload failed (${res.status})`));
  return data as unknown as ArtifactMeta;
}

export async function fetchArtifactMeta(
  artifactId: string,
): Promise<ArtifactMeta & { org_id?: string; project_id?: string | null; uploaded_by?: string; created_at?: string }> {
  const res = await apiFetch(`/api/artifacts/${encodeURIComponent(artifactId)}`);
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(extractApiError(data, `Failed to load artifact metadata (${res.status})`));
  }
  return data as unknown as ArtifactMeta & {
    org_id?: string;
    project_id?: string | null;
    uploaded_by?: string;
    created_at?: string;
  };
}

export async function fetchAuditEvents(limit = 30, projectId?: string): Promise<AuditEventItem[]> {
  const sp = new URLSearchParams({ limit: String(limit) });
  if (projectId) sp.set("project_id", projectId);
  const res = await sessionFetch(`/api/audit-events?${sp.toString()}`);
  if (!res.ok) throw new Error(`Failed to fetch audit events (${res.status})`);
  const data = (await res.json()) as { items: AuditEventItem[] };
  return data.items;
}

export async function togglePlugin(pluginId: string, enable: boolean, cascade = false): Promise<void> {
  const suffix = !enable && cascade ? "?cascade=true" : "";
  const res = await sessionFetch(
    `/api/plugins/${encodeURIComponent(pluginId)}/${enable ? "enable" : "disable"}${suffix}`,
    { method: "POST" },
  );
  if (!res.ok) {
    let msg = `Failed to toggle plugin ${pluginId}`;
    try {
      const errBody = await res.json();
      msg = extractApiError(errBody, msg);
    } catch {
      // ignore non-JSON errors
    }
    throw new Error(msg);
  }
}

export async function fetchAuthMe(): Promise<AuthState> {
  const res = await sessionFetch("/api/auth/me");
  if (!res.ok) throw new Error(`Auth check failed (${res.status})`);
  return (await res.json()) as AuthState;
}

export async function loginApi(email: string, password: string): Promise<{ authenticated: boolean; user: AuthUser }> {
  const res = await sessionFetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Sign in failed (${res.status})`));
  setExpectedOrganization();
  return data as { authenticated: boolean; user: AuthUser };
}

export async function registerApi(payload: {
  email: string;
  display_name: string;
  password: string;
  lab_name?: string;
  invite?: string;
}): Promise<{ authenticated: boolean; user: AuthUser }> {
  const res = await sessionFetch("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Registration failed (${res.status})`));
  setExpectedOrganization();
  return data as { authenticated: boolean; user: AuthUser };
}

async function accountAction<T>(path: string, body: Record<string, string | boolean>): Promise<T> {
  const res = await sessionFetch("/api/auth/" + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(extractApiError(data, "Unable to complete the request."));
  return data as T;
}

export const inviteMemberApi = (email: string, role: string) =>
  accountAction<{ code: string; expires_at: string }>("invitations", { email, role });
export const acceptInviteApi = (code: string) =>
  accountAction<{ org_id: string }>("invitations/accept", { code });
export const resetPasswordApi = (code: string, password: string) =>
  accountAction<{ reset: boolean }>("reset", { code, password });

export async function logoutApi(): Promise<void> {
  const res = await sessionFetch("/api/auth/logout", { method: "POST" });
  if (!res.ok) throw new Error("Sign out failed. Please try again.");
  sessionEnded();
}

export function exportAiraUrl(projectId: string, protocolId: string, version?: string): string {
  const base = `/api/projects/${encodeURIComponent(projectId)}/protocols/${encodeURIComponent(protocolId)}/export.aira`;
  return version ? `${base}?version=${encodeURIComponent(version)}` : base;
}

export async function importAiraApi(projectId: string, file: File): Promise<Record<string, unknown>> {
  const form = new FormData();
  form.append("file", file);
  const res = await sessionFetch(`/api/projects/${encodeURIComponent(projectId)}/import-aira`, {
    method: "POST",
    body: form,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(extractApiError(data, `Archive import failed (${res.status})`));
  return data;
}

export type CommandStatus = "ok" | "executed" | "pending_approval";

export interface CommandInvokeResponse<T = Record<string, unknown>> {
  status: CommandStatus;
  result?: T;
  operation_id?: string;
  preview?: Record<string, unknown>;
  bound_digest?: string;
}

export type RecordVerificationMap = Record<
  string,
  {
    integrity_verified: boolean;
    content_digest_verified: boolean;
    revision_digest_verified: boolean;
    chain_verified: boolean;
    chain_errors?: string[];
    revision_count?: number;
  }
>;

export async function invokeCommand<T = Record<string, unknown>>(
  operationSpecId: string,
  payload: Record<string, unknown>,
): Promise<CommandInvokeResponse<T>> {
  const res = await apiFetch(`/api/commands/${encodeURIComponent(operationSpecId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    status?: string;
    result?: T;
    message?: string;
    error?: { message?: string };
    operation_id?: string;
    preview?: Record<string, unknown>;
    bound_digest?: string;
  };
  if (!res.ok) {
    throw new Error(extractApiError(data, `Command ${operationSpecId} failed (${res.status})`));
  }
  const normStatus: CommandStatus =
    data.status === "pending_approval"
      ? "pending_approval"
      : data.status === "executed"
        ? "executed"
        : "ok";
  return {
    status: normStatus,
    result: data.result,
    operation_id: data.operation_id,
    preview: data.preview,
    bound_digest: data.bound_digest,
  };
}

export interface PinnedRunContext {
  projectId: string;
  protocolId: string;
  protocolVersion: string;
  irDigest: string;
}

export interface NotebookSubmitPayload {
  lifecycleState: "draft" | "in_progress" | "committed";
  captureMode?: "guided" | "retrospective" | "batch_import";
  sealStageId?: string | null;
  runContext?: PinnedRunContext;
  data: Record<string, any>;
  derived: Record<string, any>;
  provenance: Record<string, any>;
  artifacts: Array<Record<string, any>>;
  steps: Record<string, { checked: boolean; annotation: string | null }>;
  checks: Record<string, { checked: boolean; annotation: string | null }>;
  extensionData: Record<string, any>;
  comment: string | null;
}

export type SaveRecordOutcome =
  | {
      status: "executed";
      message: string;
      recordId?: string;
    }
  | {
      status: "pending_approval";
      message: string;
      operationId?: string;
      boundDigest?: string;
    };

export async function saveNotebookRecord(params: {
  projectId: string;
  protocolId: string;
  protocolVersion?: string;
  irDigest?: string;
  payload: NotebookSubmitPayload;
  editingRecord?: Record<string, any> | null;
}): Promise<SaveRecordOutcome> {
  const { projectId, protocolId, payload, editingRecord } = params;
  const resolvedProjectId = payload.runContext?.projectId || projectId;
  const resolvedProtocolId = payload.runContext?.protocolId || protocolId;
  const resolvedVersion =
    params.protocolVersion ||
    payload.runContext?.protocolVersion ||
    (editingRecord?.protocol_ref?.version as string | undefined);
  const rawDigest =
    params.irDigest ||
    payload.runContext?.irDigest ||
    (editingRecord?.protocol_ref?.ir_digest as string | undefined);
  const expectedIrDigest = rawDigest && rawDigest.startsWith("sha256:") ? rawDigest : undefined;

  if (resolvedProjectId !== projectId || resolvedProtocolId !== protocolId) {
    throw new Error(
      `Run context mismatch: form belongs to ${resolvedProjectId}/${resolvedProtocolId}, refused submission to ${projectId}/${protocolId}.`,
    );
  }

  if (editingRecord) {
    const res = await invokeCommand<{ record: Record<string, any>; diff: Record<string, any> }>(
      "records.revise",
      {
        request_key: `web_rev_${Date.now()}`,
        project_id: resolvedProjectId,
        record_id: editingRecord.record_id,
        expected_parent_revision_digest: editingRecord.integrity?.revision_digest,
        ...(expectedIrDigest ? { expected_ir_digest: expectedIrDigest } : {}),
        lifecycle_state: payload.lifecycleState,
        ...(payload.captureMode ? { capture_mode: payload.captureMode } : {}),
        ...(payload.sealStageId ? { seal_stage_id: payload.sealStageId } : {}),
        data: payload.data,
        derived: payload.derived,
        provenance: payload.provenance,
        artifacts: payload.artifacts,
        steps: payload.steps,
        checks: payload.checks,
        extension_data: payload.extensionData,
        comment: payload.comment,
      },
    );
    if (res.status === "pending_approval") {
      return {
        status: "pending_approval",
        operationId: res.operation_id,
        boundDigest: res.bound_digest,
        message: `Revision queued for approval (${res.operation_id ?? "pending"}) — awaiting review in Approval Inbox.`,
      };
    }
    const createdRev = res.result?.record?.revision;
    const changes = res.result?.diff?.summary?.total_changes ?? 0;
    return {
      status: "executed",
      recordId: res.result?.record?.record_id ?? editingRecord.record_id,
      message: `Saved rev ${createdRev} (${payload.lifecycleState}) chained to parent_revision_digest — ${changes} semantic change(s) verified.`,
    };
  }

  const lineObj: Record<string, unknown> = {
    lifecycle_state: payload.lifecycleState,
    ...(payload.captureMode ? { capture_mode: payload.captureMode } : {}),
    ...(payload.sealStageId ? { seal_stage_id: payload.sealStageId } : {}),
    data: payload.data,
    derived: payload.derived,
    provenance: payload.provenance,
    artifacts: payload.artifacts,
    steps: payload.steps,
    checks: payload.checks,
    extension_data: payload.extensionData,
    comment: payload.comment,
  };
  if (resolvedProtocolId && resolvedVersion && expectedIrDigest) {
    lineObj.protocol_ref = {
      id: resolvedProtocolId,
      version: resolvedVersion,
      ir_digest: expectedIrDigest,
    };
  }

  const res = await invokeCommand<{ record_ids?: string[] }>("records.import_batch", {
    request_key: `web_rec_${Date.now()}`,
    project_id: resolvedProjectId,
    protocol_id: resolvedProtocolId,
    ...(resolvedVersion ? { protocol_version: resolvedVersion } : {}),
    ...(expectedIrDigest ? { expected_ir_digest: expectedIrDigest } : {}),
    format: "jsonl",
    lifecycle_state: payload.lifecycleState,
    ...(payload.captureMode ? { capture_mode: payload.captureMode } : {}),
    ...(payload.sealStageId ? { seal_stage_id: payload.sealStageId } : {}),
    payload: JSON.stringify(lineObj),
  });
  if (res.status === "pending_approval") {
    return {
      status: "pending_approval",
      operationId: res.operation_id,
      boundDigest: res.bound_digest,
      message: "Record queued for approval in Approval Inbox — it will appear once approved.",
    };
  }
  return {
    status: "executed",
    recordId: res.result?.record_ids?.[0],
    message:
      payload.lifecycleState === "draft"
        ? "Draft lab record saved."
        : "Lab record saved and verified.",
  };
}

export async function createSandboxTokenApi(params: {
  plugin_id: string;
  route_id: string;
  project_id?: string | null;
}): Promise<{ token: string; iframe_url: string }> {
  const res = await sessionFetch("/api/sandbox/token", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(extractApiError(errBody, `Sandbox token request failed (${res.status})`));
  }
  return (await res.json()) as { token: string; iframe_url: string };
}

export interface ContainerSkillItem {
  turn_operation?: string;
  id: string;
  plugin_id: string;
  plugin_name: string;
  plugin_version: string;
  layer: string;
  trust_tier: string;
  title: string;
  summary: string;
  when_to_use?: string;
  recommended_operations?: string[];
  guidance_markdown: string;
}

export interface ContainerContextSummary {
  skills: ContainerSkillItem[];
}

export async function fetchContainerContext(): Promise<ContainerContextSummary> {
  const res = await sessionFetch("/api/container/context");
  if (!res.ok) throw new Error(`Failed to fetch container context (${res.status})`);
  const data = (await res.json()) as { skills?: ContainerSkillItem[] };
  return { skills: Array.isArray(data.skills) ? data.skills : [] };
}

export interface ProjectGovernanceSummary {
  project_id: string;
  visibility: "open" | "restricted";
  direct_risk_ceiling: string;
  restricted_protocols: string[];
  items: ProjectPrincipalItem[];
}

export async function fetchProjectPrincipals(projectId: string): Promise<ProjectGovernanceSummary> {
  const res = await invokeCommand<ProjectGovernanceSummary>("projects.list_principals", {
    project_id: projectId,
  });
  return res.result!;
}

export async function updateProjectGovernanceApi(
  projectId: string,
  patch: {
    visibility?: "open" | "restricted";
    direct_risk_ceiling?: "none" | "low" | "medium" | "high";
    restricted_protocols?: string[];
  },
): Promise<Record<string, unknown>> {
  const res = await invokeCommand<Record<string, unknown>>("projects.update_governance", {
    request_key: `web_gov_${Date.now()}`,
    project_id: projectId,
    ...patch,
  });
  return (res.result ?? res) as Record<string, unknown>;
}

export async function upsertProjectPrincipalApi(
  projectId: string,
  payload: {
    principal_id: string;
    principal_kind: "human" | "external_agent" | "in_container_agent" | "instrument";
    display_name: string;
    stewardship: "steward" | "participant";
    lineage_root?: string;
    can_attest_facts?: string[];
    direct_risk_ceiling?: "none" | "low" | "medium" | "high";
    issue_independent_token?: boolean;
  },
): Promise<Record<string, unknown>> {
  const res = await invokeCommand<Record<string, unknown>>("projects.upsert_principal", {
    request_key: `web_prin_${Date.now()}`,
    project_id: projectId,
    ...payload,
  });
  return (res.result ?? res) as Record<string, unknown>;
}

export async function removeProjectPrincipalApi(
  projectId: string,
  principalId: string,
): Promise<Record<string, unknown>> {
  const res = await invokeCommand<Record<string, unknown>>("projects.remove_principal", {
    request_key: `web_rm_prin_${Date.now()}`,
    project_id: projectId,
    principal_id: principalId,
  });
  return (res.result ?? res) as Record<string, unknown>;
}

export interface HandoffAttenuationCheck {
  dimension: "scope" | "access" | "quota" | "ttl" | "isolation" | "delegation" | "attenuation";
  label: string;
  status: "pass" | "clamped" | "blocked";
  requested: string;
  effective: string;
  parent_ceiling: string | null;
  reason: string;
}

export interface HandoffHumanContract {
  preset: string;
  preset_label: string;
  name: string;
  project_id: string;
  project_name: string;
  protocol_ids: string[];
  record_access: string;
  direct_risk_ceiling: string;
  max_commits: number | null;
  expires_at: string;
  effective_hours: number;
  blind_isolation: boolean;
  escalation_rule: string;
  can_redelegate: boolean;
  bullets: string[];
}

export interface HandoffPreviewResult {
  allowed: boolean;
  has_clamps: boolean;
  preset: string;
  name: string;
  checks: HandoffAttenuationCheck[];
  human_contract: HandoffHumanContract | null;
  effective_grant: Record<string, unknown> | null;
}

export interface HandoffVoucherInput {
  name?: string;
  preset: "blind_sample_run" | "co_author_propose" | "peer_review_readonly" | "custom";
  protocol_ids?: string[];
  isolation_mode?: "none" | "self_submitted_only";
  max_commits?: number;
  expires_in_hours?: number;
  pinned_batch_id?: string | null;
}

export interface WorkFeedDraftRun {
  kind: "draft_run";
  record_id: string;
  project_id: string;
  project_name: string;
  is_current_project: boolean;
  protocol_id: string;
  protocol_version: string;
  revision: number;
  label: string;
  performed_at: string | null;
  updated_at: string;
  deep_link: string;
}

export interface WorkFeedApproval {
  kind: "approval";
  operation_id: string;
  operation_spec_id: string;
  project_id: string | null;
  project_name: string;
  is_current_project: boolean;
  actor_id: string;
  risk_level: string;
  summary: string;
  escalation_reasons: string[];
  can_attest: boolean;
  created_at: string;
  deep_link: string;
}

export interface WorkFeedDelegation {
  kind: "delegation";
  token_id: string;
  name: string;
  project_id: string;
  project_name: string;
  is_current_project: boolean;
  preset: string;
  protocol_ids: string[];
  blind_isolation: boolean;
  commits_used: number;
  max_commits: number | null;
  expires_at: string;
  created_by: string;
}

export interface WorkFeedReturnedReview {
  kind: "returned_review";
  operation_id: string;
  operation_spec_id: string;
  project_id: string | null;
  project_name: string;
  is_current_project: boolean;
  actor_id: string;
  is_mine: boolean;
  decided_by: string | null;
  decided_at: string;
  decision_note: string | null;
  summary: string;
  created_at: string;
  deep_link: string;
}

export interface WorkFeedPayload {
  scope: "project" | "workspace";
  in_progress_runs: WorkFeedDraftRun[];
  pending_reviews: WorkFeedApproval[];
  returned_reviews?: WorkFeedReturnedReview[];
  active_delegations: WorkFeedDelegation[];
  recent_projects: Array<{
    project_id: string;
    slug: string;
    name: string;
    visibility: string;
    workspace_profile: WorkspaceProfilePreset | null;
    protocol_count: number;
    record_count: number;
    draft_count: number;
    is_current: boolean;
  }>;
  counts: {
    in_progress: number;
    pending_reviews: number;
    returned_reviews?: number;
    actionable_reviews: number;
    active_delegations: number;
    total_work: number;
  };
}

export interface ResearchMetricsBucket {
  wmrc_total: number;
  committed_records: number;
  negative_or_exclusion_records: number;
  sealed_stages: number;
  frozen_snapshots: number;
  independent_attestations: number;
  completed_delegations: number;
}

export interface ResearchMetricsPayload {
  project_id: string | null;
  window_days: number;
  window: ResearchMetricsBucket;
  all_time: ResearchMetricsBucket;
  effective_scope: "window" | "all_time" | "all_time_fallback";
}

export async function fetchResearchMetricsApi(
  projectId?: string | null,
  windowDays = 7,
): Promise<ResearchMetricsPayload | null> {
  const res = await invokeCommand<ResearchMetricsPayload>("workspace.get_research_metrics", {
    ...(projectId ? { project_id: projectId } : {}),
    window_days: windowDays,
  });
  return res.result ?? null;
}

export async function fetchWorkFeedApi(
  projectId?: string | null,
  scope: "project" | "workspace" = "workspace",
): Promise<WorkFeedPayload | null> {
  const res = await invokeCommand<WorkFeedPayload>("workspace.get_work_feed", {
    ...(projectId ? { project_id: projectId } : {}),
    scope,
    limit: 12,
  });
  return res.result ?? null;
}

export async function previewHandoffVoucherApi(
  projectId: string,
  payload: HandoffVoucherInput,
): Promise<HandoffPreviewResult | null> {
  const res = await invokeCommand<HandoffPreviewResult>("capabilities.preview_handoff", {
    project_id: projectId,
    ...payload,
  });
  return res.result ?? null;
}

export interface BatchPreviewRow {
  row_index: number;
  valid: boolean;
  label: string;
  performed_at: string | null;
  data_preview: Record<string, string | number | boolean | null>;
  errors: string[];
  warnings: string[];
}

export interface BatchPreviewResult {
  protocol_id: string;
  protocol_version: string;
  protocol_title: string;
  format: "csv" | "jsonl";
  total_rows: number;
  evaluated_rows: number;
  truncated: boolean;
  valid_count: number;
  warning_count: number;
  error_count: number;
  rows: BatchPreviewRow[];
  parse_error?: string;
}

export async function previewBatchRecordsApi(
  projectId: string,
  payload: {
    protocol_id: string;
    protocol_version?: string;
    format: "csv" | "jsonl";
    payload: string;
    lifecycle_state?: "draft" | "in_progress" | "committed";
    performed_at?: string | null;
  },
): Promise<BatchPreviewResult | null> {
  const res = await invokeCommand<BatchPreviewResult>("records.preview_batch", {
    project_id: projectId,
    ...payload,
  });
  return res.result ?? null;
}

export async function issueHandoffVoucherApi(
  projectId: string,
  payload: {
    name: string;
    preset: "blind_sample_run" | "co_author_propose" | "peer_review_readonly" | "custom";
    protocol_ids?: string[];
    isolation_mode?: "none" | "self_submitted_only";
    max_commits?: number;
    expires_in_hours?: number;
    pinned_batch_id?: string | null;
  },
): Promise<{
  token_id: string;
  voucher_kind: string;
  deep_link: string;
  grant: Record<string, unknown>;
}> {
  const res = await invokeCommand<{
    token_id: string;
    voucher_kind: string;
    deep_link: string;
    grant: Record<string, unknown>;
  }>("capabilities.issue_handoff", {
    request_key: `web_handoff_${crypto.randomUUID()}`,
    project_id: projectId,
    ...payload,
    account_link: true,
  });
  if (!res.result?.deep_link) throw new Error("This link has already been shown. Create a new invitation.");
  return res.result;
}
