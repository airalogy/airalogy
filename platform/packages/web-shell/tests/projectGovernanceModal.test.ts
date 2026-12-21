import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import CopilotHandoffVoucherCard from "../src/components/copilot/CopilotHandoffVoucherCard.vue";
import ProjectGovernanceModal from "../src/components/ProjectGovernanceModal.vue";
import {
  getApprovalPolicyMatrix,
  humanizeEscalationReason,
  humanizeEventType,
  humanizeRiskCeiling,
  showTechDetails,
} from "../src/utils/humanize.js";
import { extractAndScrubPassFromHash } from "../src/composables/useShellNavigation.js";

describe("Sharing & Permissions UX, humanization, and External Pass helpers", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    showTechDetails.value = false;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("maps approval policies, audit events, and escalation reasons to plain scientist language", () => {
    expect(humanizeRiskCeiling("none")).toBe("Strict Review");
    expect(humanizeRiskCeiling("low")).toBe("Guarded");
    expect(humanizeRiskCeiling("medium")).toBe("Standard");
    expect(humanizeRiskCeiling("high")).toBe("Autonomous");

    expect(getApprovalPolicyMatrix("none").every((r) => r.mode === "approval")).toBe(true);
    expect(getApprovalPolicyMatrix("medium").map((r) => r.mode)).toEqual(["direct", "direct", "approval"]);
    expect(getApprovalPolicyMatrix("high").every((r) => r.mode === "direct")).toBe(true);

    expect(humanizeEventType("capabilities.handoff_issued")).toBe("External Pass Created");
    expect(humanizeEventType("projects.principal_upserted")).toBe("Member or Agent Updated");
    expect(humanizeEscalationReason("exceeds_direct_risk_ceiling", false)).toBe(
      "Exceeds project auto-save threshold",
    );
    expect(humanizeEscalationReason("exceeds_direct_risk_ceiling", true)).toBe(
      "exceeds_direct_risk_ceiling",
    );
  });

  it("extracts and scrubs pass= from URL hash while preserving project and protocol params", () => {
    window.history.replaceState(
      null,
      "",
      "#records?project=proj_demo&protocol=demo.pcr&pass=aira2_cap_secret123",
    );
    const extracted = extractAndScrubPassFromHash();
    expect(extracted).toBe("aira2_cap_secret123");
    expect(window.location.hash).not.toContain("pass=");
    expect(window.location.hash).not.toContain("aira2_cap_secret123");
    expect(window.location.hash).toContain("project=proj_demo");
    expect(window.location.hash).toContain("protocol=demo.pcr");
  });

  it("presents read-only access with the protocol name and local date in Co-Pilot", () => {
    const wrapper = mount(CopilotHandoffVoucherCard, {
      props: {
        projectId: "example",
        protocols: [{ protocol_id: "internal.code", title: "Annual observations", ir_digest: "", version: "1",
          published_by: "", csv_compatible: true, created_at: "" }],
        payload: { preview: {
          allowed: true, checks: [], preset: "peer_review_readonly", name: "Read-Only Review",
          human_contract: {
            record_access: "read", max_commits: null, blind_isolation: false, protocol_ids: ["internal.code"],
            expires_at: "2099-05-01T18:00:00Z", effective_hours: 168, bullets: ["Locked to internal.code"],
          },
        } },
      },
    });
    expect(wrapper.text()).toContain("Annual observations");
    expect(wrapper.text()).toContain("cannot submit or edit");
    expect(wrapper.text()).toContain("2099");
    expect(wrapper.text()).not.toMatch(/internal.code|Unlimited|168h|Submission limit/);
    wrapper.unmount();
  });

  it("renders Sharing & Permissions with live policy matrix, workspace member picker, and human External Pass creation", async () => {
    const mockPasses = [
      {
        token_id: "cap_existing_1",
        name: "Existing Reviewer Pass",
        org_id: "org_demo",
        voucher_kind: "handoff",
        commits_used: 1,
        grant: {
          project_scope: { mode: "selected", project_ids: ["proj_demo"] },
          domain_grants: { org: "read", protocols: "read", records: "write_verified" },
          resource_constraints: { isolation_mode: "self_submitted_only" },
          lifecycle: { max_commits: 10 },
          expires_at: "2099-01-01T00:00:00Z",
        },
        created_by: "admin@demo.lab",
        created_at: "2026-12-14T00:00:00Z",
        revoked_at: null,
      },
    ];

    const testPasses = [...mockPasses, { ...mockPasses[0], name: "Old pass", token_id: "old",
      revoked_at: "2026-10-02T13:00:00Z" }];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/commands/projects.list_principals")) {
        return new Response(
          JSON.stringify({
            status: "ok",
            result: {
              project_id: "proj_demo",
              visibility: "open",
              direct_risk_ceiling: "medium",
              restricted_protocols: [],
              items: [
                {
                  id: "ppr_1",
                  principal_id: "admin@demo.lab",
                  principal_kind: "human",
                  display_name: "Lab Admin",
                  stewardship: "steward",
                  lineage_root: "lin_user_admin",
                  can_attest_facts: ["*"],
                  domain_overrides: {},
                  direct_risk_ceiling: "high",
                  added_by: "system",
                  created_at: "2026-12-14T00:00:00Z",
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/auth/users")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                user_id: "user_alice",
                org_id: "org_demo",
                email: "alice@demo.lab",
                display_name: "Dr. Alice Chen",
                role: "researcher",
                created_at: "2026-12-14T00:00:00Z",
                disabled_at: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/tokens") && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ items: testPasses }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/commands/capabilities.preview_handoff")) {
        return new Response(
          JSON.stringify({
            status: "ok",
            result: {
              allowed: true,
              has_clamps: false,
              preset: "blind_sample_run",
              name: "Blind Sample Submission",
              checks: [
                {
                  dimension: "isolation",
                  label: "Data visibility (blind mode)",
                  status: "pass",
                  requested: "Blind (own submissions only)",
                  effective: "Blind (own submissions only)",
                  parent_ceiling: null,
                  reason: "Recipient can only view records submitted with this pass.",
                },
              ],
              human_contract: {
                preset: "blind_sample_run",
                preset_label: "Blind Sample Submission",
                name: "Blind Sample Submission",
                project_id: "proj_demo",
                project_name: "PCR QC Sandbox",
                protocol_ids: [],
                record_access: "write_verified",
                direct_risk_ceiling: "medium",
                max_commits: 24,
                expires_at: "2099-01-01T00:00:00Z",
                effective_hours: 168,
                blind_isolation: true,
                escalation_rule: "Clean validated submissions save automatically.",
                can_redelegate: false,
                bullets: ["Only reads records submitted with this pass; all other project history is hidden."],
              },
              effective_grant: { expires_at: "2099-01-01T00:00:00Z" },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/commands/capabilities.issue_handoff")) {
        expect(JSON.parse(String(init?.body))).toMatchObject({ account_link: true });
        return new Response(
          JSON.stringify({
            status: "executed",
            result: {
              token_id: "cap_01m9newpass",
              voucher_kind: "handoff",
              deep_link: "#records?project=proj_demo&pass=invite_newsecret",
              grant: { expires_at: "2099-01-01T00:00:00Z" },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const wrapper = mount(ProjectGovernanceModal, {
      props: {
        open: true,
        origin: null,
        project: {
          project_id: "proj_demo",
          org_id: "org_demo",
          slug: "pcr_demo",
          name: "PCR QC Sandbox",
          description: "",
          direct_risk_ceiling: "medium",
          visibility: "open",
          created_at: "2026-12-14T00:00:00Z",
        },
        protocols: [],
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
    });

    await flushPromises();

    // Tab 1: Plain human title, zero paper jargon, live policy preview visible
    const textTab1 = wrapper.text();
    expect(textTab1).toContain("Sharing & Permissions");
    expect(textTab1).toContain("Access & Approvals");
    expect(textTab1).toContain("Members & Agents");
    expect(textTab1).toContain("External Passes");
    expect(textTab1).not.toContain("Actor-symmetric");
    expect(textTab1).not.toContain("Direct Execution Risk Ceiling");
    expect(wrapper.find('[data-testid="gov-policy-preview"]').text()).toContain("Protocols & Records");

    // Tab 2: Shows Manager badge & hides raw lineage_root in Scientist View
    await wrapper.find('[data-testid="gov-tab-principals"]').trigger("click");
    await flushPromises();
    const textTab2 = wrapper.text();
    expect(textTab2).toContain("Lab Admin");
    expect(textTab2).toContain("Manager");
    expect(textTab2).not.toContain("lin_user_admin");
    expect(wrapper.find('[data-testid="gov-member-picker"]').exists()).toBe(true);

    // Tab 3: Shows existing project passes and emits clean human toast without cap_ ULID on create
    await wrapper.find('[data-testid="gov-tab-handoff"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="gov-project-passes"]').text()).toContain("Existing Reviewer Pass");
    expect(wrapper.find('[data-testid="gov-project-passes"]').text()).toContain("1 / 10 submissions");

    const revoked = wrapper.get('[data-testid="gov-pass-row-old"]').text();
    expect(revoked).toContain("Revoked Oct");
    expect(revoked).not.toContain("Expires");
    await wrapper.find('[data-testid="gov-handoff-name-input"]').setValue("Mass Spec Batch #12");
    await vi.waitFor(() => expect(wrapper.find('[data-testid="gov-handoff-preview-card"]').exists()).toBe(true));
    const preview = wrapper.get('[data-testid="gov-handoff-preview-card"]').text();
    expect(preview).toContain("only their own submissions");
    expect(preview).toContain("up to 24 submissions");
    expect(preview).not.toMatch(/168h|expires_at|ceiling|delegation|capability envelope/);
    await wrapper.find("form.gov-form").trigger("submit.prevent");
    await flushPromises();

    const notifyEvents = wrapper.emitted("notify") ?? [];
    const lastNotify = notifyEvents[notifyEvents.length - 1] as [string, string, ...unknown[]] | undefined;
    expect(lastNotify?.[0]).toBe("success");
    expect(lastNotify?.[1]).toContain('External pass "Mass Spec Batch #12" created');
    expect(lastNotify?.[1]).not.toContain("cap_01m9newpass");
    expect(lastNotify?.[1]).not.toContain("attenuated");

    expect(wrapper.find('[data-testid="gov-copy-share-link-btn"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="gov-preview-pass-btn"]').exists()).toBe(true);

    expect(wrapper.html()).not.toContain("invite_newsecret");
    expect(wrapper.text()).not.toContain("Bearer Token");
    // Regression check: parent refresh() replacing props.project object with same project_id MUST NOT wipe mintedHandoff
    await wrapper.setProps({
      project: {
        project_id: "proj_demo",
        org_id: "org_demo",
        slug: "pcr_demo",
        name: "PCR QC Sandbox",
        description: "",
        direct_risk_ceiling: "medium",
        visibility: "open",
        created_at: "2026-12-14T00:00:00Z",
      },
    });
    await flushPromises();
    expect(wrapper.find('[data-testid="gov-minted-handoff"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="gov-copy-share-link-btn"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="gov-preview-pass-btn"]').exists()).toBe(true);
  });
});
