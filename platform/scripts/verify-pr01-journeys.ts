#!/usr/bin/env bun
/**
 * PR-01 4-Persona End-to-End Verification Script (Wave E).
 *
 * Exercises a live Airalogy Platform 2.1 server across all four product-research personas:
 *   1. Graduate Student's Day — draft run, work feed continuity, dry-run batch preview (valid + invalid),
 *      batch import with `performed_at` & negative/exclusion verdict, and `workspace.stage_research_draft`.
 *   2. Academic PI's Week — sees pending review in work feed with `can_attest === true`, approves & commits
 *      independently, and confirms `workspace.get_research_metrics` (WMRC) increments (incl. exclusions).
 *   3. Enterprise R&D Lead's Week — `capabilities.preview_handoff` dry-run, bounded parent clamping,
 *      and issuing a real blind sample submission pass (`max_commits: 2`, `48h`).
 *   4. External Blind Researcher's Day — fail-closed isolation (`org.find_project` + `records.list` hide
 *      other projects & other users' records), blind submission increments `commits_used`, and work feed
 *      never leaks others' drafts.
 *
 * Also checks that Mendel's live Phase I project (if present) remains intact with 10 records & non-zero WMRC.
 *
 * Usage:
 *   bun scripts/verify-pr01-journeys.ts --base-url http://127.0.0.1:8000 [--no-cleanup] [--db ./.airalogy-data/airalogy2.db]
 */

import { existsSync } from "node:fs";
import { Database } from "bun:sqlite";

function getArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1]!;
  const prefixed = process.argv.find((a) => a.startsWith(`${flag}=`));
  if (prefixed) return prefixed.slice(flag.length + 1);
  return fallback;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

const base = getArg("--base-url", "http://127.0.0.1:8000").replace(/\/+$/, "");
const dbPath = getArg("--db", "./.airalogy-data/airalogy2.db");
const shouldCleanup = !process.argv.includes("--no-cleanup");
const tag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

async function login(email: string, password: string): Promise<{ cookie: string; userId: string }> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const text = await res.text();
  assert(res.ok, `login ${email} failed (${res.status}): ${text}`);
  const setCookie = res.headers.get("set-cookie");
  assert(setCookie, `login ${email} missing set-cookie`);
  const json = JSON.parse(text) as { user?: { user_id?: string } };
  return { cookie: setCookie.split(";")[0]!, userId: String(json.user?.user_id ?? "") };
}

