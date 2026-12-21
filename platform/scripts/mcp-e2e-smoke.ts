#!/usr/bin/env bun
/**
 * Real External MCP Client End-to-End Smoke Runner (Streamable HTTP 2025-03-26, ADR-008).
 *
 * Exercises a live Airalogy Platform 2.1 TS-native server over real HTTP:
 *   1. Sign in as Lab Admin -> issue a single hierarchical scoped Bearer token
 *   2. MCP `initialize`, full `tools/list`, and adaptive `?mode=on-demand` + `find_tools`
 *   3. Headless MCP `org__create_project` -> `protocols__publish` -> `records__import_batch`
 *      -> `records__create_snapshot` -> `bio__sequence_stats` + QuickJS-WASM `run_code` batch
 *   4. MCP `analysis__save_report` (write_review -> `pending_approval` with bound JCS digest)
 *   5. Human-in-the-loop `approve-and-execute` via Web Approvals API
 *   6. MCP `analysis__list_reports` verification + `.aira` portable export verification
 *   7. Token revocation + confirmation that revoked Bearer secret returns HTTP 401
 */

import { inflateRawSync } from "node:zlib";

/** Zero-dependency ZIP entry extractor for `.aira` verification. */
function readZipEntryUtf8(zipBytes: Uint8Array, targetName: string): string {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  // Locate End of Central Directory (0x06054b50)
  let eocd = -1;
  for (let i = zipBytes.byteLength - 22; i >= Math.max(0, zipBytes.byteLength - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error("Invalid ZIP: missing EOCD");
  const cdOffset = view.getUint32(eocd + 16, true);
  const cdCount = view.getUint16(eocd + 10, true);
  let pos = cdOffset;
  const dec = new TextDecoder("utf-8");
  for (let n = 0; n < cdCount; n += 1) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = dec.decode(zipBytes.subarray(pos + 46, pos + 46 + nameLen));
    if (name === targetName) {
      const lNameLen = view.getUint16(localOffset + 26, true);
      const lExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      const slice = zipBytes.subarray(dataStart, dataStart + compSize);
      const raw = method === 0 ? slice : inflateRawSync(slice);
      return dec.decode(raw);
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`ZIP entry '${targetName}' not found`);
}

function getArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1]!;
  const prefixed = process.argv.find((a) => a.startsWith(`${flag}=`));
  if (prefixed) return prefixed.slice(flag.length + 1);
  return fallback;
}

