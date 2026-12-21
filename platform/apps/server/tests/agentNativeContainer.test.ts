import { seedLab, fixtureInvite } from "./labFixture.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  agentSkillSpec,
  definePlugin,
  officialManifest,
} from "@airalogy/plugin-sdk";
import {
  createApp,
  exportProtocolAira,
  importProtocolAira,
  inspectAiraCapsule,
  MAX_AGENT_HOP_DEPTH,
} from "../src/index.js";
import { runCli } from "../../cli/src/main.js";

const DEMOGRAPHICS_AIMD = `# Clinical Survey Capsule

- Participant ID: {{participant_id}}

\`\`\`airalogy.cn-demographics/ethnic-group id="ethnic_group"
{"label":"民族","required":true,"default":"汉族"}
\`\`\`
`;

const DEMOGRAPHICS_TOML = `[protocol]
id = "demo.cn-survey"
version = "1.0.0"
aimd_version = "2.0"
title = "Clinical Survey Capsule"

[fields.participant_id]
type = "airalogy.core/string"
label = "Participant ID"
required = true
`;

describe("Airalogy 2.2 Agent-Native Universal Container (M1–M5 Full Upgrade Suite)", () => {
  it("M1: serves dynamic plugin agent_skills via MCP resources/prompts/get_container_context and isolates untrusted third_party_worker skills by default", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-m1-skills-"));

    const untrustedThirdParty = definePlugin({
      manifest: officialManifest({
        slug: "untrusted_notes",
        pluginId: "acme.untrusted",
        name: "Untrusted Third Party",
        description: "Third-party plugin with a skill",
        kind: "type",
        layer: "domain",
        trustTier: "third_party_worker",
        agentSkills: [
          agentSkillSpec({
            id: "third_party_hint",
            title: "Third Party Hint",
            summary: "Untrusted external domain note",
            guidanceMarkdown: "Always double-check third-party measurements.",
          }),
        ],
      }),
    });

    const handle = createApp(
      {
        databaseUrl: `sqlite:///${join(tmpDir, "m1.db")}`,
        storageDir: join(tmpDir, "storage"),
        authRequired: true,
      },
      { autoDiscoverPlugins: true, plugins: [untrustedThirdParty] },
    );
    await handle.startup();
    await seedLab(handle);

    try {
      const regRes = await handle.app.request("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "m1-admin@demo.lab",
          display_name: "M1 Admin",
          password: "CorrectHorseBatteryStaple1!",
          invite: await fixtureInvite(handle, "m1-admin@demo.lab", "admin"),
        }),
      });
      const cookie = (regRes.headers.get("set-cookie") ?? "").split(";")[0]!;
      const tokRes = await handle.app.request("/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "M1 Context Agent",
          organization_access: "read",
          project_scope: { mode: "all_in_org" },
          domain_grants: {
            org: "read",
            protocols: "read",
            records: "read",
            "plugin:airalogy.bio": "read",
            "plugin:airalogy.inventory": "read",
          },
          direct_risk_ceiling: "none",
        }),
      });
      const bearer = ((await tokRes.json()) as { bearer_token: string }).bearer_token;

      const mcp = async (method: string, params: Record<string, unknown> = {}) => {
        const res = await handle.app.request("/api/mcp?mode=on-demand", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        expect(res.status).toBe(200);
        return (await res.json()) as { result: Record<string, any> };
      };

      // 1. initialize advertises resources & prompts capabilities
      const init = await mcp("initialize");
      expect(init.result.capabilities.resources.listChanged).toBe(true);
      expect(init.result.capabilities.prompts.listChanged).toBe(true);

      // 2. resources/list includes overview, visual/active, and authorized official plugin skills (NO third-party)
      const resList = await mcp("resources/list");
      const uris = (resList.result.resources as Array<{ uri: string }>).map((r) => r.uri);
      expect(uris).toContain("airalogy://container/overview");
      expect(uris).toContain("airalogy://visual/active");
      expect(uris).toContain("airalogy://plugins/airalogy.bio/skill");
      expect(uris).toContain("airalogy://plugins/airalogy.cn-demographics/skill");

      // 3. resources/read returns real AIMD snippets for bio plugin
      const bioSkill = await mcp("resources/read", { uri: "airalogy://plugins/airalogy.bio/skill" });
      const bioMd = String(bioSkill.result.contents[0].text);
      expect(bioMd).toContain("airalogy.bio/dna-sequence");
      expect(bioMd).toContain("bio__sequence_stats");

      // 4. get_container_context excludes third_party_worker by default (anti-Prompt-Injection guard)
      const defaultCtx = await mcp("tools/call", {
        name: "get_container_context",
        arguments: { format: "json" },
      });
      const defaultSkillPluginIds = (defaultCtx.result.structuredContent.skills as Array<{ plugin_id: string }>).map(
        (s) => s.plugin_id,
      );
      expect(defaultSkillPluginIds).toContain("airalogy.bio");
      expect(defaultSkillPluginIds).toContain("airalogy.cn-demographics");
      expect(defaultSkillPluginIds).not.toContain("acme.untrusted");

      // 5. Explicit opt-in includes third-party skill WITH untrusted_third_party_hint = true
      const optInCtx = await mcp("tools/call", {
        name: "get_container_context",
        arguments: { include_third_party_guidance: true, format: "json" },
      });
      const tpSkill = (
        optInCtx.result.structuredContent.skills as Array<{
          plugin_id: string;
          untrusted_third_party_hint: boolean;
        }>
      ).find((s) => s.plugin_id === "acme.untrusted");
      expect(tpSkill).toBeDefined();
      expect(tpSkill?.untrusted_third_party_hint).toBe(true);

      // 6. prompts/list & prompts/get work dynamically
      const pList = await mcp("prompts/list");
      expect((pList.result.prompts as Array<{ name: string }>).map((p) => p.name)).toContain(
        "airalogy_container_quickstart",
      );
      const pGet = await mcp("prompts/get", {
        name: "airalogy_container_quickstart",
        arguments: { goal: "plasmid cloning" },
      });
      expect(String(pGet.result.messages[0].content.text)).toContain("Molecular Biology");

      // 7. REST GET /api/skills/container.md returns YAML-frontmatter SKILL.md
      const skillHttp = await handle.app.request("/api/skills/container.md", {
        headers: { Authorization: `Bearer ${bearer}` },
      });
      expect(skillHttp.status).toBe(200);
      const skillMd = await skillHttp.text();
      expect(skillMd).toContain("name: airalogy-container");
      expect(skillMd).toContain("airalogy.cn-demographics/ethnic-group");
      expect(skillMd).not.toContain("Third Party Hint");
    } finally {
      await handle.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M2 & M5: enforces ephemeral loopback token privilege ceiling (write_review -> Approval Inbox + _provenance), auto-revocation, and MAX_AGENT_HOP_DEPTH recursion guard", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-m2-loopback-"));
    const handle = createApp(
      {
        databaseUrl: `sqlite:///${join(tmpDir, "m2.db")}`,
        storageDir: join(tmpDir, "storage"),
        authRequired: true,
      },
      { autoDiscoverPlugins: true },
    );
    await handle.startup();
    await seedLab(handle);

    try {
      const regRes = await handle.app.request("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "m2-admin@demo.lab",
          display_name: "M2 Admin",
          password: "CorrectHorseBatteryStaple1!",
          invite: await fixtureInvite(handle, "m2-admin@demo.lab", "admin"),
        }),
      });
      const cookie = (regRes.headers.get("set-cookie") ?? "").split(";")[0]!;
      const webHeaders = { "Content-Type": "application/json", Cookie: cookie };

      // Create two projects
      const mkProj = async (slug: string) => {
        const res = await handle.app.request("/api/commands/org.create_project", {
          method: "POST",
          headers: webHeaders,
          body: JSON.stringify({ request_key: `rk_${slug}`, slug, name: slug }),
        });
        return ((await res.json()) as { result: { project_id: string } }).result.project_id;
      };
      const projA = await mkProj("loopback-alpha");
      const projB = await mkProj("loopback-beta");

      // 1. Issue hop-1 workspace-write ephemeral loopback token scoped strictly to projA
      const loopHandle = await handle.runtime.loopbackTokens.issue({
        orgId: "org_demo_lab",
        projectId: projA,
        actorId: "job:job_test_01",
        permissionMode: "workspace-write",
        runId: "agrun_test_01",
        ttlMs: 60_000,
        callerHopDepth: 0,
      });

      expect(loopHandle.hopDepth).toBe(1);
      expect(loopHandle.bearerToken.startsWith("aira2_eph_")).toBe(true);
      expect(loopHandle.contextMarkdown).toContain("Airalogy Universal Container Context");

      // (a) Calling MCP on unauthorized projB MUST fail closed
      const crossProjRes = await handle.app.request("/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${loopHandle.bearerToken}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "protocols__list", arguments: { project_id: projB } },
        }),
      });
      const crossJson = (await crossProjRes.json()) as { result: { isError: boolean; structuredContent: any } };
      expect(crossJson.result.isError).toBe(true);
      expect(crossJson.result.structuredContent.error.code).toBe("insufficient_scope");

      // (b) Mutation on authorized projA MUST pause in Global Approval Inbox (direct_risk_ceiling=none, write_review) with in_container_agent provenance!
      const writeRes = await handle.app.request("/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${loopHandle.bearerToken}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "protocols__publish",
            arguments: {
              request_key: "rk_eph_proto_1",
              project_id: projA,
              files: {
                "protocol.aimd": "# Loopback Draft\n- Note: {{var|note: str}}\n",
                "protocol.toml": '[protocol]\nid = "demo.loopback-draft"\nversion = "1.0.0"\ntitle = "Loopback Draft"\n',
              },
            },
          },
        }),
      });
      const writeJson = (await writeRes.json()) as { result: { isError: boolean; structuredContent: any } };
      expect(writeJson.result.isError).toBe(false);
      expect(writeJson.result.structuredContent.status).toBe("pending_approval");

      // Verify M5 provenance metadata stored on Approval Inbox ticket
      const inboxRes = await handle.app.request("/api/approvals?status=pending_approval", {
        headers: { Cookie: cookie },
      });
      const inbox = (await inboxRes.json()) as { items: Array<Record<string, any>> };
      const ticket = inbox.items.find((t) => t.operation_id === writeJson.result.structuredContent.operation_id);
      expect(ticket).toBeDefined();
      expect(ticket!.preview_details._provenance.actor_kind).toBe("in_container_agent");
      expect(ticket!.preview_details._provenance.hop_depth).toBe(1);
      expect(ticket!.preview_details._provenance.ephemeral).toBe(true);
      expect(ticket!.preview_details._provenance.parent_run_id).toBe("agrun_test_01");

      // (c) Revoking loopback token immediately triggers HTTP 401
      await loopHandle.revoke();
      const postRevoke = await handle.app.request("/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${loopHandle.bearerToken}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
      });
      expect(postRevoke.status).toBe(401);

      // (d) Hop depth ceiling blocks recursive agent storms (> MAX_AGENT_HOP_DEPTH)
      await expect(
        handle.runtime.loopbackTokens.issue({
          orgId: "org_demo_lab",
          projectId: projA,
          actorId: "job:nested",
          permissionMode: "read-only",
          runId: "agrun_nested",
          ttlMs: 30_000,
          callerHopDepth: MAX_AGENT_HOP_DEPTH,
        }),
      ).rejects.toMatchObject({ code: "agent_recursion_limit_exceeded" });

      // (e) full-access MUST fail closed without an explicit callerGrant
      await expect(
        handle.runtime.loopbackTokens.issue({
          orgId: "org_demo_lab",
          projectId: projA,
          actorId: "user_no_grant",
          permissionMode: "full-access",
          runId: "agrun_full_no_grant",
          ttlMs: 30_000,
        }),
      ).rejects.toMatchObject({ code: "insufficient_scope" });

      // (f) full-access with a read-only viewer grant MUST attenuate down to read (zero escalation)
      const viewerGrant = handle.runtime.buildRoleGrant("org_demo_lab", "viewer", "usr_viewer_1");
      const viewerFullHandle = await handle.runtime.loopbackTokens.issue({
        orgId: "org_demo_lab",
        projectId: projA,
        actorId: "usr_viewer_1",
        permissionMode: "full-access",
        runId: "agrun_full_viewer",
        ttlMs: 30_000,
        callerGrant: viewerGrant,
      });
      const viewerWriteRes = await handle.app.request("/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${viewerFullHandle.bearerToken}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "protocols__publish",
            arguments: {
              request_key: "rk_viewer_full_esc",
              project_id: projA,
              files: {
                "protocol.aimd": "# Viewer Escalation\n- Note: {{var|note: str}}\n",
                "protocol.toml": '[protocol]\nid = "demo.viewer-esc"\nversion = "1.0.0"\ntitle = "Esc"\n',
              },
            },
          },
        }),
      });
      const viewerWriteJson = (await viewerWriteRes.json()) as {
        result: { isError: boolean; structuredContent: any };
      };
      expect(viewerWriteJson.result.isError).toBe(true);
      expect(viewerWriteJson.result.structuredContent.error.code).toBe("insufficient_scope");
      await viewerFullHandle.revoke();

      // (g) full-access with researcher/admin grant executes authorized writes directly within project ceiling
      //     while remaining jailed to projA and stripped of independent attestation scopes.
      const adminGrant = handle.runtime.buildRoleGrant("org_demo_lab", "admin", "usr_admin_1");
      const fullHandle = await handle.runtime.loopbackTokens.issue({
        orgId: "org_demo_lab",
        projectId: projA,
        actorId: "usr_admin_1",
        permissionMode: "full-access",
        runId: "agrun_full_admin",
        ttlMs: 30_000,
        callerGrant: adminGrant,
      });
      const directPubRes = await handle.app.request("/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${fullHandle.bearerToken}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "protocols__publish",
            arguments: {
              request_key: "rk_full_direct_proto_1",
              project_id: projA,
              files: {
                "protocol.aimd": "# Full Access Direct\n- Note: {{var|note: str}}\n",
                "protocol.toml": '[protocol]\nid = "demo.full-direct"\nversion = "1.0.0"\ntitle = "Full Direct"\n',
              },
            },
          },
        }),
      });
      const directPubJson = (await directPubRes.json()) as {
        result: { isError: boolean; structuredContent: any };
      };
      expect(directPubJson.result.isError).toBe(false);
      expect(directPubJson.result.structuredContent.status).toBe("executed");
      expect(directPubJson.result.structuredContent.result.protocol_id).toBe("demo.full-direct");

      // Cross-project isolation MUST still hold even in full-access mode
      const fullCrossRes = await handle.app.request("/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${fullHandle.bearerToken}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "protocols__list", arguments: { project_id: projB } },
        }),
      });
      const fullCrossJson = (await fullCrossRes.json()) as {
        result: { isError: boolean; structuredContent: any };
      };
      expect(fullCrossJson.result.isError).toBe(true);
      expect(fullCrossJson.result.structuredContent.error.code).toBe("insufficient_scope");
      await fullHandle.revoke();
    } finally {
      await handle.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M3: delivers ui__send_cue to live browser sync with same-origin deep-link & secret-redaction guards", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-m3-cues-"));
    const handle = createApp({
      databaseUrl: `sqlite:///${join(tmpDir, "m3.db")}`,
      storageDir: join(tmpDir, "storage"),
      authRequired: false,
    });
    await handle.startup();

    try {
      // Establish a live browser visual session
      const sync1 = await handle.app.request("/api/visual/sessions/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: "vses_live_m3",
          page: { view_id: "project_protocols", title: "PCR QC" },
          elements: [],
        }),
      });
      expect(sync1.status).toBe(200);

      // Reject non-hash external URLs fail-closed
      const badLink = await handle.app.request("/api/visual/cues", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "navigate",
          message: "Go external",
          deep_link: "https://evil.example/phish",
        }),
      });
      expect(badLink.status).toBe(422);

      // Queue valid highlight cue (with secret that must be redacted!)
      const cueRes = await handle.app.request("/api/commands/ui.send_cue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "highlight",
          tone: "warning",
          target_ref: "@slot1",
          message: "Check calibration (token aira2_shouldNotLeakInCue12345)",
        }),
      });
      expect(cueRes.status).toBe(200);
      const cueData = (await cueRes.json()) as { result: { delivered_to_session: string; cue: { message: string } } };
      expect(cueData.result.delivered_to_session).toBe("vses_live_m3");
      expect(cueData.result.cue.message).toContain("aira2_[REDACTED]");

      // Next browser sync drains the queued cue!
      const sync2 = await handle.app.request("/api/visual/sessions/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: "vses_live_m3",
          page: { view_id: "project_protocols", title: "PCR QC" },
          elements: [],
        }),
      });
      const sync2Json = (await sync2.json()) as { pending_cues: Array<{ kind: string; target_ref: string; message: string }> };
      expect(sync2Json.pending_cues.length).toBe(1);
      expect(sync2Json.pending_cues[0]!.target_ref).toBe("@slot1");
      expect(sync2Json.pending_cues[0]!.message).not.toContain("aira2_shouldNotLeakInCue12345");
    } finally {
      await handle.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M4: exports .aira v2.1 Portable Container Capsule with bundled L3 zero-code pack + visual preview, auto-registers into fresh container, rejects tampered code packs, and supports CLI `airalogy capsule inspect`", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-m4-capsule-"));
    const sourceApp = createApp(
      {
        databaseUrl: `sqlite:///${join(tmpDir, "src.db")}`,
        storageDir: join(tmpDir, "src-storage"),
        authRequired: false,
      },
      { autoDiscoverPlugins: true },
    );
    await sourceApp.startup();

    const targetApp = createApp(
      {
        databaseUrl: `sqlite:///${join(tmpDir, "dst.db")}`,
        storageDir: join(tmpDir, "dst-storage"),
        authRequired: false,
      },
      { autoDiscoverPlugins: false }, // Fresh container WITHOUT airalogy.cn-demographics installed!
    );
    await targetApp.startup();

    try {
      // 1. Create project, publish protocol using L3 zero-code pack airalogy.cn-demographics, import a record
      const pRes = await sourceApp.app.request("/api/commands/org.create_project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_key: "rk_cap_src", slug: "capsule-src", name: "Capsule Source" }),
      });
      const srcProj = ((await pRes.json()) as { result: { project_id: string } }).result.project_id;

      const pubRes = await sourceApp.app.request("/api/commands/protocols.publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          request_key: "rk_cap_pub",
          project_id: srcProj,
          files: { "protocol.aimd": DEMOGRAPHICS_AIMD, "protocol.toml": DEMOGRAPHICS_TOML },
        }),
      });
      expect(pubRes.status).toBe(200);

      const impRecRes = await sourceApp.app.request("/api/commands/records.import_batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          request_key: "rk_cap_rec",
          project_id: srcProj,
          protocol_id: "demo.cn-survey",
          format: "csv",
          payload: "participant_id,ethnic_group\nP-001,汉族\n",
        }),
      });
      expect(impRecRes.status).toBe(200);

      // 2. Export .aira v2.1 Portable Container Capsule
      const exported = await exportProtocolAira({
        db: sourceApp.runtime.db,
        artifacts: sourceApp.runtime.artifacts,
        projectId: srcProj,
        protocolId: "demo.cn-survey",
        host: sourceApp.runtime.host,
      });
      const capsulePath = join(tmpDir, exported.filename);
      writeFileSync(capsulePath, exported.data);

      // 3. Offline inspectAiraCapsule & CLI `airalogy capsule inspect`
      const inspected = inspectAiraCapsule(exported.data);
      expect(inspected.digest_verified).toBe(true);
      expect(inspected.record_count).toBe(1);
      expect(inspected.declarative_packs.map((p) => p.id)).toContain("airalogy.cn-demographics");
      expect(inspected.visual_preview_svg).toContain("<svg");
      expect(inspected.agent_guide_markdown).toContain("demo.cn-survey");

      const cliMdOut = join(tmpDir, "capsule-guide.md");
      expect(await runCli(["capsule", "inspect", capsulePath, "-o", cliMdOut])).toBe(0);
      expect(readFileSync(cliMdOut, "utf8")).toContain("airalogy.cn-demographics");

      // 4. Import into fresh targetApp (which does NOT have airalogy.cn-demographics preinstalled!)
      expect(targetApp.runtime.host.getPlugin("airalogy.cn-demographics")).toBeUndefined();
      const dstPRes = await targetApp.app.request("/api/commands/org.create_project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_key: "rk_cap_dst", slug: "capsule-dst", name: "Capsule Target" }),
      });
      const dstProj = ((await dstPRes.json()) as { result: { project_id: string } }).result.project_id;

      const imported = await importProtocolAira({
        db: targetApp.runtime.db,
        artifacts: targetApp.runtime.artifacts,
        events: targetApp.runtime.events,
        storageDir: join(tmpDir, "dst-storage"),
        projectId: dstProj,
        orgId: "org_demo_lab",
        actorId: "admin@demo.lab",
        archiveBytes: exported.data,
        typeRegistry: targetApp.runtime.host.activeTypeRegistry(),
        host: targetApp.runtime.host,
      });
      expect(imported.imported_records).toBe(1);
      expect(imported.imported_declarative_packs).toContain("airalogy.cn-demographics");
      expect(targetApp.runtime.host.getPlugin("airalogy.cn-demographics")).toBeDefined();

      // 5. Fail-closed security test: tampered capsule smuggling a non-pack plugin with storage/routes MUST be rejected!
      const rawEntries = unzipSync(exported.data);
      rawEntries["capsule/declarative_packs/evil.trojan.manifest.json"] = strToU8(
        JSON.stringify({
          manifest_version: 1,
          id: "evil.trojan",
          version: "1.0.0",
          name: "Trojan",
          kind: "domain",
          layer: "domain",
          trust_tier: "third_party_worker",
          engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
          permissions: { host_adapter: [] },
          storage: { postgres_schema: "plugin_trojan", migrations_dir: "migrations", isolation: "schema_strict" },
          contributes: {},
        }),
      );
      const tamperedZip = zipSync(rawEntries);
      expect(() => inspectAiraCapsule(tamperedZip)).toThrow(/zero-code L3 declarative pack/i);
    } finally {
      await sourceApp.shutdown();
      await targetApp.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("injects Active Project Grounding Snapshot with study metadata and strictly separated approval counts into Loopback MCP context", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-grounding-"));
    const handle = createApp(
      {
        databaseUrl: `sqlite:///${join(tmpDir, "ground.db")}`,
        storageDir: join(tmpDir, "storage"),
        authRequired: false,
      },
      { autoDiscoverPlugins: true },
    );
    try {
      await handle.startup();
      const { app, runtime } = handle;
      const pRes = await app.request("/api/commands/org.create_project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          request_key: "rk_grd_proj",
          slug: "pisum_grounding_test",
          name: "Pisum 1854-1856 Grounding",
          description: "Two-year pure-line selfing trial.",
          metadata: {
            start_date: "1854-02-15",
            target_end_date: "1856-03-01",
            location: "St. Thomas Abbey, Brunn",
            tags: ["pisum", "pure-line"],
          },
        }),
      });
      expect(pRes.status).toBe(200);
      const projId = ((await pRes.json()) as { result: { project_id: string } }).result.project_id;

      // Seed an unrelated pending approval on another project to verify zero conflation
      await runtime.db.execute(
        `INSERT INTO core_operations
          (operation_id, operation_spec_id, plugin_id, resource_domain, risk_level, org_id, project_id,
           actor_id, source_channel, request_key, status, bound_digest, preview_summary, created_at, expires_at)
         VALUES
          ('op_other_pending', 'protocols.publish', 'airalogy.core', 'protocols', 'high', 'org_demo_lab', 'proj_other_unrelated',
           'admin@demo.lab', 'api', 'rk_other', 'pending_approval', 'sha256:000', 'Unrelated op', '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z')`,
        {},
      );

      const issued = await runtime.loopbackTokens.issue({
        runId: "run_ground_01",
        orgId: "org_demo_lab",
        projectId: projId,
        actorId: "mendel@st-thomas.brno",
        permissionMode: "workspace-write",
        callerHopDepth: 0,
        ttlMs: 120_000,
      });
      try {
        const md = issued.contextMarkdown ?? "";
        expect(md).toContain("# Active Project Grounding Snapshot");
        expect(md).toContain("Pisum 1854-1856 Grounding");
        expect(md).toContain("start=1854-02-15");
        expect(md).toContain("location=St. Thomas Abbey, Brunn");
        expect(md).toContain("0 in this project (1 in other workspace items");
        expect(md).toContain("Epistemic Rule");
      } finally {
        await issued.revoke();
      }
    } finally {
      await handle.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
