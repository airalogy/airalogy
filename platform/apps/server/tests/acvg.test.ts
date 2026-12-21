import { seedLab, adminPassword, viewerPassword, fixtureInvite } from "./labFixture.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp, EphemeralLoopbackTokenIssuer } from "../src/index.js";

describe("ADR-009 ACVG Full-Stack E2E — Visibility, Blind Sample Handoff, JIT & 7x24 Self-Driving Lab", () => {
  it("enforces flat restricted project visibility, blind sample handoffs with max_commits, JIT elevation, and actor-symmetric multi-agent verification over MCP", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-acvg-test-"));
    const handle = createApp({
      databaseUrl: `sqlite:///${join(tmpDir, "acvg.db")}`,
      storageDir: join(tmpDir, "storage"),
      authRequired: true,
    });

    try {
      await handle.startup();
      await seedLab(handle, true);
      const { app } = handle;

      // 1. Login as workspace custodian (admin@demo.lab) and register researcher Bob + viewer Carol
      const loginAdmin = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@demo.lab", password: adminPassword }),
      });
      expect(loginAdmin.status).toBe(200);
      const adminCookie = loginAdmin.headers.get("set-cookie")!.split(";")[0]!;

      const regBob = await app.request("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "bob@demo.lab",
          display_name: "Bob Researcher",
          password: "bob-password-123",
          invite: await fixtureInvite(handle, "bob@demo.lab", "researcher"),
        }),
      });
      expect(regBob.status).toBe(201);
      const bobCookie = regBob.headers.get("set-cookie")!.split(";")[0]!;
      const bobUser = ((await regBob.json()) as { user: { user_id: string } }).user;

      const loginViewer = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "viewer@demo.lab", password: viewerPassword }),
      });
      expect(loginViewer.status).toBe(200);
      const viewerCookie = loginViewer.headers.get("set-cookie")!.split(";")[0]!;

      const postCmd = async (
        opId: string,
        payload: Record<string, unknown>,
        auth: { cookie?: string; bearer?: string },
      ) => {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (auth.cookie) headers.Cookie = auth.cookie;
        if (auth.bearer) headers.Authorization = `Bearer ${auth.bearer}`;
        const res = await app.request(`/api/commands/${opId}`, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
        return { status: res.status, data: (await res.json()) as Record<string, unknown> };
      };

      const mcpCall = async (
        bearer: string,
        method: string,
        params: Record<string, unknown> = {},
      ) => {
        const res = await app.request("/api/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${bearer}`,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        return { status: res.status, data: (await res.json()) as Record<string, unknown> };
      };

      // 2. Create Open Project A and Restricted Project B
      const openProjRes = await postCmd(
        "org.create_project",
        { request_key: "rk_open_p", slug: "open_lab", name: "Open Lab", visibility: "open" },
        { cookie: adminCookie },
      );
      expect(openProjRes.status).toBe(200);
      const openProjId = String((openProjRes.data.result as Record<string, unknown>).project_id);

      const privProjRes = await postCmd(
        "org.create_project",
        {
          request_key: "rk_priv_p",
          slug: "stealth_ip",
          name: "Stealth Lead Discovery",
          visibility: "restricted",
        },
        { cookie: adminCookie },
      );
      expect(privProjRes.status).toBe(200);
      const privProjId = String((privProjRes.data.result as Record<string, unknown>).project_id);

      // Publish 2 protocols & seed 1 proprietary record + 1 artifact inside restricted project B
      const aimd = "# LC-MS QC\n- Sample: {{var|sample_id: str}}\n- Conc: {{var|conc_ng_ul: decimal}}\n- Pass: {{var|qc_pass: bool}}\n";
      const toml =
        '[protocol]\nid = "demo.lc-ms-qc"\nversion = "1.0.0"\ntitle = "LC-MS QC"\n\n[[assigners]]\nid = "eval_qc"\nscope = "record"\ntrigger_mode = "auto_readonly"\noutputs = ["qc_pass"]\nruntime = "expr-v1"\nexpr = "conc_ng_ul >= 20"\n';
      const pubMain = await postCmd(
        "protocols.publish",
        {
          request_key: "rk_pub_lcms",
          project_id: privProjId,
          files: { "protocol.aimd": aimd, "protocol.toml": toml },
        },
        { cookie: adminCookie },
      );
      expect(pubMain.status, JSON.stringify(pubMain.data)).toBe(200);

      const pubSecret = await postCmd(
        "protocols.publish",
        {
          request_key: "rk_pub_secret",
          project_id: privProjId,
          files: {
            "protocol.aimd": "# Secret SOP\n- Code: {{var|code: str}}\n",
            "protocol.toml": '[protocol]\nid = "demo.secret-sop"\nversion = "1.0.0"\ntitle = "Secret SOP"\n',
          },
        },
        { cookie: adminCookie },
      );
      expect(pubSecret.status).toBe(200);

      const seedRec = await postCmd(
        "records.import_batch",
        {
          request_key: "rk_seed_prop",
          project_id: privProjId,
          protocol_id: "demo.lc-ms-qc",
          format: "csv",
          payload: "sample_id,conc_ng_ul\nPROPRIETARY_LEAD_001,88.0\n",
        },
        { cookie: adminCookie },
      );
      expect(seedRec.status).toBe(200);

      // Upload a confidential artifact inside restricted project B
      const form = new FormData();
      form.append("file", new File([new TextEncoder().encode("TOP_SECRET_SPECTRUM")], "secret.txt", { type: "text/plain" }));
      form.append("project_id", privProjId);
      const artUp = await app.request("/api/artifacts", {
        method: "POST",
        headers: { Cookie: adminCookie },
        body: form,
      });
      expect(artUp.status).toBe(201);
      const secretArtId = String(((await artUp.json()) as { artifact_id: string }).artifact_id);

      // 3. Fail-Closed Visibility Isolation: Bob sees Open Project A, CANNOT see Restricted Project B anywhere!
      const bobProjListRes = await app.request("/api/orgs/org_demo_lab/projects", {
        headers: { Cookie: bobCookie },
      });
      expect(bobProjListRes.status).toBe(200);
      const bobProjIds = (
        (await bobProjListRes.json()) as { items: Array<{ project_id: string }> }
      ).items.map((p) => p.project_id);
      expect(bobProjIds).toContain(openProjId);
      expect(bobProjIds).not.toContain(privProjId);

      const bobWarehouse = await postCmd("org.query_records_warehouse", {}, { cookie: bobCookie });
      expect(bobWarehouse.status).toBe(200);
      expect((bobWarehouse.data.result as Record<string, unknown>).total_matched).toBe(0);

      const bobSecretArt = await app.request(`/api/artifacts/${secretArtId}`, {
        headers: { Cookie: bobCookie },
      });
      expect(bobSecretArt.status).toBe(404);

      const bobDirectRead = await postCmd(
        "protocols.list",
        { project_id: privProjId },
        { cookie: bobCookie },
      );
      expect(bobDirectRead.status).toBe(403);
      const boundary = ((bobDirectRead.data.error as Record<string, unknown>).details as Record<string, unknown>)
        .boundary as Record<string, unknown>;
      expect(boundary.code).toBe("project_out_of_scope");
      expect(boundary.jit_requestable).toBe(true);

      // 4. JIT Capability Negotiation & Monotonic Attenuation:
      // Bob CAN mint a 15-min JIT read voucher for Open Project A, CANNOT mint JIT for Restricted Project B
      const jitOpen = await app.request("/api/capabilities/jit", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: bobCookie },
        body: JSON.stringify({ target_project_id: openProjId, access: "read", ttl_minutes: 15 }),
      });
      expect(jitOpen.status).toBe(201);

      const jitPriv = await app.request("/api/capabilities/jit", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: bobCookie },
        body: JSON.stringify({ target_project_id: privProjId, access: "read", ttl_minutes: 15 }),
      });
      expect(jitPriv.status).toBe(403);

      // Viewer cannot mint tokens (403)
      const viewerMint = await app.request("/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: viewerCookie },
        body: JSON.stringify({ name: "Bad", domain_grants: { records: "write_direct" } }),
      });
      expect(viewerMint.status).toBe(403);

      // Add Bob as participant on Restricted Project B -> now visible to Bob!
      const addBob = await postCmd(
        "projects.upsert_principal",
        {
          request_key: "rk_add_bob",
          project_id: privProjId,
          principal_id: bobUser.user_id,
          principal_kind: "human",
          display_name: "Bob Researcher",
          stewardship: "participant",
        },
        { cookie: adminCookie },
      );
      expect(addBob.status).toBe(200);
      const bobReadNow = await postCmd(
        "protocols.list",
        { project_id: privProjId },
        { cookie: bobCookie },
      );
      expect(bobReadNow.status).toBe(200);

      // 5. Blind Sample Handoff Voucher (`self_submitted_only` + `protocol_ids: ["demo.lc-ms-qc"]` + `max_commits: 2`)
      const handoffRes = await postCmd(
        "capabilities.issue_handoff",
        {
          request_key: "rk_handoff_ms",
          project_id: privProjId,
          name: "Mass Spec Core Facility Batch 01",
          preset: "blind_sample_run",
          protocol_ids: ["demo.lc-ms-qc"],
          max_commits: 2,
          expires_in_hours: 48,
        },
        { cookie: adminCookie },
      );
      expect(handoffRes.status).toBe(200);
      const handoffResult = handoffRes.data.result as Record<string, unknown>;
      const handoffToken = String(handoffResult.bearer_token);
      expect(String(handoffResult.deep_link)).toContain(`project=${encodeURIComponent(privProjId)}`);
      expect(String(handoffResult.deep_link)).toContain(`pass=${encodeURIComponent(handoffToken)}`);

      // 5.0 Inspect External Pass & Bearer-scoped project listing + project-filtered pass ledger
      const inspectRes = await app.request("/api/capabilities/inspect", {
        headers: { Authorization: `Bearer ${handoffToken}` },
      });
      expect(inspectRes.status).toBe(200);
      const inspectJson = (await inspectRes.json()) as Record<string, unknown>;
      expect(inspectJson.preset).toBe("blind_sample_run");
      expect(inspectJson.name).toBe("Mass Spec Core Facility Batch 01");
      expect(inspectJson.project_id).toBe(privProjId);
      expect(inspectJson.commits_used).toBe(0);
      expect(inspectJson.max_commits).toBe(2);

      const guestProjRes = await app.request(`/api/orgs/${encodeURIComponent(String(inspectJson.org_id))}/projects`, {
        headers: { Authorization: `Bearer ${handoffToken}` },
      });
      expect(guestProjRes.status).toBe(200);
      const guestProjJson = (await guestProjRes.json()) as { items: Array<{ project_id: string }> };
      expect(guestProjJson.items.map((p) => p.project_id)).toEqual([privProjId]);

      const projPassListRes = await app.request(
        `/api/tokens?project_id=${encodeURIComponent(privProjId)}&voucher_kind=handoff`,
        { headers: { Cookie: adminCookie } },
      );
      expect(projPassListRes.status).toBe(200);
      const projPassListJson = (await projPassListRes.json()) as { items: Array<{ name: string; voucher_kind: string }> };
      expect(projPassListJson.items.some((t) => t.name === "Mass Spec Core Facility Batch 01" && t.voucher_kind === "handoff")).toBe(true);

      // 5a. Blind Core Facility CANNOT access `secret_sop`
      const secretDenied = await postCmd(
        "protocols.get",
        { project_id: privProjId, protocol_id: "demo.secret-sop" },
        { bearer: handoffToken },
      );
      expect(secretDenied.status).toBe(403);

      // 5b. Blind Core Facility sees 0 historical proprietary records before submitting!
      const blindList0 = await postCmd(
        "records.list",
        { project_id: privProjId, protocol_id: "demo.lc-ms-qc" },
        { bearer: handoffToken },
      );
      expect(blindList0.status, JSON.stringify(blindList0.data)).toBe(200);
      expect(((blindList0.data.result as Record<string, unknown>).items as unknown[]).length).toBe(0);

      // 5c. Submits 2 clean QC-passing samples -> BOTH auto-commit cleanly via `write_verified`!
      const sub1 = await postCmd(
        "records.import_batch",
        {
          request_key: "rk_ms_1",
          project_id: privProjId,
          protocol_id: "demo.lc-ms-qc",
          format: "csv",
          payload: "sample_id,conc_ng_ul\nMS_BATCH_01,45.2\n",
        },
        { bearer: handoffToken },
      );
      expect(sub1.status).toBe(200);
      expect(sub1.data.status).toBe("executed");
      expect(sub1.data.commit_mode).toBe("verified_auto");

      // Blind list now shows ONLY the 1 record submitted by this voucher (still hides PROPRIETARY_LEAD_001!)
      const blindList1 = await postCmd(
        "records.list",
        { project_id: privProjId, protocol_id: "demo.lc-ms-qc" },
        { bearer: handoffToken },
      );
      const blindItems1 = (blindList1.data.result as { items: Array<{ data: { sample_id: string } }> }).items;
      expect(blindItems1.map((i) => i.data.sample_id)).toEqual(["MS_BATCH_01"]);

      // 2nd commit consumes quota (2/2) and auto-revokes voucher on exhaustion!
      const sub2 = await postCmd(
        "records.import_batch",
        {
          request_key: "rk_ms_2",
          project_id: privProjId,
          protocol_id: "demo.lc-ms-qc",
          format: "csv",
          payload: "sample_id,conc_ng_ul\nMS_BATCH_02,51.8\n",
        },
        { bearer: handoffToken },
      );
      expect(sub2.status).toBe(200);
      expect(sub2.data.status).toBe("executed");

      // 3rd commit rejected fail-closed (auto-revoked on exhaustion)
      const sub3 = await postCmd(
        "records.import_batch",
        {
          request_key: "rk_ms_3",
          project_id: privProjId,
          protocol_id: "demo.lc-ms-qc",
          format: "csv",
          payload: "sample_id,conc_ng_ul\nMS_BATCH_03,60.0\n",
        },
        { bearer: handoffToken },
      );
      expect([401, 403]).toContain(sub3.status);
      const inspectExhausted = await app.request("/api/capabilities/inspect", {
        headers: { Authorization: `Bearer ${handoffToken}` },
      });
      expect(inspectExhausted.status).toBe(401);

      // 6. 7x24 Self-Driving Lab Closed Loop over MCP (Actor-Symmetric Independent Verification!)
      // Provision Bench Executor Agent (lineage A) and Independent QC Auditor Agent (lineage B)
      const execProvision = await postCmd(
        "projects.upsert_principal",
        {
          request_key: "rk_agt_exec",
          project_id: privProjId,
          principal_id: "agt_bench_executor",
          principal_kind: "in_container_agent",
          display_name: "Bench Executor Agent",
          stewardship: "participant",
          lineage_root: "lin_sdl_executor_a",
          issue_independent_token: true,
        },
        { cookie: adminCookie },
      );
      expect(execProvision.status).toBe(200);
      const execToken = String(
        ((execProvision.data.result as Record<string, unknown>).issued_token as Record<string, unknown>)
          .bearer_token,
      );

      const auditorProvision = await postCmd(
        "projects.upsert_principal",
        {
          request_key: "rk_agt_auditor",
          project_id: privProjId,
          principal_id: "agt_qc_auditor",
          principal_kind: "external_agent",
          display_name: "Independent QC Auditor Agent",
          stewardship: "steward",
          lineage_root: "lin_sdl_auditor_b",
          can_attest_facts: ["records", "protocols"],
          issue_independent_token: true,
        },
        { cookie: adminCookie },
      );
      expect(auditorProvision.status).toBe(200);
      const auditorToken = String(
        ((auditorProvision.data.result as Record<string, unknown>).issued_token as Record<string, unknown>)
          .bearer_token,
      );

      // 6a. Bench Executor Agent submits a record with QC failure (conc = 5.0 -> qc_pass = false) over MCP
      const mcpAnom = await mcpCall(execToken, "tools/call", {
        name: "records__import_batch",
        arguments: {
          request_key: "rk_sdl_anom_1",
          project_id: privProjId,
          protocol_id: "demo.lc-ms-qc",
          format: "csv",
          payload: "sample_id,conc_ng_ul\nSDL_LOW_STD_01,5.0\n",
        },
      });
      expect(mcpAnom.status).toBe(200);
      const anomSc = (mcpAnom.data.result as { isError: boolean; structuredContent: Record<string, unknown> });
      expect(anomSc.isError).toBe(false);
      expect(anomSc.structuredContent.status).toBe("pending_approval");
      const pendingOpId = String(anomSc.structuredContent.operation_id);
      const govMeta = anomSc.structuredContent.governance as Record<string, unknown>;
      expect((govMeta.escalation_reasons as string[]).some((r) => r.includes("qc_verdict_failed"))).toBe(true);

      // 6b. Bench Executor Agent CANNOT self-approve over MCP!
      const selfApprove = await mcpCall(execToken, "tools/call", {
        name: "approvals__attest_and_commit",
        arguments: {
          request_key: "rk_self_approve",
          operation_id: pendingOpId,
          verdict: "verified",
          summary: "Attempting self-attestation",
        },
      });
      expect((selfApprove.data.result as { isError: boolean }).isError).toBe(true);

      // 6c. Independent QC Auditor Agent inspects pending tickets & attests facts to Commit over MCP (zero human bottleneck!)
      const auditorList = await mcpCall(auditorToken, "tools/call", {
        name: "approvals__list",
        arguments: { status: "pending_approval", project_id: privProjId },
      });
      const pendingItems = (
        (auditorList.data.result as { structuredContent: { result: { items: Array<{ operation_id: string }> } } })
          .structuredContent.result.items
      );
      expect(pendingItems.map((t) => t.operation_id)).toContain(pendingOpId);

      const auditorCommit = await mcpCall(auditorToken, "tools/call", {
        name: "approvals__attest_and_commit",
        arguments: {
          request_key: "rk_auditor_attest_1",
          operation_id: pendingOpId,
          verdict: "verified",
          summary: "Verified intentional 5.0 ng/uL low-limit standard against calibration curve",
          evidence_refs: [{ kind: "check", id: "std_curve_low_point", note: "Expected 5.0 ng/uL" }],
        },
      });
      const commitSc = auditorCommit.data.result as {
        isError: boolean;
        structuredContent: { result: Record<string, unknown> };
      };
      expect(commitSc.isError, JSON.stringify(commitSc)).toBe(false);
      expect(commitSc.structuredContent.result.status).toBe("executed");
      const attestation = commitSc.structuredContent.result.attestation as Record<string, unknown>;
      expect(attestation.actor_kind).toBe("external_agent");
      expect(attestation.lineage_root).toBe("lin_sdl_auditor_b");
      expect(String(attestation.attestation_digest)).toMatch(/^sha256:[0-9a-f]{64}$/);

      // 6d. Verify access.explain works cleanly for agents over MCP
      const explainRes = await mcpCall(auditorToken, "tools/call", {
        name: "access__explain",
        arguments: { operation_id: "records.import_batch", project_id: privProjId },
      });
      const explainSc = (
        explainRes.data.result as { isError: boolean; structuredContent: { result: Record<string, unknown> } }
      );
      expect(explainSc.isError).toBe(false);
      expect(explainSc.structuredContent.result.allowed).toBe(true);
      expect(explainSc.structuredContent.result.lineage_root).toBe("lin_sdl_auditor_b");

      // 6e. Verify capabilities.preview_handoff dry-run: zero DB token minted & monotonic attenuation clamp detection
      const tokensBefore = await handle.runtime.db.queryOne<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM core_scoped_tokens",
      );
      const previewOk = await app.request("/api/commands/capabilities.preview_handoff", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
        },
        body: JSON.stringify({
          project_id: privProjId,
          preset: "blind_sample_run",
          max_commits: 4,
          expires_in_hours: 48,
        }),
      });
      const previewOkJson = (await previewOk.json()) as {
        result: {
          allowed: boolean;
          has_clamps: boolean;
          human_contract: { blind_isolation: boolean; max_commits: number; effective_hours: number };
        };
      };
      expect(previewOk.status).toBe(200);
      expect(previewOkJson.result.allowed, JSON.stringify(previewOkJson.result)).toBe(true);
      expect(previewOkJson.result.human_contract.blind_isolation).toBe(true);
      expect(previewOkJson.result.human_contract.max_commits).toBe(4);
      const tokensAfter = await handle.runtime.db.queryOne<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM core_scoped_tokens",
      );
      expect(tokensAfter?.cnt).toBe(tokensBefore?.cnt);

      // 6f. Verify clamping when a bounded parent pass previews an expanded child pass
      const boundedIssue = await app.request("/api/commands/capabilities.issue_handoff", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          request_key: "rk_bounded_parent_1",
          project_id: privProjId,
          preset: "custom",
          max_commits: 2,
          expires_in_hours: 12,
          isolation_mode: "self_submitted_only",
          domain_grants: { org: "read", protocols: "read", records: "write_review" },
        }),
      });
      const boundedJson = (await boundedIssue.json()) as { result: { bearer_token: string } };
      expect(boundedIssue.status).toBe(200);
      const clampPreview = await app.request("/api/commands/capabilities.preview_handoff", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${boundedJson.result.bearer_token}`,
        },
        body: JSON.stringify({
          project_id: privProjId,
          preset: "co_author_propose",
          max_commits: 50,
          expires_in_hours: 168,
        }),
      });
      const clampJson = (await clampPreview.json()) as {
        result: {
          allowed: boolean;
          has_clamps: boolean;
          checks: Array<{ dimension: string; status: string }>;
          human_contract: { blind_isolation: boolean; max_commits: number };
        };
      };
      expect(clampPreview.status).toBe(200);
      expect(clampJson.result.allowed).toBe(true);
      expect(clampJson.result.has_clamps).toBe(true);
      expect(clampJson.result.human_contract.blind_isolation).toBe(true);
      expect(clampJson.result.human_contract.max_commits).toBe(2);
      expect(clampJson.result.checks.find((c) => c.dimension === "quota")?.status).toBe("clamped");
      expect(clampJson.result.checks.find((c) => c.dimension === "isolation")?.status).toBe("clamped");
      expect(clampJson.result.checks.find((c) => c.dimension === "ttl")?.status).toBe("clamped");

      // 6g. Wave C: records.preview_batch (zero writes, row-level errors + QC warnings + performed_at),
      //     workspace.stage_research_draft (verified vs unverified refs + blind isolation), and action_card projection
      const recsBeforePreview = await handle.runtime.db.queryOne<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM core_record_revisions",
      );
      const batchPreview = await postCmd(
        "records.preview_batch",
        {
          project_id: privProjId,
          protocol_id: "demo.lc-ms-qc",
          format: "csv",
          payload: [
            "sample_id,conc_ng_ul,performed_at",
            "PREVIEW_OK_1,42.5,1854-04-12",
            "PREVIEW_LOW_QC,5.0,1854-04-13",
            "PREVIEW_BAD_NUM,not-a-number,1854-04-14",
          ].join("\n"),
        },
        { cookie: adminCookie },
      );
      expect(batchPreview.status, JSON.stringify(batchPreview.data)).toBe(200);
      const bpRes = batchPreview.data.result as {
        total_rows: number;
        valid_count: number;
        warning_count: number;
        error_count: number;
        rows: Array<{ row_index: number; valid: boolean; performed_at: string | null; errors: string[]; warnings: string[] }>;
      };
      expect(bpRes.total_rows).toBe(3);
      expect(bpRes.valid_count).toBe(2);
      expect(bpRes.warning_count).toBe(1);
      expect(bpRes.error_count).toBe(1);
      expect(bpRes.rows[0]?.performed_at).toBe("1854-04-12T09:00:00Z");
      expect(bpRes.rows[1]?.warnings.length).toBeGreaterThan(0);
      expect(bpRes.rows[2]?.valid).toBe(false);
      expect(bpRes.rows[2]?.errors.length).toBeGreaterThan(0);
      const recsAfterPreview = await handle.runtime.db.queryOne<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM core_record_revisions",
      );
      expect(recsAfterPreview?.cnt).toBe(recsBeforePreview?.cnt);

      const seededRecordId = String(
        ((seedRec.data.result as { records?: Array<{ record_id: string }> }).records ?? [])[0]?.record_id ?? "",
      );
      expect(seededRecordId).toMatch(/^rec_/);

      const stagedAdmin = await postCmd(
        "workspace.stage_research_draft",
        {
          project_id: privProjId,
          target_kind: "knowledge",
          title: "LC-MS Lead Synthesis",
          body_markdown: "Confirmed proprietary lead sample passed concentration gate.",
          tags: ["qc", "lead"],
          evidence_refs: [seededRecordId, "demo.lc-ms-qc", "rec_01zzzzzzzzzzzzzzzzzzzzzzzz"],
        },
        { cookie: adminCookie },
      );
      expect(stagedAdmin.status, JSON.stringify(stagedAdmin.data)).toBe(200);
      const stRes = stagedAdmin.data.result as {
        verified_refs: Array<{ kind: string; id: string }>;
        unverified_refs: Array<{ raw: string; reason: string }>;
      };
      expect(stRes.verified_refs.map((r) => `${r.kind}:${r.id}`)).toEqual([
        `record:${seededRecordId}`,
        "protocol:demo.lc-ms-qc",
      ]);
      expect(stRes.unverified_refs).toHaveLength(1);
      expect(stRes.unverified_refs[0]?.raw).toBe("rec_01zzzzzzzzzzzzzzzzzzzzzzzz");

      // Blind guest must NOT be able to verify admin's proprietary record via stage_research_draft
      const stagedBlind = await postCmd(
        "workspace.stage_research_draft",
        {
          project_id: privProjId,
          target_kind: "knowledge",
          title: "Probe",
          body_markdown: "Trying to resolve another user's record.",
          evidence_refs: [seededRecordId],
        },
        { bearer: boundedJson.result.bearer_token },
      );
      expect(stagedBlind.status).toBe(200);
      const stBlindRes = stagedBlind.data.result as {
        verified_refs: Array<{ id: string }>;
        unverified_refs: Array<{ raw: string }>;
      };
      expect(stBlindRes.verified_refs).toHaveLength(0);
      expect(stBlindRes.unverified_refs[0]?.raw).toBe(seededRecordId);

      // Deterministic server-side action_card projection (unwrapping outer { status, result } envelope)
      const issuer = new EphemeralLoopbackTokenIssuer({
        db: handle.runtime.db,
        host: handle.runtime.host,
        baseUrl: "http://127.0.0.1:8000",
      });
      const evPass = issuer.recordRunActivity({
        runId: "run_wave_c",
        toolName: "capabilities__preview_handoff",
        operationId: "capabilities.preview_handoff",
        args: { project_id: privProjId, name: "CRO Run", preset: "blind_sample_run", max_commits: 4 },
        status: "executed",
        result: { status: "executed", result: previewOkJson.result },
      });
      expect(evPass.action_card?.kind).toBe("handoff_voucher");
      expect((evPass.action_card?.payload.preview as { allowed: boolean }).allowed).toBe(true);

      const evBatch = issuer.recordRunActivity({
        runId: "run_wave_c",
        toolName: "records__preview_batch",
        operationId: "records.preview_batch",
        args: { project_id: privProjId, protocol_id: "demo.lc-ms-qc", format: "csv", payload: "a\n1\n" },
        status: "executed",
        result: { status: "executed", result: bpRes },
      });
      expect(evBatch.action_card?.kind).toBe("batch_import");
      expect(evBatch.action_card?.payload.raw_payload).toBe("a\n1\n");
      expect(evBatch.action_card?.payload.payload_omitted).toBe(false);

      const evBigBatch = issuer.recordRunActivity({
        runId: "run_wave_c",
        toolName: "records__preview_batch",
        operationId: "records.preview_batch",
        args: {
          project_id: privProjId,
          protocol_id: "demo.lc-ms-qc",
          format: "csv",
          payload: "x".repeat(70_000),
        },
        status: "executed",
        result: { status: "executed", result: bpRes },
      });
      expect(evBigBatch.action_card?.payload.payload_omitted).toBe(true);
      expect(evBigBatch.action_card?.payload.raw_payload).toBeUndefined();

      const evDraft = issuer.recordRunActivity({
        runId: "run_wave_c",
        toolName: "workspace__stage_research_draft",
        operationId: "workspace.stage_research_draft",
        args: { project_id: privProjId, target_kind: "knowledge", title: "LC-MS Lead Synthesis" },
        status: "executed",
        result: { status: "executed", result: stRes },
      });
      expect(evDraft.action_card?.kind).toBe("research_draft");
      expect(evDraft.action_card?.title).toBe("LC-MS Lead Synthesis");

      // 6h. Wave E: workspace.get_research_metrics (WMRC counts negative/exclusion records & isolates blind guests)
      const exclRec = await postCmd(
        "records.import_batch",
        {
          request_key: "rk_seed_excl",
          project_id: privProjId,
          protocol_id: "demo.lc-ms-qc",
          format: "csv",
          payload: "sample_id,conc_ng_ul,performed_at\nEXCLUDED_LOT_001,4.2,1854-07-14\n",
        },
        { cookie: adminCookie },
      );
      expect(exclRec.status, JSON.stringify(exclRec.data)).toBe(200);
      const wmrcAdmin = await postCmd(
        "workspace.get_research_metrics",
        { project_id: privProjId, window_days: 7 },
        { cookie: adminCookie },
      );
      expect(wmrcAdmin.status, JSON.stringify(wmrcAdmin.data)).toBe(200);
      const wmRes = wmrcAdmin.data.result as {
        effective_scope: string;
        window: {
          wmrc_total: number;
          committed_records: number;
          negative_or_exclusion_records: number;
          completed_delegations: number;
        };
      };
      expect(wmRes.effective_scope).toBe("window");
      expect(wmRes.window.committed_records).toBeGreaterThanOrEqual(2);
      expect(wmRes.window.negative_or_exclusion_records).toBeGreaterThanOrEqual(1);
      expect(wmRes.window.wmrc_total).toBeGreaterThanOrEqual(wmRes.window.committed_records);

      const wmrcBlind = await postCmd(
        "workspace.get_research_metrics",
        { project_id: privProjId, window_days: 7 },
        { bearer: boundedJson.result.bearer_token },
      );
      expect(wmrcBlind.status).toBe(200);
      const wmBlindRes = wmrcBlind.data.result as {
        window: { committed_records: number; wmrc_total: number; completed_delegations: number };
      };
      expect(wmBlindRes.window.committed_records).toBe(0);
      expect(wmBlindRes.window.completed_delegations).toBe(0);

      // 8. PR-04 Hardening Regressions:
      // 8a. Blind `self_submitted_only` voucher querying `org.query_records_warehouse` sees 0 host records,
      //     whereas authorized custodian can retrieve a targeted record in 1 hop via `query`!
      const blindWarehouse = await postCmd(
        "org.query_records_warehouse",
        { project_ids: [privProjId], state: "all" },
        { bearer: boundedJson.result.bearer_token },
      );
      expect(blindWarehouse.status).toBe(200);
      expect((blindWarehouse.data.result as { total_matched: number }).total_matched).toBe(0);

      const queryWarehouse = await postCmd(
        "org.query_records_warehouse",
        { query: "PROPRIETARY_LEAD_001" },
        { cookie: adminCookie },
      );
      expect(queryWarehouse.status).toBe(200);
      expect((queryWarehouse.data.result as { total_matched: number }).total_matched).toBe(1);

      // 8b. `auto_revoke_on_exhaustion: false` preserves external CRO self-read receipt after hitting max_commits
      //     while blocking any 3rd write fail-closed with 403 `voucher_exhausted`
      const receiptPassRes = await postCmd(
        "capabilities.issue_handoff",
        {
          request_key: "rk_handoff_receipt_mode",
          project_id: privProjId,
          name: "CRO Blind Receipt Pass",
          preset: "blind_sample_run",
          protocol_ids: ["demo.lc-ms-qc"],
          max_commits: 2,
          auto_revoke_on_exhaustion: false,
          expires_in_hours: 48,
        },
        { cookie: adminCookie },
      );
      expect(receiptPassRes.status).toBe(200);
      const receiptBearer = String((receiptPassRes.data.result as Record<string, unknown>).bearer_token);
      for (const [idx, code, conc] of [
        [1, "CRO_A", "32.0"],
        [2, "CRO_B", "47.0"],
      ] as const) {
        const s = await postCmd(
          "records.import_batch",
          {
            request_key: `rk_cro_receipt_${idx}`,
            project_id: privProjId,
            protocol_id: "demo.lc-ms-qc",
            format: "csv",
            payload: `sample_id,conc_ng_ul\n${code},${conc}\n`,
          },
          { bearer: receiptBearer },
        );
        expect(s.status).toBe(200);
      }
      const thirdTry = await postCmd(
        "records.import_batch",
        {
          request_key: "rk_cro_receipt_3",
          project_id: privProjId,
          protocol_id: "demo.lc-ms-qc",
          format: "csv",
          payload: "sample_id,conc_ng_ul\nCRO_C,55.0\n",
        },
        { bearer: receiptBearer },
      );
      expect(thirdTry.status).toBe(403);
      const inspectReceipt = await app.request("/api/capabilities/inspect", {
        headers: { Authorization: `Bearer ${receiptBearer}` },
      });
      expect(inspectReceipt.status).toBe(200);
      const inspectReceiptJson = (await inspectReceipt.json()) as Record<string, unknown>;
      expect(inspectReceiptJson.commits_used).toBe(2);
      expect(inspectReceiptJson.max_commits).toBe(2);
      expect(inspectReceiptJson.quota_exhausted).toBe(true);
      expect(inspectReceiptJson.can_write_records).toBe(false);
      expect(inspectReceiptJson.read_only).toBe(true);
      const croSelfList = await postCmd(
        "records.list",
        { project_id: privProjId, protocol_id: "demo.lc-ms-qc" },
        { bearer: receiptBearer },
      );
      expect(croSelfList.status).toBe(200);
      expect(
        ((croSelfList.data.result as { items: Array<{ data: { sample_id: string } }> }).items).map(
          (r) => r.data.sample_id,
        ),
      ).toEqual(["CRO_A", "CRO_B"]);

      // 8c. Fail-closed `approvals.attest_and_commit(verdict="rejected")` blocks unauthorized peer rejection
      //     and surfaces steward-returned remediation notes in `workspace.get_work_feed.returned_reviews`
      const pendingTicketRes = await postCmd(
        "records.import_batch",
        {
          request_key: "rk_pending_for_return",
          project_id: privProjId,
          protocol_id: "demo.lc-ms-qc",
          format: "csv",
          payload: "sample_id,conc_ng_ul\nNEEDS_CURVE_VER,28.4\n",
        },
        { bearer: boundedJson.result.bearer_token },
      );
      expect(pendingTicketRes.data.status).toBe("pending_approval");
      const returnOpId = String(pendingTicketRes.data.operation_id);

      const unauthPeerReject = await postCmd(
        "approvals.attest_and_commit",
        {
          request_key: "rk_unauth_peer_reject",
          operation_id: returnOpId,
          verdict: "rejected",
          summary: "Unauthorized peer attempt",
        },
        { cookie: bobCookie },
      );
      expect(unauthPeerReject.status).toBe(403);

      // Even a `write_review` / `direct_risk_ceiling = none` token without `can_attest_facts`
      // must fail closed with 403 in preview precheck (zero meta-approval spam tickets!)
      const lowCeilPeerTokRes = await app.request("/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          name: "Low Ceiling Peer",
          principal_id: bobUser.user_id,
          lineage_root: `lin_user_${bobUser.user_id}`,
          project_scope: { mode: "selected", project_ids: [privProjId] },
          domain_grants: { org: "write_review", records: "write_review" },
          can_attest_facts: [],
          direct_risk_ceiling: "none",
          expires_in_hours: 1,
        }),
      });
      const lowCeilPeerBearer = String(
        ((await lowCeilPeerTokRes.json()) as { bearer_token: string }).bearer_token,
      );
      const lowCeilReject = await postCmd(
        "approvals.attest_and_commit",
        {
          request_key: "rk_unauth_lowceil_reject",
          operation_id: returnOpId,
          verdict: "rejected",
          summary: "Should not enqueue meta-approval ticket",
        },
        { bearer: lowCeilPeerBearer },
      );
      expect(lowCeilReject.status).toBe(403);

      const stewardReject = await postCmd(
        "approvals.attest_and_commit",
        {
          request_key: "rk_steward_return",
          operation_id: returnOpId,
          verdict: "rejected",
          summary: "Missing updated calibration curve version; retain raw readings and supplement curve ID.",
        },
        { cookie: adminCookie },
      );
      expect(stewardReject.status).toBe(200);
      expect((stewardReject.data.result as Record<string, unknown>).status).toBe("rejected");

      const feedAfterReturn = await postCmd(
        "workspace.get_work_feed",
        { project_id: privProjId, scope: "project" },
        { cookie: bobCookie },
      );
      expect(feedAfterReturn.status).toBe(200);
      const returnedList = (
        feedAfterReturn.data.result as {
          returned_reviews: Array<{ operation_id: string; decision_note: string | null }>;
        }
      ).returned_reviews;
      expect(
        returnedList.some(
          (r) =>
            r.operation_id === returnOpId &&
            String(r.decision_note).includes("Missing updated calibration curve version"),
        ),
      ).toBe(true);
    } finally {
      await handle.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