async function mcpCall(
  baseUrl: string,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  reqId = 1,
  query = "",
): Promise<Record<string, unknown>> {
  const res = await fetch(`${baseUrl}/api/mcp${query}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: reqId, method, params }),
  });
  if (!res.ok) {
    throw new Error(`MCP ${method} failed (${res.status}): ${await res.text()}`);
  }
  const payload = (await res.json()) as Record<string, unknown>;
  if ("error" in payload) {
    throw new Error(`MCP JSON-RPC error on ${method}: ${JSON.stringify(payload.error)}`);
  }
  return payload;
}

async function runSmoke(baseUrl: string, email: string, password: string): Promise<void> {
  const base = baseUrl.replace(/\/+$/, "");
  const runTag = String(Date.now()).slice(-6);

  // 1. Health & Admin Sign-In
  const healthRes = await fetch(`${base}/api/health`);
  if (!healthRes.ok) throw new Error(`Health check failed: ${healthRes.status}`);
  if (process.argv.includes("--new-lab")) {
    const signup = await fetch(`${base}/api/auth/register`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, display_name: "Smoke test", lab_name: "MCP verification" }),
    });
    if (!signup.ok) throw new Error("Smoke registration failed: " + signup.status);
    await fetch(`${base}/api/auth/logout`, {
      method: "POST", headers: { Cookie: signup.headers.get("set-cookie")!.split(";")[0]! },
    });
  }
  if (!email || !password) throw new Error("Set AIRALOGY_EMAIL and AIRALOGY_PASSWORD, or pass --new-lab to create a disposable lab.");

  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!loginRes.ok) throw new Error(`Admin login failed (${loginRes.status}): ${await loginRes.text()}`);
  const cookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0]!;
  const loginData = (await loginRes.json()) as { user: { email: string; role: string; org_id: string } };
  console.log(`[1/7] Signed in as ${loginData.user.email} (${loginData.user.role})`);

  const adminHeaders = { "Content-Type": "application/json", Cookie: cookie };

  // Issue single hierarchical scoped token
  const tokRes = await fetch(`${base}/api/tokens`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      name: `MCP Smoke Agent ${runTag}`,
      organization_id: loginData.user.org_id,
      organization_access: "write_direct",
      project_scope: { mode: "all_in_org" },
      domain_grants: {
        org: "write_direct",
        protocols: "write_direct",
        records: "write_direct",
        "plugin:airalogy.bio": "read",
        "plugin:airalogy.analysis": "write_review",
      },
      direct_risk_ceiling: "medium",
      expires_in_days: 1,
    }),
  });
  if (!tokRes.ok) throw new Error(`Token issue failed (${tokRes.status}): ${await tokRes.text()}`);
  const tokData = (await tokRes.json()) as { token_id: string; bearer_token: string };
  const tokenId = tokData.token_id;
  const bearer = tokData.bearer_token;
  console.log(`[1/7] Issued scoped Bearer token ${tokenId}`);

  try {
    // 2. MCP Handshake, Dynamic Full Tool Discovery & On-Demand `find_tools`
    const init = await mcpCall(base, bearer, "initialize", {}, 1);
    const protoVer = String((init.result as Record<string, unknown>).protocolVersion);
    const ready = await fetch(`${base}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    if (ready.status !== 202 || (await ready.text()) !== "") throw new Error("Unexpected MCP notification response");
    const toolsRes = await mcpCall(base, bearer, "tools/list", {}, 2);
    const toolNames = new Set(
      ((toolsRes.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name),
    );
    const requiredTools = [
      "org__create_project",
      "protocols__publish",
      "records__import_batch",
      "records__create_snapshot",
      "bio__sequence_stats",
      "analysis__save_report",
      "ui__get_active_page",
      "ui__render_page",
      "ui__send_cue",
      "find_tools",
      "get_container_context",
      "run_code",
    ];
    const missing = requiredTools.filter((t) => !toolNames.has(t));
    if (missing.length > 0) {
      throw new Error(`Missing expected MCP tools: ${JSON.stringify(missing)}`);
    }

    const found = await mcpCall(
      base,
      bearer,
      "tools/call",
      { name: "find_tools", arguments: { query: "sequence stats" } },
      20,
      "?mode=on-demand",
    );
    const matches = (
      (found.result as { structuredContent: { matches: Array<{ name: string }> } })
        .structuredContent.matches
    ).map((m) => m.name);
    if (!matches.includes("bio__sequence_stats")) {
      throw new Error(`find_tools missed bio__sequence_stats: ${JSON.stringify(matches)}`);
    }
    const resList = await mcpCall(base, bearer, "resources/list", {}, 21, "?mode=on-demand");
    const resUris = (
      (resList.result as { resources: Array<{ uri: string }> }).resources
    ).map((r) => r.uri);
    if (!resUris.includes("airalogy://container/overview")) {
      throw new Error(`Missing container overview resource: ${JSON.stringify(resUris)}`);
    }
    const ctxRes = await mcpCall(
      base,
      bearer,
      "tools/call",
      { name: "get_container_context", arguments: { query: "molecular biology" } },
      22,
      "?mode=on-demand",
    );
    const ctxSkills = (
      (ctxRes.result as { structuredContent: { skills: Array<{ plugin_id: string }> } })
        .structuredContent.skills
    ).map((s) => s.plugin_id);
    if (!ctxSkills.includes("airalogy.bio")) {
      throw new Error(`get_container_context missed airalogy.bio skill: ${JSON.stringify(ctxSkills)}`);
    }
    console.log(
      `[2/7] MCP initialized (${protoVer}), discovered ${toolNames.size} tools, ${resUris.length} resources, dynamic skills + on-demand find_tools verified`,
    );

    // 3. Create project, publish PCR protocol, import CSV records, freeze snapshot, run bio tool + QuickJS run_code
    const proj = await mcpCall(
      base,
      bearer,
      "tools/call",
      {
        name: "org__create_project",
        arguments: {
          request_key: `smoke_proj_${runTag}`,
          slug: `mcp_smoke_${runTag}`,
          name: `MCP Smoke Lab ${runTag}`,
        },
      },
      3,
    );
    const projectId = String(
      (proj.result as { structuredContent: { result: { project_id: string } } }).structuredContent
        .result.project_id,
    );

    const aimd = [
      "# MCP Smoke PCR QC",
      "",
      '- Sample: {{var|sample_id: str, label="Sample ID"}}',
      '- Conc: {{var|conc_ng_ul: decimal, label="Conc (ng/uL)"}}',
      '- Pass: {{var|qc_pass: bool, label="QC Pass"}}',
      '{{step|measure, title="Measure on NanoDrop", check=true, required=true}}',
      '{{check|blank, title="Blank calibrated", required=true}}',
      "",
    ].join("\n");
    const toml = [
      "[protocol]",
      'id = "smoke.pcr-qc"',
      'version = "1.0.0"',
      'title = "MCP Smoke PCR QC"',
      "",
      "[[assigners]]",
      'id = "eval_pass"',
      'scope = "record"',
      'trigger_mode = "auto_readonly"',
      'outputs = ["qc_pass"]',
      'runtime = "expr-v1"',
      'expr = "conc_ng_ul >= 20"',
      "",
    ].join("\n");

    const pub = await mcpCall(
      base,
      bearer,
      "tools/call",
      {
        name: "protocols__publish",
        arguments: {
          request_key: `smoke_proto_${runTag}`,
          project_id: projectId,
          files: { "protocol.aimd": aimd, "protocol.toml": toml },
        },
      },
      4,
    );
    const pubRes = pub.result as {
      isError: boolean;
      structuredContent: { result: { ir_digest: string } };
    };
    if (pubRes.isError) throw new Error(`Publish failed: ${JSON.stringify(pubRes)}`);
    const irDigest = pubRes.structuredContent.result.ir_digest;

    const imp = await mcpCall(
      base,
      bearer,
      "tools/call",
      {
        name: "records__import_batch",
        arguments: {
          request_key: `smoke_rec_${runTag}`,
          project_id: projectId,
          protocol_id: "smoke.pcr-qc",
          format: "csv",
          payload:
            "sample_id,conc_ng_ul,step.measure.checked,check.blank.checked\n" +
            "SMK-01,45.2,true,true\n" +
            "SMK-02,11.0,true,true\n",
        },
      },
      5,
    );
    if ((imp.result as { isError: boolean }).isError) {
      throw new Error(`Import batch failed: ${JSON.stringify(imp)}`);
    }

    const snap = await mcpCall(
      base,
      bearer,
      "tools/call",
      {
        name: "records__create_snapshot",
        arguments: {
          request_key: `smoke_snap_${runTag}`,
          project_id: projectId,
          protocol_id: "smoke.pcr-qc",
        },
      },
      6,
    );
    const snapshotId = String(
      (snap.result as { structuredContent: { result: { snapshot_id: string } } }).structuredContent
        .result.snapshot_id,
    );

    const bio = await mcpCall(
      base,
      bearer,
      "tools/call",
      {
        name: "bio__sequence_stats",
        arguments: {
          project_id: projectId,
          dna: {
            type_uri: "airalogy.bio/dna-sequence",
            sequence: "ATGGCCATTGTAATGGGCCGCTGA",
            topology: "circular",
            annotations: [],
          },
        },
      },
      7,
    );
    const gcPercent = (
      bio.result as { structuredContent: { result: { gc_percent: number } } }
    ).structuredContent.result.gc_percent;
    if (gcPercent !== 54.17) {
      throw new Error(`Expected gc_percent=54.17, got ${gcPercent}`);
    }

    // Exercise QuickJS-WASM sandboxed run_code orchestration
    const runCode = await mcpCall(
      base,
      bearer,
      "tools/call",
      {
        name: "run_code",
        arguments: {
          args: { projectId },
          code: `
            const [protos, recs] = await Promise.all([
              tools.protocols__list({ project_id: args.projectId }),
              tools.records__list({ project_id: args.projectId, protocol_id: "smoke.pcr-qc" }),
            ]);
            return { protoCount: protos.result.items.length, recCount: recs.result.items.length };
          `,
        },
      },
      71,
    );
    const rcOut = (
      runCode.result as {
        structuredContent: { result: { protoCount: number; recCount: number } };
      }
    ).structuredContent.result;
    if (rcOut.protoCount !== 1 || rcOut.recCount !== 2) {
      throw new Error(`Unexpected run_code result: ${JSON.stringify(rcOut)}`);
    }
    console.log(
      `[3/7] Headless MCP published ${irDigest.slice(0, 22)}…, imported 2 records, froze ${snapshotId}, verified bio stats & QuickJS run_code`,
    );

    // 4. write_review domain -> must pause for human approval with bound JCS digest
    const ana = await mcpCall(
      base,
      bearer,
      "tools/call",
      {
        name: "analysis__save_report",
        arguments: {
          request_key: `smoke_ana_${runTag}`,
          project_id: projectId,
          snapshot_id: snapshotId,
          title: "MCP Smoke QC Report",
          markdown: "## Automated Summary\n- SMK-01: PASS\n- SMK-02: FAIL\n",
        },
      },
      8,
    );
    const anaSc = (ana.result as { structuredContent: Record<string, unknown> }).structuredContent;
    if (anaSc.status !== "pending_approval" || anaSc.requires_approval !== true) {
      throw new Error(`Expected pending_approval, got ${JSON.stringify(anaSc)}`);
    }
    const opId = String(anaSc.operation_id);
    console.log(
      `[4/7] Analysis write paused cleanly for approval: ${opId} (${String(anaSc.bound_digest).slice(0, 22)}…)`,
    );

    // 5. Human Lab Admin approves & executes bound operation
    const appRes = await fetch(`${base}/api/approvals/${opId}/approve-and-execute`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ note: "Verified by TS smoke runner" }),
    });
    if (!appRes.ok) {
      throw new Error(`Approve failed (${appRes.status}): ${await appRes.text()}`);
    }
    console.log(`[5/7] Lab Admin approved & executed ${opId}`);

    // 6. Verify report persisted + portable `.aira` bundle validates cleanly
    const listed = await mcpCall(
      base,
      bearer,
      "tools/call",
      { name: "analysis__list_reports", arguments: { project_id: projectId } },
      9,
    );
    const repItems = (
      listed.result as { structuredContent: { result: { items: Array<{ title: string }> } } }
    ).structuredContent.result.items;
    if (repItems.length !== 1 || repItems[0]!.title !== "MCP Smoke QC Report") {
      throw new Error(`Unexpected analysis reports: ${JSON.stringify(repItems)}`);
    }

    const airaRes = await fetch(
      `${base}/api/projects/${projectId}/protocols/smoke.pcr-qc/export.aira`,
      { headers: { Cookie: cookie } },
    );
    if (!airaRes.ok) throw new Error(`Export .aira failed: ${airaRes.status}`);
    const airaBytes = new Uint8Array(await airaRes.arrayBuffer());
    const manifest = JSON.parse(readZipEntryUtf8(airaBytes, "manifest.json")) as Record<
      string,
      unknown
    >;
    if (
      manifest.archive_version !== 2 ||
      manifest.ir_digest !== irDigest ||
      manifest.record_count !== 2
    ) {
      throw new Error(`Unexpected .aira manifest: ${JSON.stringify(manifest)}`);
    }
    const visualRes = await mcpCall(
      base,
      bearer,
      "tools/call",
      {
        name: "ui__render_page",
        arguments: {
          view: "record",
          project_id: projectId,
          include_image: true,
        },
      },
      91,
    );
    const visualBlocks = (visualRes.result as { content: Array<{ type: string; mimeType?: string; data?: string }> })
      .content;
    const visualImg = visualBlocks.find((b) => b.type === "image");
    if (!visualImg || visualImg.mimeType !== "image/png" || !visualImg.data) {
      throw new Error("Expected multimodal MCP image/png block from ui__render_page");
    }

    const capsuleEnv = JSON.parse(readZipEntryUtf8(airaBytes, "capsule/environment.json")) as Record<
      string,
      unknown
    >;
    const capsuleGuide = readZipEntryUtf8(airaBytes, "capsule/AGENT_GUIDE.md");
    if (capsuleEnv.capsule_schema !== "airalogy.capsule.v2.1" || !capsuleGuide.includes("smoke.pcr-qc")) {
      throw new Error(`Unexpected .aira capsule payload: ${JSON.stringify(capsuleEnv)}`);
    }

    const cueRes = await mcpCall(
      base,
      bearer,
      "tools/call",
      {
        name: "ui__send_cue",
        arguments: {
          kind: "highlight",
          tone: "info",
          project_id: projectId,
          target_ref: "@var-conc_ng_ul",
          message: "Verified PCR QC concentration by MCP E2E",
        },
      },
      92,
    );
    if ((cueRes.result as { isError: boolean }).isError) {
      throw new Error(`ui__send_cue failed: ${JSON.stringify(cueRes.result)}`);
    }

    console.log(
      `[6/7] Verified analysis report + multimodal MCP Visual Lens PNG + ui__send_cue + .aira v2.1 capsule (${airaBytes.byteLength} bytes, 2 records)`,
    );

    // 7. Revoke temporary scoped token and assert immediate HTTP 401
    const revRes = await fetch(`${base}/api/tokens/${tokenId}/revoke`, {
      method: "POST",
      headers: adminHeaders,
    });
    if (!revRes.ok) throw new Error(`Revoke failed: ${revRes.status}`);
    const postRev = await fetch(`${base}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/list", params: {} }),
    });
    if (postRev.status !== 401) {
      throw new Error(`Expected 401 after revoke, got ${postRev.status}`);
    }
    console.log(`[7/7] Revoked ${tokenId} and confirmed immediate HTTP 401 rejection`);
  } finally {
    await fetch(`${base}/api/tokens/${tokenId}/revoke`, {
      method: "POST",
      headers: adminHeaders,
    }).catch(() => undefined);
  }

  console.log("\nALL 7 LIVE EXTERNAL MCP E2E STAGES PASSED.");
}

const baseUrl = getArg("--base-url", "http://127.0.0.1:8000");
const newLab = process.argv.includes("--new-lab");
const email = newLab ? `smoke+${crypto.randomUUID()}@example.invalid` : getArg("--email", process.env.AIRALOGY_EMAIL ?? "");
const password = newLab ? crypto.randomUUID() : getArg("--password", process.env.AIRALOGY_PASSWORD ?? "");

runSmoke(baseUrl, email, password).catch((err) => {
  console.error(err);
  process.exit(1);
});