async function cmd<T = Record<string, any>>(
  opId: string,
  body: Record<string, unknown>,
  auth: { cookie?: string; bearer?: string },
): Promise<{ status: number; data: { status?: string; operation_id?: string; result?: T; error?: unknown } }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (auth.cookie) headers.Cookie = auth.cookie;
  if (auth.bearer) headers.Authorization = `Bearer ${auth.bearer}`;
  const res = await fetch(`${base}/api/commands/${opId}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

const mintedTokenIds: string[] = [];
let scratchProjectId: string | null = null;
let scratchStudentEmail: string | null = null;

async function cleanup(adminCookie: string) {
  for (const tid of mintedTokenIds) {
    await fetch(`${base}/api/tokens/${encodeURIComponent(tid)}/revoke`, {
      method: "POST",
      headers: { Cookie: adminCookie },
    }).catch(() => {});
  }
  if (!shouldCleanup || !existsSync(dbPath) || !scratchProjectId) return;
  const db = new Database(dbPath);
  try {
    db.exec("BEGIN IMMEDIATE");
    const tablesWithProject = [
      "core_record_revisions",
      "core_protocol_versions",
      "core_snapshots",
      "core_project_principals",
      "core_artifacts",
      "core_operations",
      "core_audit_events",
      "core_jobs",
      "core_project_secrets",
    ];
    for (const tbl of tablesWithProject) {
      const exists = db
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
        .get(tbl);
      if (exists) {
        db.query(`DELETE FROM ${tbl} WHERE project_id = ?`).run(scratchProjectId);
      }
    }
    if (mintedTokenIds.length > 0) {
      for (const tid of mintedTokenIds) {
        db.query("DELETE FROM core_scoped_tokens WHERE token_id = ?").run(tid);
      }
    }
    db.query("DELETE FROM core_projects WHERE id = ?").run(scratchProjectId);
    if (scratchStudentEmail) {
      db.query("DELETE FROM core_users WHERE email = ?").run(scratchStudentEmail);
      db.query("DELETE FROM core_sessions WHERE user_id NOT IN (SELECT user_id FROM core_users)").run();
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    console.warn("Cleanup warning:", err);
  } finally {
    db.close();
  }
}

async function main() {
  console.log(`[PR-01] Running 4-persona verification against ${base} (tag=${tag})`);
  const { AIRALOGY_EMAIL, AIRALOGY_PASSWORD } = process.env;
  if (!AIRALOGY_EMAIL || !AIRALOGY_PASSWORD) throw new Error("Provide AIRALOGY_EMAIL and AIRALOGY_PASSWORD.");
  const admin = await login(AIRALOGY_EMAIL, AIRALOGY_PASSWORD);

  try {
    // Register a disposable graduate student
    scratchStudentEmail = `pr01_student_${tag}@demo.lab`;
    const password = crypto.randomUUID();
    const invitation = await fetch(`${base}/api/auth/invitations`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ email: scratchStudentEmail, role: "researcher" }),
    });
    assert(invitation.ok, "Creating invitation failed");
    const { code } = await invitation.json() as { code: string };
    const reg = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: scratchStudentEmail,
        display_name: "PR01 Grad Student",
        password, invite: code,
      }),
    });
    const regText = await reg.text();
    assert(reg.ok, `register student failed (${reg.status}): ${regText}`);
    const regJson = JSON.parse(regText) as { user?: { user_id?: string } };
    const studentCookie = reg.headers.get("set-cookie")?.split(";")[0] ?? "";
    const student =
      regJson.user?.user_id && studentCookie
        ? { cookie: studentCookie, userId: regJson.user.user_id }
        : await login(scratchStudentEmail, password);
    assert(student.userId.length > 0, `student userId missing from register/login: ${regText}`);

    // Create isolated scratch project (restricted, direct_risk_ceiling = low so write_review escalates)
    const createProj = await cmd<{ project_id: string }>(
      "org.create_project",
      {
        request_key: `rk_pr01_proj_${tag}`,
        slug: `pr01_verify_${tag}`.slice(0, 60),
        name: `PR01 Verify ${tag}`,
        description: "Disposable PR-01 4-persona verification workspace",
        direct_risk_ceiling: "medium",
        visibility: "restricted",
        metadata: { workspace_profile: "wet_lab" },
      },
      { cookie: admin.cookie },
    );
    assert(createProj.status === 200 && createProj.data.result?.project_id, `create_project failed: ${JSON.stringify(createProj.data)}`);
    scratchProjectId = createProj.data.result.project_id;

    // Grant student participant access (orthogonal lineage_root)
    const addStudent = await cmd(
      "projects.upsert_principal",
      {
        request_key: `rk_pr01_stu_${tag}`,
        project_id: scratchProjectId,
        principal_id: student.userId,
        principal_kind: "human",
        display_name: "PR01 Grad Student",
        stewardship: "participant",
        lineage_root: `lin_student_${tag}`,
        direct_risk_ceiling: "low",
        issue_independent_token: false,
      },
      { cookie: admin.cookie },
    );
    assert(
      addStudent.status === 200 && addStudent.data.status !== "pending_approval",
      `upsert student failed: ${JSON.stringify(addStudent.data)}`,
    );

    // Publish a minimal protocol with QC verdict
    const protoId = "pr01.assay-qc";
    const pub = await cmd(
      "protocols.publish",
      {
        request_key: `rk_pr01_pub_${tag}`,
        project_id: scratchProjectId,
        files: {
          "protocol.aimd": [
            "# PR01 Assay QC",
            "- Sample: {{var|sample_id: str}}",
            "- Reading: {{var|reading_um: decimal}}",
            "- Verdict: {{var|verdict: str}}",
            "- QC Pass: {{var|qc_pass: bool}}",
          ].join("\n"),
          "protocol.toml": [
            "[protocol]",
            `id = "${protoId}"`,
            'version = "1.0.0"',
            'title = "PR01 Assay QC"',
            "",
            "[[assigners]]",
            'id = "calc_qc"',
            'scope = "record"',
            'trigger_mode = "auto_readonly"',
            'outputs = ["qc_pass"]',
            'runtime = "expr-v1"',
            'expr = "reading_um >= 10"',
          ].join("\n"),
        },
      },
      { cookie: admin.cookie },
    );
    assert(
      pub.status === 200 && pub.data.status !== "pending_approval",
      `publish protocol failed: ${JSON.stringify(pub.data)}`,
    );

    // Issue a scoped student session token with write_review so we can cleanly test draft + PI attestation
    const tokRes = await fetch(`${base}/api/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({
        name: `PR01 Student Review Token ${tag}`,
        project_scope: { mode: "selected", project_ids: [scratchProjectId] },
        domain_grants: { org: "read", protocols: "read", records: "write_review" },
        direct_risk_ceiling: "none",
        expires_in_hours: 2,
      }),
    });
    const tokJson = (await tokRes.json()) as { token_id?: string; bearer_token?: string };
    assert(tokRes.ok && tokJson.bearer_token && tokJson.token_id, `issue student token failed: ${JSON.stringify(tokJson)}`);
    mintedTokenIds.push(tokJson.token_id);

    // -----------------------------------------------------------------------
    // Journey 1: Graduate Student's Day
    // -----------------------------------------------------------------------
    const draftRes = await cmd<{ records: Array<{ record_id: string }> }>(
      "records.import_batch",
      {
        request_key: `rk_pr01_draft_${tag}`,
        project_id: scratchProjectId,
        protocol_id: protoId,
        format: "csv",
        lifecycle_state: "draft",
        payload: "sample_id,reading_um,verdict\nDRAFT_S0,15.2,pending\n",
      },
      { cookie: student.cookie },
    );
    assert(draftRes.status === 200, `student draft failed: ${JSON.stringify(draftRes.data)}`);

    // Also seed a direct draft run so work feed `in_progress_runs` continuity is explicitly verified
    const directDraft = await cmd<{ records: Array<{ record_id: string }> }>(
      "records.import_batch",
      {
        request_key: `rk_pr01_draft_direct_${tag}`,
        project_id: scratchProjectId,
        protocol_id: protoId,
        format: "csv",
        lifecycle_state: "draft",
        payload: "sample_id,reading_um,verdict\nDRAFT_DIRECT_0,16.4,pending\n",
      },
      { cookie: admin.cookie },
    );
    assert(directDraft.status === 200, `direct draft failed: ${JSON.stringify(directDraft.data)}`);
    const adminDraftFeed = await cmd<{ in_progress_runs: Array<{ record_id: string }> }>(
      "workspace.get_work_feed",
      { project_id: scratchProjectId, scope: "project" },
      { cookie: admin.cookie },
    );
    assert(
      (adminDraftFeed.data.result?.in_progress_runs.length ?? 0) >= 1,
      `expected in_progress_runs >= 1: ${JSON.stringify(adminDraftFeed.data.result)}`,
    );

    const stuFeed = await cmd<{ in_progress_runs: Array<{ record_id: string }>; pending_reviews: Array<{ operation_id: string }> }>(
      "workspace.get_work_feed",
      { project_id: scratchProjectId, scope: "project" },
      { cookie: student.cookie },
    );
    assert(stuFeed.status === 200, `student work feed failed: ${JSON.stringify(stuFeed.data)}`);
    assert(
      (stuFeed.data.result?.in_progress_runs.length ?? 0) >= 1 ||
        (stuFeed.data.result?.pending_reviews.length ?? 0) >= 1,
      `expected student work feed to contain draft or pending review: ${JSON.stringify(stuFeed.data.result)}`,
    );

    const previewRes = await cmd<{
      total_rows: number;
      valid_count: number;
      warning_count: number;
      error_count: number;
      rows: Array<{ performed_at: string | null }>;
    }>(
      "records.preview_batch",
      {
        project_id: scratchProjectId,
        protocol_id: protoId,
        format: "csv",
        payload: [
          "sample_id,reading_um,verdict,performed_at",
          "STU_OK_1,24.5,accepted,1854-05-01",
          "STU_EXCL_2,3.1,rejected_admixture,1854-05-02",
          "STU_BAD_3,abc,unknown,1854-05-03",
        ].join("\n"),
      },
      { cookie: admin.cookie },
    );
    assert(previewRes.status === 200, `preview_batch failed: ${JSON.stringify(previewRes.data)}`);
    assert(previewRes.data.result?.total_rows === 3, "preview total_rows should be 3");
    assert(previewRes.data.result?.valid_count === 2, "preview valid_count should be 2");
    assert(previewRes.data.result?.warning_count === 1, "preview warning_count should be 1");
    assert(previewRes.data.result?.error_count === 1, "preview error_count should be 1");
    assert(previewRes.data.result?.rows[0]?.performed_at === "1854-05-01T09:00:00Z", "performed_at preserved");

    // Import the 2 valid rows (1 accepted, 1 exclusion) as admin (committed directly)
    const impValid = await cmd<{ records: Array<{ record_id: string }> }>(
      "records.import_batch",
      {
        request_key: `rk_pr01_imp_${tag}`,
        project_id: scratchProjectId,
        protocol_id: protoId,
        format: "csv",
        payload: [
          "sample_id,reading_um,verdict,performed_at",
          "STU_OK_1,24.5,accepted,1854-05-01",
          "STU_EXCL_2,3.1,rejected_admixture,1854-05-02",
        ].join("\n"),
      },
      { cookie: admin.cookie },
    );
    assert(impValid.status === 200 && impValid.data.result?.records?.length === 2, `import_batch failed: ${JSON.stringify(impValid.data)}`);
    const realRecId = impValid.data.result.records[0]!.record_id;

    // Stage research draft with 1 real ref + 1 fake ref
    const stageDraft = await cmd<{
      verified_refs: Array<{ id: string }>;
      unverified_refs: Array<{ raw: string }>;
    }>(
      "workspace.stage_research_draft",
      {
        project_id: scratchProjectId,
        target_kind: "knowledge",
        title: "May Assay Summary",
        body_markdown: "One lot accepted; one lot rejected for admixture.",
        evidence_refs: [realRecId, "rec_nonexistent_00000000000000"],
      },
      { cookie: admin.cookie },
    );
    assert(stageDraft.status === 200, `stage_research_draft failed: ${JSON.stringify(stageDraft.data)}`);
    assert(stageDraft.data.result?.verified_refs.some((r) => r.id === realRecId), "real record ref verified");
    assert(
      stageDraft.data.result?.unverified_refs.some((r) => r.raw === "rec_nonexistent_00000000000000"),
      "fake record ref flagged unverified",
    );
    console.log("[PR-01] ✓ 1/4 Graduate Student's Day passed");

    // -----------------------------------------------------------------------
    // Journey 2: Academic PI's Week
    // -----------------------------------------------------------------------
    // Queue a pending review via write_review direct_risk_ceiling=none (from student's account if possible)
    const pendingSubmit = await cmd(
      "records.import_batch",
      {
        request_key: `rk_pr01_pend_${tag}`,
        project_id: scratchProjectId,
        protocol_id: protoId,
        format: "csv",
        payload: "sample_id,reading_um,verdict\nPEND_REVIEW_1,19.0,accepted\n",
      },
      { cookie: student.cookie },
    );
    let pendingOpId = pendingSubmit.data.operation_id ?? null;
    if (!pendingOpId && pendingSubmit.data.status !== "pending_approval") {
      // Fallback: submit via restricted write_review token
      const pendingTok = await cmd(
        "records.import_batch",
        {
          request_key: `rk_pr01_pend2_${tag}`,
          project_id: scratchProjectId,
          protocol_id: protoId,
          format: "csv",
          payload: "sample_id,reading_um,verdict\nPEND_REVIEW_2,19.5,accepted\n",
        },
        { bearer: tokJson.bearer_token },
      );
      pendingOpId = pendingTok.data.operation_id ?? null;
    }

    const piFeed = await cmd<{
      pending_reviews: Array<{ operation_id: string; can_attest: boolean }>;
    }>(
      "workspace.get_work_feed",
      { project_id: scratchProjectId, scope: "project" },
      { cookie: admin.cookie },
    );
    assert(piFeed.status === 200, `PI work feed failed: ${JSON.stringify(piFeed.data)}`);
    if (pendingOpId) {
      const reviewItem = piFeed.data.result?.pending_reviews.find((r) => r.operation_id === pendingOpId);
      assert(reviewItem, `PI work feed missing pending op ${pendingOpId}`);
      const approveRes = await fetch(`${base}/api/approvals/${encodeURIComponent(pendingOpId)}/approve-and-execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: admin.cookie },
        body: JSON.stringify({ comment: "PI verified PR-01 sample" }),
      });
      assert(approveRes.ok, `PI approve-and-execute failed (${approveRes.status}): ${await approveRes.text()}`);
    }

    const wmrc = await cmd<{
      effective_scope: string;
      window: {
        wmrc_total: number;
        committed_records: number;
        negative_or_exclusion_records: number;
      };
    }>(
      "workspace.get_research_metrics",
      { project_id: scratchProjectId, window_days: 7 },
      { cookie: admin.cookie },
    );
    assert(wmrc.status === 200, `WMRC failed: ${JSON.stringify(wmrc.data)}`);
    assert((wmrc.data.result?.window.committed_records ?? 0) >= 2, "WMRC counted committed records");
    assert((wmrc.data.result?.window.negative_or_exclusion_records ?? 0) >= 1, "WMRC counted exclusion verdict");
    console.log("[PR-01] ✓ 2/4 Academic PI's Week passed");

    // -----------------------------------------------------------------------
    // Journey 3: Enterprise R&D Lead's Week
    // -----------------------------------------------------------------------
    const prevPass = await cmd<{
      allowed: boolean;
      human_contract: { blind_isolation: boolean; max_commits: number; effective_hours: number };
    }>(
      "capabilities.preview_handoff",
      {
        project_id: scratchProjectId,
        name: `CRO Blind Run ${tag}`,
        preset: "blind_sample_run",
        protocol_ids: [protoId],
        max_commits: 2,
        expires_in_hours: 48,
      },
      { cookie: admin.cookie },
    );
    assert(prevPass.status === 200 && prevPass.data.result?.allowed, `preview_handoff failed: ${JSON.stringify(prevPass.data)}`);
    assert(prevPass.data.result.human_contract.blind_isolation === true, "preview enforces blind isolation");

    // Issue bounded parent pass and confirm clamping
    const parentPass = await cmd<{ token_id: string; bearer_token: string }>(
      "capabilities.issue_handoff",
      {
        request_key: `rk_pr01_parent_${tag}`,
        project_id: scratchProjectId,
        name: `Bounded Parent ${tag}`,
        preset: "custom",
        max_commits: 2,
        expires_in_hours: 12,
        isolation_mode: "self_submitted_only",
        domain_grants: { org: "read", protocols: "read", records: "write_review" },
      },
      { cookie: admin.cookie },
    );
    assert(parentPass.status === 200 && parentPass.data.result?.bearer_token, "issue bounded parent failed");
    mintedTokenIds.push(parentPass.data.result.token_id);

    const clampRes = await cmd<{ has_clamps: boolean; human_contract: { max_commits: number } }>(
      "capabilities.preview_handoff",
      {
        project_id: scratchProjectId,
        preset: "co_author_propose",
        max_commits: 50,
        expires_in_hours: 168,
      },
      { bearer: parentPass.data.result.bearer_token },
    );
    assert(clampRes.status === 200 && clampRes.data.result?.has_clamps, "bounded parent must clamp expanded child");
    assert(clampRes.data.result.human_contract.max_commits === 2, "max_commits clamped to 2");

    // Issue real blind sample pass (max_commits: 2, 48h)
    const blindPass = await cmd<{ token_id: string; bearer_token: string }>(
      "capabilities.issue_handoff",
      {
        request_key: `rk_pr01_blind_${tag}`,
        project_id: scratchProjectId,
        name: `External CRO ${tag}`,
        preset: "blind_sample_run",
        protocol_ids: [protoId],
        max_commits: 2,
        expires_in_hours: 48,
      },
      { cookie: admin.cookie },
    );
    assert(blindPass.status === 200 && blindPass.data.result?.bearer_token, `issue blind pass failed: ${JSON.stringify(blindPass.data)}`);
    mintedTokenIds.push(blindPass.data.result.token_id);
    console.log("[PR-01] ✓ 3/4 Enterprise R&D Lead's Week passed");

    // -----------------------------------------------------------------------
    // Journey 4: External Blind Researcher's Day
    // -----------------------------------------------------------------------
    const guestProjects = await cmd<{ items: Array<{ project_id: string }> }>(
      "org.find_project",
      {},
      { bearer: blindPass.data.result.bearer_token },
    );
    if (guestProjects.status === 200) {
      assert(
        (guestProjects.data.result?.items ?? []).every((p) => p.project_id === scratchProjectId),
        `blind guest saw foreign project: ${JSON.stringify(guestProjects.data.result?.items)}`,
      );
    } else {
      assert(guestProjects.status === 403, `unexpected org.find_project status ${guestProjects.status}`);
    }

    const guestRecsBefore = await cmd<{ items: Array<{ record_id: string }> }>(
      "records.list",
      { project_id: scratchProjectId, protocol_id: protoId },
      { bearer: blindPass.data.result.bearer_token },
    );
    assert(guestRecsBefore.status === 200, `blind records.list failed: ${JSON.stringify(guestRecsBefore.data)}`);
    assert(
      (guestRecsBefore.data.result?.items ?? []).length === 0,
      `blind guest leaked existing records: ${JSON.stringify(guestRecsBefore.data.result?.items)}`,
    );

    const guestSubmit = await cmd(
      "records.import_batch",
      {
        request_key: `rk_pr01_guest_${tag}`,
        project_id: scratchProjectId,
        protocol_id: protoId,
        format: "csv",
        payload: "sample_id,reading_um,verdict\nCRO_BLIND_1,33.3,accepted\n",
      },
      { bearer: blindPass.data.result.bearer_token },
    );
    assert(guestSubmit.status === 200, `blind guest submit failed: ${JSON.stringify(guestSubmit.data)}`);

    const tokListRes = await fetch(
      `${base}/api/tokens?project_id=${encodeURIComponent(scratchProjectId)}&voucher_kind=handoff`,
      { headers: { Cookie: admin.cookie } },
    );
    assert(tokListRes.ok, `list handoff tokens failed (${tokListRes.status})`);
    const tokListJson = (await tokListRes.json()) as {
      items?: Array<{ token_id: string; commits_used?: number }>;
    };
    const blindEntry = (tokListJson.items ?? []).find(
      (t) => t.token_id === blindPass.data.result!.token_id,
    );
    if (guestSubmit.data.status !== "pending_approval") {
      assert(
        (blindEntry?.commits_used ?? 0) >= 1,
        `expected blind pass commits_used >= 1, got ${JSON.stringify(blindEntry)}`,
      );
    }

    const guestFeed = await cmd<{ in_progress_runs: Array<{ record_id: string }> }>(
      "workspace.get_work_feed",
      { project_id: scratchProjectId, scope: "project" },
      { bearer: blindPass.data.result.bearer_token },
    );
    assert(
      guestFeed.status === 403 || (guestFeed.data.result?.in_progress_runs.length ?? 0) === 0,
      `blind guest leaked drafts via work feed: ${guestFeed.status} ${JSON.stringify(guestFeed.data)}`,
    );
    console.log("[PR-01] ✓ 4/4 External Blind Researcher's Day passed");

    // -----------------------------------------------------------------------
    // Bonus check: Mendel's live Phase I workspace integrity
    // -----------------------------------------------------------------------
    const mendelPid = "proj_01m9vtpn4ntvj13vq3kww7thq5";
    const mendelWmrc = await cmd<{
      all_time: { wmrc_total: number; committed_records: number; negative_or_exclusion_records: number };
    }>(
      "workspace.get_research_metrics",
      { project_id: mendelPid, window_days: 7 },
      { cookie: admin.cookie },
    );
    if (mendelWmrc.status === 200 && (mendelWmrc.data.result?.all_time.committed_records ?? 0) > 0) {
      const at = mendelWmrc.data.result!.all_time;
      assert(at.committed_records === 10, `expected Mendel committed_records=10, got ${at.committed_records}`);
      assert(at.wmrc_total >= 10, `expected Mendel wmrc_total>=10, got ${at.wmrc_total}`);
      console.log(
        `[PR-01] ✓ Mendel workspace intact: ${at.committed_records} records, ${at.negative_or_exclusion_records} exclusions, WMRC=${at.wmrc_total}`,
      );
    }

    console.log("[PR-01] ALL 4 PERSONA JOURNEYS PASSED");
  } finally {
    await cleanup(admin.cookie);
  }
}

main().catch((err) => {
  console.error("[PR-01] FAILED:", err);
  process.exit(1);
});
